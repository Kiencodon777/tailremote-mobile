use serde::de::DeserializeOwned;
use tauri::{plugin::PluginApi, AppHandle, Runtime};

use crate::error::Result;
use crate::models::ScanQrResponse;

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    _api: PluginApi<R, C>,
) -> Result<TailremoteHaptics<R>> {
    Ok(TailremoteHaptics(app.clone()))
}

/// Desktop no-op implementation of `TailremoteHaptics`.
pub struct TailremoteHaptics<R: Runtime>(AppHandle<R>);

impl<R: Runtime> TailremoteHaptics<R> {
    pub fn trigger_haptic(&self, _kind: String) -> Result<()> {
        let _ = &self.0;
        Ok(())
    }

    pub fn set_immersive(&self, _enabled: bool) -> Result<()> {
        let _ = &self.0;
        Ok(())
    }

    pub fn scan_qr(&self) -> Result<ScanQrResponse> {
        let _ = &self.0;
        Ok(ScanQrResponse {
            supported: false,
            cancelled: false,
            text: None,
        })
    }
}
