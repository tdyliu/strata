//! Brush packs (`.strata-brushes`): a zip of `pack.json` plus `assets/<sha-256 hex>.png`.
//! The JSON is opaque here; the app validates every brush in it.

use std::io::{Cursor, Read, Write};

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

use crate::{Error, Result};

pub const PACK_EXTENSION: &str = "strata-brushes";
pub const PACK_JSON: &str = "pack.json";
pub const MAX_ENTRIES: usize = 500;
pub const MAX_ENTRY: u64 = 4 * 1024 * 1024;
pub const MAX_TOTAL: u64 = 64 * 1024 * 1024;
/// A pack file's own size limit: the unpacked total plus room for zip headers.
pub const MAX_PACK_FILE: u64 = MAX_TOTAL + 1024 * 1024;

/// Lowercase hex sha-256: how brush images are named everywhere.
pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

pub fn is_sha(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// `assets/<sha>.png` → `<sha>`.
fn asset_sha(name: &str) -> Option<&str> {
    let sha = name.strip_prefix("assets/")?.strip_suffix(".png")?;
    is_sha(sha).then_some(sha)
}

/// Assets are `(sha, png bytes)`.
pub fn write_pack(json: &str, assets: &[(String, Vec<u8>)]) -> Result<Vec<u8>> {
    let mut z = ZipWriter::new(Cursor::new(Vec::new()));
    let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    z.start_file(PACK_JSON, deflate)?;
    z.write_all(json.as_bytes())?;
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    for (sha, bytes) in assets {
        if !is_sha(sha) {
            return Err(Error::BadEntry(sha.clone()));
        }
        z.start_file(format!("assets/{sha}.png"), stored)?; // PNGs are already compressed
        z.write_all(bytes)?;
    }
    Ok(z.finish()?.into_inner())
}

/// Assets as `(sha, bytes)`.
pub type Assets = Vec<(String, Vec<u8>)>;

/// Returns `pack.json` and the assets as `(sha, bytes)`. Refuses packs that would unpack too large,
/// whatever sizes the zip declares.
pub fn read_pack(bytes: &[u8]) -> Result<(String, Assets)> {
    let mut z = ZipArchive::new(Cursor::new(bytes))?;
    if z.len() > MAX_ENTRIES {
        return Err(Error::TooLarge("more than 500 entries"));
    }
    let mut json = None;
    let mut assets = Vec::new();
    let mut total = 0u64;
    for i in 0..z.len() {
        let f = z.by_index(i)?;
        let name = f.name()?.to_string();
        if f.is_dir() {
            continue;
        }
        let sha = asset_sha(&name).map(str::to_owned);
        if name != PACK_JSON && sha.is_none() {
            return Err(Error::BadEntry(name));
        }
        if f.size() > MAX_ENTRY {
            return Err(Error::TooLarge("an entry is over 4 MB"));
        }
        let mut buf = Vec::with_capacity(f.size() as usize);
        f.take(MAX_ENTRY + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > MAX_ENTRY {
            return Err(Error::TooLarge("an entry is over 4 MB"));
        }
        total += buf.len() as u64;
        if total > MAX_TOTAL {
            return Err(Error::TooLarge("over 64 MB in all"));
        }
        match sha {
            Some(sha) if sha256_hex(&buf) != sha => return Err(Error::BadEntry(name)),
            Some(sha) => assets.push((sha, buf)),
            None => {
                json = Some(
                    String::from_utf8(buf)
                        .map_err(|_| Error::NotStrata("pack.json is not text"))?,
                )
            }
        }
    }
    Ok((json.ok_or(Error::NotStrata("no pack.json"))?, assets))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zip_of(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut z = ZipWriter::new(Cursor::new(Vec::new()));
        let o = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        for (n, b) in entries {
            z.start_file(*n, o).unwrap();
            z.write_all(b).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn pack_round_trip() {
        let sha = sha256_hex(&[1, 2, 3]);
        let bytes = write_pack("{\"v\":1}", &[(sha.clone(), vec![1, 2, 3])]).unwrap();
        let (json, assets) = read_pack(&bytes).unwrap();
        assert_eq!(json, "{\"v\":1}");
        assert_eq!(assets, vec![(sha, vec![1, 2, 3])]);
    }

    #[test]
    fn pack_rejects_bad_names() {
        let z = zip_of(&[("pack.json", b"{}"), ("../evil", b"x")]);
        assert!(matches!(read_pack(&z), Err(Error::BadEntry(_))));
        let z = zip_of(&[("pack.json", b"{}"), ("assets/x.png", b"x")]);
        assert!(matches!(read_pack(&z), Err(Error::BadEntry(_))));
        assert!(write_pack("{}", &[("../x".into(), vec![])]).is_err());
    }

    #[test]
    fn pack_rejects_large_entry() {
        let big = vec![0u8; 5 * 1024 * 1024];
        let z = zip_of(&[("pack.json", &big)]);
        assert!(matches!(read_pack(&z), Err(Error::TooLarge(_))));
    }

    #[test]
    fn pack_rejects_too_many_entries() {
        let names: Vec<String> = (0..501).map(|i| format!("assets/{:064x}.png", i)).collect();
        let entries: Vec<(&str, &[u8])> = names.iter().map(|n| (n.as_str(), &b""[..])).collect();
        assert!(matches!(
            read_pack(&zip_of(&entries)),
            Err(Error::TooLarge(_))
        ));
    }

    #[test]
    fn pack_rejects_asset_whose_bytes_do_not_match_its_name() {
        let name = format!("assets/{}.png", sha256_hex(b"a"));
        let z = zip_of(&[("pack.json", b"{}"), (&name, b"b")]);
        assert!(matches!(read_pack(&z), Err(Error::BadEntry(_))));
    }

    #[test]
    fn pack_needs_json() {
        assert!(matches!(read_pack(&zip_of(&[])), Err(Error::NotStrata(_))));
    }
}
