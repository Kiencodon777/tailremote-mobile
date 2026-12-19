use serde::{Deserialize, Serialize};
use thiserror::Error;

pub const BIN_MOUSE_MOVE: u8 = 0x01;
pub const BIN_MOUSE_DOWN: u8 = 0x02;
pub const BIN_MOUSE_UP: u8 = 0x03;
pub const BIN_WHEEL: u8 = 0x04;
pub const BIN_KEY_DOWN: u8 = 0x05;
pub const BIN_KEY_UP: u8 = 0x06;

pub const BUTTON_BITS: [u8; 5] = [1, 4, 2, 8, 16];
pub const MAX_TEXT_CHUNK_UTF16: usize = 1024;
pub const MAX_KEY_CODE_LEN: usize = 255;

pub mod modifiers {
    pub const SHIFT: u8 = 0x01;
    pub const CTRL: u8 = 0x02;
    pub const ALT: u8 = 0x04;
    pub const META: u8 = 0x08;
    pub const CAPS_LOCK: u8 = 0x10;
}

/// Exact port of TailRemote `Xe` (`toU16`) + `DataView.setUint16` semantics:
/// `Math.round(Math.max(0, Math.min(1, n)) * 65535)` where `NaN` becomes `0`.
#[inline]
pub fn to_u16(norm: f64) -> u16 {
    if norm.is_nan() || norm <= 0.0 {
        return 0;
    }
    if norm >= 1.0 {
        return 65535;
    }
    (norm * 65535.0).round() as u16
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetChannel {
    Input,
    Mouse,
}

impl TargetChannel {
    #[inline]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Input => "input",
            Self::Mouse => "mouse",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ButtonAction {
    Down,
    Up,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum KeyAction {
    Down,
    Up,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MagnifyPhase {
    Begin,
    Change,
    End,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WirePacket {
    Binary {
        channel: TargetChannel,
        bytes: Vec<u8>,
    },
    Text {
        channel: TargetChannel,
        json: String,
    },
}

impl WirePacket {
    pub fn channel(&self) -> TargetChannel {
        match self {
            Self::Binary { channel, .. } | Self::Text { channel, .. } => *channel,
        }
    }
}

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum ProtocolError {
    #[error("key code must not be empty")]
    EmptyKeyCode,
    #[error("key code UTF-16 length {utf16_len} exceeds 255")]
    KeyCodeTooLongUtf16 { utf16_len: usize },
    #[error("key code produced 0 UTF-8 bytes within 255-byte limit")]
    KeyCodeEmptyUtf8,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ServerMessage {
    #[serde(rename = "display-configuration-changed")]
    DisplayConfigurationChanged,
    #[serde(rename = "direction-switched")]
    DirectionSwitched,
    #[serde(rename = "session-replaced")]
    SessionReplaced,
    #[serde(rename = "host-update-state")]
    HostUpdateState { update: serde_json::Value },
    #[serde(rename = "sas-result")]
    SasResult { ok: bool },
    #[serde(rename = "cursor-embedded")]
    CursorEmbedded { embedded: bool },
    #[serde(rename = "cursor-shape")]
    CursorShape { cursor: String },
    #[serde(rename = "clipboard-text")]
    ClipboardText {
        text: String,
        #[serde(default)]
        fetch: Option<bool>,
    },
    #[serde(rename = "clipboard-rich")]
    ClipboardRich,
    #[serde(rename = "clipboard-file")]
    ClipboardFile {
        token: String,
        name: String,
        size: u64,
        #[serde(default)]
        files: Option<Vec<serde_json::Value>>,
    },
    #[serde(other)]
    Unknown,
}

#[derive(Serialize)]
struct TextMessage<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    text: &'a str,
}

fn serialize_js_f64<S>(val: &f64, serializer: S) -> Result<S::Ok, S::Error>
where
    S: serde::Serializer,
{
    if val.is_finite() && val.fract() == 0.0 && *val >= i64::MIN as f64 && *val <= i64::MAX as f64
    {
        if *val == 0.0 {
            return serializer.serialize_i64(0);
        }
        return serializer.serialize_i64(*val as i64);
    }
    serializer.serialize_f64(*val)
}

#[derive(Serialize)]
struct MagnifyMessage {
    #[serde(rename = "type")]
    kind: &'static str,
    phase: MagnifyPhase,
    #[serde(serialize_with = "serialize_js_f64")]
    x: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    y: f64,
    #[serde(serialize_with = "serialize_js_f64")]
    amount: f64,
}

#[derive(Serialize)]
struct SasMessage {
    #[serde(rename = "type")]
    kind: &'static str,
}

#[derive(Debug, Clone, Default)]
pub struct ProtocolEncoder {
    pointer_seq: u32,
}

impl ProtocolEncoder {
    pub fn new() -> Self {
        Self { pointer_seq: 0 }
    }

    pub fn with_initial_seq(pointer_seq: u32) -> Self {
        Self { pointer_seq }
    }

    pub fn pointer_seq(&self) -> u32 {
        self.pointer_seq
    }

    #[inline]
    pub fn next_pointer_seq(&mut self) -> u32 {
        self.pointer_seq = self.pointer_seq.wrapping_add(1);
        if self.pointer_seq == 0 {
            self.pointer_seq = 1;
        }
        self.pointer_seq
    }

    pub fn encode_mouse_move(
        &mut self,
        x: f64,
        y: f64,
        modifiers: u8,
        buttons: u8,
        mouse_channel_open: bool,
    ) -> WirePacket {
        let channel = if buttons == 0 && mouse_channel_open {
            TargetChannel::Mouse
        } else {
            TargetChannel::Input
        };
        let ux = to_u16(x);
        let uy = to_u16(y);
        let seq = self.next_pointer_seq();
        let mut bytes = Vec::with_capacity(10);
        bytes.push(BIN_MOUSE_MOVE);
        bytes.push(modifiers);
        bytes.extend_from_slice(&ux.to_le_bytes());
        bytes.extend_from_slice(&uy.to_le_bytes());
        bytes.extend_from_slice(&seq.to_le_bytes());
        WirePacket::Binary { channel, bytes }
    }

    pub fn encode_mouse_button(
        &mut self,
        action: ButtonAction,
        button: u8,
        x: f64,
        y: f64,
        modifiers: u8,
    ) -> WirePacket {
        let opcode = match action {
            ButtonAction::Down => BIN_MOUSE_DOWN,
            ButtonAction::Up => BIN_MOUSE_UP,
        };
        let ux = to_u16(x);
        let uy = to_u16(y);
        let seq = self.next_pointer_seq();
        let mut bytes = Vec::with_capacity(11);
        bytes.push(opcode);
        bytes.push(modifiers);
        bytes.push(button);
        bytes.extend_from_slice(&ux.to_le_bytes());
        bytes.extend_from_slice(&uy.to_le_bytes());
        bytes.extend_from_slice(&seq.to_le_bytes());
        WirePacket::Binary {
            channel: TargetChannel::Input,
            bytes,
        }
    }

    pub fn encode_wheel(
        &self,
        x: Option<f64>,
        y: Option<f64>,
        dx: f32,
        dy: f32,
        pixel: bool,
        modifiers: u8,
    ) -> WirePacket {
        let (has_coords, ux, uy) = match (x, y) {
            (Some(vx), Some(vy)) if vx.is_finite() && vy.is_finite() => {
                (true, to_u16(vx), to_u16(vy))
            }
            _ => (false, 0u16, 0u16),
        };
        let flags = if pixel { 0x01 } else { 0x00 } | if has_coords { 0x02 } else { 0x00 };
        let dx_clean = if dx.is_nan() || dx == 0.0 { 0.0f32 } else { dx };
        let dy_clean = if dy.is_nan() || dy == 0.0 { 0.0f32 } else { dy };

        let mut bytes = Vec::with_capacity(15);
        bytes.push(BIN_WHEEL);
        bytes.push(modifiers);
        bytes.push(flags);
        bytes.extend_from_slice(&ux.to_le_bytes());
        bytes.extend_from_slice(&uy.to_le_bytes());
        bytes.extend_from_slice(&dx_clean.to_le_bytes());
        bytes.extend_from_slice(&dy_clean.to_le_bytes());
        WirePacket::Binary {
            channel: TargetChannel::Input,
            bytes,
        }
    }

    pub fn encode_key(
        &self,
        action: KeyAction,
        code: &str,
        modifiers: u8,
        repeat: bool,
    ) -> Result<WirePacket, ProtocolError> {
        let utf16_len = code.encode_utf16().count();
        if utf16_len == 0 {
            return Err(ProtocolError::EmptyKeyCode);
        }
        if utf16_len > MAX_KEY_CODE_LEN {
            return Err(ProtocolError::KeyCodeTooLongUtf16 { utf16_len });
        }

        // Exact parity with `TextEncoder.encodeInto(code, out.subarray(4, 259))`:
        // writes complete UTF-8 scalar values up to 255 bytes.
        let mut end = 0usize;
        for (idx, ch) in code.char_indices() {
            let next = idx + ch.len_utf8();
            if next <= MAX_KEY_CODE_LEN {
                end = next;
            } else {
                break;
            }
        }
        if end == 0 {
            return Err(ProtocolError::KeyCodeEmptyUtf8);
        }

        let opcode = match action {
            KeyAction::Down => BIN_KEY_DOWN,
            KeyAction::Up => BIN_KEY_UP,
        };
        let mut bytes = Vec::with_capacity(4 + end);
        bytes.push(opcode);
        bytes.push(modifiers);
        bytes.push(if repeat { 1 } else { 0 });
        bytes.push(end as u8);
        bytes.extend_from_slice(&code.as_bytes()[..end]);
        Ok(WirePacket::Binary {
            channel: TargetChannel::Input,
            bytes,
        })
    }

    pub fn encode_text_chunks(&self, text: &str) -> Vec<WirePacket> {
        if text.is_empty() {
            return Vec::new();
        }
        let mut packets = Vec::new();
        let mut chunk = String::new();
        let mut utf16_count = 0usize;
        for ch in text.chars() {
            let len16 = ch.len_utf16();
            if utf16_count + len16 > MAX_TEXT_CHUNK_UTF16 && !chunk.is_empty() {
                let json = serde_json::to_string(&TextMessage {
                    kind: "text",
                    text: &chunk,
                })
                .expect("TextMessage serialization cannot fail");
                packets.push(WirePacket::Text {
                    channel: TargetChannel::Input,
                    json,
                });
                chunk.clear();
                utf16_count = 0;
            }
            chunk.push(ch);
            utf16_count += len16;
        }
        if !chunk.is_empty() {
            let json = serde_json::to_string(&TextMessage {
                kind: "text",
                text: &chunk,
            })
            .expect("TextMessage serialization cannot fail");
            packets.push(WirePacket::Text {
                channel: TargetChannel::Input,
                json,
            });
        }
        packets
    }

    pub fn encode_magnify(&self, phase: MagnifyPhase, x: f64, y: f64, amount: f64) -> WirePacket {
        let json = serde_json::to_string(&MagnifyMessage {
            kind: "magnify",
            phase,
            x,
            y,
            amount,
        })
        .expect("MagnifyMessage serialization cannot fail");
        WirePacket::Text {
            channel: TargetChannel::Input,
            json,
        }
    }

    pub fn encode_sas(&self) -> WirePacket {
        let json = serde_json::to_string(&SasMessage { kind: "sas" })
            .expect("SasMessage serialization cannot fail");
        WirePacket::Text {
            channel: TargetChannel::Input,
            json,
        }
    }
}

pub fn decode_server_message(raw: &str) -> ServerMessage {
    match raw {
        "display-configuration-changed" => ServerMessage::DisplayConfigurationChanged,
        "direction-switched" => ServerMessage::DirectionSwitched,
        "session-replaced" => ServerMessage::SessionReplaced,
        _ => serde_json::from_str::<ServerMessage>(raw).unwrap_or(ServerMessage::Unknown),
    }
}
