use serde::de::DeserializeOwned;
use tauri::{
    plugin::{PluginApi, PluginHandle},
    AppHandle, Runtime,
};

use crate::error::Result;
use crate::models::{ScanQrRequest, ScanQrResponse, SetImmersiveRequest, TriggerHapticRequest};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_tailremote_haptics);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> Result<TailremoteHaptics<R>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("com.tailremote.mobile.haptics", "HapticsPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_tailremote_haptics)?;

    Ok(TailremoteHaptics(handle))
}

pub struct TailremoteHaptics<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> TailremoteHaptics<R> {
    pub fn trigger_haptic(&self, kind: String) -> Result<()> {
        self.0
            .run_mobile_plugin("triggerHaptic", TriggerHapticRequest { kind })
            .map_err(Into::into)
    }

    pub fn set_immersive(&self, enabled: bool) -> Result<()> {
        self.0
            .run_mobile_plugin("setImmersive", SetImmersiveRequest { enabled })
            .map_err(Into::into)
    }

    pub fn scan_qr(&self) -> Result<ScanQrResponse> {
        self.0
            .run_mobile_plugin("scanQr", ScanQrRequest {})
            .map_err(Into::into)
    }
}
