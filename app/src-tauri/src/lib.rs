use std::collections::BTreeMap;
use std::io::Cursor;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use strata_format::{Document, Manifest};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

mod brushlib;
mod lan_signal;
mod library;
mod notes_dir;
mod sign_in;
mod sync;
mod updates;

/// Emitted with `Vec<String>` when the OS asks a running app to open files.
const OPEN_EVENT: &str = "open-paths";

/// The Windows accent colour as "#RRGGBB", or "" where there is none (other systems, or unreadable).
#[tauri::command]
fn system_accent() -> String {
    #[cfg(windows)]
    {
        use winreg::{RegKey, enums::HKEY_CURRENT_USER};
        // Stored as 0xAABBGGRR.
        if let Ok(v) = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey(r"Software\Microsoft\Windows\DWM")
            .and_then(|k| k.get_value::<u32, _>("AccentColor"))
        {
            return format!(
                "#{:02X}{:02X}{:02X}",
                v & 0xFF,
                (v >> 8) & 0xFF,
                (v >> 16) & 0xFF
            );
        }
    }
    String::new()
}

#[tauri::command]
fn format_info() -> (String, u32) {
    (
        strata_format::EXTENSION.to_owned(),
        strata_format::FORMAT_VERSION,
    )
}

/// IPC framing for documents, both ways: `[u32 LE header length][header JSON][doc][files...]`.
/// Raw bytes avoid encoding a multi-megabyte Yjs state as a JSON number array.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    path: Option<String>,
    manifest: Manifest,
    doc: usize,
    /// The doc is raw deflate, for the webview to inflate (cheaper than sending it inflated).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    deflated: bool,
    /// Name and length of each file after the doc, in order.
    files: Vec<(String, usize)>,
}

fn frame(d: Document, deflated: bool) -> Result<Vec<u8>, String> {
    let header = Header {
        path: None,
        doc: d.doc.len(),
        deflated,
        files: d.files.iter().map(|(k, v)| (k.clone(), v.len())).collect(),
        manifest: d.manifest,
    };
    let h = serde_json::to_vec(&header).map_err(err)?;
    let mut out = Vec::with_capacity(
        4 + h.len() + header.doc + d.files.values().map(Vec::len).sum::<usize>(),
    );
    out.extend((h.len() as u32).to_le_bytes());
    out.extend(h);
    out.extend(d.doc);
    d.files.into_values().for_each(|v| out.extend(v));
    Ok(out)
}

fn unframe(b: &[u8]) -> Result<(Option<String>, Document), String> {
    let take = |from: usize, len: usize| b.get(from..from + len).ok_or("truncated document frame");
    let hlen = u32::from_le_bytes(take(0, 4)?.try_into().unwrap()) as usize;
    let h: Header = serde_json::from_slice(take(4, hlen)?).map_err(err)?;
    let mut at = 4 + hlen;
    let doc = take(at, h.doc)?.to_vec();
    at += h.doc;
    let mut files = BTreeMap::new();
    for (name, len) in h.files {
        files.insert(name, take(at, len)?.to_vec());
        at += len;
    }
    Ok((
        h.path,
        Document {
            manifest: h.manifest,
            doc,
            files,
        },
    ))
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Reads a `.strata` file: a path, or a `content://` URI on Android.
#[tauri::command]
async fn open_document(app: AppHandle, path: String) -> Result<Response, String> {
    let bytes = app
        .fs()
        .read(FilePath::from_str(&path).unwrap())
        .map_err(err)?;
    let (doc, deflated) = strata_format::read_packed(Cursor::new(bytes)).map_err(err)?;
    Ok(Response::new(frame(doc, deflated)?))
}

fn pack_size_ok(len: u64) -> bool {
    len <= strata_format::MAX_PACK_FILE
}

/// Moves an unreadable brush library aside so the app can start a fresh one.
#[tauri::command]
fn brushlib_backup(app: AppHandle) -> Result<(), String> {
    brushlib::backup(&brushlib_dir(&app)?).map(|_| ())
}

/// A command's byte payload. Desktop sends it raw; Android has no raw IPC channel,
/// so Tauri sends a `Uint8Array` there as a JSON array of numbers.
fn body_bytes(body: &InvokeBody) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    match body {
        InvokeBody::Raw(b) => Ok(b.into()),
        InvokeBody::Json(serde_json::Value::Array(a)) => a
            .iter()
            .map(|v| v.as_u64().filter(|&n| n <= 255).map(|n| n as u8))
            .collect::<Option<Vec<u8>>>()
            .map(Into::into)
            .ok_or_else(|| "expected bytes".into()),
        _ => Err("expected bytes".into()),
    }
}

