use tauri::{
    plugin::{Builder, TauriPlugin},
    Manager, Runtime,
};

pub use error::{Error, Result};
pub use models::*;

#[cfg(desktop)]
mod desktop;
#[cfg(mobile)]
mod mobile;

mod commands;
mod error;
mod models;

#[cfg(desktop)]
use desktop::TailremoteHaptics;
#[cfg(mobile)]
use mobile::TailremoteHaptics;

/// Extensions to [`tauri::App`], [`tauri::AppHandle`] and [`tauri::Window`] to access the
/// tailremote-haptics APIs.
pub trait TailremoteHapticsExt<R: Runtime> {
    fn tailremote_haptics(&self) -> &TailremoteHaptics<R>;
}

impl<R: Runtime, T: Manager<R>> TailremoteHapticsExt<R> for T {
    fn tailremote_haptics(&self) -> &TailremoteHaptics<R> {
        self.state::<TailremoteHaptics<R>>().inner()
    }
}

/// Initializes the plugin.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("tailremote-haptics")
        .invoke_handler(tauri::generate_handler![
            commands::trigger_haptic,
            commands::set_immersive,
            commands::scan_qr,
        ])
        .setup(|app, api| {
            #[cfg(mobile)]
            let tailremote_haptics = mobile::init(app, api)?;
            #[cfg(desktop)]
            let tailremote_haptics = desktop::init(app, api)?;
            app.manage(tailremote_haptics);
            Ok(())
        })
        .build()
}
