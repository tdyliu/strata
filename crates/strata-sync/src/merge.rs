//! Merging two copies of one note with yrs, the Rust port of Yjs (same v1 update format).

use std::collections::BTreeMap;

use strata_format::{Document, Revision};
use yrs::updates::decoder::Decode;
use yrs::updates::encoder::Encode;
use yrs::{Array, Doc, Map, Options, Out, ReadTxn, StateVector, Transact, Update};

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum MergeError {
    #[error("the two files are different notes")]
    DifferentDoc,
    #[error("unreadable note: {0}")]
    Corrupt(String),
}

/// The merge result: `*_changed` says whether that side lacked anything (so needs the merged file).
#[derive(Debug, Clone, PartialEq)]
pub struct Merged {
    pub doc: Document,
    pub local_changed: bool,
    pub remote_changed: bool,
}

/// A gc-off yrs doc holding `update` (gc stays off so every revision remains rebuildable).
pub(crate) fn load(update: &[u8]) -> Result<Doc, MergeError> {
    let doc = Doc::with_options(Options {
        skip_gc: true,
        ..Options::default()
    });
    let u = Update::decode_v1(update).map_err(|e| MergeError::Corrupt(e.to_string()))?;
    doc.transact_mut()
        .apply_update(u)
        .map_err(|e| MergeError::Corrupt(e.to_string()))?;
    Ok(doc)
}

fn full_state(doc: &Doc) -> Vec<u8> {
    doc.transact()
        .encode_state_as_update_v1(&StateVector::default())
}

/// Page ids in the order `doc.yjs` keeps them.
fn page_ids(doc: &Doc) -> Vec<String> {
    let pages = doc.get_or_insert_array("pages");
    let t = doc.transact();
    pages
        .iter(&t)
        .filter_map(|p| match p {
            Out::YMap(m) => m.get(&t, "id").map(|v| v.to_string(&t)),
            _ => None,
        })
        .collect()
}

/// Merges two copies of one note. Refuses copies of different notes: same `docId`, or (for files
/// from before docIds) byte-identical contents. When `local` gains anything, the result carries a
/// revision marker at `now_ms` attributed to the remote's latest device.
pub fn merge_notes(local: &Document, remote: &Document, now_ms: u64) -> Result<Merged, MergeError> {
    let (lm, rm) = (&local.manifest, &remote.manifest);
    let same = if lm.doc_id.is_empty() || rm.doc_id.is_empty() {
        local.doc == remote.doc
    } else {
        lm.doc_id == rm.doc_id
    };
    if !same {
        return Err(MergeError::DifferentDoc);
    }
    let (l, r) = (load(&local.doc)?, load(&remote.doc)?);
    let merged = load(&local.doc)?;
    let u = Update::decode_v1(&remote.doc).map_err(|e| MergeError::Corrupt(e.to_string()))?;
    merged
        .transact_mut()
        .apply_update(u)
        .map_err(|e| MergeError::Corrupt(e.to_string()))?;
    let snap = merged.transact().snapshot();
    let mut local_changed = l.transact().snapshot() != snap;
    let mut remote_changed = r.transact().snapshot() != snap;

    let newer = if rm.modified > lm.modified {
        remote
    } else {
        local
    };
    let pages = page_ids(&merged);
    let mut m = newer.manifest.clone();
    m.doc_id = if lm.doc_id.is_empty() {
        rm.doc_id.clone()
    } else {
        lm.doc_id.clone()
    };
    m.modified = lm.modified.max(rm.modified);
    local_changed |= m.title != lm.title;
    remote_changed |= m.title != rm.title;
    // Keys sit in files from before v0.11 only (see `keys.rs`): once either copy has shed them, both do.
    m.share_keys = lm.share_keys.clone();
    m.share_keys.retain(|k| rm.share_keys.contains(k));
    m.thumbnails.retain(|p, _| pages.contains(p));
    m.pages = pages;
    let mut revs: BTreeMap<u64, Revision> = BTreeMap::new();
    for rev in lm.revisions.iter().chain(&rm.revisions) {
        revs.entry(rev.ms).or_insert_with(|| rev.clone());
    }

    let mut files = BTreeMap::new();
    for d in [remote, local] {
        // Content-addressed or timestamped names: the same name holds the same bytes on both sides.
        files.extend(
            d.files
                .iter()
                .filter(|(k, _)| !k.starts_with("thumbs/"))
                .map(|(k, v)| (k.clone(), v.clone())),
        );
    }
    for name in m.thumbnails.values() {
        if let Some(b) = newer.files.get(name) {
            files.insert(name.clone(), b.clone());
        }
    }
    if local_changed {
        let device = rm
            .revisions
            .iter()
            .max_by_key(|r| r.ms)
            .map(|r| r.device.clone())
            .unwrap_or_else(|| "unknown".into());
        files.insert(format!("snapshots/{now_ms}.ysnap"), snap.encode_v1());
        revs.insert(now_ms, Revision { ms: now_ms, device });
    }
    m.revisions = revs.into_values().collect();
    Ok(Merged {
        doc: Document {
            manifest: m,
            doc: full_state(&merged),
            files,
        },
        local_changed,
        remote_changed,
    })
}

