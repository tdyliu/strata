//! Two "devices" (two engines over two temp folders) sharing one in-memory WebDAV server.
mod support;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use strata_format::{Document, Manifest};
use strata_sync::{
    Cond, Engine, Event, FileStatus, KEYS_FILE, OpenNotes, ProviderError, RemoteEntry, ShareKey,
    ShareKeys, SyncProvider, WebDav, WebDavConfig, add_keys, load_keys, merge_notes,
};
use support::MockDav;

/// 2026-12-09 14:32 UTC.
const NOW: u64 = 1_796_826_720_000;

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!(
        "{}/tests/fixtures/{name}",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

fn note_bytes(yjs: &[u8], id: &str, modified: u64) -> Vec<u8> {
    let mut m = Manifest::new("test");
    m.doc_id = id.into();
    m.modified = modified;
    let d = Document {
        manifest: m,
        doc: yjs.to_vec(),
        files: BTreeMap::new(),
    };
    strata_format::write(std::io::Cursor::new(Vec::new()), &d)
        .unwrap()
        .into_inner()
}

fn read_note(p: &Path) -> Document {
    strata_format::read(std::io::Cursor::new(std::fs::read(p).unwrap())).unwrap()
}

/// True when the two notes hold the same Yjs state (each lacks nothing the other has).
fn same_content(a: &Document, b: &Document) -> bool {
    let m = merge_notes(a, b, 0).unwrap();
    !m.local_changed && !m.remote_changed
}

fn tmp(tag: &str) -> PathBuf {
    let n = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let d = std::env::temp_dir().join(format!("strata-eng-{tag}-{n}"));
    std::fs::create_dir_all(d.join("notes")).unwrap();
    d
}

struct Dev {
    root: PathBuf,
    eng: Engine,
    open: OpenNotes,
}

impl Dev {
    fn new(m: &MockDav, tag: &str, device: &str) -> Dev {
        Self::with(Box::new(webdav(m)), tag, device)
    }

    fn with(p: Box<dyn SyncProvider>, tag: &str, device: &str) -> Dev {
        let d = tmp(tag);
        let root = d.join("notes");
        let mut eng = Engine::new(root.clone(), d.join("sync-state.json"), device.into(), p);
        eng.set_clock(Box::new(|| NOW));
        eng.set_folder("", true);
        Dev {
            root,
            eng,
            open: OpenNotes::default(),
        }
    }

    fn sweep(&mut self) -> Result<Vec<Event>, ProviderError> {
        let mut ev = vec![];
        self.eng.sweep(&self.open, &mut |e| ev.push(e))?;
        Ok(ev)
    }

    fn p(&self, rel: &str) -> PathBuf {
        self.root.join(rel)
    }

    fn write(&self, rel: &str, b: &[u8]) {
        std::fs::create_dir_all(self.p(rel).parent().unwrap()).unwrap();
        std::fs::write(self.p(rel), b).unwrap();
    }
}

fn webdav(m: &MockDav) -> WebDav {
    WebDav::new(
        WebDavConfig {
            url: m.url.clone(),
            user: "u".into(),
            base: "/Strata".into(),
        },
        "p".into(),
    )
}

#[test]
fn two_devices_converge_on_note_edits() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "conv-a", "pc"),
        Dev::new(&m, "conv-b", "tablet"),
    );
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    assert!(m.file("/dav/Strata/n.strata").is_some());
    b.sweep().unwrap();
    assert!(b.p("n.strata").is_file());
    // Both edit offline, then sync in turn.
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    b.write("n.strata", &note_bytes(&fixture("b.yjs"), "id1", 20));
    a.sweep().unwrap();
    b.sweep().unwrap(); // merges a's upload with its own edit, uploads the result
    a.sweep().unwrap(); // merges that back
    let (na, nb) = (read_note(&a.p("n.strata")), read_note(&b.p("n.strata")));
    assert!(same_content(&na, &nb));
    let expected = note_bytes(&fixture("merged-by-rust.yjs"), "id1", 0);
    assert!(same_content(
        &na,
        &strata_format::read(std::io::Cursor::new(expected)).unwrap()
    ));
    // Nothing left to do.
    assert!(
        a.sweep()
            .unwrap()
            .iter()
            .all(|e| matches!(e, Event::Status(_, FileStatus::Synced)))
    );
}

