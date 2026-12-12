//! What sync remembers between runs: the last synced version of each file, pending work made
//! while offline, and which folders sync. Stored as JSON in the app's data folder.

use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::plan::Base;
use crate::provider::parent;

/// Work that must reach the server, kept across restarts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", content = "path", rename_all = "camelCase")]
pub enum QueuedOp {
    /// Renamed or moved here: the server's copy follows.
    Move {
        from: String,
        to: String,
    },
    Upload(String),
    Trash(String),
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncState {
    /// Relative path -> both sides at the last sync.
    #[serde(default)]
    pub files: BTreeMap<String, Base>,
    #[serde(default)]
    pub queue: Vec<QueuedOp>,
    /// Folders that sync, relative to the notes folder; `""` is the root (loose notes).
    #[serde(default)]
    pub folders: BTreeSet<String>,
    /// Files that sync although their folder doesn't.
    #[serde(default)]
    pub notes: BTreeSet<String>,
    /// Folders and files the user turned off here: never picked up again from the server, and a
    /// file listed here doesn't sync even when its folder does.
    #[serde(default)]
    pub off: BTreeSet<String>,
    /// Which server and sign-in `files` describes.
    #[serde(default)]
    pub account: String,
}

impl SyncState {
    /// The saved state; missing means a fresh start, and an unreadable file is set aside as `.bak`.
    pub fn load(path: &Path) -> Self {
        let Ok(bytes) = std::fs::read(path) else {
            return Self::default();
        };
        serde_json::from_slice(&bytes).unwrap_or_else(|_| {
            let _ = std::fs::rename(path, path.with_extension("json.bak"));
            Self::default()
        })
    }

    /// Writes atomically, so a crash leaves the old state or the new one.
    pub fn save(&self, path: &Path) -> io::Result<()> {
        if let Some(d) = path.parent() {
            std::fs::create_dir_all(d)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(self).map_err(io::Error::other)?)?;
        std::fs::rename(tmp, path)
    }

    /// Points the record at a server. A different one starts from scratch: "synced before and gone
    /// now" would otherwise read as deleted there, and move every note here to the trash.
    pub fn use_account(&mut self, account: &str) {
        // States from before accounts were kept are WebDAV ones.
        let same =
            self.account == account || (self.account.is_empty() && account.starts_with("webdav"));
        if !same {
            self.files.clear();
            self.queue.clear();
        }
        self.account = account.into();
    }

    /// Queues `op`; the latest op for a path replaces any earlier one.
    pub fn enqueue(&mut self, op: QueuedOp) {
        self.queue.retain(|q| q.path() != op.path());
        self.queue.push(op);
    }

    /// True when the file itself or its own folder syncs (toggles don't reach into subfolders).
    pub fn is_synced(&self, rel: &str) -> bool {
        !self.off.contains(rel) && (self.notes.contains(rel) || self.folders.contains(parent(rel)))
    }

    /// Turns a folder on or off here. Turning on compares both sides afresh, so changes made while
    /// it was off can't read as deletions.
    pub fn set_folder(&mut self, rel: &str, on: bool) {
        if on {
            if self.folders.insert(rel.into()) {
                self.files.retain(|p, _| parent(p) != rel);
            }
            self.off.remove(rel);
        } else {
            self.folders.remove(rel);
            self.off.insert(rel.into());
        }
    }

    /// The same for one file.
    pub fn set_note(&mut self, rel: &str, on: bool) {
        if on {
            if !self.is_synced(rel) {
                self.files.remove(rel);
            }
            self.off.remove(rel);
            if !self.folders.contains(parent(rel)) {
                self.notes.insert(rel.into());
            }
        } else {
            self.notes.remove(rel);
            self.off.insert(rel.into());
        }
    }