/// The update that brings a copy holding state vector `have_state` up to `merged`.
pub fn missing_update(have_state: &[u8], merged: &Document) -> Result<Vec<u8>, MergeError> {
    let sv = StateVector::decode_v1(have_state).map_err(|e| MergeError::Corrupt(e.to_string()))?;
    Ok(load(&merged.doc)?.transact().encode_state_as_update_v1(&sv))
}

/// The state vector (`Y.encodeStateVector`) of a `doc.yjs`.
pub fn state_vector(doc_yjs: &[u8]) -> Result<Vec<u8>, MergeError> {
    Ok(load(doc_yjs)?.transact().state_vector().encode_v1())
}

#[cfg(test)]
mod tests {
    use super::*;
    use strata_format::{Manifest, ShareKey};

    fn fixture(name: &str) -> Vec<u8> {
        std::fs::read(format!(
            "{}/tests/fixtures/{name}",
            env!("CARGO_MANIFEST_DIR")
        ))
        .unwrap()
    }

    fn note(yjs: &[u8], id: &str, modified: u64, device: &str) -> Document {
        let mut m = Manifest::new("test");
        m.doc_id = id.into();
        m.modified = modified;
        m.title = format!("by {device}");
        m.revisions = vec![Revision {
            ms: modified,
            device: device.into(),
        }];
        let mut files = BTreeMap::new();
        files.insert(format!("snapshots/{modified}.ysnap"), vec![modified as u8]);
        files.insert(format!("assets/{device}.png"), vec![1]);
        Document {
            manifest: m,
            doc: yjs.to_vec(),
            files,
        }
    }

    /// Page ids in order, stroke count per page, and the paper template, read with yrs.
    fn shape(d: &Document) -> serde_json::Value {
        use yrs::{Array, Map, Out, ReadTxn, Transact};
        let doc = load(&d.doc).unwrap();
        let pages = doc.get_or_insert_array("pages");
        let setup = doc.get_or_insert_map("setup");
        let t = doc.transact();
        let mut ids = vec![];
        let mut counts = vec![];
        for p in pages.iter(&t) {
            let Out::YMap(m) = p else {
                panic!("page is not a map")
            };
            ids.push(m.get(&t, "id").unwrap().to_string(&t));
            let Some(Out::YArray(s)) = m.get(&t, "strokes") else {
                panic!("no strokes")
            };
            counts.push(s.len(&t));
        }
        let template = setup
            .get(&t, "template")
            .map(|v| v.to_string(&t))
            .unwrap_or_default();
        let _ = t.state_vector();
        serde_json::json!({ "pages": ids, "strokes": counts, "template": template })
    }

    fn expected() -> serde_json::Value {
        serde_json::from_slice(&fixture("expected.json")).unwrap()
    }

    #[test]
    fn merge_drops_share_keys_one_side_shed() {
        let key = |k: &str| ShareKey {
            pub_key: k.into(),
            priv_key: format!("{k}-priv"),
        };
        let mut a = note(&fixture("a.yjs"), "id1", 10, "pc");
        let mut b = note(&fixture("b.yjs"), "id1", 20, "tablet");
        a.manifest.share_keys = vec![key("a")];
        b.manifest.share_keys = vec![key("b"), key("a")];
        let m = merge_notes(&b, &a, 99).unwrap();
        assert_eq!(m.doc.manifest.share_keys, vec![key("a")]);
        a.manifest.share_keys.clear();
        let m = merge_notes(&b, &a, 99).unwrap();
        assert!(m.doc.manifest.share_keys.is_empty());
    }

    #[test]
    fn merges_divergent_fixture_like_js() {
        let (a, b) = (
            note(&fixture("a.yjs"), "id1", 10, "pc"),
            note(&fixture("b.yjs"), "id1", 20, "tablet"),
        );
        let m = merge_notes(&a, &b, 99).unwrap();
        assert_eq!(shape(&m.doc), expected());
        assert!(m.local_changed && m.remote_changed);
        assert_eq!(
            m.doc.manifest.pages,
            expected()["pages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_str().unwrap())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            (
                m.doc.manifest.title.as_str(),
                m.doc.manifest.modified,
                m.doc.manifest.doc_id.as_str()
            ),
            ("by tablet", 20, "id1")
        );
        // Both sides' snapshots and assets, plus a merge marker attributed to the remote device.
        for k in [
            "snapshots/10.ysnap",
            "snapshots/20.ysnap",
            "snapshots/99.ysnap",
            "assets/pc.png",
            "assets/tablet.png",
        ] {
            assert!(m.doc.files.contains_key(k), "{k}");
        }
        let revs: Vec<_> = m
            .doc
            .manifest
            .revisions
            .iter()
            .map(|r| (r.ms, r.device.as_str()))
            .collect();
        assert_eq!(revs, [(10, "pc"), (20, "tablet"), (99, "tablet")]);
        if std::env::var("STRATA_BLESS").is_ok() {
            let dir = format!("{}/tests/fixtures", env!("CARGO_MANIFEST_DIR"));
            std::fs::write(format!("{dir}/merged-by-rust.yjs"), &m.doc.doc).unwrap();
            std::fs::write(
                format!("{dir}/marker-by-rust.ysnap"),
                &m.doc.files["snapshots/99.ysnap"],
            )
            .unwrap();
        }
    }