#[test]
fn files_in_unsynced_folders_and_skipped_names_stay_local() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "skip", "pc");
    a.write("Work/x.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.write("y.strata-tmp", b"partial");
    a.write(".trash/z.strata", b"binned");
    a.write(".strata-folder.json", b"{}");
    a.sweep().unwrap();
    assert_eq!(m.paths(), ["/dav/Strata/.strata-folder.json"]);
    a.eng.set_folder("Work", true);
    a.sweep().unwrap();
    assert!(m.file("/dav/Strata/Work/x.strata").is_some());
}

#[test]
fn pdf_both_changed_makes_conflict_copy() {
    let m = MockDav::start();
    let (mut a, mut b) = (Dev::new(&m, "pdf-a", "pc"), Dev::new(&m, "pdf-b", "tablet"));
    a.write("x.pdf", b"%PDF-1 v1");
    a.sweep().unwrap();
    b.sweep().unwrap();
    a.write("x.pdf", b"%PDF-1 from pc");
    b.write("x.pdf", b"%PDF-1 from tablet");
    a.sweep().unwrap();
    let ev = b.sweep().unwrap();
    let copy = "x (conflict tablet 2026-12-09 14-32).pdf";
    assert!(
        ev.contains(&Event::Conflict {
            path: "x.pdf".into(),
            copy: copy.into()
        }),
        "{ev:?}"
    );
    assert_eq!(std::fs::read(b.p("x.pdf")).unwrap(), b"%PDF-1 from pc");
    assert_eq!(std::fs::read(b.p(copy)).unwrap(), b"%PDF-1 from tablet");
    assert_eq!(
        m.file(&format!("/dav/Strata/{copy}")).unwrap(),
        b"%PDF-1 from tablet"
    );
    a.sweep().unwrap();
    assert!(a.p(copy).is_file());
}

#[test]
fn identical_files_on_first_sync_just_link_up() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "same-a", "pc"),
        Dev::new(&m, "same-b", "tablet"),
    );
    a.write("x.pdf", b"same");
    b.write("x.pdf", b"same");
    a.sweep().unwrap();
    let ev = b.sweep().unwrap();
    assert!(!ev.iter().any(|e| matches!(e, Event::Conflict { .. })));
    assert_eq!(std::fs::read_dir(&b.root).unwrap().count(), 1);
}

#[test]
fn open_note_gets_remote_update_not_file_write() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "open-a", "pc"),
        Dev::new(&m, "open-b", "tablet"),
    );
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    b.sweep().unwrap();
    let before = std::fs::read(b.p("n.strata")).unwrap();
    b.open.set(
        "n.strata",
        Some(strata_sync::state_vector(&fixture("base.yjs")).unwrap()),
    );
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    a.sweep().unwrap();
    let mut ev = vec![];
    b.eng.check_open(&b.open, &mut |e| ev.push(e)).unwrap();
    let upd = ev.iter().find_map(|e| match e {
        Event::RemoteUpdate {
            path,
            update,
            device,
        } if path == "n.strata" => Some((update.clone(), device.clone())),
        _ => None,
    });
    let (update, device) = upd.expect("a remote update for the open note");
    assert_eq!(device, "unknown"); // the fixture manifest names no device
    assert!(!update.is_empty());
    assert_eq!(
        std::fs::read(b.p("n.strata")).unwrap(),
        before,
        "the tab owns the file"
    );
    // Checking again with nothing new on the server sends nothing.
    let mut again = vec![];
    b.eng.check_open(&b.open, &mut |e| again.push(e)).unwrap();
    assert!(
        !again
            .iter()
            .any(|e| matches!(e, Event::RemoteUpdate { .. }))
    );
}

#[test]
fn open_note_saved_after_merge_uploads_without_losing_remote_ink() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "save-a", "pc"),
        Dev::new(&m, "save-b", "tablet"),
    );
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    b.sweep().unwrap();
    b.open.set(
        "n.strata",
        Some(strata_sync::state_vector(&fixture("base.yjs")).unwrap()),
    );
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    a.sweep().unwrap();
    b.eng.check_open(&b.open, &mut |_| {}).unwrap();
    // The tab applied a's ink and saved its own edit on top: the merged note.
    b.write(
        "n.strata",
        &note_bytes(&fixture("merged-by-rust.yjs"), "id1", 30),
    );
    b.eng.local_saved("n.strata");
    b.sweep().unwrap();
    a.sweep().unwrap();
    let expected = strata_format::read(std::io::Cursor::new(note_bytes(
        &fixture("merged-by-rust.yjs"),
        "id1",
        0,
    )))
    .unwrap();
    assert!(same_content(&read_note(&a.p("n.strata")), &expected));
}

