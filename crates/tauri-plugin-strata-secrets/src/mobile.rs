//! Android: an AES-GCM key in the AndroidKeyStore encrypts values kept in app-private preferences.

use serde::Deserialize;
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Runtime};

pub struct Secrets<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime, C: serde::de::DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<Secrets<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("app.strata.secrets", "SecretsPlugin")?;
    #[cfg(target_os = "ios")]
    let handle: PluginHandle<R> = return Err("no iOS secrets store yet".into());
    Ok(Secrets(handle))
}

#[derive(Deserialize)]
struct Got {
    found: bool,
    #[serde(default)]
    value: String,
}

impl<R: Runtime> Secrets<R> {
    pub fn get(&self, key: &str) -> Result<Option<String>, String> {
        let g: Got = self
            .0
            .run_mobile_plugin("get", serde_json::json!({ "key": key }))
            .map_err(|e| e.to_string())?;
        Ok(g.found.then_some(g.value))
    }

    pub fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde_json::Value>(
                "set",
                serde_json::json!({ "key": key, "value": value }),
            )
            .map(|_| ())
            .map_err(|e| e.to_string())
    }

    pub fn delete(&self, key: &str) -> Result<(), String> {
        self.0
            .run_mobile_plugin::<serde_json::Value>("delete", serde_json::json!({ "key": key }))
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}