    #[test]
    fn merge_is_commutative() {
        let (a, b) = (
            note(&fixture("a.yjs"), "id1", 10, "pc"),
            note(&fixture("b.yjs"), "id1", 20, "tablet"),
        );
        assert_eq!(
            shape(&merge_notes(&a, &b, 99).unwrap().doc),
            shape(&merge_notes(&b, &a, 99).unwrap().doc)
        );
    }

    #[test]
    fn merge_with_self_changes_nothing() {
        let a = note(&fixture("a.yjs"), "id1", 10, "pc");
        let m = merge_notes(&a, &a, 99).unwrap();
        assert!(!m.local_changed && !m.remote_changed);
        assert!(
            !m.doc.files.contains_key("snapshots/99.ysnap"),
            "no marker without remote changes"
        );
    }

    #[test]
    fn ancestor_merge_changes_only_the_older_side() {
        let (base, a) = (
            note(&fixture("base.yjs"), "id1", 5, "pc"),
            note(&fixture("a.yjs"), "id1", 10, "pc"),
        );
        let m = merge_notes(&base, &a, 99).unwrap();
        assert!(m.local_changed && !m.remote_changed);
    }

    #[test]
    fn different_doc_id_refuses() {
        let (a, b) = (
            note(&fixture("a.yjs"), "id1", 10, "pc"),
            note(&fixture("b.yjs"), "id2", 20, "tablet"),
        );
        assert_eq!(
            merge_notes(&a, &b, 99).unwrap_err(),
            MergeError::DifferentDoc
        );
        // An id-less copy merges only when byte-identical (then the id is adopted).
        let bare = note(&fixture("a.yjs"), "", 10, "pc");
        assert_eq!(
            merge_notes(&bare, &b, 99).unwrap_err(),
            MergeError::DifferentDoc
        );
        assert_eq!(
            merge_notes(&bare, &a, 99).unwrap().doc.manifest.doc_id,
            "id1"
        );
        let other = note(&fixture("other.yjs"), "", 10, "pc");
        assert_eq!(
            merge_notes(&other, &bare, 99).unwrap_err(),
            MergeError::DifferentDoc
        );
    }

    #[test]
    fn corrupt_doc_is_error() {
        let a = note(&fixture("a.yjs"), "id1", 10, "pc");
        let bad = note(&[0xff, 0xff, 0x01, 0x02], "id1", 20, "tablet");
        assert!(matches!(
            merge_notes(&a, &bad, 99),
            Err(MergeError::Corrupt(_))
        ));
    }

    #[test]
    fn thumbs_come_from_the_newer_side_for_merged_pages_only() {
        let mut a = note(&fixture("a.yjs"), "id1", 10, "pc");
        let mut b = note(&fixture("b.yjs"), "id1", 20, "tablet");
        let pages = expected()["pages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect::<Vec<_>>();
        for (d, tag) in [(&mut a, 1u8), (&mut b, 2u8)] {
            for p in pages.iter().chain([&"gone".to_string()]) {
                d.files.insert(format!("thumbs/{p}.png"), vec![tag]);
                d.manifest
                    .thumbnails
                    .insert(p.clone(), format!("thumbs/{p}.png"));
            }
        }
        let m = merge_notes(&a, &b, 99).unwrap();
        assert_eq!(m.doc.files[&format!("thumbs/{}.png", pages[0])], vec![2]);
        assert!(
            !m.doc.files.contains_key("thumbs/gone.png")
                && !m.doc.manifest.thumbnails.contains_key("gone")
        );
    }

    #[test]
    fn missing_update_brings_local_to_merged() {
        let (a, b) = (
            note(&fixture("a.yjs"), "id1", 10, "pc"),
            note(&fixture("b.yjs"), "id1", 20, "tablet"),
        );
        let m = merge_notes(&a, &b, 99).unwrap();
        let u = missing_update(&state_vector(&a.doc).unwrap(), &m.doc).unwrap();
        let mut applied = a.clone();
        applied.doc = {
            use yrs::{ReadTxn, StateVector, Transact, Update, updates::decoder::Decode};
            let d = load(&a.doc).unwrap();
            d.transact_mut()
                .apply_update(Update::decode_v1(&u).unwrap())
                .unwrap();
            d.transact()
                .encode_state_as_update_v1(&StateVector::default())
        };
        assert_eq!(shape(&applied), expected());
    }
}
