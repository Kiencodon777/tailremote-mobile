use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub pixel_width: Option<u32>,
    #[serde(default)]
    pub pixel_height: Option<u32>,
    #[serde(default)]
    pub is_virtual: bool,
    #[serde(default, rename = "primary", alias = "isPrimary")]
    pub is_primary: bool,
    #[serde(default)]
    pub reconnect_required: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostStatus {
    pub name: String,
    pub platform: String,
    #[serde(default)]
    pub codecs: Vec<String>,
    #[serde(default)]
    pub displays: Vec<DisplayInfo>,
    #[serde(default)]
    pub virtual_displays: bool,
    #[serde(default)]
    pub virtual_display_driver_installed: bool,
    #[serde(default)]
    pub virtual_display_driver_disabled: bool,
    #[serde(default)]
    pub direct: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayModeEntry {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferRequest {
    pub sdp: String,
    #[serde(rename = "displayID")]
    pub display_id: String,
    pub fps: u32,
    pub audio: bool,
    pub show_cursor: bool,
    pub client_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_bitrate_mbps: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preferred_codec: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hdr: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hevc_level: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub switch_direction: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferResponse {
    #[serde(rename = "sessionID")]
    pub session_id: String,
    pub sdp: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStats {
    #[serde(default)]
    pub encoder_implementation: Option<String>,
    #[serde(default)]
    pub power_efficient_encoder: Option<bool>,
    #[serde(default)]
    pub frames_encoded: Option<u64>,
    #[serde(default)]
    pub frame_width: Option<u32>,
    #[serde(default)]
    pub frame_height: Option<u32>,
    #[serde(default)]
    pub network_path: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VirtualDisplayRequest {
    pub width: u32,
    pub height: u32,
    #[serde(rename = "hiDPI")]
    pub hi_dpi: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResizeDisplayModeBody {
    pub width: u32,
    pub height: u32,
    #[serde(rename = "hiDPI", skip_serializing_if = "Option::is_none")]
    pub hi_dpi: Option<bool>,
    #[serde(rename = "sessionID", skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum VirtualDisplayAction {
    CreateNew {
        endpoint: String,
        body: VirtualDisplayRequest,
    },
    ResizeExisting {
        endpoint: String,
        body: ResizeDisplayModeBody,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferMaxSize {
    pub max_width: u32,
    pub max_height: u32,
}

/// Exact port of `ko` (`normalizeMacVirtualTarget` in `web/display-mode.js`).
pub fn normalize_mac_virtual_target(width: u32, height: u32, hi_dpi: bool) -> VirtualDisplayRequest {
    let max_dim: u32 = if hi_dpi { 4096 } else { 8192 };
    if !(width >= 1 && height >= 1 && width <= max_dim && height <= max_dim) {
        return VirtualDisplayRequest {
            width,
            height,
            hi_dpi,
        };
    }
    let min_w: f64 = 640.0;
    let min_h: f64 = 600.0;
    if (width as f64) >= min_w && (height as f64) >= min_h {
        return VirtualDisplayRequest {
            width,
            height,
            hi_dpi,
        };
    }
    let scale = (min_w / width as f64).max(min_h / height as f64);
    let next_w = ((width as f64 * scale / 2.0).round() as u32 * 2).max(640);
    let next_h = ((height as f64 * scale / 2.0).round() as u32 * 2).max(600);
    if next_w > max_dim || next_h > max_dim {
        VirtualDisplayRequest {
            width,
            height,
            hi_dpi,
        }
    } else {
        VirtualDisplayRequest {
            width: next_w,
            height: next_h,
            hi_dpi,
        }
    }
}

/// Exact port of `Je` (`viewerMatchTarget` in `web/display-mode.js`).
pub fn viewer_match_target(
    platform: &str,
    screen_w: f64,
    screen_h: f64,
    dpr: f64,
    hi_dpi_override: Option<bool>,
    virtual_display: bool,
) -> VirtualDisplayRequest {
    let w = screen_w.round().max(0.0);
    let h = screen_h.round().max(0.0);
    let scale = if dpr.is_finite() && dpr > 1.0 { dpr } else { 1.0 };
    if platform == "windows" {
        return VirtualDisplayRequest {
            width: (w * scale).round() as u32,
            height: (h * scale).round() as u32,
            hi_dpi: false,
        };
    }
    let hi_dpi = hi_dpi_override.unwrap_or(scale >= 1.5);
    let target = VirtualDisplayRequest {
        width: w as u32,
        height: h as u32,
        hi_dpi,
    };
    if virtual_display {
        normalize_mac_virtual_target(target.width, target.height, target.hi_dpi)
    } else {
        target
    }
}

/// Exact port of `Dn` (`resolveOfferMaxSize` in `web/display-mode.js`).
pub fn resolve_offer_max_size(
    is_touch: bool,
    pixel_width: Option<u32>,
    pixel_height: Option<u32>,
    screen_w: f64,
    screen_h: f64,
    dpr: f64,
    data_saver: bool,
) -> Option<OfferMaxSize> {
    if is_touch {
        let max_long = if data_saver { 1920 } else { 3840 };
        let max_short = if data_saver { 1080 } else { 2160 };
        let w = pixel_width.unwrap_or(0);
        let h = pixel_height.unwrap_or(0);
        return if w > 0 && h > 0 && h > w {
            Some(OfferMaxSize {
                max_width: max_short,
                max_height: max_long,
            })
        } else {
            Some(OfferMaxSize {
                max_width: max_long,
                max_height: max_short,
            })
        };
    }
    let scale = if dpr.is_finite() && dpr > 0.0 { dpr } else { 1.0 };
    let sw = (((screen_w * scale).round() / 2.0).floor() * 2.0) as i64;
    let sh = (((screen_h * scale).round() / 2.0).floor() * 2.0) as i64;
    if sw >= 320 && sh >= 320 {
        Some(OfferMaxSize {
            max_width: sw as u32,
            max_height: sh as u32,
        })
    } else {
        None
    }
}

/// Computes even virtual display pixel dimensions matching the phone viewport's exact aspect ratio.
/// Enforces Windows `HostRoutes.cpp:564` minimum `>= 640` on both axes (600 on macOS) and
/// caps to `3840x2160` (or `1920x1080` in Data Saver).
pub fn compute_phone_virtual_display_request(
    viewport_w: f64,
    viewport_h: f64,
    dpr: f64,
    platform: &str,
    data_saver: bool,
) -> VirtualDisplayRequest {
    let scale = if dpr.is_finite() && dpr > 1.0 { dpr } else { 1.0 };
    let mut width = (((viewport_w.max(1.0) * scale) / 2.0).round() as u32 * 2).max(2);
    let mut height = (((viewport_h.max(1.0) * scale) / 2.0).round() as u32 * 2).max(2);

    let min_axis: u32 = if platform == "macos" { 600 } else { 640 };
    if width < min_axis || height < min_axis {
        let factor = (min_axis as f64 / width as f64).max(min_axis as f64 / height as f64);
        width = ((width as f64 * factor / 2.0).round() as u32 * 2).max(min_axis);
        height = ((height as f64 * factor / 2.0).round() as u32 * 2).max(min_axis);
    }

    let max_long: u32 = if data_saver { 1920 } else { 3840 };
    let max_short: u32 = if data_saver { 1080 } else { 2160 };
    let is_portrait = height > width;
    let cap_w = if is_portrait { max_short } else { max_long };
    let cap_h = if is_portrait { max_long } else { max_short };

    if width > cap_w || height > cap_h {
        let down = (cap_w as f64 / width as f64).min(cap_h as f64 / height as f64);
        width = (((width as f64 * down) / 2.0).floor() as u32 * 2).max(min_axis);
        height = (((height as f64 * down) / 2.0).floor() as u32 * 2).max(min_axis);
    }

    VirtualDisplayRequest {
        width,
        height,
        hi_dpi: if platform == "macos" { scale >= 1.5 } else { false },
    }
}

/// Chooses the correct TailRemote v2.3.0 endpoint for creating or resizing a phone-matched
/// virtual display:
/// - No existing virtual display -> `POST /api/displays`
/// - Existing virtual display on Windows/Linux -> `POST /api/displays/{id}/mode`
/// - Existing virtual display on macOS -> `POST /api/displays/virtual/mode`
pub fn plan_virtual_display_action(
    platform: &str,
    existing_virtual_id: Option<&str>,
    session_id: Option<&str>,
    req: VirtualDisplayRequest,
) -> VirtualDisplayAction {
    match existing_virtual_id {
        None => VirtualDisplayAction::CreateNew {
            endpoint: "/api/displays".to_string(),
            body: req,
        },
        Some(id) => {
            let endpoint = if platform.eq_ignore_ascii_case("macos") {
                "/api/displays/virtual/mode".to_string()
            } else {
                format!("/api/displays/{}/mode", id)
            };
            VirtualDisplayAction::ResizeExisting {
                endpoint,
                body: ResizeDisplayModeBody {
                    width: req.width,
                    height: req.height,
                    hi_dpi: Some(req.hi_dpi),
                    session_id: session_id.map(ToOwned::to_owned),
                },
            }
        }
    }
}
