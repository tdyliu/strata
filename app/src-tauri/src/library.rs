//! The note library: real folders under the notes folder (`Documents/Strata`).
//!
//! Folders are directories, so Explorer, OneDrive and later WebDAV see the same tree.
//! Library-only facts (folder colour, pinned notes, tags) live in a hidden sidecar per folder,
//! `.strata-folder.json`, so the library never rewrites a note's file (an open tab owns that).
//! Deleted items move to `.trash/<id>/` with a `.trash/<id>.json` record, purged after 30 days.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::BufReader;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

const SIDECAR: &str = ".strata-folder.json";
const TRASH: &str = ".trash";
const KEEP_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const EXT: &str = strata_format::EXTENSION;

pub type Result<T> = std::result::Result<T, String>;

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub pinned: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Sidecar {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    color: Option<String>,
    /// Default template id for new notes here and in subfolders without their own.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    template: Option<String>,
    /// File name -> library facts about that note.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    notes: BTreeMap<String, NoteMeta>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub path: String,
    pub parent: String,
    pub name: String,
    pub color: Option<String>,
    pub template: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub path: String,
    pub folder: String,
    pub name: String,
    pub title: String,
    pub modified: u64,
    pub created: u64,
    pub pages: usize,
    /// Thumbnail entry of the first page, if the file has one.
    pub thumb: Option<String>,
    /// Set when the file couldn't be read as a note.
    pub error: Option<String>,
    #[serde(flatten)]
    pub meta: NoteMeta,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub root: String,
    pub folders: Vec<Folder>,
    pub notes: Vec<Note>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Trashed {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// Where it came from, relative to the root, with `/` separators.
    pub original: String,
    pub deleted: u64,
    pub is_dir: bool,
    /// Pin and tags of a trashed note, restored with it.
    #[serde(default)]
    pub meta: NoteMeta,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn ms(t: std::io::Result<SystemTime>) -> u64 {
    t.ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_millis() as u64)
}

fn s(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

fn hidden(name: &str) -> bool {
    name.starts_with('.')
}

fn is_note(p: &Path) -> bool {
    p.extension().is_some_and(|x| x == EXT)
}

/// Resolves `path` and refuses anything outside the library root (or the root itself, unless allowed).
fn inside(root: &Path, path: &str, allow_root: bool) -> Result<PathBuf> {
    let p = PathBuf::from(path);
    let rel = p
        .strip_prefix(root)
        .map_err(|_| "not in the notes folder")?;
    if rel
        .components()
        .any(|c| !matches!(c, Component::Normal(n) if !hidden(&n.to_string_lossy())))
    {
        return Err("not in the notes folder".into());
    }
    if rel.as_os_str().is_empty() && !allow_root {
        return Err("the notes folder itself can't be changed".into());
    }
    Ok(p)
}

/// `path` if it is an existing folder inside the library (or the root).
pub fn folder_in(root: &Path, path: &str) -> Option<PathBuf> {
    inside(root, path, true).ok().filter(|p| p.is_dir())
}

/// A file or folder name typed by the user: no separators, no reserved characters, not hidden.
fn clean_name(name: &str) -> Result<String> {
    let c: String = name
        .chars()
        .map(|c| {
            if c.is_control() || r#"<>:"/\|?*"#.contains(c) {
                '-'
            } else {
                c
            }
        })
        .collect();
    let c = c
        .trim()
        .trim_end_matches('.')
        .trim_start_matches('.')
        .trim();
    if c.is_empty() {
        return Err("a name is needed".into());
    }
    Ok(c.to_owned())
}

/// `dir/stem.ext`, or `dir/stem 2.ext`, ... whichever is free.
fn free_path(dir: &Path, stem: &str, ext: Option<&str>) -> PathBuf {
    (1..)
        .map(|n| {
            let base = if n == 1 {
                stem.to_owned()
            } else {
                format!("{stem} {n}")
            };
            dir.join(match ext {
                Some(e) => format!("{base}.{e}"),
                None => base,
            })
        })
        .find(|p| !p.exists())
        .unwrap()
}

fn read_sidecar(dir: &Path) -> Sidecar {
    File::open(dir.join(SIDECAR))
        .ok()
        .and_then(|f| serde_json::from_reader(BufReader::new(f)).ok())
        .unwrap_or_default()
}

fn write_sidecar(dir: &Path, sc: &Sidecar) -> Result<()> {
    let p = dir.join(SIDECAR);
    if sc.color.is_none() && sc.template.is_none() && sc.notes.is_empty() {
        return match std::fs::remove_file(&p) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
            _ => Ok(()),
        };
    }
    let tmp = dir.join(format!("{SIDECAR}.tmp"));
    std::fs::write(&tmp, serde_json::to_vec_pretty(sc).map_err(err)?).map_err(err)?;
    std::fs::rename(&tmp, &p).map_err(err)
}