#[test]
fn delete_moves_to_server_trash_and_other_device_bins_it() {
    let m = MockDav::start();
    let (mut a, mut b) = (Dev::new(&m, "del-a", "pc"), Dev::new(&m, "del-b", "tablet"));
    a.write("x.pdf", b"pdf");
    a.sweep().unwrap();
    b.sweep().unwrap();
    std::fs::remove_file(a.p("x.pdf")).unwrap();
    a.sweep().unwrap();
    assert!(m.file("/dav/Strata/x.pdf").is_none());
    assert!(
        m.paths().iter().any(
            |p| p.starts_with("/dav/Strata/.strata-trash/2026-12-09/") && p.ends_with("/x.pdf")
        )
    );
    let ev = b.sweep().unwrap();
    assert!(ev.contains(&Event::Trashed("x.pdf".into())));
    assert!(!b.p("x.pdf").exists());
    assert!(
        std::fs::read_dir(b.root.join(".trash")).unwrap().count() > 0,
        "binned, not deleted"
    );
}

#[test]
fn edit_beats_delete() {
    let m = MockDav::start();
    let (mut a, mut b) = (Dev::new(&m, "ebd-a", "pc"), Dev::new(&m, "ebd-b", "tablet"));
    a.write("x.pdf", b"v1");
    a.sweep().unwrap();
    b.sweep().unwrap();
    std::fs::remove_file(a.p("x.pdf")).unwrap();
    b.write("x.pdf", b"v2 edited");
    b.sweep().unwrap();
    a.sweep().unwrap(); // a's delete meets b's edit: the edit comes back
    assert_eq!(std::fs::read(a.p("x.pdf")).unwrap(), b"v2 edited");
    assert_eq!(m.file("/dav/Strata/x.pdf").unwrap(), b"v2 edited");
}

/// A provider that runs a hook before `get` and `put` (to change the world mid-sweep).
struct Hooked {
    inner: WebDav,
    before_get: Box<dyn Fn() + Send + Sync>,
    before_put: Box<dyn Fn() + Send + Sync>,
}

impl SyncProvider for Hooked {
    fn list(&self, d: &str) -> Result<Vec<RemoteEntry>, ProviderError> {
        self.inner.list(d)
    }
    fn stat(&self, p: &str) -> Result<Option<RemoteEntry>, ProviderError> {
        self.inner.stat(p)
    }
    fn get(&self, p: &str) -> Result<(Vec<u8>, String), ProviderError> {
        (self.before_get)();
        self.inner.get(p)
    }
    fn put(&self, p: &str, b: &[u8], c: Cond) -> Result<String, ProviderError> {
        (self.before_put)();
        self.inner.put(p, b, c)
    }
    fn mkdir_all(&self, d: &str) -> Result<(), ProviderError> {
        self.inner.mkdir_all(d)
    }
    fn rename(&self, f: &str, t: &str) -> Result<(), ProviderError> {
        self.inner.rename(f, t)
    }
    fn delete(&self, p: &str) -> Result<(), ProviderError> {
        self.inner.delete(p)
    }
}

#[test]
fn precondition_race_merges_and_retries() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "race", "pc");
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    // Same folder and state, but just before its next upload another device writes b's edit.
    let race = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
    let store = m.store.clone();
    let b_bytes = note_bytes(&fixture("b.yjs"), "id1", 20);
    let hooked = Hooked {
        inner: webdav(&m),
        before_get: Box::new(|| {}),
        before_put: Box::new(move || {
            if race.swap(false, std::sync::atomic::Ordering::SeqCst) {
                let mut s = store.lock().unwrap();
                s.next += 1;
                let n = s.next;
                s.files
                    .insert("/dav/Strata/n.strata".into(), (b_bytes.clone(), n, NOW));
            }
        }),
    };
    a.eng = Engine::new(
        a.root.clone(),
        a.root.parent().unwrap().join("sync-state.json"),
        "pc".into(),
        Box::new(hooked),
    );
    a.eng.set_clock(Box::new(|| NOW));
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    a.sweep().unwrap();
    let server = strata_format::read(std::io::Cursor::new(
        m.file("/dav/Strata/n.strata").unwrap(),
    ))
    .unwrap();
    let expected = strata_format::read(std::io::Cursor::new(note_bytes(
        &fixture("merged-by-rust.yjs"),
        "id1",
        0,
    )))
    .unwrap();
    assert!(
        same_content(&server, &expected),
        "a's edit merged with the racing write, nothing overwritten"
    );
    assert!(same_content(&read_note(&a.p("n.strata")), &expected));
}