/// Writes a `.strata` file. Plain paths are replaced atomically (temp file, then rename),
/// so a crash mid-save never leaves a half-written note.
#[tauri::command]
async fn save_document(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let body = body_bytes(request.body())?;
    let (path, doc) = unframe(&body)?;
    let path = path.ok_or("no path")?;
    let bytes = strata_format::write(Cursor::new(Vec::new()), &doc)
        .map_err(err)?
        .into_inner();
    write_file(&app, &path, &bytes)
}

/// Writes `<name>.strata-tmp` beside the target, then renames it over the target,
/// so a failed write never touches the original.
fn write_atomic(p: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = p.with_extension("strata-tmp");
    std::fs::write(&tmp, bytes).map_err(err)?;
    std::fs::rename(&tmp, p).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        err(e)
    })
}

/// Writes a picked file: plain paths atomically (temp file, then rename), URIs through the fs plugin.
fn write_file(app: &AppHandle, path: &str, bytes: &[u8]) -> Result<(), String> {
    match FilePath::from_str(path).unwrap() {
        FilePath::Path(p) => write_atomic(&p, bytes),
        uri => {
            let mut opts = OpenOptions::new();
            opts.write(true).truncate(true).create(true);
            let mut f = app.fs().open(uri, opts).map_err(err)?;
            std::io::Write::write_all(&mut f, bytes).map_err(err)
        }
    }
}

/// `[u32 LE path length][path UTF-8][bytes]`, the body of `write_bytes`.
fn unframe_bytes(b: &[u8]) -> Result<(String, &[u8]), String> {
    let n = u32::from_le_bytes(b.get(..4).ok_or("short body")?.try_into().unwrap()) as usize;
    let path = b.get(4..4 + n).ok_or("short body")?;
    Ok((String::from_utf8(path.to_vec()).map_err(err)?, &b[4 + n..]))
}

/// Reads any file (a PDF, an image, an export's source): a path, or a `content://` URI on Android.
#[tauri::command]
async fn read_bytes(app: AppHandle, path: String) -> Result<Response, String> {
    let bytes = app
        .fs()
        .read(FilePath::from_str(&path).unwrap())
        .map_err(err)?;
    Ok(Response::new(bytes))
}

/// Writes any file whole (a PDF, an export), atomically for plain paths.
#[tauri::command]
async fn write_bytes(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let body = body_bytes(request.body())?;
    let (path, data) = unframe_bytes(&body)?;
    write_file(&app, &path, data)
}

#[derive(Deserialize)]
struct ZipHeader {
    path: String,
    /// Name, length and whether to store it uncompressed, in write order.
    entries: Vec<(String, usize, bool)>,
}

/// Builds a zip from a framed body: `[u32 LE header length][header JSON][entry bytes in order]`.
fn zip_from_frame(b: &[u8]) -> Result<(String, Vec<u8>), String> {
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    let hlen = u32::from_le_bytes(b.get(..4).ok_or("short body")?.try_into().unwrap()) as usize;
    let h: ZipHeader =
        serde_json::from_slice(b.get(4..4 + hlen).ok_or("short body")?).map_err(err)?;
    let mut z = zip::ZipWriter::new(Cursor::new(Vec::new()));
    let mut at = 4 + hlen;
    for (name, len, stored) in h.entries {
        let data = b.get(at..at + len).ok_or("short body")?;
        at += len;
        let method = if stored {
            zip::CompressionMethod::Stored
        } else {
            zip::CompressionMethod::Deflated
        };
        z.start_file(
            name,
            SimpleFileOptions::default().compression_method(method),
        )
        .map_err(err)?;
        z.write_all(data).map_err(err)?;
    }
    Ok((h.path, z.finish().map_err(err)?.into_inner()))
}

