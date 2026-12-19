use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::protocol::{modifiers, KeyAction, ProtocolEncoder, WirePacket};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PreparedUnicodeText {
    pub normalized: String,
    pub clipboard_text: String,
    pub text_packets: Vec<WirePacket>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ClipboardPastePlan {
    pub clipboard_text: String,
    pub paste_keys: Vec<WirePacket>,
}

/// Normalizes decomposed iOS/Android Telex/VNI diacritics (NFD) to precomposed NFC UTF-8,
/// preventing dead-key and combining-mark artifacts on Windows `KEYEVENTF_UNICODE`.
pub fn normalize_nfc(text: &str) -> String {
    text.nfc().collect()
}

pub fn prepare_unicode_text(text: &str) -> PreparedUnicodeText {
    let normalized = normalize_nfc(text);
    let encoder = ProtocolEncoder::new();
    let text_packets = encoder.encode_text_chunks(&normalized);
    PreparedUnicodeText {
        clipboard_text: normalized.clone(),
        normalized,
        text_packets,
    }
}

/// Builds a clipboard-paste plan: caller MUST `await POST /api/clipboard` with `clipboard_text`
/// before transmitting `paste_keys` (`Ctrl+V` on Windows/Linux or `Cmd+V` on macOS).
pub fn prepare_clipboard_paste_sequence(
    encoder: &ProtocolEncoder,
    text: &str,
    platform_macos: bool,
) -> ClipboardPastePlan {
    let clipboard_text = normalize_nfc(text);
    let mod_mask = if platform_macos {
        modifiers::META
    } else {
        modifiers::CTRL
    };
    let paste_keys = vec![
        encoder
            .encode_key(KeyAction::Down, "KeyV", mod_mask, false)
            .expect("KeyV is valid"),
        encoder
            .encode_key(KeyAction::Up, "KeyV", mod_mask, false)
            .expect("KeyV is valid"),
    ];
    ClipboardPastePlan {
        clipboard_text,
        paste_keys,
    }
}