#[test]
fn sweep_offline_keeps_queue_and_files() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "off", "pc");
    a.write("x.pdf", b"v1");
    a.sweep().unwrap();
    a.write("x.pdf", b"v2");
    a.eng.local_saved("x.pdf");
    m.set_offline(true);
    let mut ev = vec![];
    let r = a.eng.sweep(&a.open, &mut |e| ev.push(e));
    assert!(matches!(r, Err(ProviderError::Offline(_))));
    assert!(
        ev.contains(&Event::Status("x.pdf".into(), FileStatus::Offline)),
        "{ev:?}"
    );
    assert_eq!(std::fs::read(a.p("x.pdf")).unwrap(), b"v2");
    assert_eq!(a.eng.state().queue.len(), 1);
    m.set_offline(false);
    a.sweep().unwrap();
    assert_eq!(m.file("/dav/Strata/x.pdf").unwrap(), b"v2");
    assert!(a.eng.state().queue.is_empty());
}

#[test]
fn corrupt_remote_note_is_isolated() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "corrupt", "pc");
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.write("x.pdf", b"pdf");
    a.sweep().unwrap();
    m.put_raw("/dav/Strata/n.strata", b"PK\x03\x04 half an upload");
    m.put_raw("/dav/Strata/y.pdf", b"new pdf");
    let before = std::fs::read(a.p("n.strata")).unwrap();
    let ev = a.sweep().unwrap();
    assert!(
        ev.iter()
            .any(|e| matches!(e, Event::Status(p, FileStatus::Error(_)) if p == "n.strata")),
        "{ev:?}"
    );
    assert_eq!(std::fs::read(a.p("n.strata")).unwrap(), before);
    assert_eq!(
        std::fs::read(a.p("y.pdf")).unwrap(),
        b"new pdf",
        "other files still sync"
    );
}

#[test]
fn merged_write_is_atomic() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "atom-a", "pc"),
        Dev::new(&m, "atom-b", "tablet"),
    );
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    b.sweep().unwrap();
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    a.sweep().unwrap();
    let before = std::fs::read(b.p("n.strata")).unwrap();
    // Something in the way of the temp file makes the write fail.
    std::fs::create_dir_all(b.root.join(".strata-sync-n.strata.tmp")).unwrap();
    let ev = b.sweep().unwrap();
    assert!(
        ev.iter()
            .any(|e| matches!(e, Event::Status(p, FileStatus::Error(_)) if p == "n.strata"))
    );
    assert_eq!(std::fs::read(b.p("n.strata")).unwrap(), before);
}

#[test]
fn note_opened_mid_sweep_is_not_written() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "mid-a", "pc");
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    let open = OpenNotes::default();
    let o2 = open.clone();
    let mut b = Dev::with(
        Box::new(Hooked {
            inner: webdav(&m),
            // The user opens the note while its remote copy downloads.
            before_get: Box::new(move || {
                o2.set(
                    "n.strata",
                    Some(strata_sync::state_vector(&fixture("base.yjs")).unwrap()),
                )
            }),
            before_put: Box::new(|| {}),
        }),
        "mid-b",
        "tablet",
    );
    b.open = open;
    b.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    let before = std::fs::read(b.p("n.strata")).unwrap();
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    a.sweep().unwrap();
    let ev = b.sweep().unwrap();
    assert_eq!(std::fs::read(b.p("n.strata")).unwrap(), before);
    assert!(ev.iter().any(|e| matches!(e, Event::RemoteUpdate { .. })));
}

#[test]
fn unrelated_same_name_notes_both_stay() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "unrel-a", "pc"),
        Dev::new(&m, "unrel-b", "tablet"),
    );
    a.write("Ideas.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    b.write("Ideas.strata", &note_bytes(&fixture("other.yjs"), "id2", 2));
    a.sweep().unwrap();
    let ev = b.sweep().unwrap();
    let second = "Ideas 2.strata";
    assert!(
        ev.contains(&Event::Moved {
            from: "Ideas.strata".into(),
            to: second.into(),
            title: None,
            meta: true,
        }),
        "{ev:?}"
    );
    a.sweep().unwrap();
    for d in [&a, &b] {
        assert_eq!(read_note(&d.p("Ideas.strata")).manifest.doc_id, "id1");
        assert_eq!(read_note(&d.p(second)).manifest.doc_id, "id2");
    }
}