/// Writes a zip-based export (OpenRaster) from its entries.
#[tauri::command]
async fn write_zip(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let body = body_bytes(request.body())?;
    let (path, zip) = zip_from_frame(&body)?;
    write_file(&app, &path, &zip)
}

/// Untitled notes autosave here, so a crash or a closed window loses nothing.
#[tauri::command]
fn recovery_dir(app: AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(err)?.join("recovery");
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir.to_string_lossy().into_owned())
}

/// `.strata` files left in the recovery folder by a previous session.
#[tauri::command]
fn list_recovery(app: AppHandle) -> Result<Vec<String>, String> {
    let dir = recovery_dir(app)?;
    let mut out: Vec<String> = std::fs::read_dir(dir)
        .map_err(err)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x == strata_format::EXTENSION))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    out.sort();
    Ok(out)
}

/// Deletes a recovery file. Refuses anything outside the recovery folder.
#[tauri::command]
fn discard_recovery(app: AppHandle, path: String) -> Result<(), String> {
    let dir = std::path::PathBuf::from(recovery_dir(app)?);
    let p = std::path::PathBuf::from(&path);
    if p.parent() != Some(dir.as_path()) {
        return Err("not a recovery file".into());
    }
    match std::fs::remove_file(p) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(err(e)),
        _ => Ok(()),
    }
}

/// Where notes go unless the user picks a place: `~/Strata` (or the folder chosen in settings),
/// app storage on Android. Resolved once at launch by `notes_dir::startup`.
fn notes_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .state::<notes_dir::NotesRoot>()
        .dir
        .lock()
        .unwrap()
        .clone();
    std::fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

#[tauri::command]
fn notes_dir_get(app: AppHandle) -> Result<String, String> {
    Ok(notes_dir(&app)?.to_string_lossy().into_owned())
}

/// The launch-time move's outcome, handed out once so the UI can remap tabs and say what happened.
#[tauri::command]
fn notes_move_result(root: tauri::State<notes_dir::NotesRoot>) -> Option<notes_dir::MoveOutcome> {
    root.moved.lock().unwrap().take()
}

/// Moves the notes folder to `path` (never into a folder that already holds files) and uses it.
#[tauri::command]
fn notes_dir_set(app: AppHandle, path: String) -> Result<notes_dir::MoveOutcome, String> {
    let root = app.state::<notes_dir::NotesRoot>();
    let old = root.dir.lock().unwrap().clone();
    let new = std::path::PathBuf::from(path);
    if new == old {
        return Ok(notes_dir::MoveOutcome::Nothing);
    }
    let r = notes_dir::migrate(&old, &new).map_err(err)?;
    if !matches!(r, notes_dir::MoveOutcome::TargetNotEmpty { .. }) {
        *root.dir.lock().unwrap() = new.clone();
        let c = notes_dir::Config {
            path: Some(new),
            ..notes_dir::load_config(&app)
        };
        notes_dir::save_config(&app, &c).map_err(err)?;
    }
    Ok(r)
}

/// A path for a new note titled `title` ("Trip.strata", "Trip 2.strata", ...): in `folder`
/// (a library folder) if given and still there, else in the notes folder. With `replace`, a
/// note already named `title` moves to the bin and its name is reused.
#[tauri::command]
fn new_note_path(
    app: AppHandle,
    title: String,
    folder: Option<String>,
    replace: Option<bool>,
) -> Result<String, String> {
    let root = notes_dir(&app)?;
    Ok(note_path(&root, &title, folder, replace.unwrap_or(false))?
        .to_string_lossy()
        .into_owned())
}

