//! The sync loop's work: reconcile the synced folders with the server, one file at a time.
//!
//! Runs on a background thread. Never writes a note open in a tab: that note gets the missing
//! Yjs update through `Event::RemoteUpdate` instead, and the tab's next save uploads.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use strata_format::{Document, sha256_hex};

use crate::keys::{KEYS_FILE, ShareKeys, add_keys, load_keys, union};
use crate::merge::{MergeError, merge_notes, missing_update};
use crate::plan::{Action, Base, Kind, LocalFile, Seen, plan};
use crate::provider::{Cond, ProviderError, SyncProvider, name_of, parent};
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
    /// Another device's folder or note now syncs here too.
    Scope,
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
    /// A local file gave its name to a different one from the server.
    /// Or the note was renamed on another device, where it got `title`.
    Moved {
        from: String,
        to: String,
        title: Option<String>,
        /// Its pin and tags have to move along too (they aren't coming from the server).
        meta: bool,
    },
    /// Share keys from another device arrived.
    Keys,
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
    /// The tab on `from` is about to follow its file to `to`. False if no tab has it open.
    fn rename(&self, from: &str, to: &str) -> bool {
        let mut m = self.0.lock().unwrap();
        let Some(state) = m.remove(from) else {
            return false;
        };
        m.insert(to.into(), state);
        true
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
    /// Notes on the server that this device doesn't have, looked up once per sweep when needed.
    strangers: Option<Vec<Stranger>>,
    /// Open notes just renamed here: left alone until their tab has followed.
    settling: BTreeSet<String>,
    /// Where this device keeps share keys, and what they and the server's copy were when last compared.
    keys_path: PathBuf,
    keys_seen: Option<(String, ShareKeys)>,
}

struct Stranger {
    path: String,
    doc_id: String,
    title: String,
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
        let keys_path = state_path.with_file_name("share-keys.json");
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
            strangers: None,
            settling: BTreeSet::new(),
            keys_path,
            keys_seen: None,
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

    /// Names the server and sign-in being used; see [`SyncState::use_account`].
    pub fn set_account(&mut self, account: &str) {
        self.state.use_account(account);
        let _ = self.state.save(&self.state_path);
    }

    pub fn state(&self) -> &SyncState {
        &self.state
    }

    /// Statuses last sent, for a UI that starts after the engine.
    pub fn statuses(&self) -> HashMap<String, FileStatus> {
        self.last.clone()
    }

    pub fn set_folder(&mut self, rel: &str, on: bool) {
        self.edit(|s| s.set_folder(rel, on));
    }

    /// Changes what syncs, and saves it.
    pub fn edit(&mut self, f: impl FnOnce(&mut SyncState)) {
        f(&mut self.state);
        let state = &self.state;
        self.last.retain(|p, _| state.is_synced(p));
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
                .chain(self.state.queue.iter().map(|q| q.path().to_string()))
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
        self.strangers = None;
        self.settling.clear();
        // Notes matter more than keys: only a dead connection stops the sweep.
        if let Err(e @ (ProviderError::Offline(_) | ProviderError::Auth)) = self.sync_keys(emit) {
            return Err(e);
        }
        for op in self.state.queue.clone() {
            match &op {
                QueuedOp::Move { from, to } => self.move_remote(from, to, open, emit)?,
                // An upload queued before sync was turned off here is dropped.
                QueuedOp::Upload(p) if !self.state.is_synced(p) => {}
                QueuedOp::Upload(p) | QueuedOp::Trash(p) => self.sync_one(p, None, open, emit)?,
            }
            self.state.queue.retain(|q| *q != op);
        }
        let mut remote = BTreeMap::new();
        // The library's top, whether or not loose notes sync, to find what other devices added.
        let mut dirs = vec![String::new()];
        dirs.extend(self.state.folders.iter().filter(|f| !f.is_empty()).cloned());
        let mut listed = BTreeSet::new();
        while let Some(f) = dirs.pop() {
            if !listed.insert(f.clone()) {
                continue;
            }
            let found: Vec<_> = match self.provider.list(&f) {
                Ok(v) => v.into_iter().filter(|e| !skipped(&e.path)).collect(),
                Err(ProviderError::NotFound) => continue,
                Err(e) => return Err(e),
            };
            if found.iter().any(|e| !e.is_dir) && !f.is_empty() && self.is_new_here(&f) {
                std::fs::create_dir_all(self.path(&f)).ok();
                self.state.set_folder(&f, true);
                emit(Event::Scope);
            }
            for e in found {
                if e.is_dir {
                    if !self.state.off.contains(&e.path) && !hidden(&e.path) {
                        dirs.push(e.path);
                    }
                    continue;
                }
                // A file added on its own elsewhere, in a folder that doesn't sync here.
                if !hidden(&e.path)
                    && !self.state.off.contains(&f)
                    && !self.state.off.contains(&e.path)
                    && !self.state.is_synced(&e.path)
                {
                    self.make_room(&e.path, emit)?;
                    self.state.set_note(&e.path, true);
                    emit(Event::Scope);
                }
                if self.state.is_synced(&e.path) {
                    remote.insert(e.path, e.etag);
                }
            }
        }
        let mut all: BTreeSet<String> = remote.keys().cloned().collect();
        all.extend(self.list_local());
        all.extend(self.state.notes.iter().cloned());
        all.extend(
            self.state
                .files
                .keys()
                .filter(|p| self.state.is_synced(p))
                .cloned(),
        );
        // Files gone from the server first: a note may only have a new name, which is then not a new note.
        let (gone, rest): (Vec<_>, Vec<_>) = all
            .into_iter()
            .partition(|p| self.state.files.contains_key(p) && !remote.contains_key(p));
        for rel in gone.into_iter().chain(rest) {
            if self.settling.contains(&rel) {
                continue;
            }
            // Missing from a list isn't proof of a deletion (Google's can lag behind an upload), so a
            // file synced before is asked for by name.
            let r = match remote.get(&rel) {
                None if self.state.files.contains_key(&rel) || !listed.contains(parent(&rel)) => {
                    None
                }
                r => Some(r.cloned()),
            };
            self.sync_one(&rel, r, open, emit)?;
        }
        self.purge_trash()
    }

