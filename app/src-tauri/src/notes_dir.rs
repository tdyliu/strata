//! Where the notes folder lives, and moving it (phase 7: out of OneDrive-redirected Documents).

use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// What happened when the notes folder was asked to move.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum MoveOutcome {
    /// Nothing to move: the old folder is missing or empty.
    Nothing,
    Moved {
        from: PathBuf,
        to: PathBuf,
    },
    /// The target already holds files, so nothing moved and the old folder stays in use.
    TargetNotEmpty {
        kept: PathBuf,
    },
}

/// Left in the old folder so a user browsing there finds the notes.
pub const MOVED_NOTE: &str = "MOVED-TO.txt";

/// `<app_config_dir>/notes-dir.json`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Config {
    /// The user's choice, or the folder kept after a refused move; None = the default.
    #[serde(default)]
    pub path: Option<PathBuf>,
    /// The one-time move out of `Documents/Strata` has run.
    #[serde(default)]
    pub migrated: bool,
}

/// The notes folder in use, and the startup move's outcome (handed to the UI once).
pub struct NotesRoot {
    pub dir: std::sync::Mutex<PathBuf>,
    pub moved: std::sync::Mutex<Option<MoveOutcome>>,
}

fn config_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("notes-dir.json"))
}

pub fn load_config(app: &tauri::AppHandle) -> Config {
    config_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save_config(app: &tauri::AppHandle, c: &Config) -> io::Result<()> {
    let p = config_path(app).ok_or_else(|| io::Error::other("no config dir"))?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d)?;
    }
    std::fs::write(p, serde_json::to_vec(c).map_err(io::Error::other)?)
}

/// Resolves the notes folder at launch, running the one-time move out of `Documents/Strata` on desktop.
pub fn startup(app: &tauri::AppHandle) -> NotesRoot {
    use tauri::Manager;
    let path = app.path();
    #[cfg(mobile)]
    let (dir, moved) = (path.app_data_dir().unwrap_or_default().join("Notes"), None);
    #[cfg(desktop)]
    let (dir, moved) = {
        let mut c = load_config(app);
        let default = path.home_dir().unwrap_or_default().join("Strata");
        let mut moved = None;
        if !c.migrated
            && let Ok(docs) = path.document_dir()
        {
            let target = c.path.clone().unwrap_or_else(|| default.clone());
            match migrate(&docs.join("Strata"), &target) {
                Ok(MoveOutcome::TargetNotEmpty { kept }) => {
                    c.path = Some(kept.clone());
                    moved = Some(MoveOutcome::TargetNotEmpty { kept });
                }
                Ok(MoveOutcome::Nothing) => {}
                Ok(m) => moved = Some(m),
                Err(e) => {
                    // Leave everything where it is and try again next launch.
                    eprintln!("notes folder move failed: {e}");
                    return NotesRoot {
                        dir: docs.join("Strata").into(),
                        moved: None.into(),
                    };
                }
            }
            c.migrated = true;
            let _ = save_config(app, &c);
        }
        (c.path.unwrap_or(default), moved)
    };
    NotesRoot {
        dir: dir.into(),
        moved: moved.into(),
    }
}

/// Moves the notes folder `old` to `new`. A non-empty `new` is never merged into.
pub fn migrate(old: &Path, new: &Path) -> io::Result<MoveOutcome> {
    migrate_with(old, new, |a, b| std::fs::rename(a, b))
}

