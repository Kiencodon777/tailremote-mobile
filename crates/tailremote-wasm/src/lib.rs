use js_sys::{Array, Object, Reflect, Uint8Array};
use serde::Serialize;
use tailremote_core::{
    clipboard_ime, displays,
    gesture::{self, GestureEngine, TouchMode, TouchPoint},
    loupe::{LoupeState, NormalizedRect, SafeInsets},
    protocol::{
        self, ButtonAction, KeyAction, MagnifyPhase, ProtocolEncoder, TargetChannel, WirePacket,
    },
    viewport::{Point, Rect, ViewportState},
};
use wasm_bindgen::prelude::*;

fn packet_to_js(pkt: WirePacket) -> Result<JsValue, JsValue> {
    let obj = Object::new();
    match pkt {
        WirePacket::Binary { channel, bytes } => {
            let arr = Uint8Array::from(bytes.as_slice());
            Reflect::set(&obj, &"kind".into(), &"binary".into())?;
            Reflect::set(&obj, &"channel".into(), &channel.as_str().into())?;
            Reflect::set(&obj, &"bytes".into(), &arr.into())?;
        }
        WirePacket::Text { channel, json } => {
            Reflect::set(&obj, &"kind".into(), &"text".into())?;
            Reflect::set(&obj, &"channel".into(), &channel.as_str().into())?;
            Reflect::set(&obj, &"json".into(), &json.into())?;
        }
    }
    Ok(obj.into())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoupeStateJs {
    active: bool,
    finger_x: f64,
    finger_y: f64,
    center_x: f64,
    center_y: f64,
    zoom: f64,
    norm_x: f64,
    norm_y: f64,
    flipped: bool,
    source_rect: NormalizedRect,
}

impl From<LoupeState> for LoupeStateJs {
    fn from(s: LoupeState) -> Self {
        Self {
            active: s.active,
            finger_x: s.finger_x,
            finger_y: s.finger_y,
            center_x: s.center_x,
            center_y: s.center_y,
            zoom: s.zoom,
            norm_x: s.norm_x,
            norm_y: s.norm_y,
            flipped: s.flipped,
            source_rect: s.source_rect,
        }
    }
}

#[wasm_bindgen]
pub struct WasmProtocolEncoder {
    inner: ProtocolEncoder,
}

impl Default for WasmProtocolEncoder {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmProtocolEncoder {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: ProtocolEncoder::new(),
        }
    }

    pub fn pointer_seq(&self) -> u32 {
        self.inner.pointer_seq()
    }

    pub fn encode_mouse_move(
        &mut self,
        x: f64,
        y: f64,
        modifiers: u8,
        buttons: u8,
        mouse_channel_open: Option<bool>,
    ) -> Result<JsValue, JsValue> {
        let pkt = self.inner.encode_mouse_move(
            x,
            y,
            modifiers,
            buttons,
            mouse_channel_open.unwrap_or(true),
        );
        packet_to_js(pkt)
    }

    pub fn encode_mouse_button(
        &mut self,
        is_down: bool,
        button: u8,
        x: f64,
        y: f64,
        modifiers: u8,
    ) -> Result<JsValue, JsValue> {
        let action = if is_down {
            ButtonAction::Down
        } else {
            ButtonAction::Up
        };
        let pkt = self
            .inner
            .encode_mouse_button(action, button, x, y, modifiers);
        packet_to_js(pkt)
    }

    pub fn encode_wheel(
        &self,
        x: Option<f64>,
        y: Option<f64>,
        dx: f32,
        dy: f32,
        pixel: bool,
        modifiers: u8,
    ) -> Result<JsValue, JsValue> {
        let pkt = self.inner.encode_wheel(x, y, dx, dy, pixel, modifiers);
        packet_to_js(pkt)
    }

    pub fn encode_key(
        &self,
        is_down: bool,
        code: &str,
        modifiers: u8,
        repeat: bool,
    ) -> Result<JsValue, JsValue> {
        let action = if is_down { KeyAction::Down } else { KeyAction::Up };
        let pkt = self
            .inner
            .encode_key(action, code, modifiers, repeat)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        packet_to_js(pkt)
    }

    pub fn encode_text_chunks(&self, text: &str) -> JsValue {
        let normalized = clipboard_ime::normalize_nfc(text);
        let packets = self.inner.encode_text_chunks(&normalized);
        let arr = Array::new();
        for pkt in packets {
            if let WirePacket::Text { json, .. } = pkt {
                arr.push(&JsValue::from_str(&json));
            }
        }
        arr.into()
    }

    pub fn encode_magnify(
        &self,
        phase: &str,
        x: f64,
        y: f64,
        amount: f64,
    ) -> Result<String, JsValue> {
        let p = match phase {
            "begin" => MagnifyPhase::Begin,
            "change" => MagnifyPhase::Change,
            "end" => MagnifyPhase::End,
            other => {
                return Err(JsValue::from_str(&format!(
                    "invalid magnify phase: {other}"
                )))
            }
        };
        match self.inner.encode_magnify(p, x, y, amount) {
            WirePacket::Text { json, .. } => Ok(json),
            WirePacket::Binary { .. } => unreachable!(),
        }
    }

    pub fn encode_sas(&self) -> String {
        match self.inner.encode_sas() {
            WirePacket::Text { json, .. } => json,
            WirePacket::Binary { .. } => unreachable!(),
        }
    }
}

