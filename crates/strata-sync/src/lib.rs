//! Sync providers (WebDAV first, then OneDrive and Google Drive). Built in phase 7.
//! Samsung Cloud has no public third-party API, so there is no provider for it: see `docs/DECISIONS.md`.

/// The providers Strata plans to ship.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProviderKind {
    WebDav,
    OneDrive,
    GoogleDrive,
}
