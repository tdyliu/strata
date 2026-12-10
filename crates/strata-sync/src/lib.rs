//! Sync providers (WebDAV now; OneDrive and Google Drive after phase 10) and the sync engine.
//! Samsung Cloud has no public third-party API, so there is no provider for it: see `docs/DECISIONS.md`.

mod engine;
mod merge;
pub mod plan;
mod provider;
mod state;
mod webdav;

pub use engine::{Engine, Event, FileStatus, OpenNotes, SERVER_TRASH, conflict_name};
pub use merge::{MergeError, Merged, merge_notes, missing_update, state_vector};
pub use provider::{Cond, MakeProvider, ProviderError, RemoteEntry, SyncProvider, registry};
pub use state::{QueuedOp, SyncState};
pub use webdav::{WebDav, WebDavConfig};

/// The providers Strata plans to ship.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    WebDav,
    OneDrive,
    GoogleDrive,
}
