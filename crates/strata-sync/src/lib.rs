//! Sync providers (WebDAV now; OneDrive and Google Drive after phase 10) and the sync engine.
//! Samsung Cloud has no public third-party API, so there is no provider for it: see `docs/DECISIONS.md`.

mod provider;
mod webdav;

pub use provider::{Cond, MakeProvider, ProviderError, RemoteEntry, SyncProvider, registry};
pub use webdav::{WebDav, WebDavConfig};

/// The providers Strata plans to ship.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    WebDav,
    OneDrive,
    GoogleDrive,
}