fn file_name(p: &Path) -> String {
    p.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// Takes a note's library facts out of its folder's sidecar (for a move, rename or delete).
fn take_meta(p: &Path) -> Result<NoteMeta> {
    let dir = p.parent().ok_or("no folder")?;
    let mut sc = read_sidecar(dir);
    let m = sc.notes.remove(&file_name(p)).unwrap_or_default();
    if m != NoteMeta::default() {
        write_sidecar(dir, &sc)?;
    }
    Ok(m)
}

fn put_meta(p: &Path, m: NoteMeta) -> Result<()> {
    if m == NoteMeta::default() {
        return Ok(());
    }
    let dir = p.parent().ok_or("no folder")?;
    let mut sc = read_sidecar(dir);
    sc.notes.insert(file_name(p), m);
    write_sidecar(dir, &sc)
}

/// Every folder and note under the root. Also empties the bin of anything older than 30 days.
pub fn scan(root: &Path) -> Result<Library> {
    std::fs::create_dir_all(root).map_err(err)?;
    let _ = purge_expired(root);
    let mut lib = Library {
        root: s(root),
        folders: Vec::new(),
        notes: Vec::new(),
    };
    walk(root, &mut lib)?;
    Ok(lib)
}

fn walk(dir: &Path, lib: &mut Library) -> Result<()> {
    let sc = read_sidecar(dir);
    let mut entries: Vec<_> = std::fs::read_dir(dir)
        .map_err(err)?
        .filter_map(|e| e.ok())
        .filter(|e| !hidden(&e.file_name().to_string_lossy()))
        .collect();
    entries.sort_by_key(|e| e.file_name());
    for e in entries {
        let p = e.path();
        let Ok(md) = e.metadata() else { continue };
        if md.is_dir() {
            let sc = read_sidecar(&p);
            lib.folders.push(Folder {
                path: s(&p),
                parent: s(dir),
                name: file_name(&p),
                color: sc.color,
                template: sc.template,
            });
            walk(&p, lib)?;
        } else if is_note(&p) {
            let name = file_name(&p);
            let manifest = File::open(&p)
                .map_err(err)
                .and_then(|f| strata_format::read_manifest(BufReader::new(f)).map_err(err));
            let title = p
                .file_stem()
                .map(|x| x.to_string_lossy().into_owned())
                .unwrap_or_default();
            let mut note = Note {
                path: s(&p),
                folder: s(dir),
                name: name.clone(),
                title,
                modified: ms(md.modified()),
                created: ms(md.created()),
                pages: 0,
                thumb: None,
                error: None,
                meta: sc.notes.get(&name).cloned().unwrap_or_default(),
            };
            if note.created == 0 {
                note.created = note.modified;
            }
            match manifest {
                Ok(m) => {
                    note.title = strata_format::shown_title(&note.title, &m.title).to_owned();
                    note.pages = m.pages.len();
                    note.thumb = m.pages.first().and_then(|id| m.thumbnails.get(id)).cloned();
                }
                Err(e) => note.error = Some(e),
            }
            lib.notes.push(note);
        }
    }
    Ok(())
}

/// One stored entry of a note (a thumbnail), as raw bytes.
pub fn entry(root: &Path, path: &str, name: &str) -> Result<Vec<u8>> {
    let p = inside(root, path, false)?;
    let f = File::open(p).map_err(err)?;
    strata_format::read_entry(BufReader::new(f), name)
        .map_err(err)?
        .ok_or_else(|| "no such entry".into())
}

pub fn mkdir(root: &Path, parent: &str, name: &str) -> Result<String> {
    let dir = inside(root, parent, true)?;
    let p = free_path(&dir, &clean_name(name)?, None);
    std::fs::create_dir(&p).map_err(err)?;
    Ok(s(&p))
}

/// Renames a note (keeping `.strata`) or a folder. Returns the new path.
pub fn rename(root: &Path, path: &str, name: &str) -> Result<String> {
    let p = inside(root, path, false)?;
    let dir = p.parent().ok_or("no folder")?.to_path_buf();
    let stem = clean_name(name)?;
    let note = is_note(&p);
    let ext = note.then_some(EXT);
    let wanted = dir.join(match ext {
        Some(e) => format!("{stem}.{e}"),
        None => stem.clone(),
    });
    if wanted == p {
        if note {
            set_title(&p, name.trim())?;
        }
        return Ok(s(&p));
    }
    // Same name in another case is a rename on Windows too; otherwise don't overwrite.
    let to = if wanted.exists() && !same_file(&wanted, &p) {
        free_path(&dir, &stem, ext)
    } else {
        wanted
    };
    let meta = if note {
        take_meta(&p)?
    } else {
        NoteMeta::default()
    };
    std::fs::rename(&p, &to).map_err(err)?;
    put_meta(&to, meta)?;
    if note {
        // A file that can't be read is still renamed; it shows its file name.
        let _ = set_title(&to, name.trim());
    }
    Ok(s(&to))
}

/// Stores a note's title in its file. Other notes in the folder may have the same one.
fn set_title(p: &Path, title: &str) -> Result<()> {
    let f = File::open(p).map_err(err)?;
    let was = f.metadata().and_then(|m| m.modified()).map_err(err)?;
    let mut d = strata_format::read(BufReader::new(f)).map_err(err)?;
    if d.manifest.title == title {
        return Ok(());
    }
    d.manifest.title = title.into();
    d.manifest.modified = now_ms(); // the latest title wins when devices sync
    let tmp = p.with_file_name(format!(".strata-title-{:x}.tmp", rand_u32()));
    let write = || -> Result<()> {
        let f = File::create(&tmp).map_err(err)?;
        let f = strata_format::write(std::io::BufWriter::new(f), &d)
            .map_err(err)?
            .into_inner()
            .map_err(err)?;
        // Not an edit, so the note keeps its place in the library; a hair later, so sync looks.
        f.set_modified(was + std::time::Duration::from_millis(1))
            .map_err(err)?;
        f.sync_all().map_err(err)?;
        drop(f);
        std::fs::rename(&tmp, p).map_err(err)
    };
    write().inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// The name to number from when a note's own file name is taken: its title's, not "Trip 2 2".
fn own_stem(p: &Path) -> String {
    let stem = p
        .file_stem()
        .map(|x| x.to_string_lossy().into_owned())
        .unwrap_or_default();
    let title = File::open(p)
        .ok()
        .and_then(|f| strata_format::read_manifest(BufReader::new(f)).ok())
        .map(|m| m.title)
        .unwrap_or_default();
    if strata_format::shown_title(&stem, &title) == stem {
        stem
    } else {
        strata_format::file_stem(&title)
    }
}

/// Sync renamed a note: its pin and tags follow.
pub fn moved_by_sync(from: &str, to: &str) -> Result<()> {
    let meta = take_meta(Path::new(from))?;
    put_meta(Path::new(to), meta)
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (a.canonicalize(), b.canonicalize()) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

/// Moves notes and folders into `dest`. Returns (old, new) path pairs, so open tabs can follow.
pub fn move_to(root: &Path, paths: &[String], dest: &str) -> Result<Vec<(String, String)>> {
    let dest = inside(root, dest, true)?;
    let mut moved = Vec::new();
    for path in paths {
        let p = inside(root, path, false)?;
        if dest.starts_with(&p) {
            return Err("a folder can't go inside itself".into());
        }
        if p.parent() == Some(dest.as_path()) {
            continue;
        }
        let note = is_note(&p);
        let stem = if note { own_stem(&p) } else { file_name(&p) };
        let to = free_path(&dest, &stem, note.then_some(EXT));
        let meta = if note {
            take_meta(&p)?
        } else {
            NoteMeta::default()
        };
        std::fs::rename(&p, &to).map_err(err)?;
        put_meta(&to, meta)?;
        moved.push((s(&p), s(&to)));
    }
    Ok(moved)
}

pub fn set_note(
    root: &Path,
    path: &str,
    pinned: Option<bool>,
    tags: Option<Vec<String>>,
) -> Result<()> {
    let p = inside(root, path, false)?;
    let dir = p.parent().ok_or("no folder")?;
    let mut sc = read_sidecar(dir);
    let m = sc.notes.entry(file_name(&p)).or_default();
    if let Some(v) = pinned {
        m.pinned = v;
    }
    if let Some(mut t) = tags {
        t.iter_mut().for_each(|x| *x = x.trim().to_owned());
        t.retain(|x| !x.is_empty());
        t.dedup();
        m.tags = t;
    }
    if *m == NoteMeta::default() {
        sc.notes.remove(&file_name(&p));
    }
    write_sidecar(dir, &sc)
}

pub fn set_folder_color(root: &Path, path: &str, color: Option<String>) -> Result<()> {
    let p = inside(root, path, false)?;
    if !p.is_dir() {
        return Err("not a folder".into());
    }
    let mut sc = read_sidecar(&p);
    sc.color = color;
    write_sidecar(&p, &sc)
}

pub fn set_folder_template(root: &Path, path: &str, template: Option<String>) -> Result<()> {
    let p = inside(root, path, false)?;
    if !p.is_dir() {
        return Err("not a folder".into());
    }
    let mut sc = read_sidecar(&p);
    sc.template = template;
    write_sidecar(&p, &sc)
}

fn trash_dir(root: &Path) -> Result<PathBuf> {
    let t = root.join(TRASH);
    std::fs::create_dir_all(&t).map_err(err)?;
    Ok(t)
}

/// Moves notes and folders to the bin.
pub fn trash(root: &Path, paths: &[String]) -> Result<()> {
    let t = trash_dir(root)?;
    for path in paths {
        let p = inside(root, path, false)?;
        let id = format!("{}-{:x}", now_ms(), rand_u32());
        let is_dir = p.is_dir();
        let meta = if is_dir {
            NoteMeta::default()
        } else {
            take_meta(&p)?
        };
        let rec = Trashed {
            id: String::new(),
            name: file_name(&p),
            original: p
                .strip_prefix(root)
                .map_err(err)?
                .components()
                .map(|c| c.as_os_str().to_string_lossy())
                .collect::<Vec<_>>()
                .join("/"),
            deleted: now_ms(),
            is_dir,
            meta,
        };
        let slot = t.join(&id);
        std::fs::create_dir(&slot).map_err(err)?;
        std::fs::rename(&p, slot.join(&rec.name)).map_err(err)?;
        std::fs::write(
            t.join(format!("{id}.json")),
            serde_json::to_vec(&rec).map_err(err)?,
        )
        .map_err(err)?;
    }
    Ok(())
}

fn rand_u32() -> u32 {
    use std::hash::{BuildHasher, Hasher};
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    h.write_u64(now_ms());
    h.finish() as u32
}

pub fn trash_list(root: &Path) -> Result<Vec<Trashed>> {
    let t = trash_dir(root)?;
    let mut out: Vec<Trashed> = std::fs::read_dir(&t)
        .map_err(err)?
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            let id = p.file_stem()?.to_string_lossy().into_owned();
            (p.extension()? == "json").then_some(())?;
            let mut rec: Trashed = serde_json::from_slice(&std::fs::read(&p).ok()?).ok()?;
            rec.id = id;
            Some(rec)
        })
        .collect();
    out.sort_by_key(|r| std::cmp::Reverse(r.deleted));
    Ok(out)
}

fn trash_slot(root: &Path, id: &str) -> Result<(PathBuf, PathBuf)> {
    if id.is_empty() || id.contains(['/', '\\', '.']) {
        return Err("bad bin id".into());
    }
    let t = trash_dir(root)?;
    Ok((t.join(id), t.join(format!("{id}.json"))))
}

/// Puts items back where they were (recreating missing folders). Returns the restored paths.
pub fn restore(root: &Path, ids: &[String]) -> Result<Vec<String>> {
    let mut out = Vec::new();
    for id in ids {
        let (slot, json) = trash_slot(root, id)?;
        let rec: Trashed =
            serde_json::from_slice(&std::fs::read(&json).map_err(err)?).map_err(err)?;
        let original = rec
            .original
            .split('/')
            .fold(root.to_path_buf(), |p, seg| p.join(seg));
        let original = inside(root, &s(&original), false)?;
        let dir = original.parent().ok_or("no folder")?;
        std::fs::create_dir_all(dir).map_err(err)?;
        let stem = if rec.is_dir {
            rec.name.clone()
        } else {
            own_stem(&slot.join(&rec.name))
        };
        let to = if original.exists() {
            free_path(dir, &stem, (!rec.is_dir).then_some(EXT))
        } else {
            original
        };
        std::fs::rename(slot.join(&rec.name), &to).map_err(err)?;
        if !rec.is_dir {
            put_meta(&to, rec.meta)?;
        }
        let _ = std::fs::remove_dir_all(&slot);
        let _ = std::fs::remove_file(&json);
        out.push(s(&to));
    }
    Ok(out)
}

/// Deletes items from the bin for good.
pub fn purge(root: &Path, ids: &[String]) -> Result<()> {
    for id in ids {
        let (slot, json) = trash_slot(root, id)?;
        if slot.exists() {
            std::fs::remove_dir_all(&slot).map_err(err)?;
        }
        let _ = std::fs::remove_file(json);
    }
    Ok(())
}

fn purge_expired(root: &Path) -> Result<()> {
    let cutoff = now_ms().saturating_sub(KEEP_MS);
    let old: Vec<String> = trash_list(root)?
        .into_iter()
        .filter(|r| r.deleted < cutoff)
        .map(|r| r.id)
        .collect();
    purge(root, &old)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Tmp(PathBuf);
    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn root() -> Tmp {
        let p = std::env::temp_dir().join(format!("strata-lib-{}-{:x}", now_ms(), rand_u32()));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }

    fn note(dir: &Path, name: &str) -> String {
        let mut m = strata_format::Manifest::new("test");
        m.pages = vec!["p1".into(), "p2".into()];
        m.thumbnails.insert("p1".into(), "thumbs/p1.png".into());
        let d = strata_format::Document {
            manifest: m,
            doc: vec![0],
            files: BTreeMap::from([("thumbs/p1.png".into(), vec![1, 2, 3])]),
        };
        let p = dir.join(name);
        let b = strata_format::write(std::io::Cursor::new(Vec::new()), &d)
            .unwrap()
            .into_inner();
        std::fs::write(&p, b).unwrap();
        s(&p)
    }

    #[test]
    fn folder_template_round_trips_in_sidecar() {
        let t = root();
        let r = &t.0;
        let sub = mkdir(r, &s(r), "Maths").unwrap();
        set_folder_template(r, &sub, Some("grid".into())).unwrap();
        let lib = scan(r).unwrap();
        assert_eq!(lib.folders[0].template.as_deref(), Some("grid"));
    }

    #[test]
    fn clearing_template_removes_key() {
        let t = root();
        let r = &t.0;
        let sub = mkdir(r, &s(r), "Maths").unwrap();
        set_folder_template(r, &sub, Some("grid".into())).unwrap();
        set_folder_template(r, &sub, None).unwrap();
        assert!(!Path::new(&sub).join(SIDECAR).exists());
        assert_eq!(scan(r).unwrap().folders[0].template, None);
    }

    #[test]
    fn scans_folders_and_notes_skipping_hidden() {
        let t = root();
        let r = &t.0;
        let sub = mkdir(r, &s(r), "School").unwrap();
        note(r, "A.strata");
        note(Path::new(&sub), "B.strata");
        std::fs::write(r.join("readme.txt"), "x").unwrap();
        std::fs::create_dir(r.join(".hidden")).unwrap();
        let lib = scan(r).unwrap();
        assert_eq!(lib.folders.len(), 1);
        assert_eq!(lib.folders[0].name, "School");
        assert_eq!(lib.notes.len(), 2);
        let b = lib.notes.iter().find(|n| n.title == "B").unwrap();
        assert_eq!(b.folder, sub);
        assert_eq!(b.pages, 2);
        assert_eq!(b.thumb.as_deref(), Some("thumbs/p1.png"));
        assert_eq!(entry(r, &b.path, "thumbs/p1.png").unwrap(), vec![1, 2, 3]);
    }

    #[test]
    fn meta_follows_renames_and_moves() {
        let t = root();
        let r = &t.0;
        let a = note(r, "A.strata");
        set_note(r, &a, Some(true), Some(vec!["math".into(), " ".into()])).unwrap();
        let a = rename(r, &a, "Algebra").unwrap();
        assert!(a.ends_with("Algebra.strata"));
        let sub = mkdir(r, &s(r), "School").unwrap();
        let moved = move_to(r, std::slice::from_ref(&a), &sub).unwrap();
        let lib = scan(r).unwrap();
        let n = &lib.notes[0];
        assert_eq!(n.path, moved[0].1);
        assert!(n.meta.pinned);
        assert_eq!(n.meta.tags, vec!["math"]);
        assert!(!r.join(SIDECAR).exists(), "empty sidecar removed");
    }

    #[test]
    fn notes_may_share_a_title() {
        let t = root();
        let r = &t.0;
        let a = rename(r, &note(r, "A.strata"), "Same").unwrap();
        let b = rename(r, &note(r, "B.strata"), "Same").unwrap();
        assert!(b.ends_with("Same 2.strata"));
        let titles = || -> Vec<String> {
            let lib = scan(r).unwrap();
            lib.notes.into_iter().map(|n| n.title).collect()
        };
        assert_eq!(titles(), ["Same", "Same"]);
        // Moving both keeps the titles, and the number starts over instead of piling up.
        let sub = mkdir(r, &s(r), "Sub").unwrap();
        let moved = move_to(r, &[b, a], &sub).unwrap();
        assert!(moved[0].1.ends_with("Same.strata") && moved[1].1.ends_with("Same 2.strata"));
        assert_eq!(titles(), ["Same", "Same"]);
        // A bin round trip too; the content is untouched.
        trash(r, std::slice::from_ref(&moved[1].1)).unwrap();
        restore(r, &[trash_list(r).unwrap()[0].id.clone()]).unwrap();
        assert_eq!(titles(), ["Same", "Same"]);
        assert_eq!(entry(r, &moved[1].1, "thumbs/p1.png").unwrap(), [1, 2, 3]);
        // Asking for a number shows it.
        rename(r, &moved[1].1, "Same 2").unwrap();
        assert_eq!(titles(), ["Same 2", "Same"]);
    }

    #[test]
    fn names_never_overwrite() {
        let t = root();
        let r = &t.0;
        note(r, "A.strata");
        let b = note(r, "B.strata");
        assert!(rename(r, &b, "A").unwrap().ends_with("A 2.strata"));
        assert!(mkdir(r, &s(r), "x/../..").unwrap().starts_with(&s(r)));
    }

    #[test]
    fn refuses_paths_outside_the_root() {
        let t = root();
        let r = &t.0;
        let outside = s(&r.parent().unwrap().join("elsewhere.strata"));
        assert!(trash(r, &[outside]).is_err());
        assert!(rename(r, &s(&r.join("..").join("x.strata")), "y").is_err());
        assert!(rename(r, &s(r), "y").is_err());
        assert!(purge(r, &["../x".into()]).is_err());
    }

    #[test]
    fn trash_restores_with_meta_and_purges() {
        let t = root();
        let r = &t.0;
        let sub = mkdir(r, &s(r), "School").unwrap();
        let a = note(Path::new(&sub), "A.strata");
        set_note(r, &a, Some(true), None).unwrap();
        trash(r, &[a.clone(), sub.clone()]).unwrap();
        assert!(scan(r).unwrap().folders.is_empty());
        let bin = trash_list(r).unwrap();
        assert_eq!(bin.len(), 2);
        // Restoring the note alone recreates its folder.
        let note_id = bin.iter().find(|x| !x.is_dir).unwrap().id.clone();
        assert_eq!(restore(r, &[note_id]).unwrap(), vec![a.clone()]);
        assert!(scan(r).unwrap().notes[0].meta.pinned);
        // The folder comes back beside it under a free name.
        let dir_id = trash_list(r).unwrap()[0].id.clone();
        assert!(restore(r, &[dir_id]).unwrap()[0].ends_with("School 2"));
        trash(r, &[a]).unwrap();
        let id = trash_list(r).unwrap()[0].id.clone();
        purge(r, &[id]).unwrap();
        assert!(trash_list(r).unwrap().is_empty());
    }
}
