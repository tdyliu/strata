//! Secrets (the WebDAV app password) in the OS keychain. Rust-only: nothing is exposed to the webview.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

#[cfg(desktop)]
pub use desktop::Secrets;
#[cfg(mobile)]
pub use mobile::Secrets;

pub trait SecretsExt<R: Runtime> {
    fn secrets(&self) -> &Secrets<R>;
}

impl<R: Runtime, T: Manager<R>> SecretsExt<R> for T {
    fn secrets(&self) -> &Secrets<R> {
        self.state::<Secrets<R>>().inner()
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("strata-secrets")
        .setup(|app, _api| {
            #[cfg(mobile)]
            let s = mobile::init(app, _api)?;
            #[cfg(desktop)]
            let s = Secrets::<R>::default();
            app.manage(s);
            Ok(())
        })
        .build()
}
