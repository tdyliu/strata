//! Android update installs: is the network metered, and hand an APK to the system installer.
//! Rust-only: nothing is exposed to the webview. On desktop the Tauri updater does this instead.

use serde::Deserialize;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(mobile)]
mod mobile;

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    /// The user must first allow Strata to install apps; the system setting was opened.
    pub needs_permission: bool,
}

#[cfg(mobile)]
pub use mobile::Installer;

#[cfg(desktop)]
pub struct Installer<R: Runtime>(std::marker::PhantomData<fn() -> R>);

#[cfg(desktop)]
impl<R: Runtime> Installer<R> {
    pub fn metered(&self) -> Result<bool, String> {
        Ok(false)
    }

    pub fn install(&self, _path: String) -> Result<InstallResult, String> {
        Err("android only".into())
    }
}

pub trait StrataUpdaterExt<R: Runtime> {
    fn strata_updater(&self) -> &Installer<R>;
}

impl<R: Runtime, T: Manager<R>> StrataUpdaterExt<R> for T {
    fn strata_updater(&self) -> &Installer<R> {
        self.state::<Installer<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("strata-updater")
        .setup(|app, _api| {
            #[cfg(mobile)]
            let s = mobile::init(app, _api)?;
            #[cfg(desktop)]
            let s = Installer::<R>(std::marker::PhantomData);
            app.manage(s);
            Ok(())
        })
        .build()
}
