//! The sync loop's work: reconcile the synced folders with the server, one file at a time.
//!
//! Runs on a background thread. Never writes a note open in a tab: that note gets the missing
//! Yjs update through `Event::RemoteUpdate` instead, and the tab's next save uploads.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use strata_format::{Document, sha256_hex};

use crate::merge::{MergeError, merge_notes, missing_update};
use crate::plan::{Action, Base, Kind, LocalFile, Seen, plan};
use crate::provider::{Cond, ProviderError, SyncProvider};
use crate::state::{QueuedOp, SyncState};

/// Server folder that holds deleted files, by day: `.strata-trash/<YYYY-MM-DD>/<ms>/<path>`.
pub const SERVER_TRASH: &str = ".strata-trash";
const TRASH_DAYS: u64 = 30;
const DAY_MS: u64 = 86_400_000;
/// How often a file is retried when the server changes under an upload.
const RETRIES: u32 = 3;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(tag = "state", content = "message", rename_all = "camelCase")]
pub enum FileStatus {
    Synced,
    Syncing,
    /// Waiting: offline work, or a change held until its tab closes.
    Queued,
    Offline,
    Error(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// A file's status changed (paths are relative to the notes folder, `/`-separated).
    Status(String, FileStatus),
    /// Ink from another device for a note open in a tab.
    RemoteUpdate {
        path: String,
        update: Vec<u8>,
        device: String,
    },
    /// Both sides changed a file that can't merge: the local one now lives at `copy`.
    Conflict { path: String, copy: String },
    /// Deleted on another device: moved to the local bin.
    Trashed(String),
}

/// Notes open in tabs, with the Yjs state vector each tab holds. Shared with the UI side.
#[derive(Debug, Clone, Default)]
pub struct OpenNotes(Arc<Mutex<BTreeMap<String, Vec<u8>>>>);

impl OpenNotes {
    /// Records an open note (with its state vector) or, with None, that it closed.
    pub fn set(&self, rel: &str, state: Option<Vec<u8>>) {
        let mut m = self.0.lock().unwrap();
        match state {
            Some(s) => m.insert(rel.into(), s),
            None => m.remove(rel),
        };
    }
    /// Marks a note open without changing a known state vector.
    pub fn open(&self, rel: &str) {
        self.0.lock().unwrap().entry(rel.into()).or_default();
    }
    pub fn contains(&self, rel: &str) -> bool {
        self.0.lock().unwrap().contains_key(rel)
    }
    pub fn state(&self, rel: &str) -> Option<Vec<u8>> {
        self.0.lock().unwrap().get(rel).cloned()
    }
    pub fn paths(&self) -> Vec<String> {
        self.0.lock().unwrap().keys().cloned().collect()
    }
}

/// Why one file didn't sync.
enum Fail {
    /// The server changed under an upload: look again.
    Retry,
    /// Held until its tab closes.
    Defer,
    Provider(ProviderError),
    Io(io::Error),
    Merge(MergeError),
}

impl From<ProviderError> for Fail {
    fn from(e: ProviderError) -> Self {
        Fail::Provider(e)
    }
}
impl From<io::Error> for Fail {
    fn from(e: io::Error) -> Self {
        Fail::Io(e)
    }
}
impl From<MergeError> for Fail {
    fn from(e: MergeError) -> Self {
        Fail::Merge(e)
    }
}

type Clock = Box<dyn Fn() -> u64 + Send>;
type TrashLocal = Box<dyn Fn(&Path) -> io::Result<()> + Send>;

pub struct Engine {
    root: PathBuf,
    state_path: PathBuf,
    device: String,
    provider: Box<dyn SyncProvider>,
    state: SyncState,
    clock: Clock,
    trash_local: TrashLocal,
    /// rel -> (size, mtime ns, sha-256), so unchanged files aren't re-read every sweep.
    hashes: HashMap<String, (u64, u128, String)>,
    /// Last status sent per file; only changes are emitted.
    last: HashMap<String, FileStatus>,
}

impl Engine {
    pub fn new(
        root: PathBuf,
        state_path: PathBuf,
        device: String,
        provider: Box<dyn SyncProvider>,
    ) -> Self {
        let state = SyncState::load(&state_path);
        let bin = root.join(".trash");
        Engine {
            root,
            state_path,
            device,
            provider,
            state,
            clock: Box::new(|| {
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0)
            }),
            trash_local: Box::new(move |p| {
                let dir = bin.join(format!("sync-{}", std::process::id()));
                std::fs::create_dir_all(&dir)?;
                std::fs::rename(p, dir.join(p.file_name().unwrap_or_default()))
            }),
            hashes: HashMap::new(),
            last: HashMap::new(),
        }
    }