    /// A file or folder was renamed or moved here: its settings follow, and the server's copies do
    /// at the next sweep.
    pub fn moved(&mut self, from: &str, to: &str) {
        let inside = format!("{from}/");
        let new_name = |p: &String| {
            if p == from {
                Some(to.to_string())
            } else {
                p.strip_prefix(&inside).map(|r| format!("{to}/{r}"))
            }
        };
        let old: Vec<String> = self
            .files
            .keys()
            .filter(|p| new_name(p).is_some() && self.is_synced(p))
            .cloned()
            .collect();
        for set in [&mut self.folders, &mut self.notes, &mut self.off] {
            *set = std::mem::take(set)
                .into_iter()
                .map(|p| new_name(&p).unwrap_or(p))
                .collect();
        }
        // Work still queued under the old name.
        for op in std::mem::take(&mut self.queue) {
            let op = match op {
                QueuedOp::Upload(p) => QueuedOp::Upload(new_name(&p).unwrap_or(p)),
                QueuedOp::Move { from, to } => QueuedOp::Move {
                    to: new_name(&to).unwrap_or(to),
                    from,
                },
                trash => trash,
            };
            if !matches!(&op, QueuedOp::Move { from, to } if from == to) {
                self.queue.push(op);
            }
        }
        for p in old {
            if let Some(to) = new_name(&p) {
                self.enqueue(QueuedOp::Move { from: p, to });
            }
        }
    }
}

impl QueuedOp {
    /// The file it acts on.
    pub fn path(&self) -> &str {
        match self {
            QueuedOp::Upload(p) | QueuedOp::Trash(p) | QueuedOp::Move { from: p, .. } => p,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> std::path::PathBuf {
        let n = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let d = std::env::temp_dir().join(format!("strata-state-{tag}-{n}"));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn load_missing_is_default() {
        assert_eq!(
            SyncState::load(&tmp("missing").join("sync-state.json")),
            SyncState::default()
        );
    }

    #[test]
    fn save_load_round_trip() {
        let p = tmp("rt").join("sync-state.json");
        let mut s = SyncState::default();
        s.files.insert(
            "a.strata".into(),
            Base {
                etag: "\"e1\"".into(),
                hash: "ab".into(),
            },
        );
        s.queue.push(QueuedOp::Trash("b.pdf".into()));
        s.folders.insert("".into());
        s.save(&p).unwrap();
        assert_eq!(SyncState::load(&p), s);
        let json = std::fs::read_to_string(&p).unwrap();
        assert!(json.contains(r#"{"op":"trash","path":"b.pdf"}"#), "{json}");
    }

    #[test]
    fn enqueue_dedupes_same_op() {
        let mut s = SyncState::default();
        s.enqueue(QueuedOp::Upload("a".into()));
        s.enqueue(QueuedOp::Upload("a".into()));
        assert_eq!(s.queue, [QueuedOp::Upload("a".into())]);
    }

    #[test]
    fn trash_supersedes_queued_upload_and_upload_supersedes_trash() {
        let mut s = SyncState::default();
        s.enqueue(QueuedOp::Upload("a".into()));
        s.enqueue(QueuedOp::Trash("a".into()));
        assert_eq!(s.queue, [QueuedOp::Trash("a".into())]);
        s.enqueue(QueuedOp::Upload("a".into())); // recreated after the delete
        assert_eq!(s.queue, [QueuedOp::Upload("a".into())]);
    }

    #[test]
    fn is_synced_root_and_subfolder() {
        let mut s = SyncState::default();
        assert!(!s.is_synced("a.strata"));
        s.folders.insert("".into());
        assert!(s.is_synced("a.strata") && !s.is_synced("Work/a.strata"));
        s.folders.insert("Work".into());
        assert!(s.is_synced("Work/a.strata") && !s.is_synced("Work/Old/a.strata"));
    }

    #[test]
    fn corrupt_state_file_loads_default_and_is_kept_as_bak() {
        let d = tmp("corrupt");
        let p = d.join("sync-state.json");
        std::fs::write(&p, b"{not json").unwrap();
        assert_eq!(SyncState::load(&p), SyncState::default());
        assert_eq!(
            std::fs::read(d.join("sync-state.json.bak")).unwrap(),
            b"{not json"
        );
    }
}
