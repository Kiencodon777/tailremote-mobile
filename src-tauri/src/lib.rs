mod haptics;

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use reqwest::cookie::Jar;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE, ORIGIN, REFERER};
use reqwest::{Client, Method};
use serde::Serialize;
use serde_json::Value;
use tailremote_core::{
    compute_phone_virtual_display_request, decode_qr_rgba, normalize_nfc,
    parse_tailremote_qr_payload, plan_virtual_display_action, ParsedHostTarget,
    VirtualDisplayAction,
};
use tauri::{AppHandle, Runtime, State};
use tauri_plugin_tailremote_haptics::ScanQrResponse;
use url::Url;

pub struct ProxyState {
    #[allow(dead_code)]
    cookie_jar: Arc<Jar>,
    client_strict: Client,
    client_insecure: Client,
}

impl ProxyState {
    pub fn new() -> Result<Self, String> {
        let cookie_jar = Arc::new(Jar::default());

        let client_strict = Client::builder()
            .cookie_provider(cookie_jar.clone())
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .map_err(|e| format!("failed to build strict HTTP client: {e}"))?;

        let client_insecure = Client::builder()
            .cookie_provider(cookie_jar.clone())
            .danger_accept_invalid_certs(true)
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::limited(5))
            .build()
            .map_err(|e| format!("failed to build insecure HTTP client: {e}"))?;