    /// Gives this device and the server each other's share keys.
    fn sync_keys(&mut self, emit: &mut dyn FnMut(Event)) -> Result<(), ProviderError> {
        for _ in 0..=RETRIES {
            let etag = self.provider.stat(KEYS_FILE)?.map(|e| e.etag);
            let mine = load_keys(&self.keys_path);
            if let (Some(e), Some((seen, keys))) = (&etag, &self.keys_seen)
                && e == seen
                && *keys == mine
            {
                return Ok(());
            }
            let (theirs, cond) = match etag {
                None if mine.is_empty() => return Ok(()),
                None => (ShareKeys::new(), Cond::IfNoneMatch),
                Some(_) => {
                    let (bytes, etag) = self.provider.get(KEYS_FILE)?;
                    // Unreadable (a newer app's, perhaps): left alone.
                    let theirs = serde_json::from_slice(&bytes)
                        .map_err(|e| ProviderError::Parse(e.to_string()))?;
                    (theirs, Cond::IfMatch(etag))
                }
            };
            let all = add_keys(&self.keys_path, &theirs)
                .map_err(|e| ProviderError::Parse(e.to_string()))?;
            if union(mine.clone(), &theirs) != mine {
                emit(Event::Keys);
            }
            let etag = match cond {
                Cond::IfMatch(etag) if union(theirs.clone(), &all) == theirs => etag,
                cond => {
                    let body = serde_json::to_vec(&all)
                        .map_err(|e| ProviderError::Parse(e.to_string()))?;
                    match self.provider.put(KEYS_FILE, &body, cond) {
                        Err(ProviderError::Precondition) => continue,
                        r => r?,
                    }
                }
            };
            self.keys_seen = Some((etag, all));
            return Ok(());
        }
        Ok(())
    }

    /// A file from another device is about to take `rel`. A different one already here under that name
    /// was never meant to sync, so it's renamed on this device and stays off the server. The same note
    /// (or an identical file) stays where it is and links up.
    fn make_room(&mut self, rel: &str, emit: &mut dyn FnMut(Event)) -> Result<(), ProviderError> {
        let Ok(local) = std::fs::read(self.path(rel)) else {
            return Ok(());
        };
        let (remote, _) = self.provider.get(rel)?;
        let same_note = || {
            let (Ok(a), Ok(b)) = (read_doc(&local), read_doc(&remote)) else {
                return false;
            };
            merge_notes(&a, &b, (self.clock)()).is_ok()
        };
        if local == remote || (Kind::of(rel) == Kind::Note && same_note()) {
            return Ok(());
        }
        // If it can't be renamed, it's left as it is and both are kept later instead.
        match self.step_aside(rel, emit) {
            Err(Fail::Provider(e)) => Err(e),
            _ => Ok(()),
        }
    }