#[test]
fn an_open_note_gives_up_its_name_without_overwriting_the_other() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "openname-a", "pc"),
        Dev::new(&m, "openname-b", "tablet"),
    );
    a.write(
        "Untitled.strata",
        &note_bytes(&fixture("base.yjs"), "id1", 1),
    );
    b.write(
        "Untitled.strata",
        &note_bytes(&fixture("other.yjs"), "id2", 2),
    );
    b.open.open("Untitled.strata");
    a.sweep().unwrap();
    b.sweep().unwrap();
    // The tab hasn't followed yet: its old name is left alone.
    assert!(!b.p("Untitled.strata").exists());
    b.open.set("Untitled.strata", None);
    b.open.open("Untitled 2.strata");
    b.sweep().unwrap();
    a.sweep().unwrap();
    for d in [&a, &b] {
        assert_eq!(read_note(&d.p("Untitled.strata")).manifest.doc_id, "id1");
        assert_eq!(read_note(&d.p("Untitled 2.strata")).manifest.doc_id, "id2");
    }
}

#[test]
fn a_new_title_alone_reaches_the_other_device() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "title-a", "pc"),
        Dev::new(&m, "title-b", "tablet"),
    );
    a.write("n 2.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    b.sweep().unwrap();
    let mut d = read_note(&a.p("n 2.strata"));
    d.manifest.title = "n".into();
    d.manifest.modified = 50;
    let bytes = strata_format::write(std::io::Cursor::new(Vec::new()), &d).unwrap();
    a.write("n 2.strata", &bytes.into_inner());
    a.sweep().unwrap();
    b.sweep().unwrap();
    assert_eq!(read_note(&b.p("n 2.strata")).manifest.title, "n");
}

#[test]
fn trash_older_than_30_days_purged() {
    let m = MockDav::start();
    m.put_raw("/dav/Strata/.strata-trash/2026-11-01/1/old.pdf", b"old");
    m.put_raw(
        "/dav/Strata/.strata-trash/2026-12-01/1/recent.pdf",
        b"recent",
    );
    let mut a = Dev::new(&m, "purge", "pc");
    a.sweep().unwrap();
    let paths = m.paths();
    assert!(!paths.iter().any(|p| p.contains("old.pdf")), "{paths:?}");
    assert!(paths.iter().any(|p| p.contains("recent.pdf")));
}

#[test]
fn sync_state_survives_restart() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "restart", "pc");
    a.write("x.pdf", b"v1");
    a.sweep().unwrap();
    let state = a.root.parent().unwrap().join("sync-state.json");
    let mut again = Engine::new(a.root.clone(), state, "pc".into(), Box::new(webdav(&m)));
    again.set_clock(Box::new(|| NOW));
    assert!(again.state().folders.contains(""));
    let mut ev = vec![];
    again
        .sweep(&OpenNotes::default(), &mut |e| ev.push(e))
        .unwrap();
    assert!(
        !ev.iter().any(|e| matches!(e, Event::Conflict { .. })),
        "known base, no first-sync conflict"
    );
    assert_eq!(m.paths(), ["/dav/Strata/x.pdf"]);
}

#[test]
fn file_saved_mid_download_is_not_overwritten() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "dl-a", "pc");
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id-a", 1));
    a.sweep().unwrap();
    // While this device downloads a's note, the user saves a new note of the same name.
    let d = tmp("dl-b");
    let file = d.join("notes").join("n.strata");
    let mine = note_bytes(&fixture("b.yjs"), "id-b", 2);
    let (f2, m2) = (file.clone(), mine.clone());
    let mut eng = Engine::new(
        d.join("notes"),
        d.join("sync-state.json"),
        "tablet".into(),
        Box::new(Hooked {
            inner: webdav(&m),
            before_get: Box::new(move || {
                if !f2.exists() {
                    std::fs::write(&f2, &m2).unwrap()
                }
            }),
            before_put: Box::new(|| {}),
        }),
    );
    eng.set_clock(Box::new(|| NOW));
    eng.set_folder("", true);
    let _ = eng.sweep(&OpenNotes::default(), &mut |_| {});
    assert_eq!(std::fs::read(&file).unwrap(), mine, "the new note survives");
    // The next sweep sees two different notes with one name and keeps both.
    eng.sweep(&OpenNotes::default(), &mut |_| {}).unwrap();
    let names: Vec<_> = std::fs::read_dir(d.join("notes"))
        .unwrap()
        .map(|e| e.unwrap().file_name())
        .collect();
    assert_eq!(names.len(), 2, "{names:?}");
}

