//! `.strata` container format. Full spec: `docs/FORMAT.md`.

use std::collections::BTreeMap;
use std::io::{Read, Seek, Write};

use serde::{Deserialize, Serialize};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

mod pack;
pub use pack::{MAX_PACK_FILE, PACK_EXTENSION, is_sha, read_pack, sha256_hex, write_pack};

/// File extension, without the dot.
pub const EXTENSION: &str = "strata";
/// MIME type registered for open-with / share intents. Also the first, stored zip entry.
pub const MIME: &str = "application/vnd.strata.notes+zip";
/// Current on-disk schema version. Bump on breaking changes and add a step to `migrate`.
/// 2 (phase 4): strokes name brushes by snapshot hash in the doc's `brushes` map. The container is unchanged.
pub const FORMAT_VERSION: u32 = 5;

const MIMETYPE: &str = "mimetype";
const MANIFEST: &str = "manifest.json";
const DOC: &str = "doc.yjs";
/// Folders other entries may live in. Anything else is rejected on read and write.
const FOLDERS: [&str; 3] = ["assets/", "thumbs/", "snapshots/"];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format_version: u32,
    pub app_version: String,
    #[serde(default)]
    pub title: String,
    /// Page ids, in order.
    pub pages: Vec<String>,
    /// Page id -> entry path under `thumbs/`.
    #[serde(default)]
    pub thumbnails: BTreeMap<String, String>,
    /// Unix ms of the last save.
    #[serde(default)]
    pub modified: u64,
    /// Identity across copies of the same note on different devices: sync merges only equal ids.
    /// Empty in files written before v0.7.
    #[serde(default)]
    pub doc_id: String,
    /// Who made each revision marker in `snapshots/` (keyed by its unix ms).
    #[serde(default)]
    pub revisions: Vec<Revision>,
    /// Collaboration share keys (phase 9); more than one after two members shared at once.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub share_keys: Vec<ShareKey>,
}

/// A note's collaboration key: base64url SPKI public and PKCS#8 private ECDSA P-256 keys.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShareKey {
    #[serde(rename = "pub")]
    pub pub_key: String,
    #[serde(rename = "priv")]
    pub priv_key: String,
}

/// A revision marker's origin: `snapshots/<ms>.ysnap` was written on `device`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    pub ms: u64,
    pub device: String,
}

impl Manifest {
    pub fn new(app_version: impl Into<String>) -> Self {
        Self {
            format_version: FORMAT_VERSION,
            app_version: app_version.into(),
            title: String::new(),
            pages: Vec::new(),
            thumbnails: BTreeMap::new(),
            modified: 0,
            doc_id: String::new(),
            revisions: Vec::new(),
            share_keys: Vec::new(),
        }
    }
}

/// A whole `.strata` file in memory.
#[derive(Debug, Clone, PartialEq)]
pub struct Document {
    pub manifest: Manifest,
    /// Yjs state (`Y.encodeStateAsUpdate`), the document and its full history.
    pub doc: Vec<u8>,
    /// Entries under `assets/`, `thumbs/` and `snapshots/`, keyed by path.
    pub files: BTreeMap<String, Vec<u8>>,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("not a Strata file: {0}")]
    NotStrata(&'static str),
    #[error(
        "made by a newer Strata (format {0}, this app reads up to {FORMAT_VERSION}); update Strata to open it"
    )]
    TooNew(u32),
    #[error("too large: {0}")]
    TooLarge(&'static str),
    #[error("entry name not allowed: {0}")]
    BadEntry(String),
    #[error("damaged file: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("damaged manifest: {0}")]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

pub type Result<T> = std::result::Result<T, Error>;

fn allowed(name: &str) -> bool {
    FOLDERS
        .iter()
        .any(|f| name.len() > f.len() && name.starts_with(f))
        && !name
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == "..")
        && !name.contains('\\')
}

