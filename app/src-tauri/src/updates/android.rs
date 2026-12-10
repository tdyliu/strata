//! Android: download the picked release's APK into the cache, check its SHA-256, then hand it to
//! the system installer (one tap). Android also refuses an APK not signed with our keystore.

use std::io::{Read, Write};
use std::path::PathBuf;

use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_strata_updater::StrataUpdaterExt;

use super::pick::{asset, sha256_hex};
use super::{PROGRESS_EVENT, Progress, Updates, github, verify_file};

#[tauri::command]
pub async fn update_download(app: AppHandle) -> Result<(), String> {
    app.state::<Updates>().apk.lock().unwrap().take();
    let (version, a) = {
        let picked = app.state::<Updates>().picked.lock().unwrap().clone();
        let r = picked.ok_or("no update picked")?;
        let a = asset(&r, "_android.apk")
            .ok_or("release has no APK")?
            .clone();
        (r.tag_name.trim_start_matches('v').to_string(), a)
    };
    let want = a
        .digest
        .as_deref()
        .and_then(sha256_hex)
        .ok_or("release has no checksum")?
        .to_string();
    let dir = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("updates");
    let emitter = app.clone();
    let apk = tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf, String> {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let part = dir.join(format!("Strata_{version}.apk.part"));
        let apk = dir.join(format!("Strata_{version}.apk"));
        let mut resp = github::agent()
            .get(&a.browser_download_url)
            .call()
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("download answered {}", resp.status().as_u16()));
        }
        let mut body = resp.body_mut().with_config().limit(u64::MAX).reader();
        let mut out = std::fs::File::create(&part).map_err(|e| e.to_string())?;
        let (mut buf, mut done, mut last_pct) = (vec![0u8; 64 * 1024], 0u64, u64::MAX);
        loop {
            let n = body.read(&mut buf).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n]).map_err(|e| e.to_string())?;
            done += n as u64;
            let pct = done * 100 / a.size.max(1);
            if pct != last_pct {
                last_pct = pct;
                let _ = emitter.emit(
                    PROGRESS_EVENT,
                    Progress {
                        done,
                        total: Some(a.size),
                    },
                );
            }
        }
        drop(out);
        if let Err(e) = verify_file(&part, &want) {
            let _ = std::fs::remove_file(&part);
            return Err(e);
        }
        std::fs::rename(&part, &apk).map_err(|e| e.to_string())?;
        // Only the newest APK is kept.
        for entry in std::fs::read_dir(&dir)
            .map_err(|e| e.to_string())?
            .flatten()
        {
            if entry.path() != apk {
                let _ = std::fs::remove_file(entry.path());
            }
        }
        Ok(apk)
    })
    .await
    .map_err(|e| e.to_string())??;
    *app.state::<Updates>().apk.lock().unwrap() = Some(apk);
    Ok(())
}

/// Opens the system installer. `true` means Strata must first be allowed to install apps.
#[tauri::command]
pub fn update_install(app: AppHandle) -> Result<bool, String> {
    let apk = app
        .state::<Updates>()
        .apk
        .lock()
        .unwrap()
        .clone()
        .ok_or("no update downloaded")?;
    let r = app
        .strata_updater()
        .install(apk.to_string_lossy().into_owned())?;
    Ok(r.needs_permission)
}

#[tauri::command]
pub fn update_metered(app: AppHandle) -> bool {
    app.strata_updater().metered().unwrap_or(true)
}
