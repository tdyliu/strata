//! Android: ConnectivityManager for metered networks, PackageInstaller for the install.

use serde::Deserialize;
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Runtime};

use crate::InstallResult;

pub struct Installer<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime, C: serde::de::DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<Installer<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.strata.updater", "UpdaterPlugin")?;
    #[cfg(target_os = "ios")]
    let handle: PluginHandle<R> = return Err("no iOS installer".into());
    Ok(Installer(handle))
}

#[derive(Deserialize)]
struct Flag {
    value: bool,
}

impl<R: Runtime> Installer<R> {
    pub fn metered(&self) -> Result<bool, String> {
        let f: Flag = self
            .0
            .run_mobile_plugin("metered", serde_json::json!({}))
            .map_err(|e| e.to_string())?;
        Ok(f.value)
    }

    pub fn install(&self, path: String) -> Result<InstallResult, String> {
        self.0
            .run_mobile_plugin("install", serde_json::json!({ "path": path }))
            .map_err(|e| e.to_string())
    }
}