#[wasm_bindgen]
pub struct TailRemoteWasm;

#[wasm_bindgen]
impl TailRemoteWasm {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self
    }

    pub fn version() -> String {
        env!("CARGO_PKG_VERSION").to_string()
    }

    pub fn protocol_version() -> String {
        "2.3.0".to_string()
    }
}

impl Default for TailRemoteWasm {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
pub struct WasmViewport {
    inner: ViewportState,
}

impl Default for WasmViewport {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmViewport {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: ViewportState::new(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn measure(
        &mut self,
        left: f64,
        top: f64,
        width: f64,
        height: f64,
        video_w: f64,
        video_h: f64,
        dpr: f64,
    ) {
        self.inner.measure(
            Rect {
                left,
                top,
                width,
                height,
            },
            video_w,
            video_h,
            dpr,
        );
    }

    pub fn zoom_at(
        &mut self,
        requested_scale: f64,
        anchor_x: f64,
        anchor_y: f64,
        target_x: f64,
        target_y: f64,
    ) {
        self.inner.zoom_at(
            requested_scale,
            Point {
                x: anchor_x,
                y: anchor_y,
            },
            Point {
                x: target_x,
                y: target_y,
            },
        );
    }

    pub fn pan_by(&mut self, dx: f64, dy: f64) {
        self.inner.pan_by(dx, dy);
    }

    pub fn set_keyboard_inset(
        &mut self,
        inset_px: f64,
        anchor_client_y: Option<f64>,
        margin_px: Option<f64>,
    ) {
        self.inner
            .set_keyboard_inset(inset_px, anchor_client_y, margin_px);
    }

    pub fn point_at(&self, client_x: f64, client_y: f64, crop: bool) -> Result<JsValue, JsValue> {
        match self.inner.point_at(client_x, client_y, crop) {
            Some(pt) => serde_wasm_bindgen::to_value(&pt).map_err(|e| JsValue::from_str(&e.to_string())),
            None => Ok(JsValue::NULL),
        }
    }

    pub fn scale(&self) -> f64 {
        self.inner.scale()
    }

    pub fn max_scale(&self) -> f64 {
        self.inner.max_scale()
    }

    pub fn is_zoomed(&self) -> bool {
        self.inner.is_zoomed()
    }

    pub fn keyboard_inset(&self) -> f64 {
        self.inner.keyboard_inset()
    }

    pub fn transform_css(&self) -> String {
        self.inner.transform_css().to_string()
    }

    pub fn snapshot(&self) -> Result<JsValue, JsValue> {
        serde_wasm_bindgen::to_value(&self.inner.snapshot())
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

#[wasm_bindgen]
pub struct WasmGestureEngine {
    inner: GestureEngine,
}

impl Default for WasmGestureEngine {
    fn default() -> Self {
        Self::new()
    }
}

#[wasm_bindgen]
impl WasmGestureEngine {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self {
            inner: GestureEngine::new(),
        }
    }

    pub fn mode(&self) -> String {
        match self.inner.mode() {
            TouchMode::Direct => "direct".to_string(),
            TouchMode::Trackpad => "trackpad".to_string(),
        }
    }

    pub fn set_mode(&mut self, mode: &str) -> Result<JsValue, JsValue> {
        let m = match mode {
            "direct" => TouchMode::Direct,
            "trackpad" => TouchMode::Trackpad,
            other => return Err(JsValue::from_str(&format!("unknown touch mode: {other}"))),
        };
        let actions = self.inner.set_mode(m);
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn toggle_mode(&mut self) -> Result<JsValue, JsValue> {
        let actions = self.inner.toggle_mode();
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn cursor_pos(&self) -> Result<JsValue, JsValue> {
        serde_wasm_bindgen::to_value(&self.inner.cursor_pos())
            .map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn set_cursor_pos(&mut self, norm_x: f64, norm_y: f64) {
        self.inner.set_cursor_pos(norm_x, norm_y);
    }

    pub fn set_safe_insets(&mut self, top: f64, right: f64, bottom: f64, left: f64) {
        self.inner.set_safe_insets(SafeInsets {
            top,
            right,
            bottom,
            left,
        });
    }

    pub fn set_buttons_down(&mut self, mask: u8) {
        self.inner.set_buttons_down(mask);
    }

    pub fn is_loupe_active(&self) -> bool {
        self.inner.is_loupe_active()
    }

    pub fn cancel(&mut self) -> Result<JsValue, JsValue> {
        let actions = self.inner.cancel();
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn on_touch_start(
        &mut self,
        touches_js: JsValue,
        now_ms: f64,
        viewport: &mut WasmViewport,
    ) -> Result<JsValue, JsValue> {
        let touches: Vec<TouchPoint> = serde_wasm_bindgen::from_value(touches_js)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let actions = self
            .inner
            .on_touch_start(&touches, now_ms.max(0.0) as u64, &mut viewport.inner);
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn tick(&mut self, now_ms: f64, viewport: &WasmViewport) -> Result<JsValue, JsValue> {
        let actions = self.inner.tick(now_ms.max(0.0) as u64, &viewport.inner);
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn on_touch_move(
        &mut self,
        touches_js: JsValue,
        now_ms: f64,
        viewport: &mut WasmViewport,
    ) -> Result<JsValue, JsValue> {
        let touches: Vec<TouchPoint> = serde_wasm_bindgen::from_value(touches_js)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let actions = self
            .inner
            .on_touch_move(&touches, now_ms.max(0.0) as u64, &mut viewport.inner);
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }

    pub fn on_touch_end(
        &mut self,
        remaining_touches_js: JsValue,
        now_ms: f64,
        viewport: &mut WasmViewport,
    ) -> Result<JsValue, JsValue> {
        let touches: Vec<TouchPoint> = serde_wasm_bindgen::from_value(remaining_touches_js)
            .map_err(|e| JsValue::from_str(&e.to_string()))?;
        let actions = self
            .inner
            .on_touch_end(&touches, now_ms.max(0.0) as u64, &mut viewport.inner);
        serde_wasm_bindgen::to_value(&actions).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

#[wasm_bindgen]
pub fn to_u16(norm: f64) -> u16 {
    protocol::to_u16(norm)
}

#[wasm_bindgen]
pub fn normalize_nfc(text: &str) -> String {
    clipboard_ime::normalize_nfc(text)
}

#[wasm_bindgen]
pub fn encode_text_chunks(text: &str) -> JsValue {
    let normalized = clipboard_ime::normalize_nfc(text);
    let encoder = ProtocolEncoder::new();
    let packets = encoder.encode_text_chunks(&normalized);
    let arr = Array::new();
    for pkt in packets {
        if let WirePacket::Text { json, .. } = pkt {
            arr.push(&JsValue::from_str(&json));
        }
    }
    arr.into()
}

#[wasm_bindgen]
pub fn prepare_unicode_text(text: &str) -> Result<JsValue, JsValue> {
    let prepared = clipboard_ime::prepare_unicode_text(text);
    serde_wasm_bindgen::to_value(&prepared).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn compute_loupe(
    finger_x: f64,
    finger_y: f64,
    norm_x: f64,
    norm_y: f64,
    viewport_w: f64,
    viewport_h: f64,
    safe_top: f64,
    safe_right: f64,
    safe_bottom: f64,
    safe_left: f64,
    frame_width: f64,
    frame_height: f64,
) -> Result<JsValue, JsValue> {
    let state = LoupeState::compute(
        finger_x,
        finger_y,
        norm_x,
        norm_y,
        viewport_w,
        viewport_h,
        SafeInsets {
            top: safe_top,
            right: safe_right,
            bottom: safe_bottom,
            left: safe_left,
        },
        frame_width,
        frame_height,
    );
    serde_wasm_bindgen::to_value(&LoupeStateJs::from(state))
        .map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
#[allow(clippy::too_many_arguments)]
pub fn loupe_state(
    finger_x: f64,
    finger_y: f64,
    norm_x: f64,
    norm_y: f64,
    viewport_w: f64,
    viewport_h: f64,
    safe_top: f64,
    safe_right: f64,
    safe_bottom: f64,
    safe_left: f64,
    frame_width: f64,
    frame_height: f64,
) -> Result<JsValue, JsValue> {
    compute_loupe(
        finger_x,
        finger_y,
        norm_x,
        norm_y,
        viewport_w,
        viewport_h,
        safe_top,
        safe_right,
        safe_bottom,
        safe_left,
        frame_width,
        frame_height,
    )
}

#[wasm_bindgen]
pub fn compute_virtual_display_request(
    viewport_w: f64,
    viewport_h: f64,
    dpr: f64,
    platform: &str,
    data_saver: bool,
) -> Result<JsValue, JsValue> {
    let req = displays::compute_phone_virtual_display_request(
        viewport_w, viewport_h, dpr, platform, data_saver,
    );
    serde_wasm_bindgen::to_value(&req).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn compute_virtual_display(
    viewport_w: f64,
    viewport_h: f64,
    dpr: f64,
    platform: &str,
    data_saver: bool,
) -> Result<JsValue, JsValue> {
    compute_virtual_display_request(viewport_w, viewport_h, dpr, platform, data_saver)
}

#[wasm_bindgen]
pub fn plan_virtual_display(
    platform: &str,
    existing_virtual_id: Option<String>,
    session_id: Option<String>,
    width: u32,
    height: u32,
    hi_dpi: bool,
) -> Result<JsValue, JsValue> {
    let action = displays::plan_virtual_display_action(
        platform,
        existing_virtual_id.as_deref(),
        session_id.as_deref(),
        displays::VirtualDisplayRequest {
            width,
            height,
            hi_dpi,
        },
    );
    serde_wasm_bindgen::to_value(&action).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn decode_server_message(raw: &str) -> Result<JsValue, JsValue> {
    let msg = protocol::decode_server_message(raw);
    serde_wasm_bindgen::to_value(&msg).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn trackpad_gain(frame_width: f64, step_px: f64) -> f64 {
    gesture::trackpad_gain(frame_width, step_px)
}

#[wasm_bindgen]
pub fn point_at_frame(
    client_x: f64,
    client_y: f64,
    frame_left: f64,
    frame_top: f64,
    frame_width: f64,
    frame_height: f64,
) -> Result<JsValue, JsValue> {
    if frame_width <= 0.0 || frame_height <= 0.0 {
        return Ok(JsValue::NULL);
    }
    let w = (frame_width - 1.0).max(1.0);
    let h = (frame_height - 1.0).max(1.0);
    let pt = Point {
        x: ((client_x - frame_left) / w).clamp(0.0, 1.0),
        y: ((client_y - frame_top) / h).clamp(0.0, 1.0),
    };
    serde_wasm_bindgen::to_value(&pt).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn channel_name(channel: &str) -> String {
    match channel {
        "mouse" => TargetChannel::Mouse.as_str().to_string(),
        _ => TargetChannel::Input.as_str().to_string(),
    }
}

#[wasm_bindgen]
pub fn wasm_parse_host_target(raw: &str) -> Result<JsValue, JsValue> {
    let parsed = tailremote_core::parse_tailremote_qr_payload(raw)
        .map_err(|e| JsValue::from_str(&e))?;
    serde_wasm_bindgen::to_value(&parsed).map_err(|e| JsValue::from_str(&e.to_string()))
}

#[wasm_bindgen]
pub fn wasm_decode_qr_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Option<String>, JsValue> {
    tailremote_core::decode_qr_rgba(width, height, rgba).map_err(|e| JsValue::from_str(&e))
}
