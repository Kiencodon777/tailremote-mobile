use serde::{Deserialize, Serialize};

pub const LOUPE_ZOOM: f64 = 2.5;
pub const LOUPE_DIAMETER_PX: f64 = 128.0;
pub const LOUPE_OFFSET_Y_PX: f64 = 84.0;
pub const LOUPE_EDGE_PAD_PX: f64 = 8.0;

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct SafeInsets {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize, Deserialize)]
pub struct NormalizedRect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct LoupeState {
    pub active: bool,
    pub finger_x: f64,
    pub finger_y: f64,
    pub center_x: f64,
    pub center_y: f64,
    pub zoom: f64,
    pub norm_x: f64,
    pub norm_y: f64,
    pub flipped: bool,
    pub source_rect: NormalizedRect,
}

impl LoupeState {
    #[allow(clippy::too_many_arguments)]
    pub fn compute(
        finger_x: f64,
        finger_y: f64,
        norm_x: f64,
        norm_y: f64,
        viewport_w: f64,
        viewport_h: f64,
        safe_insets: SafeInsets,
        frame_w: f64,
        frame_h: f64,
    ) -> Self {
        let radius = LOUPE_DIAMETER_PX * 0.5;
        let vp_w = if viewport_w.is_finite() {
            viewport_w.max(0.0)
        } else {
            0.0
        };
        let vp_h = if viewport_h.is_finite() {
            viewport_h.max(0.0)
        } else {
            0.0
        };
        let safe_top = if safe_insets.top.is_finite() {
            safe_insets.top.max(0.0)
        } else {
            0.0
        };
        let safe_right = if safe_insets.right.is_finite() {
            safe_insets.right.max(0.0)
        } else {
            0.0
        };
        let safe_bottom = if safe_insets.bottom.is_finite() {
            safe_insets.bottom.max(0.0)
        } else {
            0.0
        };
        let safe_left = if safe_insets.left.is_finite() {
            safe_insets.left.max(0.0)
        } else {
            0.0
        };

        let fx = if finger_x.is_finite() {
            finger_x
        } else {
            vp_w * 0.5
        };
        let fy = if finger_y.is_finite() {
            finger_y
        } else {
            vp_h * 0.5
        };

        let min_y = safe_top + radius + LOUPE_EDGE_PAD_PX;
        let max_y = (vp_h - safe_bottom - radius - LOUPE_EDGE_PAD_PX).max(min_y);

        let mut center_y = fy - LOUPE_OFFSET_Y_PX;
        let mut flipped = false;
        if center_y < min_y {
            flipped = true;
            center_y = fy + LOUPE_OFFSET_Y_PX;
        }
        center_y = center_y.clamp(min_y, max_y);

        let min_x = safe_left + radius + LOUPE_EDGE_PAD_PX;
        let max_x = (vp_w - safe_right - radius - LOUPE_EDGE_PAD_PX).max(min_x);
        let center_x = fx.clamp(min_x, max_x);

        let fw = if frame_w.is_finite() {
            frame_w.max(1.0)
        } else {
            1.0
        };
        let fh = if frame_h.is_finite() {
            frame_h.max(1.0)
        } else {
            1.0
        };
        let span_x = (LOUPE_DIAMETER_PX / LOUPE_ZOOM / fw).clamp(0.0, 1.0);
        let span_y = (LOUPE_DIAMETER_PX / LOUPE_ZOOM / fh).clamp(0.0, 1.0);
        let clamped_x = if norm_x.is_finite() {
            norm_x.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let clamped_y = if norm_y.is_finite() {
            norm_y.clamp(0.0, 1.0)
        } else {
            0.0
        };

        let src_x = (clamped_x - span_x * 0.5).clamp(0.0, (1.0 - span_x).max(0.0));
        let src_y = (clamped_y - span_y * 0.5).clamp(0.0, (1.0 - span_y).max(0.0));

        Self {
            active: true,
            finger_x: fx,
            finger_y: fy,
            center_x,
            center_y,
            zoom: LOUPE_ZOOM,
            norm_x: clamped_x,
            norm_y: clamped_y,
            flipped,
            source_rect: NormalizedRect {
                x: src_x,
                y: src_y,
                width: span_x,
                height: span_y,
            },
        }
    }
}
