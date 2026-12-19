use tauri::{AppHandle, Runtime};
use tauri_plugin_tailremote_haptics::{ScanQrResponse, TailremoteHapticsExt};

/// Dispatch a haptic impulse to the native mobile plugin (`CoreHaptics` on iOS,
/// `VibratorManager`/`VibrationEffect` on Android). Clean no-op on desktop.
pub fn trigger<R: Runtime>(app: &AppHandle<R>, kind: &str) -> Result<(), String> {
    app.tailremote_haptics()
        .trigger_haptic(kind.to_string())
        .map_err(|e| format!("haptic dispatch failed: {e}"))
}

/// Toggle native landscape immersive mode (hide/show system status and navigation bars).
pub fn set_immersive<R: Runtime>(app: &AppHandle<R>, enabled: bool) -> Result<(), String> {
    app.tailremote_haptics()
        .set_immersive(enabled)
        .map_err(|e| format!("immersive mode toggle failed: {e}"))
}

/// Opens the native QR scanner sheet on iOS (`AVFoundation` + photo picker), or reports
/// `supported: false` on Android/desktop so the Web/WASM camera & image QR scanner runs.
pub fn scan_qr<R: Runtime>(app: &AppHandle<R>) -> Result<ScanQrResponse, String> {
    app.tailremote_haptics()
        .scan_qr()
        .map_err(|e| format!("native QR scan failed: {e}"))
}
