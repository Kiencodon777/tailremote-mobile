pub mod clipboard_ime;
pub mod displays;
pub mod gesture;
pub mod loupe;
pub mod protocol;
pub mod qr;
pub mod viewport;

pub use clipboard_ime::{
    normalize_nfc, prepare_clipboard_paste_sequence, prepare_unicode_text, ClipboardPastePlan,
    PreparedUnicodeText,
};
pub use displays::{
    compute_phone_virtual_display_request, normalize_mac_virtual_target,
    plan_virtual_display_action, resolve_offer_max_size, viewer_match_target, DisplayInfo,
    DisplayModeEntry, HostStatus, OfferMaxSize, OfferRequest, OfferResponse,
    ResizeDisplayModeBody, SessionStats, VirtualDisplayAction, VirtualDisplayRequest,
};
pub use gesture::{
    trackpad_gain, GestureAction, GestureEngine, HapticKind, TouchMode, TouchPoint,
};
pub use loupe::{
    LoupeState, NormalizedRect, SafeInsets, LOUPE_DIAMETER_PX, LOUPE_OFFSET_Y_PX, LOUPE_ZOOM,
};
pub use protocol::{
    decode_server_message, modifiers, to_u16, ButtonAction, KeyAction, MagnifyPhase,
    ProtocolEncoder, ProtocolError, ServerMessage, TargetChannel, WirePacket, BIN_KEY_DOWN,
    BIN_KEY_UP, BIN_MOUSE_DOWN, BIN_MOUSE_MOVE, BIN_MOUSE_UP, BIN_WHEEL, BUTTON_BITS,
};
pub use qr::{decode_qr_rgba, parse_tailremote_qr_payload, ParsedHostTarget};
pub use viewport::{DisplayMode, Point, Rect, ViewportSnapshot, ViewportState};