fn note_path(
    root: &std::path::Path,
    title: &str,
    folder: Option<String>,
    replace: bool,
) -> Result<std::path::PathBuf, String> {
    let dir = folder
        .and_then(|f| library::folder_in(root, &f))
        .unwrap_or_else(|| root.to_path_buf());
    let first = dir.join(format!(
        "{}.{}",
        strata_format::file_stem(title),
        strata_format::EXTENSION
    ));
    if replace && first.is_file() {
        library::trash(root, &[first.to_string_lossy().into_owned()]).map_err(|e| e.to_string())?;
        return Ok(first);
    }
    Ok(free_name(&dir, title))
}

fn free_name(dir: &std::path::Path, title: &str) -> std::path::PathBuf {
    let base = strata_format::file_stem(title);
    (1..)
        .map(|n| match n {
            1 => dir.join(format!("{base}.{}", strata_format::EXTENSION)),
            n => dir.join(format!("{base} {n}.{}", strata_format::EXTENSION)),
        })
        .find(|p| !p.exists())
        .unwrap()
}

// ---- brush library (see brushlib.rs) ----

fn brushlib_dir(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(err)?.join("brushes"))
}

#[tauri::command]
fn brushlib_load(app: AppHandle) -> Result<Option<String>, String> {
    brushlib::load(&brushlib_dir(&app)?)
}

#[tauri::command]
fn brushlib_save(app: AppHandle, json: String) -> Result<(), String> {
    brushlib::save(&brushlib_dir(&app)?, &json)
}

/// Raw image bytes; the name (sha-256 hex) comes in the `sha` header.
#[tauri::command]
fn brushlib_put_asset(app: AppHandle, request: Request<'_>) -> Result<(), String> {
    let body = body_bytes(request.body())?;
    let (sha, png) = brushlib::split_asset(&body)?;
    brushlib::put_asset(&brushlib_dir(&app)?, sha, png)
}

#[tauri::command]
fn brushlib_get_asset(app: AppHandle, sha: String) -> Result<Response, String> {
    Ok(Response::new(brushlib::get_asset(
        &brushlib_dir(&app)?,
        &sha,
    )?))
}

/// Reads a brush pack, stores its images in the brush library, and returns its `pack.json`.
#[tauri::command]
async fn brushpack_import(app: AppHandle, path: String) -> Result<String, String> {
    // A plain path is measured first, so a huge file is refused before it is read into memory.
    if let Ok(m) = std::fs::metadata(&path)
        && !pack_size_ok(m.len())
    {
        return Err("brush pack is larger than 64 MB".into());
    }
    let bytes = app
        .fs()
        .read(FilePath::from_str(&path).unwrap())
        .map_err(err)?;
    if !pack_size_ok(bytes.len() as u64) {
        return Err("brush pack is larger than 64 MB".into());
    }
    let (json, assets) = strata_format::read_pack(&bytes).map_err(err)?;
    let dir = brushlib_dir(&app)?;
    for (sha, png) in &assets {
        brushlib::put_asset(&dir, sha, png)?;
    }
    Ok(json)
}

/// Writes a brush pack from `pack.json` and the named library images.
#[tauri::command]
async fn brushpack_export(
    app: AppHandle,
    path: String,
    json: String,
    assets: Vec<String>,
) -> Result<(), String> {
    let dir = brushlib_dir(&app)?;
    let assets = assets
        .into_iter()
        .map(|sha| Ok((sha.clone(), brushlib::get_asset(&dir, &sha)?)))
        .collect::<Result<Vec<_>, String>>()?;
    write_file(
        &app,
        &path,
        &strata_format::write_pack(&json, &assets).map_err(err)?,
    )
}

// ---- library (see library.rs) ----

#[tauri::command]
async fn library_scan(app: AppHandle) -> Result<library::Library, String> {
    library::scan(&notes_dir(&app)?)
}