    pub fn set_clock(&mut self, clock: Clock) {
        self.clock = clock;
    }

    /// How a file deleted on another device leaves this one (the app passes its library bin).
    pub fn set_trash_local(&mut self, f: TrashLocal) {
        self.trash_local = f;
    }

    pub fn set_device(&mut self, device: String) {
        self.device = device;
    }

    pub fn state(&self) -> &SyncState {
        &self.state
    }

    /// Statuses last sent, for a UI that starts after the engine.
    pub fn statuses(&self) -> HashMap<String, FileStatus> {
        self.last.clone()
    }

    pub fn set_folder(&mut self, rel: &str, on: bool) {
        if on {
            self.state.folders.insert(rel.into());
        } else {
            self.state.folders.remove(rel);
        }
        let _ = self.state.save(&self.state_path);
    }

    /// A tab wrote `rel`: upload it at the next chance.
    pub fn local_saved(&mut self, rel: &str) {
        if self.state.is_synced(rel) {
            self.state.enqueue(QueuedOp::Upload(rel.into()));
            let _ = self.state.save(&self.state_path);
        }
    }

    /// Queued work first, then every file in the synced folders on either side.
    pub fn sweep(
        &mut self,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), ProviderError> {
        let r = self.sweep_inner(open, emit);
        self.finish(&r, emit);
        r
    }

    /// Looks only at notes open in tabs (cheap: one PROPFIND each), for near-live ink.
    pub fn check_open(
        &mut self,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), ProviderError> {
        let r = (|| {
            let paths: Vec<String> = open
                .paths()
                .into_iter()
                .filter(|p| self.state.is_synced(p))
                .collect();
            for rel in paths {
                let etag = self.provider.stat(&rel)?.map(|e| e.etag);
                if etag.is_some() && etag != self.state.files.get(&rel).map(|b| b.etag.clone()) {
                    self.sync_one(&rel, Some(etag), open, emit)?;
                }
            }
            Ok(())
        })();
        self.finish(&r, emit);
        r
    }

    fn finish(&mut self, r: &Result<(), ProviderError>, emit: &mut dyn FnMut(Event)) {
        if let Err(e) = r {
            let status = match e {
                ProviderError::Offline(_) => FileStatus::Offline,
                e => FileStatus::Error(e.to_string()),
            };
            let known: BTreeSet<String> = self
                .state
                .files
                .keys()
                .cloned()
                .chain(self.state.queue.iter().map(|q| op_path(q).to_string()))
                .collect();
            for p in known {
                self.status(&p, status.clone(), emit);
            }
        }
        let _ = self.state.save(&self.state_path);
    }

    fn sweep_inner(
        &mut self,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), ProviderError> {
        for op in self.state.queue.clone() {
            self.sync_one(op_path(&op), None, open, emit)?;
            self.state.queue.retain(|q| *q != op);
        }
        let mut remote = BTreeMap::new();
        for f in self.state.folders.clone() {
            match self.provider.list(&f) {
                Ok(v) => remote.extend(
                    v.into_iter()
                        .filter(|e| !e.is_dir && !skipped(&e.path))
                        .map(|e| (e.path, e.etag)),
                ),
                Err(ProviderError::NotFound) => {}
                Err(e) => return Err(e),
            }
        }
        let mut all: BTreeSet<String> = remote.keys().cloned().collect();
        all.extend(self.list_local());
        all.extend(
            self.state
                .files
                .keys()
                .filter(|p| self.state.is_synced(p))
                .cloned(),
        );
        for rel in all {
            let r = remote.get(&rel).cloned();
            self.sync_one(&rel, Some(r), open, emit)?;
        }
        self.purge_trash()
    }

    fn status(&mut self, rel: &str, s: FileStatus, emit: &mut dyn FnMut(Event)) {
        if self.last.get(rel) != Some(&s) {
            self.last.insert(rel.into(), s.clone());
            emit(Event::Status(rel.into(), s));
        }
    }

