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
    // Temp file then rename, so a crash never leaves a truncated image under its name.
    let tmp = p.with_extension("tmp");
    std::fs::write(&tmp, bytes).map_err(err)?;
    std::fs::rename(&tmp, p).map_err(err)
}

/// The image, only if its bytes still match its name.
pub fn get_asset(dir: &Path, sha: &str) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(asset_path(dir, sha)?).map_err(err)?;
    if strata_format::sha256_hex(&bytes) != sha {
        return Err("brush image is damaged".into());
    }
    Ok(bytes)
}

/// Moves an unreadable `library.json` aside (`library.json.bad-<unix seconds>`) so a fresh one can be saved.
pub fn backup(dir: &Path) -> Result<PathBuf, String> {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let to = dir.join(format!("library.json.bad-{secs}"));
    std::fs::rename(dir.join("library.json"), &to).map_err(err)?;
    Ok(to)
}

/// `brushlib_put_asset`'s body: the 64-char sha-256 name, then the PNG bytes. In the body rather
/// than a header, because Android's IPC path doesn't carry headers reliably.
pub fn split_asset(body: &[u8]) -> Result<(&str, &[u8]), String> {
    if body.len() < 64 {
        return Err("no asset name".into());
    }
    let (name, png) = body.split_at(64);
    Ok((std::str::from_utf8(name).map_err(err)?, png))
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

    #[test]
    fn a_damaged_asset_is_never_served() {
        let d = tmp("damaged");
        let sha = strata_format::sha256_hex(b"png");
        put_asset(&d, &sha, b"png").unwrap();
        std::fs::write(d.join("assets").join(&sha), b"pn").unwrap(); // truncated by a crash
        assert!(get_asset(&d, &sha).is_err());
        assert!(
            !d.join("assets").read_dir().unwrap().any(|e| e
                .unwrap()
                .file_name()
                .to_string_lossy()
                .ends_with(".tmp"))
        );
    }

    #[test]
    fn backup_moves_the_library_aside() {
        let d = tmp("backup");
        save(&d, "{bad").unwrap();
        let to = backup(&d).unwrap();
        assert_eq!(load(&d).unwrap(), None);
        assert_eq!(std::fs::read_to_string(to).unwrap(), "{bad");
    }

    #[test]
    fn asset_body_is_name_then_bytes() {
        let sha = strata_format::sha256_hex(b"png");
        let body = [sha.as_bytes(), b"png"].concat();
        assert_eq!(split_asset(&body).unwrap(), (sha.as_str(), &b"png"[..]));
        assert!(split_asset(b"short").is_err());
    }
}
