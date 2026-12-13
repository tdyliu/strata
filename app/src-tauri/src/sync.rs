//! The background sync service: one thread runs `strata_sync::Engine` against the notes folder,
//! and commands and events connect it to the UI. Paths cross to the UI as absolute OS paths.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use strata_sync::{
    Engine, Event, FileStatus, OpenNotes, ProviderError, SaveSecret, ShareKey, ShareKeys,
    SyncProvider, SyncState, add_keys, load_keys,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_strata_secrets::SecretsExt;

const OPEN_EVERY: Duration = Duration::from_secs(5);
const SWEEP_EVERY: Duration = Duration::from_secs(60);

/// A cloud service the user signed in to.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Account {
    /// New with every sign-in, even to the same account, so sync compares both sides afresh: what
    /// the app may see there can have changed, and files it no longer sees must not read as deleted.
    pub id: String,
    /// Whose account it is, for the settings page.
    pub label: String,
}

/// `<app_config_dir>/sync.json`. Passwords and sign-ins are in the keychain under the service's
/// name, never here.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConfig {
    /// Which service syncs: a key of `strata_sync::registry()`.
    #[serde(default = "default_service")]
    pub service: String,
    /// Signed-in cloud services.
    #[serde(default)]
    pub accounts: BTreeMap<String, Account>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub user: String,
    #[serde(default = "default_base")]
    pub base: String,
    /// Name for revision markers and conflict copies; empty = this machine's name.
    #[serde(default)]
    pub device: String,
    #[serde(default)]
    pub enabled: bool,
    /// Filled in for the UI; not stored.
    #[serde(default, skip_deserializing)]
    pub has_password: bool,
    /// Cloud services this build can sign in to; filled in for the UI, not stored.
    #[serde(default, skip_deserializing)]
    pub offered: Vec<String>,
}

fn default_base() -> String {
    "/Strata".into()
}

fn default_service() -> String {
    WEBDAV.into()
}

const WEBDAV: &str = "webdav";

impl SyncConfig {
    /// The provider's settings, or None when it isn't set up.
    fn settings(&self) -> Option<serde_json::Value> {
        use serde_json::json;
        if self.service == WEBDAV {
            return (!self.url.trim().is_empty())
                .then(|| json!({ "url": self.url, "user": self.user, "base": self.base }));
        }
        self.accounts.get(&self.service)?;
        cloud_settings(&self.service)
    }

    /// Names the server and sign-in; sync starts afresh when it changes.
    fn account(&self) -> String {
        if self.service == WEBDAV {
            return format!("{WEBDAV} {}@{} {}", self.user, self.url, self.base);
        }
        let id = self.accounts.get(&self.service).map(|a| a.id.as_str());
        format!("{} {}", self.service, id.unwrap_or(""))
    }
}

fn cloud_settings(service: &str) -> Option<serde_json::Value> {
    let reg = crate::sign_in::registration(service)?;
    Some(serde_json::json!({
        "clientId": reg.client_id,
        "clientSecret": reg.client_secret,
        "base": default_base(),
    }))
}

/// `C:\notes` + `Work/a.strata` -> `C:\notes\Work\a.strata`.
pub fn to_abs(root: &Path, rel: &str) -> String {
    rel.split('/')
        .filter(|s| !s.is_empty())
        .fold(root.to_path_buf(), |p, s| p.join(s))
        .to_string_lossy()
        .into_owned()
}

