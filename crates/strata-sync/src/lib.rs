//! Sync providers (WebDAV, OneDrive, Google Drive) and the sync engine.
//! Samsung Cloud has no public third-party API, so there is no provider for it: see `docs/DECISIONS.md`.

mod engine;
mod gdrive;
mod merge;
mod oauth;
mod onedrive;
pub mod plan;
mod provider;
mod state;
mod webdav;

pub use engine::{Engine, Event, FileStatus, OpenNotes, SERVER_TRASH, conflict_name};
pub use merge::{MergeError, Merged, merge_notes, missing_update, state_vector};
pub use oauth::{OAuthApp, SignIn};
pub use provider::{
    Cond, MakeProvider, ProviderError, RemoteEntry, SaveSecret, SyncProvider, connect, registry,
};
pub use state::{QueuedOp, SyncState};
pub use webdav::{WebDav, WebDavConfig};
