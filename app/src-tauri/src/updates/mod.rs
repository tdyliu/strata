//! In-app updates: pick the newest GitHub release for the user's channel, then download and install it.
#[cfg(desktop)]
pub mod desktop;
pub mod github;
pub mod pick;

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use pick::{asset, pick_release, Channel, Release};

/// The asset this platform installs from.
#[cfg(mobile)]
pub const PLATFORM_ASSET: &str = "_android.apk";
#[cfg(desktop)]
pub const PLATFORM_ASSET: &str = "latest.json";

pub const PROGRESS_EVENT: &str = "update://progress";

#[derive(Serialize, Clone)]
pub struct Progress {
    pub done: u64,
    pub total: Option<u64>,
}

#[derive(Default)]
pub struct Updates {
    pub picked: Mutex<Option<Release>>,
    /// The verified desktop update, waiting to be installed on quit.
    #[cfg(desktop)]
    pub ready: Mutex<Option<(tauri_plugin_updater::Update, Vec<u8>)>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
    pub published: Option<String>,
    pub size: u64,
}

#[tauri::command]
pub async fn update_check(app: AppHandle, channel: Channel) -> Result<Option<UpdateInfo>, String> {
    let base = github::api_base();
    let releases = tauri::async_runtime::spawn_blocking(move || github::fetch_releases(&base))
        .await
        .map_err(|e| e.to_string())??;
    let current = app.package_info().version.clone();
    // A release without this platform's asset (still building, or a broken upload) isn't offered.
    let usable: Vec<Release> = releases.into_iter().filter(|r| asset(r, PLATFORM_ASSET).is_some()).collect();
    let picked = pick_release(&usable, channel, &current);
    let info = picked.as_ref().map(|r| UpdateInfo {
        version: r.tag_name.trim_start_matches('v').into(),
        notes: r.body.clone().unwrap_or_default(),
        published: r.published_at.clone(),
        size: asset(r, PLATFORM_ASSET).map_or(0, |a| a.size),
    });
    *app.state::<Updates>().picked.lock().unwrap() = picked;
    Ok(info)
}
