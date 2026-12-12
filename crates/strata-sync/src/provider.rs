//! What a sync backend must do. Paths are `/`-separated and relative to the provider's base folder;
//! `""` is the base folder itself.

/// A file or folder on the server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteEntry {
    pub path: String,
    /// Opaque version tag, passed back verbatim in `Cond::IfMatch`.
    pub etag: String,
    pub is_dir: bool,
    pub size: u64,
    /// 0 when the service isn't asked for it (the cloud providers).
    pub modified_ms: u64,
}

/// A write precondition: every upload is conditional so two devices never overwrite each other.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Cond {
    /// Only if the server still holds this version.
    IfMatch(String),
    /// Only if nothing is there yet.
    IfNoneMatch,
}

#[derive(Debug, thiserror::Error)]
pub enum ProviderError {
    #[error("server unreachable: {0}")]
    Offline(String),
    #[error("the server refused the sign-in")]
    Auth,
    #[error("the file changed on the server")]
    Precondition,
    #[error("not found on the server")]
    NotFound,
    #[error("server error {0}: {1}")]
    Server(u16, String),
    #[error("unreadable server reply: {0}")]
    Parse(String),
}

pub trait SyncProvider: Send + Sync {
    /// Children of `dir` (depth 1), not `dir` itself.
    fn list(&self, dir: &str) -> Result<Vec<RemoteEntry>, ProviderError>;
    /// One entry, or None when it doesn't exist.
    fn stat(&self, path: &str) -> Result<Option<RemoteEntry>, ProviderError>;
    /// Bytes and etag.
    fn get(&self, path: &str) -> Result<(Vec<u8>, String), ProviderError>;
    /// Writes `body` if `cond` holds, creating missing parent folders; returns the new etag.
    fn put(&self, path: &str, body: &[u8], cond: Cond) -> Result<String, ProviderError>;
    /// Creates `dir` and its missing ancestors (the base folder included).
    fn mkdir_all(&self, dir: &str) -> Result<(), ProviderError>;
    /// Moves without overwriting, creating the destination's parent folders.
    fn rename(&self, from: &str, to: &str) -> Result<(), ProviderError>;
    /// Deletes a file or a whole folder.
    fn delete(&self, path: &str) -> Result<(), ProviderError>;
    /// Whose storage this is, to show in settings; empty when the service doesn't say.
    fn account(&self) -> Result<String, ProviderError> {
        Ok(String::new())
    }
}

/// Stores a secret the service replaced (cloud sign-ins renew theirs).
pub type SaveSecret = Box<dyn Fn(&str) + Send + Sync>;

/// Builds a provider from its saved settings and its secret.
pub type MakeProvider =
    fn(&serde_json::Value, String, SaveSecret) -> Result<Box<dyn SyncProvider>, ProviderError>;

/// Built-in providers by kind; a plugin would add its own entry the same way.
pub fn registry() -> &'static [(&'static str, MakeProvider)] {
    &[
        ("webdav", crate::webdav::make),
        ("onedrive", crate::onedrive::make),
        ("gdrive", crate::gdrive::make),
    ]
}

/// Builds the provider registered as `kind`.
pub fn connect(
    kind: &str,
    cfg: &serde_json::Value,
    secret: String,
    save: SaveSecret,
) -> Result<Box<dyn SyncProvider>, ProviderError> {
    let (_, make) = registry()
        .iter()
        .find(|(k, _)| *k == kind)
        .ok_or_else(|| ProviderError::Parse(format!("unknown sync service {kind}")))?;
    make(cfg, secret, save)
}

/// `a/b/c` -> `a/b`; empty at the top.
pub(crate) fn parent(path: &str) -> &str {
    path.rfind('/').map(|i| &path[..i]).unwrap_or("")
}

/// `a/b/c` -> `c`.
pub(crate) fn name_of(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

/// A string field of a JSON object, or empty.
pub(crate) fn text(v: &serde_json::Value, key: &str) -> String {
    v[key].as_str().unwrap_or("").into()
}