/// A thumbnail (or other stored entry) of a note, as raw bytes.
#[tauri::command]
async fn library_entry(app: AppHandle, path: String, name: String) -> Result<Response, String> {
    Ok(Response::new(library::entry(
        &notes_dir(&app)?,
        &path,
        &name,
    )?))
}

#[tauri::command]
fn library_mkdir(app: AppHandle, parent: String, name: String) -> Result<String, String> {
    library::mkdir(&notes_dir(&app)?, &parent, &name)
}

#[tauri::command]
fn library_rename(app: AppHandle, path: String, name: String) -> Result<String, String> {
    let root = notes_dir(&app)?;
    let to = library::rename(&root, &path, &name)?;
    sync::moved(&app, &root, &[(path, to.clone())]);
    Ok(to)
}

#[tauri::command]
fn library_move(
    app: AppHandle,
    paths: Vec<String>,
    dest: String,
) -> Result<Vec<(String, String)>, String> {
    let root = notes_dir(&app)?;
    let pairs = library::move_to(&root, &paths, &dest)?;
    sync::moved(&app, &root, &pairs);
    Ok(pairs)
}

#[tauri::command]
fn library_set_note(
    app: AppHandle,
    path: String,
    pinned: Option<bool>,
    tags: Option<Vec<String>>,
) -> Result<(), String> {
    library::set_note(&notes_dir(&app)?, &path, pinned, tags)
}

#[tauri::command]
fn library_set_color(app: AppHandle, path: String, color: Option<String>) -> Result<(), String> {
    library::set_folder_color(&notes_dir(&app)?, &path, color)
}

#[tauri::command]
fn library_set_template(
    app: AppHandle,
    path: String,
    template: Option<String>,
) -> Result<(), String> {
    library::set_folder_template(&notes_dir(&app)?, &path, template)
}

#[tauri::command]
fn library_trash(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
    library::trash(&notes_dir(&app)?, &paths)
}

#[tauri::command]
fn library_bin(app: AppHandle) -> Result<Vec<library::Trashed>, String> {
    library::trash_list(&notes_dir(&app)?)
}

#[tauri::command]
fn library_restore(app: AppHandle, ids: Vec<String>) -> Result<Vec<String>, String> {
    library::restore(&notes_dir(&app)?, &ids)
}

#[tauri::command]
fn library_purge(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    library::purge(&notes_dir(&app)?, &ids)
}

/// Files macOS asked to open before the page was listening.
#[derive(Default)]
struct Pending(std::sync::Mutex<Vec<String>>);

/// Files the app was launched with ("Open with", double-click).
#[tauri::command]
fn startup_paths(pending: tauri::State<Pending>) -> Vec<String> {
    let mut out = file_args(std::env::args().skip(1));
    out.append(&mut pending.0.lock().unwrap());
    out
}

