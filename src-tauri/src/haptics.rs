use tauri::{AppHandle, Runtime};
use tauri_plugin_tailremote_haptics::TailremoteHapticsExt;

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