    /// Plans and carries out one file. Errors that stop the whole sweep (offline, refused login)
    /// come back as Err; anything else marks this file and moves on.
    fn sync_one(
        &mut self,
        rel: &str,
        mut remote: Option<Option<String>>,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), ProviderError> {
        for _ in 0..=RETRIES {
            let etag = match remote.take() {
                Some(r) => r,
                None => match self.provider.stat(rel) {
                    Ok(e) => e.map(|e| e.etag),
                    Err(e @ (ProviderError::Offline(_) | ProviderError::Auth)) => return Err(e),
                    Err(e) => {
                        self.status(rel, FileStatus::Error(e.to_string()), emit);
                        return Ok(());
                    }
                },
            };
            let local = match self.local_hash(rel) {
                Ok(h) => h.map(|hash| LocalFile { hash }),
                Err(e) => {
                    self.status(rel, FileStatus::Error(e.to_string()), emit);
                    return Ok(());
                }
            };
            let seen = Seen {
                kind: Kind::of(rel),
                base: self.state.files.get(rel).cloned(),
                local,
                remote: etag,
                open: open.contains(rel),
            };
            let action = plan(&seen);
            if !matches!(action, Action::Nothing | Action::Forget) {
                self.status(rel, FileStatus::Syncing, emit);
            }
            match self.execute(rel, action, &seen, open, emit) {
                Ok(()) => {
                    if matches!(
                        action,
                        Action::TrashLocal | Action::TrashRemote | Action::Forget
                    ) {
                        self.last.remove(rel);
                    } else {
                        self.status(rel, FileStatus::Synced, emit);
                    }
                    return Ok(());
                }
                Err(Fail::Retry) => continue,
                Err(Fail::Defer) => {
                    self.status(rel, FileStatus::Queued, emit);
                    return Ok(());
                }
                Err(Fail::Provider(e @ (ProviderError::Offline(_) | ProviderError::Auth))) => {
                    return Err(e);
                }
                Err(Fail::Provider(e)) => self.status(rel, FileStatus::Error(e.to_string()), emit),
                Err(Fail::Io(e)) => self.status(rel, FileStatus::Error(e.to_string()), emit),
                Err(Fail::Merge(e)) => self.status(rel, FileStatus::Error(e.to_string()), emit),
            }
            return Ok(());
        }
        self.status(
            rel,
            FileStatus::Error("the file kept changing on the server".into()),
            emit,
        );
        Ok(())
    }

    fn execute(
        &mut self,
        rel: &str,
        action: Action,
        seen: &Seen,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), Fail> {
        match action {
            Action::Nothing => Ok(()),
            Action::Forget => {
                self.state.files.remove(rel);
                Ok(())
            }
            Action::Upload => {
                let bytes = std::fs::read(self.path(rel))?;
                let cond = match &seen.remote {
                    Some(e) => Cond::IfMatch(e.clone()),
                    None => Cond::IfNoneMatch,
                };
                let etag = self.put(rel, &bytes, cond)?;
                self.state.files.insert(
                    rel.into(),
                    Base {
                        etag,
                        hash: sha256_hex(&bytes),
                    },
                );
                Ok(())
            }
            Action::Download | Action::Resurrect => {
                if seen.open {
                    return Err(Fail::Defer);
                }
                let (bytes, etag) = self.provider.get(rel)?;
                // Looked at again after the download: the note may have been opened, or a file
                // saved at this name, meanwhile. Either way the next sweep plans with what is there now.
                let now = self.local_hash(rel)?;
                if open.contains(rel) || now != seen.local.as_ref().map(|l| l.hash.clone()) {
                    return Err(Fail::Defer);
                }
                self.write_local(rel, &bytes)?;
                self.state.files.insert(
                    rel.into(),
                    Base {
                        etag,
                        hash: sha256_hex(&bytes),
                    },
                );
                Ok(())
            }
            Action::Merge | Action::MergeOpen => self.merge(rel, open, emit),
            Action::ConflictCopy => {
                if seen.open {
                    return Err(Fail::Defer);
                }
                let local = std::fs::read(self.path(rel))?;
                let (remote, etag) = self.provider.get(rel)?;
                self.conflict(rel, local, remote, etag, emit)
            }
            Action::TrashRemote => {
                let to = format!(
                    "{SERVER_TRASH}/{}/{}/{rel}",
                    date((self.clock)()),
                    (self.clock)()
                );
                match self.provider.rename(rel, &to) {
                    Ok(()) | Err(ProviderError::NotFound) => {}
                    Err(e) => return Err(e.into()),
                }
                self.state.files.remove(rel);
                Ok(())
            }
            Action::TrashLocal => {
                (self.trash_local)(&self.path(rel))?;
                self.state.files.remove(rel);
                self.hashes.remove(rel);
                emit(Event::Trashed(rel.into()));
                Ok(())
            }
        }
    }