fn file_args(args: impl IntoIterator<Item = String>) -> Vec<String> {
    args.into_iter()
        .filter(|a| !a.starts_with('-') && std::path::Path::new(a).is_file())
        .collect()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut builder = tauri::Builder::default();
    #[cfg(desktop)]
    {
        // Must be the first plugin: a second launch hands its files to this window as new tabs.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let _ = app.emit(OPEN_EVENT, file_args(args.into_iter().skip(1)));
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
        }));
        builder = builder.plugin(tauri_plugin_updater::Builder::new().build());
    }
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_strata_secrets::init())
        .plugin(tauri_plugin_strata_updater::init())
        .manage(Pending::default())
        .manage(updates::Updates::default())
        .setup(|app| {
            let root = notes_dir::startup(app.handle());
            app.manage(root);
            app.manage(sign_in::Waiting::default());
            app.manage(sync::SyncService::start(app.handle()));
            #[cfg(mobile)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let h = app.handle().clone();
                app.deep_link().on_open_url(move |e| {
                    for u in e.urls() {
                        h.state::<sign_in::Waiting>().reply(u.as_str());
                    }
                });
            }
            app.manage(lan_signal::LanState::default());
            // Installers register strata:// links; a dev or portable build registers itself at launch.
            #[cfg(desktop)]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                let _ = app.deep_link().register_all();
                // The window starts hidden (no white native frame on a dark launch); on_page_load shows it.
                // Fallback in case the page never finishes loading.
                let h = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    if let Some(w) = h.get_webview_window("main") {
                        let _ = w.show();
                    }
                });
            }
            Ok(())
        })
        .on_page_load(|webview, payload| {
            // app.html's inline script has painted the theme background by now.
            if payload.event() == tauri::webview::PageLoadEvent::Finished {
                let _ = webview.window().show();
            }
        })
        .invoke_handler(tauri::generate_handler![
            format_info,
            system_accent,
            lan_signal::lan_signal_start,
            lan_signal::lan_signal_stop,
            updates::update_check,
            #[cfg(desktop)]
            updates::desktop::update_download,
            #[cfg(desktop)]
            updates::desktop::update_install,
            #[cfg(desktop)]
            updates::desktop::update_metered,
            #[cfg(mobile)]
            updates::android::update_download,
            #[cfg(mobile)]
            updates::android::update_install,
            #[cfg(mobile)]
            updates::android::update_metered,
            notes_dir_get,
            notes_dir_set,
            notes_move_result,
            sync::sync_config_get,
            sync::sync_config_set,
            sync::sync_test,
            sync::sync_sign_in,
            sync::sync_sign_in_cancel,
            sync::sync_sign_out,
            sync::sync_set_folder,
            sync::sync_set_note,
            sync::sync_scope,
            sync::sync_status,
            sync::sync_set_open,
            sync::sync_saved,
            sync::sync_now,
            sync::share_keys_get,
            sync::share_keys_add,
            sync::device_label,
            open_document,
            save_document,
            read_bytes,
            write_bytes,
            write_zip,
            recovery_dir,
            list_recovery,
            discard_recovery,
            new_note_path,
            startup_paths,
            brushlib_load,
            brushlib_save,
            brushlib_put_asset,
            brushlib_backup,
            brushlib_get_asset,
            brushpack_import,
            brushpack_export,
            library_scan,
            library_entry,
            library_mkdir,
            library_rename,
            library_move,
            library_set_note,
            library_set_color,
            library_set_template,
            library_trash,
            library_bin,
            library_restore,
            library_purge
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {
            // macOS delivers "Open with" as an event, not argv.
            #[cfg(any(target_os = "macos", target_os = "ios"))]
            if let tauri::RunEvent::Opened { urls } = _event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| u.to_file_path().ok())
                    .map(|p| p.to_string_lossy().into_owned())
                    .collect();
                _app.state::<Pending>()
                    .0
                    .lock()
                    .unwrap()
                    .extend(paths.iter().cloned());
                let _ = _app.emit(OPEN_EVENT, paths);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes_frame(path: &str, data: &[u8]) -> Vec<u8> {
        let mut b = (path.len() as u32).to_le_bytes().to_vec();
        b.extend_from_slice(path.as_bytes());
        b.extend_from_slice(data);
        b
    }

    #[test]
    fn write_bytes_frame_round_trips() {
        let b = bytes_frame("C:/a/b.pdf", b"%PDF-1.7");
        let (p, d) = unframe_bytes(&b).unwrap();
        assert_eq!((p.as_str(), d), ("C:/a/b.pdf", &b"%PDF-1.7"[..]));
        assert!(unframe_bytes(&[9, 0, 0, 0, b'a']).is_err());
    }

    #[test]
    fn atomic_write_keeps_original_on_failure() {
        let dir = std::env::temp_dir().join(format!("strata-atomic-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("doc.pdf");
        std::fs::write(&target, b"original").unwrap();
        // A directory where the temp file should go makes the temp write fail.
        std::fs::create_dir_all(dir.join("doc.strata-tmp")).unwrap();
        assert!(write_atomic(&target, b"new").is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"original");
        std::fs::remove_dir(dir.join("doc.strata-tmp")).unwrap();
        write_atomic(&target, b"new").unwrap();
        assert_eq!(std::fs::read(&target).unwrap(), b"new");
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn zip_frame_writes_entries_in_order() {
        let header = br#"{"path":"x.ora","entries":[["mimetype",16,true],["stack.xml",3,false]]}"#;
        let mut b = (header.len() as u32).to_le_bytes().to_vec();
        b.extend_from_slice(header);
        b.extend_from_slice(b"image/openraster");
        b.extend_from_slice(b"<a>");
        let (path, zip) = zip_from_frame(&b).unwrap();
        assert_eq!(path, "x.ora");
        let mut z = zip::ZipArchive::new(Cursor::new(zip)).unwrap();
        let first = z.by_index(0).unwrap();
        assert_eq!(&*first.name().unwrap(), "mimetype");
        assert_eq!(first.compression(), zip::CompressionMethod::Stored);
        drop(first);
        assert_eq!(&*z.by_index(1).unwrap().name().unwrap(), "stack.xml");
    }

    #[test]
    fn pack_size_is_checked_before_reading() {
        assert!(pack_size_ok(strata_format::MAX_PACK_FILE));
        assert!(!pack_size_ok(strata_format::MAX_PACK_FILE + 1));
    }

    #[test]
    fn body_bytes_accepts_raw_and_android_json_arrays() {
        assert_eq!(
            &*body_bytes(&InvokeBody::Raw(vec![1, 2, 255])).unwrap(),
            &[1, 2, 255]
        );
        // Android has no raw IPC channel: Tauri sends a Uint8Array as a JSON number array.
        let json = InvokeBody::Json(serde_json::json!([1, 2, 255]));
        assert_eq!(&*body_bytes(&json).unwrap(), &[1, 2, 255]);
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!([1, 256]))).is_err());
        assert!(body_bytes(&InvokeBody::Json(serde_json::json!({"a": 1}))).is_err());
    }

    #[test]
    fn free_name_sanitizes_and_numbers() {
        let dir = std::env::temp_dir().join(format!("strata-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = free_name(&dir, "a/b: c?");
        assert_eq!(first.file_name().unwrap(), "a-b- c-.strata");
        std::fs::write(&first, b"").unwrap();
        assert_eq!(
            free_name(&dir, "a/b: c?").file_name().unwrap(),
            "a-b- c- 2.strata"
        );
        assert_eq!(
            free_name(&dir, "  ..").file_name().unwrap(),
            "Untitled.strata"
        );
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn note_path_replace_trashes_existing() {
        let root = std::env::temp_dir().join(format!("strata-replace-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        let old = root.join("Trip.strata");
        std::fs::write(&old, b"old").unwrap();
        let got = note_path(&root, "Trip", None, true).unwrap();
        assert_eq!(got, old);
        assert!(!old.exists(), "the old note moved to the bin");
        assert_eq!(library::trash_list(&root).unwrap().len(), 1);
        assert!(!root.join("Trip 2.strata").exists());
        // Rename keeps today's behaviour.
        std::fs::write(&old, b"again").unwrap();
        assert_eq!(
            note_path(&root, "Trip", None, false).unwrap(),
            root.join("Trip 2.strata")
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn frame_roundtrips() {
        let d = Document {
            manifest: Manifest::new("0.2.0"),
            doc: vec![1, 2, 3],
            files: BTreeMap::from([
                ("snapshots/1.ysnap".into(), vec![9; 5]),
                ("thumbs/a.png".into(), vec![]),
            ]),
        };
        let (path, back) = unframe(&frame(d.clone(), false).unwrap()).unwrap();
        assert_eq!(path, None);
        assert_eq!(back, d);
        assert!(unframe(&[1, 0]).is_err());
        assert!(unframe(&frame(d, false).unwrap()[..20]).is_err());
    }
}
