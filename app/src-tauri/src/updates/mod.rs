//! In-app updates: pick the newest GitHub release for the user's channel, then download and install it.
#[cfg(mobile)]
pub mod android;
#[cfg(desktop)]
pub mod desktop;
pub mod github;
pub mod pick;

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager};

use pick::{Channel, Release, asset, pick_release};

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
    /// The verified APK, waiting for the user's tap.
    #[cfg(mobile)]
    pub apk: Mutex<Option<std::path::PathBuf>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    pub version: String,
    pub notes: String,
    pub published: Option<String>,
    pub size: u64,
}

/// Checks a downloaded file against the SHA-256 GitHub lists for it (Android; desktop uses signatures).
#[cfg_attr(desktop, allow(dead_code))]
pub fn verify_file(path: &std::path::Path, want_hex: &str) -> Result<(), String> {
    use sha2::{Digest, Sha256};
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    std::io::copy(&mut f, &mut h).map_err(|e| e.to_string())?;
    let got: String = h.finalize().iter().map(|b| format!("{b:02x}")).collect();
    if got.eq_ignore_ascii_case(want_hex) {
        Ok(())
    } else {
        Err("checksum mismatch: the download is damaged or was changed".into())
    }
}

#[tauri::command]
pub async fn update_check(app: AppHandle, channel: Channel) -> Result<Option<UpdateInfo>, String> {
    let base = github::api_base();
    let releases = tauri::async_runtime::spawn_blocking(move || github::fetch_releases(&base))
        .await
        .map_err(|e| e.to_string())??;
    let current = app.package_info().version.clone();
    // A release without this platform's asset (still building, or a broken upload) isn't offered.
    let usable: Vec<Release> = releases
        .into_iter()
        .filter(|r| asset(r, PLATFORM_ASSET).is_some())
        .collect();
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str, body: &[u8]) -> std::path::PathBuf {
        let p = std::env::temp_dir().join(format!("strata-verify-{}-{name}", std::process::id()));
        std::fs::write(&p, body).unwrap();
        p
    }

    #[test]
    fn verify_ok() {
        let p = temp("ok", b"abc");
        verify_file(
            &p,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        )
        .unwrap();
        std::fs::remove_file(p).unwrap();
    }

    #[test]
    fn verify_mismatch() {
        let p = temp("bad", b"abc");
        let e = verify_file(&p, "00").unwrap_err();
        assert!(e.contains("mismatch"), "{e}");
        std::fs::remove_file(p).unwrap();
    }
}