    fn merge(
        &mut self,
        rel: &str,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), Fail> {
        let local_bytes = std::fs::read(self.path(rel))?;
        let local = read_doc(&local_bytes)?;
        let (remote_bytes, remote_etag) = self.provider.get(rel)?;
        let remote = read_doc(&remote_bytes)?;
        let merged = match merge_notes(&local, &remote, (self.clock)()) {
            Err(MergeError::DifferentDoc) => {
                if open.contains(rel) {
                    return Err(Fail::Defer);
                }
                return self.conflict(rel, local_bytes, remote_bytes, remote_etag, emit);
            }
            r => r?,
        };
        let mut hash = sha256_hex(&local_bytes);
        if merged.local_changed {
            // Looked at again after the download: the user may have opened the note meanwhile.
            if open.contains(rel) {
                let have = open
                    .state(rel)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| vec![0]);
                let device = remote
                    .manifest
                    .revisions
                    .iter()
                    .max_by_key(|r| r.ms)
                    .map(|r| r.device.clone())
                    .unwrap_or_else(|| "unknown".into());
                emit(Event::RemoteUpdate {
                    path: rel.into(),
                    update: missing_update(&have, &merged.doc)?,
                    device,
                });
            } else {
                let bytes = write_doc(&merged.doc)?;
                self.write_local(rel, &bytes)?;
                hash = sha256_hex(&bytes);
            }
        }
        let etag = if merged.remote_changed {
            self.put(rel, &write_doc(&merged.doc)?, Cond::IfMatch(remote_etag))?
        } else {
            remote_etag
        };
        // For an open note `hash` is still the file on disk; the tab's save after applying the
        // update changes it, and that save uploads a superset of what the server now holds.
        self.state.files.insert(rel.into(), Base { etag, hash });
        Ok(())
    }

    /// Keeps both: the local copy moves to a conflict name and uploads; the server's takes `rel`.
    /// Identical bytes (two devices that already had the same file) just link up.
    fn conflict(
        &mut self,
        rel: &str,
        local: Vec<u8>,
        remote: Vec<u8>,
        etag: String,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), Fail> {
        let (lh, rh) = (sha256_hex(&local), sha256_hex(&remote));
        if lh == rh {
            self.state.files.insert(rel.into(), Base { etag, hash: lh });
            return Ok(());
        }
        let copy = conflict_name(rel, &self.device, (self.clock)());
        std::fs::rename(self.path(rel), self.path(&copy))?;
        self.hashes.remove(rel);
        let copy_etag = self.put(&copy, &local, Cond::IfNoneMatch)?;
        self.state.files.insert(
            copy.clone(),
            Base {
                etag: copy_etag,
                hash: lh,
            },
        );
        self.write_local(rel, &remote)?;
        self.state.files.insert(rel.into(), Base { etag, hash: rh });
        emit(Event::Conflict {
            path: rel.into(),
            copy: copy.clone(),
        });
        self.status(&copy, FileStatus::Synced, emit);
        Ok(())
    }

    fn put(&self, rel: &str, bytes: &[u8], cond: Cond) -> Result<String, Fail> {
        match self.provider.put(rel, bytes, cond) {
            Err(ProviderError::Precondition) => Err(Fail::Retry),
            r => Ok(r?),
        }
    }

    fn path(&self, rel: &str) -> PathBuf {
        rel.split('/').fold(self.root.clone(), |p, s| p.join(s))
    }

    /// Writes beside the target, then renames over it: a crash leaves the old file or the new one.
    fn write_local(&mut self, rel: &str, bytes: &[u8]) -> io::Result<()> {
        let path = self.path(rel);
        let dir = path.parent().unwrap_or(&self.root).to_path_buf();
        std::fs::create_dir_all(&dir)?;
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let tmp = dir.join(format!(".strata-sync-{name}.tmp"));
        std::fs::write(&tmp, bytes)?;
        std::fs::rename(&tmp, &path)?;
        self.hashes.remove(rel);
        Ok(())
    }

    /// sha-256 of the local file, from cache when its size and mtime haven't changed; None if missing.
    fn local_hash(&mut self, rel: &str) -> io::Result<Option<String>> {
        let path = self.path(rel);
        let meta = match std::fs::metadata(&path) {
            Ok(m) if m.is_file() => m,
            Ok(_) => return Ok(None),
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        };
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        if let Some((size, m, h)) = self.hashes.get(rel)
            && *size == meta.len()
            && *m == mtime
        {
            return Ok(Some(h.clone()));
        }
        let h = sha256_hex(&std::fs::read(&path)?);
        self.hashes
            .insert(rel.into(), (meta.len(), mtime, h.clone()));
        Ok(Some(h))
    }

    /// Files directly inside each synced folder (subfolders sync by their own toggle).
    fn list_local(&self) -> Vec<String> {
        let mut out = vec![];
        for f in &self.state.folders {
            let Ok(rd) = std::fs::read_dir(self.path(f)) else {
                continue;
            };
            for e in rd.flatten() {
                let name = e.file_name().to_string_lossy().into_owned();
                if e.file_type().map(|t| t.is_file()).unwrap_or(false) && !skipped(&name) {
                    out.push(if f.is_empty() {
                        name
                    } else {
                        format!("{f}/{name}")
                    });
                }
            }
        }
        out
    }

    /// Deletes server-trash days older than 30 days.
    fn purge_trash(&self) -> Result<(), ProviderError> {
        let entries = match self.provider.list(SERVER_TRASH) {
            Ok(v) => v,
            Err(ProviderError::NotFound) => return Ok(()),
            Err(e) => return Err(e),
        };
        let today = (self.clock)() / DAY_MS;
        for e in entries.into_iter().filter(|e| e.is_dir) {
            let day = e.path.rsplit('/').next().and_then(days_of);
            if day.is_some_and(|d| today.saturating_sub(d) > TRASH_DAYS) {
                match self.provider.delete(&e.path) {
                    Ok(()) | Err(ProviderError::NotFound) => {}
                    Err(e) => return Err(e),
                }
            }
        }
        Ok(())
    }
}