/// The reverse of `to_abs`; None for paths outside the notes folder. The root itself is `""`.
pub fn to_rel(root: &Path, abs: &str) -> Option<String> {
    let rest = Path::new(abs).strip_prefix(root).ok()?;
    Some(
        rest.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

/// The UI event for an engine event: (event name, payload).
pub fn event_payload(root: &Path, e: &Event) -> (&'static str, serde_json::Value) {
    use serde_json::json;
    match e {
        Event::Status(p, s) => (
            "sync://status",
            json!({ "path": to_abs(root, p), "status": s }),
        ),
        Event::RemoteUpdate {
            path,
            update,
            device,
        } => (
            "sync://remote",
            json!({ "path": to_abs(root, path), "update": update, "device": device }),
        ),
        Event::Conflict { path, copy } => (
            "sync://conflict",
            json!({ "path": to_abs(root, path), "copy": to_abs(root, copy) }),
        ),
        Event::Moved {
            from, to, title, ..
        } => (
            "sync://moved",
            json!([to_abs(root, from), to_abs(root, to), title]),
        ),
        Event::Scope => ("sync://scope", json!(null)),
        Event::Keys => ("sync://keys", json!(null)),
        Event::Trashed(p) => ("sync://trashed", json!({ "path": to_abs(root, p) })),
    }
}

/// What the UI asks of the sync thread.
enum Msg {
    Now,
    Reload,
    /// Changes what syncs.
    Edit(Box<dyn FnOnce(&mut SyncState) + Send>),
    Saved(String),
}

pub struct SyncService {
    tx: Mutex<Sender<Msg>>,
    pub open: OpenNotes,
    statuses: Arc<Mutex<HashMap<String, FileStatus>>>,
}

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|d| d.join("sync.json"))
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|d| d.join("sync-state.json"))
}