/// `migrate` with the rename injectable: a failing rename (another volume) copies, then deletes.
fn migrate_with(
    old: &Path,
    new: &Path,
    rename: impl Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<MoveOutcome> {
    if !has_content(old)? {
        return Ok(MoveOutcome::Nothing);
    }
    if has_content(new)? {
        return Ok(MoveOutcome::TargetNotEmpty {
            kept: old.to_path_buf(),
        });
    }
    if new.exists() {
        std::fs::remove_dir(new)?; // empty, checked above
    }
    if let Some(parent) = new.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if rename(old, new).is_err() {
        copy_tree(old, new)?;
        std::fs::remove_dir_all(old)?;
    }
    std::fs::create_dir_all(old)?;
    std::fs::write(
        old.join(MOVED_NOTE),
        format!("Strata moved your notes to:\n{}\n", new.display()),
    )?;
    Ok(MoveOutcome::Moved {
        from: old.to_path_buf(),
        to: new.to_path_buf(),
    })
}

/// True when `dir` holds anything but the moved-to note.
fn has_content(dir: &Path) -> io::Result<bool> {
    match std::fs::read_dir(dir) {
        Ok(entries) => {
            for e in entries {
                if e?.file_name() != MOVED_NOTE {
                    return Ok(true);
                }
            }
            Ok(false)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn copy_tree(from: &Path, to: &Path) -> io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let dest = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_tree(&e.path(), &dest)?;
        } else {
            std::fs::copy(e.path(), dest)?;
        }
    }
    Ok(())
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
    fn tmp(tag: &str) -> Tmp {
        let n = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!("strata-nd-{tag}-{n}"));
        std::fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }

    #[test]
    fn moves_tree_with_hidden_files() {
        let t = tmp("move");
        let old = t.0.join("Documents/Strata");
        let new = t.0.join("home/Strata");
        std::fs::create_dir_all(old.join("Work/.trash")).unwrap();
        std::fs::write(old.join("a.strata"), b"a").unwrap();
        std::fs::write(old.join("Work/.strata-folder.json"), b"{}").unwrap();
        std::fs::write(old.join("Work/.trash/x"), b"x").unwrap();
        let r = migrate(&old, &new).unwrap();
        assert_eq!(
            r,
            MoveOutcome::Moved {
                from: old.clone(),
                to: new.clone()
            }
        );
        assert_eq!(std::fs::read(new.join("a.strata")).unwrap(), b"a");
        assert!(
            new.join("Work/.strata-folder.json").is_file() && new.join("Work/.trash/x").is_file()
        );
        let note = std::fs::read_to_string(old.join(MOVED_NOTE)).unwrap();
        assert!(note.contains(&new.to_string_lossy().into_owned()));
        assert!(!old.join("a.strata").exists());
    }

    #[test]
    fn missing_old_dir_is_nothing() {
        let t = tmp("missing");
        assert_eq!(
            migrate(&t.0.join("nope"), &t.0.join("new")).unwrap(),
            MoveOutcome::Nothing
        );
    }

    #[test]
    fn already_moved_folder_is_nothing() {
        let t = tmp("again");
        let old = t.0.join("old");
        std::fs::create_dir_all(&old).unwrap();
        std::fs::write(old.join(MOVED_NOTE), b"moved").unwrap();
        assert_eq!(
            migrate(&old, &t.0.join("new")).unwrap(),
            MoveOutcome::Nothing
        );
    }

    #[test]
    fn non_empty_target_is_kept() {
        let t = tmp("busy");
        let (old, new) = (t.0.join("old"), t.0.join("new"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(old.join("a.strata"), b"a").unwrap();
        std::fs::write(new.join("b.strata"), b"b").unwrap();
        assert_eq!(
            migrate(&old, &new).unwrap(),
            MoveOutcome::TargetNotEmpty { kept: old.clone() }
        );
        assert!(old.join("a.strata").is_file() && !new.join("a.strata").exists());
    }

    #[test]
    fn empty_target_dir_is_fine() {
        let t = tmp("emptynew");
        let (old, new) = (t.0.join("old"), t.0.join("new"));
        std::fs::create_dir_all(&old).unwrap();
        std::fs::create_dir_all(&new).unwrap();
        std::fs::write(old.join("a.strata"), b"a").unwrap();
        assert!(matches!(
            migrate(&old, &new).unwrap(),
            MoveOutcome::Moved { .. }
        ));
        assert!(new.join("a.strata").is_file());
    }

    #[test]
    fn cross_volume_falls_back_to_copy_then_delete() {
        let t = tmp("xvol");
        let (old, new) = (t.0.join("old"), t.0.join("new"));
        std::fs::create_dir_all(old.join("sub")).unwrap();
        std::fs::write(old.join("sub/a.strata"), b"a").unwrap();
        let fail = |_: &Path, _: &Path| Err(io::Error::other("cross-device link"));
        assert!(matches!(
            migrate_with(&old, &new, fail).unwrap(),
            MoveOutcome::Moved { .. }
        ));
        assert_eq!(std::fs::read(new.join("sub/a.strata")).unwrap(), b"a");
        assert!(!old.join("sub").exists() && old.join(MOVED_NOTE).is_file());
    }
}
