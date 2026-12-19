use tauri::{AppHandle, Runtime};

use crate::error::Result;
use crate::TailremoteHapticsExt;

#[tauri::command]
pub(crate) async fn trigger_haptic<R: Runtime>(
    app: AppHandle<R>,
    kind: String,
) -> Result<()> {
    app.tailremote_haptics().trigger_haptic(kind)
}

#[tauri::command]
pub(crate) async fn set_immersive<R: Runtime>(
    app: AppHandle<R>,
    enabled: bool,
) -> Result<()> {
    app.tailremote_haptics().set_immersive(enabled)
}
