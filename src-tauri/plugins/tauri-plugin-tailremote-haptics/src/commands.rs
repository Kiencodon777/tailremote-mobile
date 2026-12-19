use tauri::{AppHandle, Runtime};

use crate::error::Result;
use crate::models::ScanQrResponse;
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

#[tauri::command]
pub(crate) async fn scan_qr<R: Runtime>(app: AppHandle<R>) -> Result<ScanQrResponse> {
    tauri::async_runtime::spawn_blocking(move || app.tailremote_haptics().scan_qr())
        .await
        .map_err(|e| crate::error::Error::Io(std::io::Error::other(e.to_string())))?
}
