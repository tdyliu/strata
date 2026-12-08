//! The device brush library: `<appConfigDir>/brushes/library.json` plus tip and grain images
//! in `brushes/assets/<sha-256 hex>`. The JSON is opaque here; the app validates it.

use std::path::{Path, PathBuf};

/// Largest image a brush may carry.
pub const MAX_ASSET: usize = 4 * 1024 * 1024;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

pub fn load(dir: &Path) -> Result<Option<String>, String> {
    match std::fs::read_to_string(dir.join("library.json")) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(err(e)),
    }
}

/// Written to a temp file then renamed, so a crash never leaves half a library.
pub fn save(dir: &Path, json: &str) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(err)?;
    let tmp = dir.join("library.json.tmp");
    std::fs::write(&tmp, json).map_err(err)?;
    std::fs::rename(&tmp, dir.join("library.json")).map_err(err)
}

/// Asset names are the content's sha-256 in lowercase hex; anything else could escape the folder.
fn asset_path(dir: &Path, sha: &str) -> Result<PathBuf, String> {
    if !strata_format::is_sha(sha) {
        return Err("bad asset name".into());
    }
    Ok(dir.join("assets").join(sha))
}

pub fn put_asset(dir: &Path, sha: &str, bytes: &[u8]) -> Result<(), String> {
    if bytes.len() > MAX_ASSET {
        return Err("brush image is larger than 4 MB".into());
    }
    let p = asset_path(dir, sha)?;
    if strata_format::sha256_hex(bytes) != sha {
        return Err("brush image does not match its name".into());
    }
    std::fs::create_dir_all(p.parent().unwrap()).map_err(err)?;
    std::fs::write(p, bytes).map_err(err)
}

pub fn get_asset(dir: &Path, sha: &str) -> Result<Vec<u8>, String> {
    std::fs::read(asset_path(dir, sha)?).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("strata-brushlib-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn load_missing_is_none_then_roundtrips() {
        let d = tmp("rt");
        assert_eq!(load(&d).unwrap(), None);
        save(&d, "{\"v\":1}").unwrap();
        assert_eq!(load(&d).unwrap().as_deref(), Some("{\"v\":1}"));
    }

    #[test]
    fn assets_check_name_and_size() {
        let d = tmp("assets");
        let sha = strata_format::sha256_hex(b"png");
        put_asset(&d, &sha, b"png").unwrap();
        assert!(put_asset(&d, &sha, b"other").is_err());
        assert_eq!(get_asset(&d, &sha).unwrap(), b"png");
        assert!(put_asset(&d, "../evil", b"x").is_err());
        assert!(put_asset(&d, &"A".repeat(64), b"x").is_err());
        assert!(put_asset(&d, &sha, &vec![0; MAX_ASSET + 1]).is_err());
    }
}