    /// Renames the server's copy after a rename here, in one step, so other devices never see both
    /// names or neither. Ink they added under the old name comes along and merges.
    fn move_remote(
        &mut self,
        from: &str,
        to: &str,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<(), ProviderError> {
        let free = !self.path(from).exists()
            && self.path(to).exists()
            && self.state.is_synced(to)
            && self.provider.stat(to)?.is_none();
        let old = self.provider.stat(from)?.map(|e| e.etag);
        if !free || old.is_none() {
            self.sync_one(from, None, open, emit)?;
            return match self.state.is_synced(to) {
                true => self.sync_one(to, None, open, emit),
                false => Ok(()),
            };
        }
        self.provider.rename(from, to)?;
        self.last.remove(from);
        let base = self.state.files.remove(from);
        // A note is compared with what's there now; another file is only known unchanged by its tag.
        if let Some(b) = base
            && Kind::of(to) == Kind::Other
            && old.as_ref() == Some(&b.etag)
            && let Some(now) = self.provider.stat(to)?
        {
            let etag = now.etag;
            self.state.files.insert(to.into(), Base { etag, ..b });
        }
        self.sync_one(to, None, open, emit)
    }

    /// A synced note's name is gone from the server. If the same note (by id) is there under a name
    /// this device doesn't know, it was renamed elsewhere: the local file and its tab follow, and the
    /// two merge as usual. False if there's no such note, so it was deleted.
    fn follow(
        &mut self,
        rel: &str,
        open: &OpenNotes,
        emit: &mut dyn FnMut(Event),
    ) -> Result<bool, ProviderError> {
        let id = std::fs::File::open(self.path(rel))
            .ok()
            .and_then(|f| strata_format::read_manifest(io::BufReader::new(f)).ok())
            .map(|m| m.doc_id)
            .unwrap_or_default();
        if id.is_empty() {
            return Ok(false);
        }
        if self.strangers.is_none() {
            self.strangers = Some(self.find_strangers()?);
        }
        let list = self.strangers.as_mut().expect("just set");
        let Some(i) = list.iter().position(|s| s.doc_id == id) else {
            return Ok(false);
        };
        let Stranger {
            path: to, title, ..
        } = list.swap_remove(i);
        let dir = parent(&to).to_string();
        let new_dir = !dir.is_empty() && self.is_new_here(&dir);
        if std::fs::create_dir_all(self.path(&dir)).is_err()
            || std::fs::rename(self.path(rel), self.path(&to)).is_err()
        {
            return Ok(false);
        }
        if !self.state.is_synced(&to) {
            match new_dir {
                true => self.state.set_folder(&dir, true),
                false => self.state.set_note(&to, true),
            }
            emit(Event::Scope);
        }
        self.state.files.remove(rel);
        self.state.notes.remove(rel);
        self.hashes.remove(rel);
        self.last.remove(rel);
        if open.rename(rel, &to) {
            self.settling.insert(to.clone());
        }
        if !parent(rel).is_empty() {
            let _ = std::fs::remove_dir(self.path(parent(rel)));
        }
        emit(Event::Moved {
            from: rel.into(),
            to,
            title: Some(title).filter(|t| !t.is_empty()),
            meta: !self.state.folders.contains(&dir),
        });
        Ok(true)
    }

    fn find_strangers(&self) -> Result<Vec<Stranger>, ProviderError> {
        let mut out = vec![];
        let mut dirs = vec![String::new()];
        while let Some(d) = dirs.pop() {
            let found = match self.provider.list(&d) {
                Ok(v) => v,
                Err(ProviderError::NotFound) => continue,
                Err(e) => return Err(e),
            };
            for e in found {
                if skipped(&e.path) || hidden(&e.path) || self.state.off.contains(&e.path) {
                    continue;
                }
                if e.is_dir {
                    dirs.push(e.path);
                    continue;
                }
                if Kind::of(&e.path) != Kind::Note
                    || self.state.files.contains_key(&e.path)
                    || self.path(&e.path).exists()
                {
                    continue;
                }
                let bytes = match self.provider.get(&e.path) {
                    Ok((b, _)) => b,
                    Err(ProviderError::NotFound) => continue,
                    Err(e) => return Err(e),
                };
                if let Ok(m) = strata_format::read_manifest(io::Cursor::new(&bytes)) {
                    out.push(Stranger {
                        path: e.path,
                        doc_id: m.doc_id,
                        title: m.title,
                    });
                }
            }
        }
        Ok(out)
    }

    /// Renames the local file at `rel` to the next free number ("Untitled 2"), free on the server
    /// too. Notes go on showing their own title. Returns the new name.
    fn step_aside(&mut self, rel: &str, emit: &mut dyn FnMut(Event)) -> Result<String, Fail> {
        let (path, ext) = split_ext(rel);
        let stem = name_of(path);
        let title = std::fs::File::open(self.path(rel))
            .ok()
            .and_then(|f| strata_format::read_manifest(io::BufReader::new(f)).ok())
            .map(|m| m.title)
            .unwrap_or_default();
        let base = if strata_format::shown_title(stem, &title) == stem {
            stem.to_string()
        } else {
            strata_format::file_stem(&title)
        };
        let dir = &path[..path.len() - stem.len()];
        let mut n = 2;
        let to = loop {
            let p = format!("{dir}{base} {n}{ext}");
            if !self.path(&p).exists() && self.provider.stat(&p)?.is_none() {
                break p;
            }
            n += 1;
        };
        std::fs::rename(self.path(rel), self.path(&to))?;
        self.hashes.remove(rel);
        emit(Event::Moved {
            from: rel.into(),
            to: to.clone(),
            title: None,
            meta: true,
        });
        Ok(to)
    }

    /// A server folder this device has no say about yet: not chosen, not turned off, and no notes of
    /// its own under that name (those never upload without being asked).
    fn is_new_here(&self, f: &str) -> bool {
        !self.state.folders.contains(f)
            && !self.state.off.contains(f)
            && !std::fs::read_dir(self.path(f)).is_ok_and(|d| {
                d.flatten()
                    .any(|e| !hidden(&e.file_name().to_string_lossy()))
            })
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
            if seen.kind == Kind::Note
                && seen.base.is_some()
                && seen.local.is_some()
                && seen.remote.is_none()
                && self.follow(rel, open, emit)?
            {
                return Ok(());
            }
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
                        self.state.notes.remove(rel);
                        // A folder emptied or renamed elsewhere doesn't linger (only an empty one goes).
                        if matches!(action, Action::TrashLocal) && !parent(rel).is_empty() {
                            let _ = std::fs::remove_dir(self.path(parent(rel)));
                        }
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
                // Two notes that only share a name. Both stay, and both sync.
                let to = self.step_aside(rel, emit)?;
                self.state.files.remove(rel);
                if self.state.notes.contains(rel) {
                    self.state.notes.insert(to.clone());
                }
                let etag = self.put(&to, &local_bytes, Cond::IfNoneMatch)?;
                let hash = sha256_hex(&local_bytes);
                self.state.files.insert(to.clone(), Base { etag, hash });
                self.status(&to, FileStatus::Synced, emit);
                // Now the other one comes in (once the open tab has moved along, if there is one).
                return Err(Fail::Retry);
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
                let rel = if f.is_empty() {
                    name.clone()
                } else {
                    format!("{f}/{name}")
                };
                if e.file_type().map(|t| t.is_file()).unwrap_or(false)
                    && !skipped(&name)
                    && self.state.is_synced(&rel)
                {
                    out.push(rel);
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

/// Not a note or a file the user put there (folder colours and the like).
fn hidden(path: &str) -> bool {
    name_of(path).starts_with('.')
}

/// Names sync leaves alone: the library bin, server trash, partial and temp files.
fn skipped(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or(path);
    name == ".trash"
        || name.starts_with(SERVER_TRASH)
        || name == KEYS_FILE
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

/// `Work/Trip.pdf` -> (`Work/Trip`, `.pdf`).
fn split_ext(rel: &str) -> (&str, &str) {
    let name = rel.rfind('/').map_or(0, |i| i + 1);
    match rel[name..].rfind('.') {
        Some(i) if i > 0 => rel.split_at(name + i),
        _ => (rel, ""),
    }
}

/// `Trip (conflict tablet 2026-12-09 14-32).pdf` (UTC), beside the original.
pub fn conflict_name(rel: &str, device: &str, ms: u64) -> String {
    let (stem, ext) = split_ext(rel);
    let mins = (ms / 60_000) % (24 * 60);
    format!(
        "{stem} (conflict {device} {} {:02}-{:02}){ext}",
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
