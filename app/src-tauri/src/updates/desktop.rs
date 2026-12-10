//! Desktop: the Tauri updater downloads the picked release's signed bundle; it installs on quit.

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

use super::pick::asset;
use super::{PROGRESS_EVENT, Progress, Updates};

#[tauri::command]
pub async fn update_download(app: AppHandle) -> Result<(), String> {
    // A new download replaces any earlier one, even if it fails.
    app.state::<Updates>().ready.lock().unwrap().take();
    let url = {
        let picked = app.state::<Updates>().picked.lock().unwrap().clone();
        let r = picked.ok_or("no update picked")?;
        asset(&r, "latest.json")
            .ok_or("release has no latest.json")?
            .browser_download_url
            .clone()
    };
    let url: tauri::Url = url.parse().map_err(|e| format!("bad update url: {e}"))?;
    let update = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("already current")?;
    let (mut done, mut last_pct) = (0u64, None);
    let emitter = app.clone();
    let bytes = update
        .download(
            |chunk, total| {
                done += chunk as u64;
                let pct = total.map(|t| done * 100 / t.max(1));
                if pct != last_pct || total.is_none() {
                    last_pct = pct;
                    let _ = emitter.emit(PROGRESS_EVENT, Progress { done, total });
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;
    // Check the signature now, so a bad download is reported here rather than at quit.
    update
        .verify(&bytes)
        .map_err(|e| format!("signature check failed: {e}"))?;
    *app.state::<Updates>().ready.lock().unwrap() = Some((update, bytes));
    Ok(())
}

/// Installs the downloaded update. On Windows the installer exits the app; elsewhere it restarts.
#[tauri::command]
pub fn update_install(app: AppHandle) -> Result<bool, String> {
    let (update, bytes) = app
        .state::<Updates>()
        .ready
        .lock()
        .unwrap()
        .take()
        .ok_or("no update downloaded")?;
    update.install(bytes).map_err(|e| e.to_string())?;
    app.restart();
}

#[tauri::command]
pub fn update_metered() -> bool {
    false
}