/// Brings an older manifest up to `FORMAT_VERSION`, one version at a time.
fn migrate(mut m: serde_json::Value) -> Result<Manifest> {
    let v = m
        .get("formatVersion")
        .and_then(|v| v.as_u64())
        .ok_or(Error::NotStrata("manifest has no formatVersion"))? as u32;
    if v > FORMAT_VERSION {
        return Err(Error::TooNew(v));
    }
    // 1 -> 2: nothing to do here. v1 strokes keep brush ids "pen" / "pencil" / "marker", which the app reads as its legacy brushes.
    // 2 -> 3: nothing to do here. Layers, stroke opacity and shapes are optional keys in doc.yjs; v2 strokes read as the bottom layer.
    // 3 -> 4: nothing to do here. Page backgrounds, sizes, rotation, form values and highlights are optional keys.
    // 4 -> 5: nothing to do here. Page objects (`items`) are an optional key.
    m["formatVersion"] = FORMAT_VERSION.into();
    Ok(serde_json::from_value(m)?)
}

pub fn write<W: Write + Seek>(w: W, d: &Document) -> Result<W> {
    let mut z = ZipWriter::new(w);
    // Stored and first, like ODF and EPUB, so `file` and sniffers can identify it from the header.
    z.start_file(
        MIMETYPE,
        SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
    )?;
    z.write_all(MIME.as_bytes())?;
    let deflate = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    z.start_file(MANIFEST, deflate)?;
    serde_json::to_writer_pretty(&mut z, &d.manifest)?;
    z.start_file(DOC, deflate)?;
    z.write_all(&d.doc)?;
    for (name, data) in &d.files {
        if !allowed(name) {
            return Err(Error::BadEntry(name.clone()));
        }
        // Images and PDFs are already compressed.
        let opts = if name.starts_with("snapshots/") {
            deflate
        } else {
            deflate.compression_method(CompressionMethod::Stored)
        };
        z.start_file(name.as_str(), opts)?;
        z.write_all(data)?;
    }
    Ok(z.finish()?)
}

/// A title made safe for a file name ("Untitled" when nothing is left).
pub fn file_stem(title: &str) -> String {
    let clean: String = title
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    match clean.trim().trim_end_matches('.') {
        "" => "Untitled".into(),
        b => b.into(),
    }
}

/// The title to show for a note stored as `stem`. Notes in one folder may share a title, so their
/// files get a number ("Trip 2"), which isn't shown. A file renamed outside Strata shows that name.
pub fn shown_title<'a>(stem: &'a str, title: &'a str) -> &'a str {
    if title.trim().is_empty() {
        return stem;
    }
    let number = |n: &str| (1..=3).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit());
    match stem.strip_prefix(file_stem(title).as_str()) {
        Some("") => title,
        Some(rest) if rest.strip_prefix(' ').is_some_and(number) => title,
        _ => stem,
    }
}

/// Just the manifest, for listing notes without loading their documents.
pub fn read_manifest<R: Read + Seek>(r: R) -> Result<Manifest> {
    let mut z = ZipArchive::new(r)?;
    let mut buf = Vec::new();
    z.by_name(MIMETYPE)
        .map_err(|_| Error::NotStrata("missing entry"))?
        .read_to_end(&mut buf)?;
    if buf != MIME.as_bytes() {
        return Err(Error::NotStrata("wrong mimetype"));
    }
    let f = z
        .by_name(MANIFEST)
        .map_err(|_| Error::NotStrata("missing entry"))?;
    migrate(serde_json::from_reader(f)?)
}

/// One entry under `assets/`, `thumbs/` or `snapshots/` (a thumbnail, say), or None if absent.
pub fn read_entry<R: Read + Seek>(r: R, name: &str) -> Result<Option<Vec<u8>>> {
    if !allowed(name) {
        return Err(Error::BadEntry(name.into()));
    }
    let mut z = ZipArchive::new(r)?;
    let Ok(mut f) = z.by_name(name) else {
        return Ok(None);
    };
    let mut buf = Vec::with_capacity(f.size() as usize);
    f.read_to_end(&mut buf)?;
    Ok(Some(buf))
}