/// `rename` as the library does it: the title goes into the note, then sync hears of it.
fn rename_on(d: &mut Dev, from: &str, to: &str, title: &str) {
    let mut doc = read_note(&d.p(from));
    doc.manifest.title = title.into();
    doc.manifest.modified += 1;
    let bytes = strata_format::write(std::io::Cursor::new(Vec::new()), &doc).unwrap();
    d.write(to, &bytes.into_inner());
    std::fs::remove_file(d.p(from)).unwrap();
    d.eng.edit(|s| s.moved(from, to));
}

fn notes_in(d: &Dev) -> Vec<String> {
    let mut v: Vec<String> = std::fs::read_dir(&d.root)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".strata"))
        .collect();
    v.sort();
    v
}

/// The state both fixtures' ink merges to.
fn both_inks() -> Vec<u8> {
    let d = |f: &str| {
        strata_format::read(std::io::Cursor::new(note_bytes(&fixture(f), "id1", 1))).unwrap()
    };
    strata_sync::merge_notes(&d("a.yjs"), &d("b.yjs"), 1)
        .unwrap()
        .doc
        .doc
}

fn same_ink(got: &[u8], want: &[u8]) -> bool {
    let d =
        |doc: &[u8]| strata_format::read(std::io::Cursor::new(note_bytes(doc, "id1", 1))).unwrap();
    let m = strata_sync::merge_notes(&d(got), &d(want), 1).unwrap();
    !m.local_changed && !m.remote_changed
}

#[test]
fn a_rename_is_followed_by_a_closed_note_with_its_unsynced_ink() {
    let m = MockDav::start();
    let (mut a, mut b) = (Dev::new(&m, "ren-a", "pc"), Dev::new(&m, "ren-b", "tablet"));
    a.write(
        "Untitled.strata",
        &note_bytes(&fixture("base.yjs"), "id1", 1),
    );
    a.sweep().unwrap();
    b.sweep().unwrap();
    // Ink on both, not synced yet, then a renames.
    a.write("Untitled.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    b.write("Untitled.strata", &note_bytes(&fixture("b.yjs"), "id1", 11));
    rename_on(&mut a, "Untitled.strata", "Physics.strata", "Physics");
    a.sweep().unwrap();
    b.eng.local_saved("Untitled.strata");
    b.sweep().unwrap();
    a.sweep().unwrap();
    for d in [&a, &b] {
        assert_eq!(notes_in(d), ["Physics.strata"]);
        let n = read_note(&d.p("Physics.strata"));
        assert!(same_ink(&n.doc, &both_inks()));
    }
}

#[test]
fn a_rename_is_followed_by_an_open_note() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "reno-a", "pc"),
        Dev::new(&m, "reno-b", "tablet"),
    );
    a.write(
        "Untitled.strata",
        &note_bytes(&fixture("base.yjs"), "id1", 1),
    );
    a.sweep().unwrap();
    b.sweep().unwrap();
    b.open.open("Untitled.strata");
    a.write("Untitled.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    rename_on(&mut a, "Untitled.strata", "Physics.strata", "Physics");
    a.sweep().unwrap();
    let ev = b.sweep().unwrap();
    assert!(
        ev.contains(&Event::Moved {
            from: "Untitled.strata".into(),
            to: "Physics.strata".into(),
            title: Some("Physics".into()),
            meta: false,
        }),
        "{ev:?}"
    );
    // The tab hears of the new name before any ink for it.
    assert!(!ev.iter().any(|e| matches!(e, Event::RemoteUpdate { .. })));
    let ev = b.sweep().unwrap();
    assert!(
        ev.iter()
            .any(|e| matches!(e, Event::RemoteUpdate { path, .. } if path == "Physics.strata"))
    );
    a.sweep().unwrap();
    assert_eq!(notes_in(&a), ["Physics.strata"]);
    assert_eq!(notes_in(&b), ["Physics.strata"]);
}

