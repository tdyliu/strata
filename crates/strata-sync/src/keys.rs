//! Collaboration share keys, by note id. They never go in a note's file: anyone handed the file
//! could then join its live session. This device keeps them in the app's data folder, and sync
//! keeps one copy for the same person's other devices beside the notes on the server.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;
use std::sync::Mutex;

pub use strata_format::ShareKey;

/// The server's copy, in the library's top folder.
pub const KEYS_FILE: &str = ".strata-keys.json";

pub type ShareKeys = BTreeMap<String, Vec<ShareKey>>;

/// The app and the sync thread both change the file: one at a time.
static LOCK: Mutex<()> = Mutex::new(());

/// The keys kept here. Missing means none; an unreadable file is set aside as `.bak`.
pub fn load_keys(path: &Path) -> ShareKeys {
    let Ok(bytes) = std::fs::read(path) else {
        return ShareKeys::new();
    };
    serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        let _ = std::fs::rename(path, path.with_extension("json.bak"));
        ShareKeys::new()
    })
}

/// Adds `more` to the keys kept here, and returns them all. Keys are only ever added: a reset is a
/// signed entry in the note, which says which key counts from then on.
pub fn add_keys(path: &Path, more: &ShareKeys) -> io::Result<ShareKeys> {
    let _one = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mine = load_keys(path);
    let all = union(mine.clone(), more);
    if all != mine {
        if let Some(d) = path.parent() {
            std::fs::create_dir_all(d)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec(&all).map_err(io::Error::other)?)?;
        std::fs::rename(tmp, path)?;
    }
    Ok(all)
}

/// Every key on either side; `a`'s come first.
pub(crate) fn union(mut a: ShareKeys, b: &ShareKeys) -> ShareKeys {
    for (id, keys) in b {
        let have = a.entry(id.clone()).or_default();
        for k in keys {
            if !have.iter().any(|x| x.pub_key == k.pub_key) {
                have.push(k.clone());
            }
        }
    }
    a
}