pub fn read<R: Read + Seek>(r: R) -> Result<Document> {
    read_with(r, false).map(|(d, _)| d)
}

/// Like [`read`], but returns the doc entry still deflate-compressed (raw deflate, no zlib
/// header) when the file stores it that way, so a reader at the far end of a slow channel can
/// inflate it there. The flag says whether `doc` is compressed. Its CRC is not checked here.
pub fn read_packed<R: Read + Seek>(r: R) -> Result<(Document, bool)> {
    read_with(r, true)
}

fn read_with<R: Read + Seek>(r: R, packed: bool) -> Result<(Document, bool)> {
    let mut z = ZipArchive::new(r)?;
    let entry = |z: &mut ZipArchive<R>, name: &str| -> Result<Vec<u8>> {
        let mut f = z
            .by_name(name)
            .map_err(|_| Error::NotStrata("missing entry"))?;
        let mut buf = Vec::with_capacity(f.size() as usize);
        f.read_to_end(&mut buf)?;
        Ok(buf)
    };
    if entry(&mut z, MIMETYPE)? != MIME.as_bytes() {
        return Err(Error::NotStrata("wrong mimetype"));
    }
    let manifest = migrate(serde_json::from_slice(&entry(&mut z, MANIFEST)?)?)?;
    let deflated = packed
        && z.by_name(DOC).map(|f| f.compression()).ok() == Some(zip::CompressionMethod::Deflated);
    let doc = if deflated {
        let mut f = z.by_name_raw(DOC.as_bytes())?;
        let mut buf = Vec::with_capacity(f.compressed_size() as usize);
        f.read_to_end(&mut buf)?;
        buf
    } else {
        entry(&mut z, DOC)?
    };
    let mut files = BTreeMap::new();
    for i in 0..z.len() {
        let mut f = z.by_index(i)?;
        let name: String = f.name()?.to_string();
        if f.is_dir() || [MIMETYPE, MANIFEST, DOC].contains(&name.as_str()) {
            continue;
        }
        if !allowed(&name) {
            return Err(Error::BadEntry(name));
        }
        let mut buf = Vec::with_capacity(f.size() as usize);
        f.read_to_end(&mut buf)?;
        files.insert(name, buf);
    }
    Ok((
        Document {
            manifest,
            doc,
            files,
        },
        deflated,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn read_packed_leaves_the_doc_deflated() {
        let mut d = sample();
        d.doc = b"stroke ".repeat(500);
        let mut buf = Cursor::new(Vec::new());
        write(&mut buf, &d).unwrap();
        let (got, deflated) = read_packed(Cursor::new(buf.into_inner())).unwrap();
        assert!(deflated);
        assert!(got.doc.len() < d.doc.len());
        let mut out = Vec::new();
        std::io::Read::read_to_end(
            &mut flate2::read::DeflateDecoder::new(&got.doc[..]),
            &mut out,
        )
        .unwrap();
        assert_eq!(out, d.doc);
        assert_eq!(got.files, d.files);
        assert_eq!(got.manifest.title, d.manifest.title);
    }

    fn sample() -> Document {
        let mut manifest = Manifest::new("0.2.0");
        manifest.title = "Ünïcode notes".into();
        manifest.pages = vec!["p1".into(), "p2".into()];
        manifest
            .thumbnails
            .insert("p1".into(), "thumbs/p1.png".into());
        Document {
            manifest,
            doc: (0..=255u8).cycle().take(10_000).collect(),
            files: BTreeMap::from([
                ("thumbs/p1.png".into(), vec![0x89, b'P', b'N', b'G']),
                ("snapshots/1700000000000.ysnap".into(), vec![1, 2, 3]),
            ]),
        }
    }

    fn bytes(d: &Document) -> Vec<u8> {
        write(Cursor::new(Vec::new()), d).unwrap().into_inner()
    }

    fn rezip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut z = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, data) in entries {
            z.start_file(*name, SimpleFileOptions::default()).unwrap();
            z.write_all(data).unwrap();
        }
        z.finish().unwrap().into_inner()
    }

    #[test]
    fn manifest_roundtrips_as_camel_case_json() {
        let m = Manifest {
            pages: vec!["p1".into()],
            ..Manifest::new("0.1.0")
        };
        let json = serde_json::to_string(&m).unwrap();
        assert!(json.contains(&format!("\"formatVersion\":{FORMAT_VERSION}")));
        assert_eq!(serde_json::from_str::<Manifest>(&json).unwrap(), m);
    }

    #[test]
    fn roundtrips_whole_document() {
        let d = sample();
        assert_eq!(read(Cursor::new(bytes(&d))).unwrap(), d);
    }

    #[test]
    fn mimetype_is_first_and_stored() {
        let b = bytes(&sample());
        // Local file header: name at offset 30, data right after (no extra field).
        assert_eq!(&b[0..4], b"PK\x03\x04");
        assert_eq!(u16::from_le_bytes([b[8], b[9]]), 0, "stored");
        assert_eq!(&b[30..38], b"mimetype");
        assert_eq!(&b[38..38 + MIME.len()], MIME.as_bytes());
    }

    #[test]
    fn refuses_newer_format() {
        let m = br#"{"formatVersion":99,"appVersion":"9.0.0","pages":[]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"")]);
        assert!(matches!(read(Cursor::new(b)), Err(Error::TooNew(99))));
    }

    #[test]
    fn reads_older_versions_as_current() {
        for (v, ok) in [(2, true), (3, true), (4, true), (5, true), (6, false)] {
            let m = format!(r#"{{"formatVersion":{v},"appVersion":"0.4.0","pages":["a"]}}"#);
            let b = rezip(&[
                (MIMETYPE, MIME.as_bytes()),
                (MANIFEST, m.as_bytes()),
                (DOC, b"x"),
            ]);
            let r = read(Cursor::new(b));
            assert_eq!(r.is_ok(), ok, "version {v}");
            if ok {
                assert_eq!(r.unwrap().manifest.format_version, FORMAT_VERSION);
            }
        }
    }

    #[test]
    fn older_manifest_fills_defaults() {
        let m = br#"{"formatVersion":1,"appVersion":"0.0.1","pages":["a"]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"x")]);
        let d = read(Cursor::new(b)).unwrap();
        assert_eq!(d.manifest.pages, ["a"]);
        assert!(d.manifest.title.is_empty() && d.manifest.thumbnails.is_empty());
    }

    #[test]
    fn manifest_without_doc_id_reads_empty() {
        let m = br#"{"formatVersion":5,"appVersion":"0.6.1","pages":["a"]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"x")]);
        let d = read(Cursor::new(b)).unwrap();
        assert!(d.manifest.doc_id.is_empty() && d.manifest.revisions.is_empty());
    }

    #[test]
    fn manifest_without_share_keys_reads_empty() {
        let m = br#"{"formatVersion":5,"appVersion":"0.8.0","pages":["a"]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"x")]);
        assert!(read(Cursor::new(b)).unwrap().manifest.share_keys.is_empty());
    }

    #[test]
    fn share_keys_serialize_as_pub_and_priv() {
        let mut m = Manifest::new("t");
        m.share_keys = vec![ShareKey {
            pub_key: "P".into(),
            priv_key: "S".into(),
        }];
        let j = serde_json::to_value(&m).unwrap();
        assert_eq!(
            j["shareKeys"],
            serde_json::json!([{"pub": "P", "priv": "S"}])
        );
    }

    #[test]
    fn doc_id_and_revisions_round_trip() {
        let m = Manifest {
            doc_id: "abc".into(),
            revisions: vec![Revision {
                ms: 7,
                device: "pc".into(),
            }],
            ..Manifest::new("0.7.0")
        };
        let json = serde_json::to_string(&m).unwrap();
        assert!(
            json.contains(r#""docId":"abc""#)
                && json.contains(r#""revisions":[{"ms":7,"device":"pc"}]"#)
        );
        assert_eq!(serde_json::from_str::<Manifest>(&json).unwrap(), m);
    }

    #[test]
    fn v1_files_open_as_current() {
        let m = br#"{"formatVersion":1,"appVersion":"0.3.0","pages":["a"]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"x")]);
        assert_eq!(
            read(Cursor::new(b)).unwrap().manifest.format_version,
            FORMAT_VERSION
        );
    }

    #[test]
    fn reads_format_4_as_5() {
        let m = br#"{"formatVersion":4,"appVersion":"0.6.0","pages":["a"]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"x")]);
        assert_eq!(read(Cursor::new(b)).unwrap().manifest.format_version, 5);
    }

    #[test]
    fn refuses_format_6() {
        let m = br#"{"formatVersion":6,"appVersion":"9.0.0","pages":["a"]}"#;
        let b = rezip(&[(MIMETYPE, MIME.as_bytes()), (MANIFEST, m), (DOC, b"x")]);
        assert!(matches!(read(Cursor::new(b)), Err(Error::TooNew(6))));
    }

    #[test]
    fn rejects_other_zips() {
        let b = rezip(&[("hello.txt", b"hi")]);
        assert!(matches!(read(Cursor::new(b)), Err(Error::NotStrata(_))));
        let b = rezip(&[
            (MIMETYPE, b"application/zip"),
            (MANIFEST, b"{}"),
            (DOC, b""),
        ]);
        assert!(matches!(read(Cursor::new(b)), Err(Error::NotStrata(_))));
        assert!(read(Cursor::new(b"not a zip".to_vec())).is_err());
    }

    #[test]
    fn rejects_unsafe_entry_names() {
        for bad in [
            "../evil",
            "assets/../../evil",
            "thumbs/",
            "other/x",
            "assets\\x",
            "/abs",
        ] {
            let mut d = sample();
            d.files.insert(bad.into(), vec![]);
            assert!(
                matches!(write(Cursor::new(Vec::new()), &d), Err(Error::BadEntry(_))),
                "{bad}"
            );
            let m = serde_json::to_vec(&d.manifest).unwrap();
            let b = rezip(&[
                (MIMETYPE, MIME.as_bytes()),
                (MANIFEST, &m),
                (DOC, b""),
                (bad, b""),
            ]);
            // A trailing slash is a directory entry: harmless, skipped on read.
            assert!(bad.ends_with('/') || read(Cursor::new(b)).is_err(), "{bad}");
        }
    }

    #[test]
    fn reads_manifest_and_one_entry_alone() {
        let d = sample();
        let b = bytes(&d);
        assert_eq!(read_manifest(Cursor::new(&b)).unwrap(), d.manifest);
        assert_eq!(
            read_entry(Cursor::new(&b), "thumbs/p1.png").unwrap(),
            Some(vec![0x89, b'P', b'N', b'G'])
        );
        assert_eq!(
            read_entry(Cursor::new(&b), "thumbs/none.png").unwrap(),
            None
        );
        assert!(
            read_entry(Cursor::new(&b), "doc.yjs").is_err(),
            "only allowed entries"
        );
    }

    #[test]
    fn titles_hide_the_number_that_keeps_files_apart() {
        for (stem, title, shown) in [
            ("Untitled", "Untitled", "Untitled"),
            ("Untitled 12", "Untitled", "Untitled"),
            ("a-b 2", "a/b", "a/b"),
            ("Physics", "Untitled", "Physics"),
            ("Trip 2019", "Trip", "Trip 2019"),
            ("Trip (conflict pc)", "Trip", "Trip (conflict pc)"),
            ("Untitled 4", "Untitled 4", "Untitled 4"),
            ("Old", "", "Old"),
        ] {
            assert_eq!(shown_title(stem, title), shown, "{stem} / {title}");
        }
    }
}