        Ok(Self {
            cookie_jar,
            client_strict,
            client_insecure,
        })
    }

    fn client(&self, accept_invalid_certs: bool) -> &Client {
        if accept_invalid_certs {
            &self.client_insecure
        } else {
            &self.client_strict
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponse {
    pub status: u16,
    pub ok: bool,
    pub headers: HashMap<String, String>,
    pub body: String,
    pub data: String,
}

fn resolve_target_and_origin(base_url: &str, path: &str) -> Result<(Url, String, String), String> {
    let trimmed_base = base_url.trim();
    let base = Url::parse(trimmed_base)
        .map_err(|e| format!("invalid base_url '{trimmed_base}': {e}"))?;

    match base.scheme() {
        "http" | "https" => {}
        other => return Err(format!("unsupported URL scheme '{other}'")),
    }

    if base.host_str().is_none() {
        return Err("base_url must include a host".to_string());
    }

    let origin = base.origin().ascii_serialization();
    if origin == "null" {
        return Err("unable to derive Origin header from base_url".to_string());
    }
    let referer = format!("{origin}/");

    let target = if path.trim().is_empty() {
        base
    } else {
        let normalized_path = if path.starts_with('/') || path.starts_with('?') {
            path.to_string()
        } else {
            format!("/{path}")
        };
        let mut root = base.clone();
        root.set_path("");
        root.set_query(None);
        root.set_fragment(None);
        root.join(&normalized_path)
            .map_err(|e| format!("invalid path '{path}': {e}"))?
    };

    Ok((target, origin, referer))
}

fn format_reqwest_error(err: &reqwest::Error, target_url: &Url) -> String {
    let mut causes = Vec::new();
    let mut cur: Option<&(dyn std::error::Error + 'static)> = std::error::Error::source(err);
    while let Some(src) = cur {
        let msg = src.to_string();
        if !msg.is_empty() && causes.last().map(|s: &String| s != &msg).unwrap_or(true) {
            causes.push(msg);
        }
        cur = src.source();
    }
    let detail = if causes.is_empty() {
        err.to_string()
    } else {
        causes.join(" -> ")
    };

    let host = target_url.host_str().unwrap_or("");
    let is_tailnet = host.ends_with(".ts.net") || host.starts_with("100.");
    if err.is_timeout() {
        if is_tailnet {
            return format!(
                "Không thể kết nối tới {host} (hết thời gian chờ). Hãy kiểm tra VPN Tailscale trên điện thoại đã BẬT chưa và PC vẫn đang mở. ({detail})"
            );
        }
        return format!("Kết nối tới {host} bị hết thời gian chờ (timeout). ({detail})");
    }
    if err.is_connect() {
        if is_tailnet {
            return format!(
                "Không thể kết nối tới {host} qua Tailscale. Hãy mở app Tailscale trên điện thoại và bật VPN (Connected), hoặc bật Direct Network trên PC. ({detail})"
            );
        }
        return format!("Không thể kết nối tới {host}. Kiểm tra máy chủ TailRemote trên PC và mạng Wi-Fi. ({detail})");
    }
    format!("request failed ({host}): {detail}")
}

/// HTTP/HTTPS signaling & REST proxy for TailRemote v2.3.0.
///
/// Enforces `Origin: <scheme>://<host>[:port]` and `Referer: <origin>/` so
/// `HostAuth.cpp:270` accepts state-changing `POST`/`DELETE` calls from the
/// mobile WebView origin, and persists `HttpOnly` `tr_direct` cookies inside
/// the shared `reqwest::cookie::Jar`.
#[tauri::command]
async fn api_request(
    state: State<'_, ProxyState>,
    base_url: String,
    path: String,
    method: String,
    body: Option<Value>,
    headers: Option<HashMap<String, String>>,
    accept_invalid_certs: Option<bool>,
) -> Result<ApiResponse, String> {
    let (target_url, origin_str, referer_str) = resolve_target_and_origin(&base_url, &path)?;

    let method_upper = method.trim().to_ascii_uppercase();
    let parsed_method = Method::from_bytes(method_upper.as_bytes())
        .map_err(|e| format!("invalid HTTP method '{method}': {e}"))?;

    let client = state.client(accept_invalid_certs.unwrap_or(false));

    let mut header_map = HeaderMap::new();
    let mut has_content_type = false;

    if let Some(extra_headers) = headers {
        for (key, value) in extra_headers {
            let lower = key.to_ascii_lowercase();
            if lower == "origin" || lower == "referer" || lower == "host" {
                continue;
            }
            if lower == "content-type" {
                has_content_type = true;
            }
            let name = HeaderName::from_bytes(key.as_bytes())
                .map_err(|e| format!("invalid header name '{key}': {e}"))?;
            let val = HeaderValue::from_str(&value)
                .map_err(|e| format!("invalid header value for '{key}': {e}"))?;
            header_map.insert(name, val);
        }
    }

    let origin_val = HeaderValue::from_str(&origin_str)
        .map_err(|e| format!("invalid Origin header '{origin_str}': {e}"))?;
    let referer_val = HeaderValue::from_str(&referer_str)
        .map_err(|e| format!("invalid Referer header '{referer_str}': {e}"))?;

    header_map.insert(ORIGIN, origin_val);
    header_map.insert(REFERER, referer_val);

    let mut request_builder = client.request(parsed_method, target_url.clone()).headers(header_map);

    if let Some(payload) = body {
        let raw_bytes = match payload {
            Value::Null => None,
            Value::String(s) => Some(s.into_bytes()),
            other => Some(
                serde_json::to_vec(&other)
                    .map_err(|e| format!("failed to serialize request body: {e}"))?,
            ),
        };
        if let Some(bytes) = raw_bytes {
            if !has_content_type {
                request_builder = request_builder.header(CONTENT_TYPE, "application/json");
            }
            request_builder = request_builder.body(bytes);
        }
    }

    let response = request_builder
        .send()
        .await
        .map_err(|e| format_reqwest_error(&e, &target_url))?;

    let status = response.status().as_u16();
    let ok = response.status().is_success();

    let mut resp_headers = HashMap::new();
    for (name, value) in response.headers() {
        if let Ok(text) = value.to_str() {
            resp_headers.insert(name.as_str().to_ascii_lowercase(), text.to_string());
        }
    }

    let resp_body = response
        .text()
        .await
        .map_err(|e| format!("failed to read response body: {e}"))?;

    Ok(ApiResponse {
        status,
        ok,
        headers: resp_headers,
        body: resp_body.clone(),
        data: resp_body,
    })
}

/// Triggers native tactile feedback (`right_click`, `loupe_activate`, `mode_switch`, `key_tap`).
#[tauri::command]
async fn trigger_haptic<R: Runtime>(app: AppHandle<R>, kind: String) -> Result<(), String> {
    haptics::trigger(&app, &kind)
}

/// Enables or disables fullscreen immersive system bars in landscape mode on mobile.
#[tauri::command]
fn set_landscape_immersive<R: Runtime>(app: AppHandle<R>, enabled: bool) -> Result<(), String> {
    haptics::set_immersive(&app, enabled)
}

/// Alias command used by `web/transport.js` (`set_system_bars({ hidden, orientation })`).
#[tauri::command]
fn set_system_bars<R: Runtime>(
    app: AppHandle<R>,
    hidden: bool,
    orientation: Option<String>,
) -> Result<(), String> {
    let _ = orientation;
    haptics::set_immersive(&app, hidden)
}

/// Normalizes composed/decomposed Vietnamese IME input to NFC via `tailremote-core`.
#[tauri::command]
fn core_normalize_nfc(text: String) -> String {
    normalize_nfc(&text)
}

/// Computes phone-matched virtual display request/endpoint via `tailremote-core`.
#[tauri::command]
fn core_plan_virtual_display(
    viewport_w: f64,
    viewport_h: f64,
    dpr: f64,
    platform: String,
    data_saver: Option<bool>,
    existing_virtual_id: Option<String>,
    session_id: Option<String>,
) -> VirtualDisplayAction {
    let req = compute_phone_virtual_display_request(
        viewport_w,
        viewport_h,
        dpr,
        &platform,
        data_saver.unwrap_or(false),
    );
    plan_virtual_display_action(
        &platform,
        existing_virtual_id.as_deref(),
        session_id.as_deref(),
        req,
    )
}

/// Launches the native camera QR scanner sheet (iOS AVFoundation) off the async worker thread.
#[tauri::command]
async fn scan_qr<R: Runtime>(app: AppHandle<R>) -> Result<ScanQrResponse, String> {
    tauri::async_runtime::spawn_blocking(move || haptics::scan_qr(&app))
        .await
        .map_err(|e| format!("QR scan task failed: {e}"))?
}

/// Decodes a QR code from an RGBA pixel buffer via `tailremote-core` (`rqrr`).
#[tauri::command]
fn core_decode_qr_rgba(width: u32, height: u32, rgba: Vec<u8>) -> Result<Option<String>, String> {
    decode_qr_rgba(width, height, &rgba)
}

/// Parses and validates a TailRemote QR or pasted host URL into origin + optional token/displayId.
#[tauri::command]
fn core_parse_host_target(raw: String) -> Result<ParsedHostTarget, String> {
    parse_tailremote_qr_payload(&raw)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let proxy_state = ProxyState::new().expect("failed to initialize TailRemote HTTP proxy state");

    tauri::Builder::default()
        .plugin(tauri_plugin_tailremote_haptics::init())
        .manage(proxy_state)
        .invoke_handler(tauri::generate_handler![
            api_request,
            trigger_haptic,
            set_landscape_immersive,
            set_system_bars,
            scan_qr,
            core_normalize_nfc,
            core_plan_virtual_display,
            core_decode_qr_rgba,
            core_parse_host_target,
        ])
        .run(tauri::generate_context!())
        .expect("error while running TailRemote Mobile");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_and_target_resolution_matches_host_auth() {
        let (target, origin, referer) =
            resolve_target_and_origin("https://vietkien.tailccfb79.ts.net:7443", "/api/displays")
                .unwrap();
        assert_eq!(
            target.as_str(),
            "https://vietkien.tailccfb79.ts.net:7443/api/displays"
        );
        assert_eq!(origin, "https://vietkien.tailccfb79.ts.net:7443");
        assert_eq!(referer, "https://vietkien.tailccfb79.ts.net:7443/");

        let (lan_target, lan_origin, _) =
            resolve_target_and_origin("http://192.168.1.2:7444/", "api/auth").unwrap();
        assert_eq!(lan_target.as_str(), "http://192.168.1.2:7444/api/auth");
        assert_eq!(lan_origin, "http://192.168.1.2:7444");

        let (default_port_target, default_port_origin, _) =
            resolve_target_and_origin("https://example.com:443/foo", "/api/status").unwrap();
        assert_eq!(
            default_port_target.as_str(),
            "https://example.com/api/status"
        );
        assert_eq!(default_port_origin, "https://example.com");
    }

    #[test]
    fn rejects_non_http_schemes() {
        assert!(resolve_target_and_origin("ftp://example.com", "/api/status").is_err());
        assert!(resolve_target_and_origin("file:///etc/passwd", "/").is_err());
    }

    #[test]
    fn proxy_state_initializes_strict_and_insecure_clients() {
        assert!(ProxyState::new().is_ok());
    }

    #[test]
    fn core_helpers_normalize_and_plan_virtual_display() {
        let nfd = "Tie\u{0302}\u{0301}ng Vie\u{0323}\u{0302}t";
        assert_eq!(core_normalize_nfc(nfd.to_string()), "Tiếng Việt");

        let action = core_plan_virtual_display(
            390.0,
            844.0,
            3.0,
            "windows".to_string(),
            Some(false),
            Some("vdd-1".to_string()),
            Some("sess-1".to_string()),
        );
        match action {
            VirtualDisplayAction::ResizeExisting { endpoint, body } => {
                assert_eq!(endpoint, "/api/displays/vdd-1/mode");
                assert!(body.width >= 640 && body.height >= 640);
            }
            _ => panic!("expected ResizeExisting"),
        }
    }

    #[test]
    fn core_qr_helpers_parse_target_and_validate_rgba() {
        let parsed =
            core_parse_host_target("http://192.168.1.9:7444/?token=lan_pass_42".to_string())
                .unwrap();
        assert_eq!(parsed.base_url, "http://192.168.1.9:7444");
        assert_eq!(parsed.token.as_deref(), Some("lan_pass_42"));

        let blank = vec![255u8; 32 * 32 * 4];
        assert_eq!(core_decode_qr_rgba(32, 32, blank).unwrap(), None);
    }
}