#[test]
fn ink_added_elsewhere_before_a_rename_comes_along() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "reni-a", "pc"),
        Dev::new(&m, "reni-b", "tablet"),
    );
    a.write("Untitled.strata", &note_bytes(&fixture("a.yjs"), "id1", 1));
    a.sweep().unwrap();
    b.sweep().unwrap();
    b.write("Untitled.strata", &note_bytes(&fixture("b.yjs"), "id1", 11));
    b.sweep().unwrap();
    // a hasn't seen b's ink, and renames twice before it syncs.
    rename_on(&mut a, "Untitled.strata", "Phys.strata", "Phys");
    rename_on(&mut a, "Phys.strata", "Physics.strata", "Physics");
    a.sweep().unwrap();
    b.sweep().unwrap();
    for d in [&a, &b] {
        assert_eq!(notes_in(d), ["Physics.strata"]);
        assert!(same_ink(
            &read_note(&d.p("Physics.strata")).doc,
            &both_inks()
        ));
    }
}

#[test]
fn a_deleted_note_is_still_deleted_beside_a_new_one() {
    let m = MockDav::start();
    let (mut a, mut b) = (Dev::new(&m, "del-a", "pc"), Dev::new(&m, "del-b", "tablet"));
    a.write("Old.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    b.sweep().unwrap();
    std::fs::remove_file(a.p("Old.strata")).unwrap();
    a.write("New.strata", &note_bytes(&fixture("other.yjs"), "id2", 2));
    a.sweep().unwrap();
    b.sweep().unwrap();
    assert_eq!(notes_in(&b), ["New.strata"]);
}

#[test]
fn share_keys_reach_the_other_device_and_never_the_notes_folder() {
    let m = MockDav::start();
    let (mut a, mut b) = (
        Dev::new(&m, "keys-a", "pc"),
        Dev::new(&m, "keys-b", "tablet"),
    );
    let path = |d: &Dev| d.root.with_file_name("share-keys.json");
    let key = |k: &str| {
        ShareKeys::from([(
            "id1".to_string(),
            vec![ShareKey {
                pub_key: k.into(),
                priv_key: "p".into(),
            }],
        )])
    };
    a.sweep().unwrap();
    assert!(
        m.file("/dav/Strata/.strata-keys.json").is_none(),
        "nothing to keep yet"
    );
    // Both make a key for the same note before either syncs.
    add_keys(&path(&a), &key("a")).unwrap();
    add_keys(&path(&b), &key("b")).unwrap();
    a.sweep().unwrap();
    assert!(b.sweep().unwrap().contains(&Event::Keys));
    assert!(a.sweep().unwrap().contains(&Event::Keys));
    let sorted = |d: &Dev| {
        let mut v: Vec<_> = load_keys(&path(d))["id1"]
            .iter()
            .map(|k| k.pub_key.clone())
            .collect();
        v.sort();
        v
    };
    assert_eq!(sorted(&a), ["a", "b"]);
    assert_eq!(sorted(&b), ["a", "b"]);
    // Settled: no more writes, and no file beside the notes.
    let before = m.file("/dav/Strata/.strata-keys.json").unwrap();
    for d in [&mut a, &mut b] {
        assert!(!d.sweep().unwrap().contains(&Event::Keys));
        assert!(!d.p(KEYS_FILE).exists());
    }
    assert_eq!(m.file("/dav/Strata/.strata-keys.json").unwrap(), before);
}

#[test]
fn an_unreadable_keys_file_is_left_alone_and_notes_still_sync() {
    let m = MockDav::start();
    let mut a = Dev::new(&m, "keys-bad", "pc");
    a.write("n.strata", &note_bytes(&fixture("base.yjs"), "id1", 1));
    a.sweep().unwrap();
    m.put_raw("/dav/Strata/.strata-keys.json", b"{not json");
    add_keys(
        &a.root.with_file_name("share-keys.json"),
        &ShareKeys::from([(
            "id1".into(),
            vec![ShareKey {
                pub_key: "a".into(),
                priv_key: "p".into(),
            }],
        )]),
    )
    .unwrap();
    a.write("n.strata", &note_bytes(&fixture("a.yjs"), "id1", 10));
    a.sweep().unwrap();
    assert_eq!(
        m.file("/dav/Strata/.strata-keys.json").unwrap(),
        b"{not json"
    );
    assert_eq!(
        m.file("/dav/Strata/n.strata").unwrap(),
        std::fs::read(a.p("n.strata")).unwrap()
    );
}