fn op_path(op: &QueuedOp) -> &str {
    match op {
        QueuedOp::Upload(p) | QueuedOp::Trash(p) => p,
    }
}

/// Names sync leaves alone: the library bin, server trash, partial and temp files.
fn skipped(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name == ".trash"
        || name.starts_with(SERVER_TRASH)
        || name.starts_with(".strata-sync-")
        || name.ends_with(".tmp")
        || name.ends_with(".strata-tmp")
        || path.starts_with(&format!("{SERVER_TRASH}/"))
}

fn read_doc(bytes: &[u8]) -> Result<Document, MergeError> {
    strata_format::read(std::io::Cursor::new(bytes)).map_err(|e| MergeError::Corrupt(e.to_string()))
}

fn write_doc(d: &Document) -> Result<Vec<u8>, MergeError> {
    strata_format::write(std::io::Cursor::new(Vec::new()), d)
        .map(|c| c.into_inner())
        .map_err(|e| MergeError::Corrupt(e.to_string()))
}

/// `Trip (conflict tablet 2026-12-09 14-32).pdf` (UTC), beside the original.
pub fn conflict_name(rel: &str, device: &str, ms: u64) -> String {
    let (dir, name) = match rel.rfind('/') {
        Some(i) => (&rel[..=i], &rel[i + 1..]),
        None => ("", rel),
    };
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    let mins = (ms / 60_000) % (24 * 60);
    format!(
        "{dir}{stem} (conflict {device} {} {:02}-{:02}){ext}",
        date(ms),
        mins / 60,
        mins % 60
    )
}

/// `YYYY-MM-DD` (UTC) of a unix-ms time.
fn date(ms: u64) -> String {
    let (y, m, d) = civil(ms / DAY_MS);
    format!("{y:04}-{m:02}-{d:02}")
}

/// Days since 1970-01-01 -> (year, month, day). Howard Hinnant's algorithm.
fn civil(days: u64) -> (i64, u32, u32) {
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// `YYYY-MM-DD` -> days since 1970-01-01.
fn days_of(s: &str) -> Option<u64> {
    let mut it = s.split('-').map(|p| p.parse::<i64>().ok());
    let (y, m, d) = (it.next()??, it.next()??, it.next()??);
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y.rem_euclid(400);
    let mp = if m > 2 { m - 3 } else { m + 9 };
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    u64::try_from(era * 146_097 + doe - 719_468).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_round_trip() {
        assert_eq!(date(1_796_826_720_000), "2026-12-09");
        assert_eq!(days_of("2026-12-09"), Some(1_796_826_720_000 / DAY_MS));
        assert_eq!(days_of("1970-01-01"), Some(0));
        assert_eq!(date(951_782_400_000), "2000-02-29");
    }

    #[test]
    fn conflict_names() {
        let t = 1_796_826_720_000;
        assert_eq!(
            conflict_name("Work/Trip.pdf", "pc", t),
            "Work/Trip (conflict pc 2026-12-09 14-32).pdf"
        );
        assert_eq!(
            conflict_name("README", "pc", t),
            "README (conflict pc 2026-12-09 14-32)"
        );
    }
}
