use serde::{Deserialize, Serialize};

use crate::loupe::{LoupeState, SafeInsets};
use crate::viewport::{Point, ViewportState};

pub const LONG_PRESS_MS: u64 = 350;
pub const TRACKPAD_HOLD_MS: u64 = 480;
pub const DOUBLE_TAP_MS: u64 = 300;
pub const DOUBLE_TAP_PX: f64 = 24.0;
pub const HOLD_STATIONARY_PX: f64 = 8.0;
pub const LOUPE_MICRO_DRAG_PX: f64 = 6.0;
pub const TRACKPAD_MOVE_THRESHOLD_PX: f64 = 3.0;
pub const PAIR_LOCK_THRESHOLD_PX: f64 = 12.0;
pub const PINCH_MIN_SPREAD_PX: f64 = 10.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TouchMode {
    #[default]
    Direct,
    Trackpad,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct TouchPoint {
    pub id: u64,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HapticKind {
    RightClick,
    LoupeActivate,
    ModeSwitch,
    KeyTap,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GestureAction {
    MoveCursor {
        norm_x: f64,
        norm_y: f64,
    },
    MouseDown {
        button: u8,
        norm_x: f64,
        norm_y: f64,
        click_count: u8,
    },
    MouseUp {
        button: u8,
        norm_x: f64,
        norm_y: f64,
        click_count: u8,
    },
    Click {
        button: u8,
        norm_x: f64,
        norm_y: f64,
        click_count: u8,
    },
    Wheel {
        norm_x: f64,
        norm_y: f64,
        dx: f64,
        dy: f64,
    },
    ZoomAt {
        next_scale: f64,
        anchor_x: f64,
        anchor_y: f64,
        target_x: f64,
        target_y: f64,
    },
    PanBy {
        dx: f64,
        dy: f64,
    },
    ShowContextRing {
        client_x: f64,
        client_y: f64,
    },
    TriggerHaptic(HapticKind),
    UpdateLoupe(LoupeState),
    HideLoupe,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DirectSinglePhase {
    Pending,
    HoldActivated { hold_x_bits: u64, hold_y_bits: u64 },
    PrecisionLoupe,
    DirectDrag,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PairKind {
    Undecided,
    Pinch,
    Scroll,
}

#[derive(Debug, Clone)]
enum ActiveGesture {
    DirectSingle {
        start_x: f64,
        start_y: f64,
        last_x: f64,
        last_y: f64,
        start_ms: u64,
        phase: DirectSinglePhase,
    },
    TrackpadSingle {
        last_x: f64,
        last_y: f64,
        start_ms: u64,
        moved: bool,
        drag: bool,
    },
    Pair {
        direct: bool,
        last_x: f64,
        last_y: f64,
        start_x: f64,
        start_y: f64,
        span: f64,
        start_span: f64,
        kind: PairKind,
        moved: bool,
        target: Option<Point>,
    },
    Pan {
        direct: bool,
        last_x: f64,
        last_y: f64,
        moved: bool,
    },
}

#[derive(Debug, Clone, Copy)]
struct TapRecord {
    ms: u64,
    x: f64,
    y: f64,
}

/// Exact port of `Lo` (`trackpadGain` in `web/input-touch.js:3-7`).
pub fn trackpad_gain(frame_width: f64, step_px: f64) -> f64 {
    if !frame_width.is_finite() || !step_px.is_finite() {
        return 1.0;
    }
    let a = ((frame_width - 450.0) / 650.0).clamp(0.0, 1.0);
    let b = ((step_px - 3.0) / 9.0).clamp(0.0, 1.0);
    1.0 + (1.0 + 0.45 * a - 1.0) * b
}

#[derive(Debug, Clone)]
pub struct GestureEngine {
    mode: TouchMode,
    cursor_pos: Point,
    active: Option<ActiveGesture>,
    last_tap: Option<TapRecord>,
    buttons_down: u8,
    safe_insets: SafeInsets,
}

impl Default for GestureEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl GestureEngine {
    pub fn new() -> Self {
        Self {
            mode: TouchMode::Direct,
            cursor_pos: Point { x: 0.5, y: 0.5 },
            active: None,
            last_tap: None,
            buttons_down: 0,
            safe_insets: SafeInsets::default(),
        }
    }

    pub fn mode(&self) -> TouchMode {
        self.mode
    }

    pub fn set_mode(&mut self, mode: TouchMode) -> Vec<GestureAction> {
        if self.mode == mode {
            return Vec::new();
        }
        let mut actions = self.cancel();
        self.mode = mode;
        actions.push(GestureAction::TriggerHaptic(HapticKind::ModeSwitch));
        actions
    }

    pub fn toggle_mode(&mut self) -> Vec<GestureAction> {
        let next = match self.mode {
            TouchMode::Direct => TouchMode::Trackpad,
            TouchMode::Trackpad => TouchMode::Direct,
        };
        self.set_mode(next)
    }

    pub fn cursor_pos(&self) -> Point {
        self.cursor_pos
    }

    pub fn set_cursor_pos(&mut self, norm_x: f64, norm_y: f64) {
        self.cursor_pos = Point {
            x: norm_x.clamp(0.0, 1.0),
            y: norm_y.clamp(0.0, 1.0),
        };
    }

    pub fn set_safe_insets(&mut self, insets: SafeInsets) {
        self.safe_insets = insets;
    }

    pub fn set_buttons_down(&mut self, buttons_mask: u8) {
        self.buttons_down = buttons_mask;
    }

    pub fn is_loupe_active(&self) -> bool {
        matches!(
            self.active,
            Some(ActiveGesture::DirectSingle {
                phase: DirectSinglePhase::PrecisionLoupe,
                ..
            })
        )
    }

    pub fn cancel(&mut self) -> Vec<GestureAction> {
        let mut actions = Vec::new();
        if let Some(active) = self.active.take() {
            match active {
                ActiveGesture::DirectSingle {
                    phase: DirectSinglePhase::DirectDrag,
                    ..
                }
                | ActiveGesture::TrackpadSingle { drag: true, .. } => {
                    actions.push(GestureAction::MouseUp {
                        button: 0,
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                        click_count: 1,
                    });
                }
                ActiveGesture::DirectSingle {
                    phase:
                        DirectSinglePhase::HoldActivated { .. } | DirectSinglePhase::PrecisionLoupe,
                    ..
                } => {
                    actions.push(GestureAction::HideLoupe);
                }
                _ => {}
            }
        }
        actions
    }

    pub fn on_touch_start(
        &mut self,
        touches: &[TouchPoint],
        now_ms: u64,
        viewport: &mut ViewportState,
    ) -> Vec<GestureAction> {
        if viewport.frame().is_none() || touches.is_empty() {
            return Vec::new();
        }

        let mut actions = Vec::new();

        // When a 2nd finger touches down during HoldActivated or PrecisionLoupe,
        // cancel the loupe/ring immediately without firing a stray click.
        let was_hold_or_loupe = matches!(
            self.active,
            Some(ActiveGesture::DirectSingle {
                phase: DirectSinglePhase::HoldActivated { .. } | DirectSinglePhase::PrecisionLoupe,
                ..
            })
        );
        if was_hold_or_loupe && touches.len() >= 2 {
            actions.push(GestureAction::HideLoupe);
            self.active = None;
        } else {
            actions.extend(self.cancel());
        }

        let count = touches.len();
        let center = centroid(touches);
        let direct = self.mode == TouchMode::Direct && self.buttons_down == 0;

        if count >= 3 {
            self.active = Some(ActiveGesture::Pan {
                direct,
                last_x: center.x,
                last_y: center.y,
                moved: false,
            });
        } else if count == 2 {
            let span = pair_span(touches);
            let target = if direct {
                viewport.point_at(center.x, center.y, false)
            } else {
                Some(self.cursor_pos)
            };
            if let Some(t) = target {
                self.cursor_pos = t;
            }
            self.active = Some(ActiveGesture::Pair {
                direct,
                last_x: center.x,
                last_y: center.y,
                start_x: center.x,
                start_y: center.y,
                span,
                start_span: span,
                kind: PairKind::Undecided,
                moved: false,
                target,
            });
        } else if direct {
            let pt = touches[0];
            if let Some(norm) = viewport.point_at(pt.x, pt.y, false) {
                self.cursor_pos = norm;
                self.active = Some(ActiveGesture::DirectSingle {
                    start_x: pt.x,
                    start_y: pt.y,
                    last_x: pt.x,
                    last_y: pt.y,
                    start_ms: now_ms,
                    phase: DirectSinglePhase::Pending,
                });
            } else {
                self.active = None;
            }
        } else {
            let pt = touches[0];
            self.move_trackpad(0.0, 0.0, viewport);
            actions.push(GestureAction::MoveCursor {
                norm_x: self.cursor_pos.x,
                norm_y: self.cursor_pos.y,
            });
            self.active = Some(ActiveGesture::TrackpadSingle {
                last_x: pt.x,
                last_y: pt.y,
                start_ms: now_ms,
                moved: false,
                drag: false,
            });
        }

        actions
    }

    pub fn tick(&mut self, now_ms: u64, _viewport: &ViewportState) -> Vec<GestureAction> {
        let mut actions = Vec::new();
        match &mut self.active {
            Some(ActiveGesture::DirectSingle {
                last_x,
                last_y,
                start_ms,
                phase,
                ..
            }) => {
                if *phase == DirectSinglePhase::Pending
                    && now_ms.saturating_sub(*start_ms) >= LONG_PRESS_MS
                {
                    *phase = DirectSinglePhase::HoldActivated {
                        hold_x_bits: last_x.to_bits(),
                        hold_y_bits: last_y.to_bits(),
                    };
                    actions.push(GestureAction::TriggerHaptic(HapticKind::RightClick));
                    actions.push(GestureAction::ShowContextRing {
                        client_x: *last_x,
                        client_y: *last_y,
                    });
                }
            }
            Some(ActiveGesture::TrackpadSingle {
                start_ms,
                moved,
                drag,
                ..
            }) => {
                if !*drag && !*moved && now_ms.saturating_sub(*start_ms) >= TRACKPAD_HOLD_MS {
                    *drag = true;
                    actions.push(GestureAction::MouseDown {
                        button: 0,
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                        click_count: 1,
                    });
                }
            }
            _ => {}
        }
        actions
    }

    pub fn on_touch_move(
        &mut self,
        touches: &[TouchPoint],
        now_ms: u64,
        viewport: &mut ViewportState,
    ) -> Vec<GestureAction> {
        if viewport.frame().is_none() || touches.is_empty() {
            return Vec::new();
        }

        let expected_count = match &self.active {
            Some(ActiveGesture::DirectSingle { .. }) | Some(ActiveGesture::TrackpadSingle { .. }) => 1,
            Some(ActiveGesture::Pair { .. }) => 2,
            Some(ActiveGesture::Pan { .. }) => 3,
            None => return Vec::new(),
        };

        if expected_count < 3 && touches.len() != expected_count {
            return Vec::new();
        }
        if expected_count == 3 && touches.len() < 3 {
            return Vec::new();
        }

        let mut actions = Vec::new();
        let center = centroid(touches);

        // Allow timer progression when caller drives move directly with elapsed `now_ms`.
        let should_check_timer = match &self.active {
            Some(ActiveGesture::DirectSingle {
                start_x,
                start_y,
                start_ms,
                phase: DirectSinglePhase::Pending,
                ..
            }) => {
                now_ms.saturating_sub(*start_ms) >= LONG_PRESS_MS
                    && (center.x - *start_x).hypot(center.y - *start_y) < HOLD_STATIONARY_PX
            }
            Some(ActiveGesture::TrackpadSingle {
                start_ms,
                moved: false,
                drag: false,
                ..
            }) => now_ms.saturating_sub(*start_ms) >= TRACKPAD_HOLD_MS,
            _ => false,
        };
        if should_check_timer {
            actions.extend(self.tick(now_ms, viewport));
        }

        match self.active.take() {
            Some(ActiveGesture::DirectSingle {
                start_x,
                start_y,
                mut last_x,
                mut last_y,
                start_ms,
                mut phase,
            }) => {
                let pt = touches[0];
                match phase {
                    DirectSinglePhase::Pending => {
                        let travel = (pt.x - start_x).hypot(pt.y - start_y);
                        if travel < HOLD_STATIONARY_PX {
                            last_x = pt.x;
                            last_y = pt.y;
                        } else {
                            phase = DirectSinglePhase::DirectDrag;
                            actions.push(GestureAction::MouseDown {
                                button: 0,
                                norm_x: self.cursor_pos.x,
                                norm_y: self.cursor_pos.y,
                                click_count: 1,
                            });
                            if let Some(norm) = viewport.point_at(pt.x, pt.y, true) {
                                self.cursor_pos = norm;
                            }
                            actions.push(GestureAction::MoveCursor {
                                norm_x: self.cursor_pos.x,
                                norm_y: self.cursor_pos.y,
                            });
                            last_x = pt.x;
                            last_y = pt.y;
                        }
                    }
                    DirectSinglePhase::HoldActivated {
                        hold_x_bits,
                        hold_y_bits,
                    } => {
                        let hold_x = f64::from_bits(hold_x_bits);
                        let hold_y = f64::from_bits(hold_y_bits);
                        let post_travel = (pt.x - hold_x).hypot(pt.y - hold_y);
                        if post_travel >= LOUPE_MICRO_DRAG_PX {
                            phase = DirectSinglePhase::PrecisionLoupe;
                            if let Some(norm) = viewport.point_at(pt.x, pt.y, true) {
                                self.cursor_pos = norm;
                            }
                            let loupe = self.build_loupe_state(pt.x, pt.y, viewport);
                            actions.push(GestureAction::TriggerHaptic(HapticKind::LoupeActivate));
                            actions.push(GestureAction::MoveCursor {
                                norm_x: self.cursor_pos.x,
                                norm_y: self.cursor_pos.y,
                            });
                            actions.push(GestureAction::UpdateLoupe(loupe));
                            last_x = pt.x;
                            last_y = pt.y;
                        }
                    }
                    DirectSinglePhase::PrecisionLoupe => {
                        if let Some(norm) = viewport.point_at(pt.x, pt.y, true) {
                            self.cursor_pos = norm;
                        }
                        let loupe = self.build_loupe_state(pt.x, pt.y, viewport);
                        actions.push(GestureAction::MoveCursor {
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                        });
                        actions.push(GestureAction::UpdateLoupe(loupe));
                        last_x = pt.x;
                        last_y = pt.y;
                    }
                    DirectSinglePhase::DirectDrag => {
                        if let Some(norm) = viewport.point_at(pt.x, pt.y, true) {
                            self.cursor_pos = norm;
                        }
                        actions.push(GestureAction::MoveCursor {
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                        });
                        last_x = pt.x;
                        last_y = pt.y;
                    }
                }
                self.active = Some(ActiveGesture::DirectSingle {
                    start_x,
                    start_y,
                    last_x,
                    last_y,
                    start_ms,
                    phase,
                });
            }
            Some(ActiveGesture::TrackpadSingle {
                mut last_x,
                mut last_y,
                start_ms,
                mut moved,
                drag,
            }) => {
                let pt = touches[0];
                let dx = pt.x - last_x;
                let dy = pt.y - last_y;
                let step = dx.hypot(dy);
                if moved || step >= TRACKPAD_MOVE_THRESHOLD_PX {
                    self.move_trackpad(dx, dy, viewport);
                    actions.push(GestureAction::MoveCursor {
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                    });
                    moved = true;
                    last_x = pt.x;
                    last_y = pt.y;
                }
                self.active = Some(ActiveGesture::TrackpadSingle {
                    last_x,
                    last_y,
                    start_ms,
                    moved,
                    drag,
                });
            }
            Some(ActiveGesture::Pair {
                direct,
                mut last_x,
                mut last_y,
                start_x,
                start_y,
                mut span,
                start_span,
                mut kind,
                mut moved,
                target,
            }) => {
                let new_span = pair_span(touches);
                let dx = center.x - last_x;
                let dy = center.y - last_y;

                let mut ready = true;
                if kind == PairKind::Undecided {
                    let spread = (new_span - start_span).abs();
                    let travel = (center.x - start_x).hypot(center.y - start_y);
                    if spread.max(travel) < PAIR_LOCK_THRESHOLD_PX {
                        ready = false;
                    } else {
                        kind = if spread >= travel * 0.7 && spread >= PINCH_MIN_SPREAD_PX {
                            PairKind::Pinch
                        } else {
                            PairKind::Scroll
                        };
                    }
                }

                if ready {
                    match kind {
                        PairKind::Pinch => {
                            if span > 0.0 {
                                let next_scale = viewport.scale() * new_span / span;
                                viewport.zoom_at(
                                    next_scale,
                                    Point {
                                        x: last_x,
                                        y: last_y,
                                    },
                                    center,
                                );
                                actions.push(GestureAction::ZoomAt {
                                    next_scale,
                                    anchor_x: last_x,
                                    anchor_y: last_y,
                                    target_x: center.x,
                                    target_y: center.y,
                                });
                            }
                            if !direct {
                                self.clamp_cursor_to_viewport(viewport);
                            }
                        }
                        PairKind::Scroll => {
                            if target.is_some() {
                                actions.push(GestureAction::Wheel {
                                    norm_x: self.cursor_pos.x,
                                    norm_y: self.cursor_pos.y,
                                    dx: -dx,
                                    dy: -dy,
                                });
                            }
                        }
                        PairKind::Undecided => {}
                    }
                    span = new_span;
                    moved = true;
                    last_x = center.x;
                    last_y = center.y;
                }

                self.active = Some(ActiveGesture::Pair {
                    direct,
                    last_x,
                    last_y,
                    start_x,
                    start_y,
                    span,
                    start_span,
                    kind,
                    moved,
                    target,
                });
            }
            Some(ActiveGesture::Pan {
                direct,
                mut last_x,
                mut last_y,
                mut moved,
            }) => {
                let dx = center.x - last_x;
                let dy = center.y - last_y;
                let step = dx.hypot(dy);
                if moved || step >= TRACKPAD_MOVE_THRESHOLD_PX {
                    viewport.pan_by(dx, dy);
                    actions.push(GestureAction::PanBy { dx, dy });
                    moved = true;
                    last_x = center.x;
                    last_y = center.y;
                }
                self.active = Some(ActiveGesture::Pan {
                    direct,
                    last_x,
                    last_y,
                    moved,
                });
            }
            None => {}
        }

        actions
    }

    pub fn on_touch_end(
        &mut self,
        remaining_touches: &[TouchPoint],
        now_ms: u64,
        viewport: &mut ViewportState,
    ) -> Vec<GestureAction> {
        if !remaining_touches.is_empty() {
            return Vec::new();
        }
        let Some(active) = self.active.take() else {
            return Vec::new();
        };

        let mut actions = Vec::new();
        match active {
            ActiveGesture::DirectSingle {
                last_x,
                last_y,
                start_ms,
                phase,
                ..
            } => {
                // If timer elapsed before release without intermediate move/tick
                let effective_phase = if phase == DirectSinglePhase::Pending
                    && now_ms.saturating_sub(start_ms) >= LONG_PRESS_MS
                {
                    actions.push(GestureAction::TriggerHaptic(HapticKind::RightClick));
                    actions.push(GestureAction::ShowContextRing {
                        client_x: last_x,
                        client_y: last_y,
                    });
                    DirectSinglePhase::HoldActivated {
                        hold_x_bits: last_x.to_bits(),
                        hold_y_bits: last_y.to_bits(),
                    }
                } else {
                    phase
                };

                match effective_phase {
                    DirectSinglePhase::Pending => {
                        let is_double = self.last_tap.is_some_and(|prev| {
                            now_ms.saturating_sub(prev.ms) <= DOUBLE_TAP_MS
                                && (last_x - prev.x).hypot(last_y - prev.y) < DOUBLE_TAP_PX
                        });
                        let click_count = if is_double { 2 } else { 1 };
                        if is_double {
                            self.last_tap = None;
                        } else {
                            self.last_tap = Some(TapRecord {
                                ms: now_ms,
                                x: last_x,
                                y: last_y,
                            });
                        }
                        actions.push(GestureAction::Click {
                            button: 0,
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                            click_count,
                        });
                    }
                    DirectSinglePhase::HoldActivated { .. } => {
                        actions.push(GestureAction::HideLoupe);
                        actions.push(GestureAction::Click {
                            button: 2,
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                            click_count: 1,
                        });
                    }
                    DirectSinglePhase::PrecisionLoupe => {
                        actions.push(GestureAction::Click {
                            button: 0,
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                            click_count: 1,
                        });
                        actions.push(GestureAction::HideLoupe);
                    }
                    DirectSinglePhase::DirectDrag => {
                        actions.push(GestureAction::MouseUp {
                            button: 0,
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                            click_count: 1,
                        });
                    }
                }
            }
            ActiveGesture::TrackpadSingle { moved, drag, .. } => {
                if drag {
                    actions.push(GestureAction::MouseUp {
                        button: 0,
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                        click_count: 1,
                    });
                } else if !moved {
                    actions.push(GestureAction::Click {
                        button: 0,
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                        click_count: 1,
                    });
                }
            }
            ActiveGesture::Pair {
                direct,
                kind,
                moved,
                target,
                ..
            } => {
                if kind == PairKind::Pinch {
                    if !direct {
                        self.clamp_cursor_to_viewport(viewport);
                        actions.push(GestureAction::MoveCursor {
                            norm_x: self.cursor_pos.x,
                            norm_y: self.cursor_pos.y,
                        });
                    }
                } else if !moved && target.is_some() {
                    actions.push(GestureAction::Click {
                        button: 2,
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                        click_count: 1,
                    });
                }
            }
            ActiveGesture::Pan { direct, .. } => {
                if !direct {
                    self.clamp_cursor_to_viewport(viewport);
                    actions.push(GestureAction::MoveCursor {
                        norm_x: self.cursor_pos.x,
                        norm_y: self.cursor_pos.y,
                    });
                }
            }
        }

        actions
    }

    fn build_loupe_state(&self, finger_x: f64, finger_y: f64, viewport: &ViewportState) -> LoupeState {
        let (vp_w, vp_h) = viewport
            .viewport()
            .map(|v| (v.width, v.height))
            .unwrap_or((390.0, 844.0));
        let (frame_w, frame_h) = viewport
            .frame()
            .map(|f| (f.width, f.height))
            .unwrap_or((1920.0, 1080.0));
        LoupeState::compute(
            finger_x,
            finger_y,
            self.cursor_pos.x,
            self.cursor_pos.y,
            vp_w,
            vp_h,
            self.safe_insets,
            frame_w,
            frame_h,
        )
    }

    fn clamp_cursor_to_viewport(&mut self, viewport: &ViewportState) {
        let (Some(frame), Some(vp)) = (viewport.frame(), viewport.viewport()) else {
            return;
        };
        let min_x = ((vp.left - frame.left) / frame.width).max(0.0);
        let max_x = ((vp.right() - frame.left) / frame.width).min(1.0);
        let min_y = ((vp.top - frame.top) / frame.height).max(0.0);
        let max_y = ((vp.bottom() - frame.top) / frame.height).min(1.0);
        self.cursor_pos = Point {
            x: self.cursor_pos.x.clamp(min_x, max_x),
            y: self.cursor_pos.y.clamp(min_y, max_y),
        };
    }

    fn move_trackpad(&mut self, dx: f64, dy: f64, viewport: &mut ViewportState) {
        let (Some(frame), Some(vp)) = (viewport.frame(), viewport.viewport()) else {
            return;
        };
        let gain = trackpad_gain(frame.width, dx.hypot(dy));
        self.cursor_pos = Point {
            x: (self.cursor_pos.x + dx * gain / frame.width).clamp(0.0, 1.0),
            y: (self.cursor_pos.y + dy * gain / frame.height).clamp(0.0, 1.0),
        };
        if viewport.is_zoomed() && (dx != 0.0 || dy != 0.0) {
            let sx = frame.left + frame.width * self.cursor_pos.x;
            let sy = frame.top + frame.height * self.cursor_pos.y;
            let margin = 32.0_f64.min(vp.width * 0.12).min(vp.height * 0.12);
            let mut pan_x = 0.0;
            let mut pan_y = 0.0;
            if sx < vp.left + margin {
                pan_x = vp.left + margin - sx;
            } else if sx > vp.right() - margin {
                pan_x = vp.right() - margin - sx;
            }
            if sy < vp.top + margin {
                pan_y = vp.top + margin - sy;
            } else if sy > vp.bottom() - margin {
                pan_y = vp.bottom() - margin - sy;
            }
            if pan_x != 0.0 || pan_y != 0.0 {
                viewport.pan_by(pan_x, pan_y);
            }
        }
    }
}

fn centroid(touches: &[TouchPoint]) -> Point {
    let mut sx = 0.0;
    let mut sy = 0.0;
    for t in touches {
        sx += t.x;
        sy += t.y;
    }
    let n = touches.len() as f64;
    Point {
        x: sx / n,
        y: sy / n,
    }
}

fn pair_span(touches: &[TouchPoint]) -> f64 {
    (touches[1].x - touches[0].x).hypot(touches[1].y - touches[0].y)
}