pub fn load_config(app: &AppHandle) -> SyncConfig {
    config_path(app)
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn save_config(app: &AppHandle, c: &SyncConfig) -> Result<(), String> {
    let p = config_path(app).ok_or("no config folder")?;
    if let Some(d) = p.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, serde_json::to_vec_pretty(c).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

/// This device's label: the configured one, else the machine name.
pub fn label_of(app: &AppHandle) -> String {
    let d = load_config(app).device;
    if !d.trim().is_empty() {
        return d.trim().to_string();
    }
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| {
            if cfg!(target_os = "android") {
                "Android".into()
            } else {
                "this device".into()
            }
        })
}

/// Connects with `c`; a sign-in the service renews is stored, unless the user has signed in anew.
fn provider(
    app: &AppHandle,
    c: &SyncConfig,
    secret: String,
) -> Result<Box<dyn SyncProvider>, ProviderError> {
    let settings = c
        .settings()
        .ok_or_else(|| ProviderError::Parse("sync isn't set up".into()))?;
    let (a, service, account) = (app.clone(), c.service.clone(), c.accounts.get(&c.service));
    let account = account.cloned();
    let save: SaveSecret = Box::new(move |s| {
        if load_config(&a).accounts.get(&service) == account.as_ref() {
            let _ = a.secrets().set(&service, s);
        }
    });
    strata_sync::connect(&c.service, &settings, secret, save)
}

/// A user-facing line for a failed connection test.
fn explain(c: &SyncConfig, e: &ProviderError) -> String {
    match e {
        ProviderError::Auth if c.service != WEBDAV => {
            "Your sign-in has ended. Sign in again.".into()
        }
        ProviderError::Auth => "The server refused the user name or app password.".into(),
        ProviderError::Offline(m) => format!("Couldn't reach the server ({m})."),
        ProviderError::NotFound => "The server has no WebDAV folder at that address.".into(),
        e => e.to_string(),
    }
}

impl SyncService {
    pub fn start(app: &AppHandle) -> SyncService {
        let (tx, rx) = channel();
        let open = OpenNotes::default();
        let statuses = Arc::new(Mutex::new(HashMap::new()));
        let (a, o, s) = (app.clone(), open.clone(), statuses.clone());
        std::thread::Builder::new()
            .name("strata-sync".into())
            .spawn(move || run(a, rx, o, s))
            .ok();
        SyncService {
            tx: Mutex::new(tx),
            open,
            statuses,
        }
    }

    fn send(&self, m: Msg) {
        let _ = self.tx.lock().unwrap().send(m);
    }
}

/// Builds the engine when sync is set up and has a password; None otherwise.
fn engine(app: &AppHandle, root: &Path) -> Option<Engine> {
    let c = load_config(app);
    if !c.enabled {
        return None;
    }
    let secret = app.secrets().get(&c.service).ok().flatten()?;
    let mut e = Engine::new(
        root.to_path_buf(),
        state_path(app)?,
        label_of(app),
        provider(app, &c, secret).ok()?,
    );
    e.set_account(&c.account());
    let lib_root = root.to_path_buf();
    e.set_trash_local(Box::new(move |p| {
        crate::library::trash(&lib_root, &[p.to_string_lossy().into_owned()])
            .map_err(std::io::Error::other)
    }));
    Some(e)
}

fn run(
    app: AppHandle,
    rx: Receiver<Msg>,
    open: OpenNotes,
    statuses: Arc<Mutex<HashMap<String, FileStatus>>>,
) {
    let root = || crate::notes_dir(&app).unwrap_or_default();
    let mut eng = engine(&app, &root());
    let mut next_sweep = Instant::now();
    let mut next_open = Instant::now() + OPEN_EVERY;
    let mut offline = false;
    loop {
        let wake = if offline {
            next_sweep
        } else {
            next_sweep.min(next_open)
        };
        let msg = rx.recv_timeout(wake.saturating_duration_since(Instant::now()));
        let r = root();
        let mut emit = |e: Event| {
            let (name, payload) = event_payload(&r, &e);
            if let Event::Moved { from, .. } = &e {
                statuses.lock().unwrap().remove(&to_abs(&r, from));
            }
            match &e {
                Event::Status(p, s) => {
                    statuses.lock().unwrap().insert(to_abs(&r, p), s.clone());
                }
                Event::Moved {
                    from,
                    to,
                    meta: true,
                    ..
                } => {
                    let _ = crate::library::moved_by_sync(&to_abs(&r, from), &to_abs(&r, to));
                }
                _ => {}
            }
            let _ = app.emit(name, payload);
        };
        match msg {
            Err(RecvTimeoutError::Disconnected) => return,
            Ok(Msg::Reload) => {
                eng = engine(&app, &r);
                statuses.lock().unwrap().clear();
                next_sweep = Instant::now();
                offline = false;
                continue;
            }
            Ok(Msg::Edit(f)) => {
                match &mut eng {
                    Some(e) => {
                        e.edit(f);
                        statuses
                            .lock()
                            .unwrap()
                            .retain(|p, _| to_rel(&r, p).is_some_and(|p| e.state().is_synced(&p)));
                    }
                    None => {
                        if let Some(p) = state_path(&app) {
                            let mut s = SyncState::load(&p);
                            f(&mut s);
                            let _ = s.save(&p);
                        }
                    }
                }
                let _ = app.emit("sync://scope", ());
                next_sweep = Instant::now();
                continue;
            }
            Ok(Msg::Saved(rel)) => {
                if let Some(e) = &mut eng {
                    e.local_saved(&rel);
                }
                next_sweep = Instant::now();
                continue;
            }
            Ok(Msg::Now) => next_sweep = Instant::now(),
            Err(RecvTimeoutError::Timeout) => {}
        }
        let Some(e) = &mut eng else {
            let _ = app.emit("sync://swept", None::<String>);
            next_sweep = Instant::now() + SWEEP_EVERY;
            continue;
        };
        let now = Instant::now();
        let result = if now >= next_sweep {
            let mut changed = false;
            let r2 = e.sweep(&open, &mut |ev| {
                changed |= !matches!(ev, Event::Status(_, FileStatus::Syncing));
                emit(ev)
            });
            if changed {
                let _ = app.emit("sync://changed", ());
            }
            let _ = app.emit("sync://swept", r2.as_ref().err().map(|e| e.to_string()));
            next_sweep = now + SWEEP_EVERY;
            next_open = now + OPEN_EVERY;
            r2
        } else if now >= next_open {
            next_open = now + OPEN_EVERY;
            e.check_open(&open, &mut emit)
        } else {
            Ok(())
        };
        offline = matches!(result, Err(ProviderError::Offline(_)));
    }
}

// ---- commands ----

#[tauri::command]
pub fn sync_config_get(app: AppHandle) -> SyncConfig {
    let mut c = load_config(&app);
    c.has_password = matches!(app.secrets().get(WEBDAV), Ok(Some(_)));
    c.offered = strata_sync::registry()
        .iter()
        .map(|(k, _)| k.to_string())
        .filter(|k| crate::sign_in::registration(k).is_some())
        .collect();
    if c.device.is_empty() {
        c.device = label_of(&app);
    }
    c
}

/// Saves settings (and the password, when given) and restarts sync with them.
#[tauri::command]
pub fn sync_config_set(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    mut config: SyncConfig,
    password: Option<String>,
) -> Result<(), String> {
    // Sign-ins change only by signing in or out.
    config.accounts = load_config(&app).accounts;
    if config.url.trim().is_empty() {
        // No server: forget its password too.
        let _ = app.secrets().delete(WEBDAV);
    } else if let Some(p) = password.filter(|p| !p.is_empty()) {
        app.secrets().set(WEBDAV, &p)?;
    }
    save_config(&app, &config)?;
    sync.send(Msg::Reload);
    Ok(())
}

/// Connects with these settings (the stored password unless one is given) and makes the folder.
#[tauri::command]
pub async fn sync_test(
    app: AppHandle,
    config: SyncConfig,
    password: Option<String>,
) -> Result<(), String> {
    let secret = match password.filter(|p| !p.is_empty()) {
        Some(p) => p,
        None => app
            .secrets()
            .get(&config.service)?
            .ok_or("Enter the app password.")?,
    };
    tauri::async_runtime::spawn_blocking(move || {
        provider(&app, &config, secret)
            .and_then(|p| {
                p.mkdir_all("")?;
                p.list("")
            })
            .map(|_| ())
            .map_err(|e| explain(&config, &e))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Signs in to a cloud service in the browser, then syncs with it.
#[tauri::command]
pub async fn sync_sign_in(app: AppHandle, service: String) -> Result<SyncConfig, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let token = crate::sign_in::run(&app, &service)?;
        let settings = cloud_settings(&service).ok_or("sync isn't set up")?;
        // The first connection may already renew the token; keep the newest.
        let newest = Arc::new(Mutex::new(token.clone()));
        let keep = newest.clone();
        let mut c = load_config(&app);
        c.service = service.clone();
        c.enabled = true;
        let label = strata_sync::connect(
            &service,
            &settings,
            token,
            Box::new(move |s| *keep.lock().unwrap() = s.into()),
        )
        .and_then(|p| {
            p.mkdir_all("")?;
            p.account()
        })
        .map_err(|e| explain(&c, &e))?;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let account = Account {
            id: now.to_string(),
            label,
        };
        c.accounts.insert(service.clone(), account);
        save_config(&app, &c)?;
        app.secrets()
            .set(&service, newest.lock().unwrap().as_str())?;
        app.state::<SyncService>().send(Msg::Reload);
        Ok(sync_config_get(app))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn sync_sign_in_cancel(waiting: tauri::State<crate::sign_in::Waiting>) {
    waiting.cancel();
}

/// Forgets a cloud sign-in. Notes stay where they are, here and there.
#[tauri::command]
pub fn sync_sign_out(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    service: String,
) -> Result<SyncConfig, String> {
    let mut c = load_config(&app);
    c.accounts.remove(&service);
    if c.service == service {
        c.enabled = false;
    }
    save_config(&app, &c)?;
    app.secrets().delete(&service)?;
    sync.send(Msg::Reload);
    Ok(sync_config_get(app))
}

/// Turns sync on or off for one library folder (the notes folder itself for loose notes).
#[tauri::command]
pub fn sync_set_folder(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    path: String,
    on: bool,
) -> Result<(), String> {
    let rel =
        to_rel(&crate::notes_dir(&app)?, &path).ok_or("That folder isn't in the notes folder.")?;
    sync.send(Msg::Edit(Box::new(move |s| s.set_folder(&rel, on))));
    Ok(())
}

/// Turns sync on or off for one note, whatever its folder does.
#[tauri::command]
pub fn sync_set_note(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    path: String,
    on: bool,
) -> Result<(), String> {
    let rel =
        to_rel(&crate::notes_dir(&app)?, &path).ok_or("That note isn't in the notes folder.")?;
    sync.send(Msg::Edit(Box::new(move |s| s.set_note(&rel, on))));
    Ok(())
}

/// The library renamed or moved these (absolute old and new paths).
pub fn moved(app: &AppHandle, root: &Path, pairs: &[(String, String)]) {
    let pairs: Vec<_> = pairs
        .iter()
        .filter_map(|(a, b)| Some((to_rel(root, a)?, to_rel(root, b)?)))
        .filter(|(a, b)| a != b)
        .collect();
    if !pairs.is_empty() {
        app.state::<SyncService>()
            .send(Msg::Edit(Box::new(move |s| {
                pairs.iter().for_each(|(a, b)| s.moved(a, b))
            })));
    }
}

/// What syncs on this device, as absolute paths.
#[derive(Serialize)]
pub struct Scope {
    /// Sync is set up and turned on.
    enabled: bool,
    folders: Vec<String>,
    notes: Vec<String>,
    off: Vec<String>,
}

#[tauri::command]
pub fn sync_scope(app: AppHandle) -> Result<Scope, String> {
    let root = crate::notes_dir(&app)?;
    let s = state_path(&app)
        .map(|p| SyncState::load(&p))
        .unwrap_or_default();
    let c = load_config(&app);
    let abs = |v: &std::collections::BTreeSet<String>| v.iter().map(|f| to_abs(&root, f)).collect();
    Ok(Scope {
        enabled: c.enabled && c.settings().is_some(),
        folders: abs(&s.folders),
        notes: abs(&s.notes),
        off: abs(&s.off),
    })
}

#[tauri::command]
pub fn sync_status(sync: tauri::State<SyncService>) -> HashMap<String, FileStatus> {
    sync.statuses.lock().unwrap().clone()
}

/// A tab opened `path` (with its Yjs state vector) or, with `open: false`, closed it.
#[tauri::command]
pub fn sync_set_open(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    path: String,
    open: bool,
    state: Option<Vec<u8>>,
) -> Result<(), String> {
    let Some(rel) = to_rel(&crate::notes_dir(&app)?, &path) else {
        return Ok(());
    };
    match (open, state) {
        (false, _) => sync.open.set(&rel, None),
        (true, Some(s)) => sync.open.set(&rel, Some(s)),
        (true, None) => sync.open.open(&rel),
    }
    Ok(())
}

/// A tab wrote `path`: upload soon.
#[tauri::command]
pub fn sync_saved(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    path: String,
) -> Result<(), String> {
    if let Some(rel) = to_rel(&crate::notes_dir(&app)?, &path) {
        sync.send(Msg::Saved(rel));
    }
    Ok(())
}

#[tauri::command]
pub fn sync_now(sync: tauri::State<SyncService>) {
    sync.send(Msg::Now);
}

/// Where this device keeps share keys (the engine looks beside its state file too).
fn keys_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(state_path(app)
        .ok_or("no app data folder")?
        .with_file_name("share-keys.json"))
}

#[tauri::command]
pub fn share_keys_get(app: AppHandle, doc_id: String) -> Result<Vec<ShareKey>, String> {
    Ok(load_keys(&keys_path(&app)?)
        .remove(&doc_id)
        .unwrap_or_default())
}

/// Keeps `keys` for a note, and sends them to this person's other devices. Returns all the note's keys.
#[tauri::command]
pub fn share_keys_add(
    app: AppHandle,
    sync: tauri::State<SyncService>,
    doc_id: String,
    keys: Vec<ShareKey>,
) -> Result<Vec<ShareKey>, String> {
    let more = ShareKeys::from([(doc_id.clone(), keys)]);
    let mut all = add_keys(&keys_path(&app)?, &more).map_err(|e| e.to_string())?;
    sync.send(Msg::Now);
    Ok(all.remove(&doc_id).unwrap_or_default())
}

#[tauri::command]
pub fn device_label(app: AppHandle) -> String {
    label_of(&app)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn root() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(r"C:\Users\a\Strata")
        } else {
            PathBuf::from("/home/a/Strata")
        }
    }

    #[test]
    fn paths_round_trip_between_engine_and_ui() {
        let r = root();
        let abs = to_abs(&r, "Work/Trip notes.strata");
        assert!(abs.starts_with(&*r.to_string_lossy()) && abs.ends_with("Trip notes.strata"));
        assert_eq!(to_rel(&r, &abs).as_deref(), Some("Work/Trip notes.strata"));
        assert_eq!(to_rel(&r, &r.to_string_lossy()).as_deref(), Some(""));
        assert_eq!(to_rel(&r, &to_abs(&r, "")).as_deref(), Some(""));
        let outside = if cfg!(windows) {
            r"D:\x.pdf"
        } else {
            "/tmp/x.pdf"
        };
        assert_eq!(to_rel(&r, outside), None);
    }

    #[test]
    fn events_become_ui_payloads_with_absolute_paths() {
        let r = root();
        let (name, p) = event_payload(
            &r,
            &Event::Status("a.pdf".into(), FileStatus::Error("boom".into())),
        );
        assert_eq!(name, "sync://status");
        assert_eq!(p["path"], to_abs(&r, "a.pdf"));
        assert_eq!(
            p["status"],
            serde_json::json!({ "state": "error", "message": "boom" })
        );
        let (_, p) = event_payload(&r, &Event::Status("a.pdf".into(), FileStatus::Synced));
        assert_eq!(p["status"], serde_json::json!({ "state": "synced" }));
        let (name, p) = event_payload(
            &r,
            &Event::RemoteUpdate {
                path: "n.strata".into(),
                update: vec![1, 2],
                device: "pc".into(),
            },
        );
        assert_eq!(
            (name, p["update"].clone(), p["device"].clone()),
            (
                "sync://remote",
                serde_json::json!([1, 2]),
                serde_json::json!("pc")
            )
        );
        let (name, p) = event_payload(
            &r,
            &Event::Conflict {
                path: "x.pdf".into(),
                copy: "x (conflict).pdf".into(),
            },
        );
        assert_eq!(
            (name, p["copy"].as_str().unwrap()),
            ("sync://conflict", to_abs(&r, "x (conflict).pdf").as_str())
        );
    }

    #[test]
    fn config_reads_defaults_and_never_stores_has_password() {
        let c: SyncConfig =
            serde_json::from_str(r#"{"url":"https://x","hasPassword":true}"#).unwrap();
        assert_eq!(
            (c.base.as_str(), c.enabled, c.has_password),
            ("/Strata", false, false)
        );
        // Settings saved before cloud services existed are WebDAV ones.
        assert_eq!(c.service, "webdav");
        assert!(c.settings().is_some());
    }

    #[test]
    fn a_new_sign_in_is_a_new_account() {
        let at = |id: &str| {
            let account = Account {
                id: id.into(),
                label: "me".into(),
            };
            SyncConfig {
                service: "gdrive".into(),
                accounts: [("gdrive".to_string(), account)].into(),
                ..Default::default()
            }
            .account()
        };
        assert_ne!(at("1"), at("2"));
    }
}
