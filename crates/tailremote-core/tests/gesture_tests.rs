use tailremote_core::{
    gesture::{GestureAction, GestureEngine, HapticKind, TouchMode, TouchPoint},
    viewport::{Rect, ViewportState},
};

fn setup_portrait() -> (ViewportState, GestureEngine) {
    let mut vp = ViewportState::new();
    vp.measure(
        Rect {
            left: 0.0,
            top: 0.0,
            width: 390.0,
            height: 844.0,
        },
        1920.0,
        1080.0,
        3.0,
    );
    let engine = GestureEngine::new();
    (vp, engine)
}

#[test]
fn default_mode_is_direct_touch() {
    let engine = GestureEngine::new();
    assert_eq!(engine.mode(), TouchMode::Direct);
}

#[test]
fn single_tap_and_double_tap_within_300ms_and_24px() {
    let (mut vp, mut engine) = setup_portrait();

    // Tap 1
    engine.on_touch_start(&[TouchPoint { id: 1, x: 195.0, y: 422.0 }], 1000, &mut vp);
    let a1 = engine.on_touch_end(&[], 1050, &mut vp);
    assert!(matches!(
        a1.as_slice(),
        [GestureAction::Click {
            button: 0,
            click_count: 1,
            ..
        }]
    ));

    // Tap 2 within 300ms and 10px -> click_count = 2
    engine.on_touch_start(&[TouchPoint { id: 1, x: 202.0, y: 426.0 }], 1250, &mut vp);
    let a2 = engine.on_touch_end(&[], 1290, &mut vp);
    assert!(matches!(
        a2.as_slice(),
        [GestureAction::Click {
            button: 0,
            click_count: 2,
            ..
        }]
    ));

    // Tap 3 after >300ms -> resets to click_count = 1
    engine.on_touch_start(&[TouchPoint { id: 1, x: 202.0, y: 426.0 }], 1700, &mut vp);
    let a3 = engine.on_touch_end(&[], 1740, &mut vp);
    assert!(matches!(
        a3.as_slice(),
        [GestureAction::Click {
            button: 0,
            click_count: 1,
            ..
        }]
    ));
}

#[test]
fn hold_350ms_triggers_right_click_haptic_and_ring() {
    let (mut vp, mut engine) = setup_portrait();

    engine.on_touch_start(&[TouchPoint { id: 1, x: 195.0, y: 422.0 }], 1000, &mut vp);
    assert!(engine.tick(1349, &vp).is_empty());

    let hold_actions = engine.tick(1350, &vp);
    assert_eq!(hold_actions.len(), 2);
    assert_eq!(
        hold_actions[0],
        GestureAction::TriggerHaptic(HapticKind::RightClick)
    );
    assert!(matches!(
        hold_actions[1],
        GestureAction::ShowContextRing { .. }
    ));

    // Releasing without micro-drag emits Right Click (button = 2) and hides ring
    let end_actions = engine.on_touch_end(&[], 1450, &mut vp);
    assert!(end_actions.contains(&GestureAction::HideLoupe));
    assert!(end_actions.iter().any(|a| matches!(
        a,
        GestureAction::Click {
            button: 2,
            click_count: 1,
            ..
        }
    )));
}

#[test]
fn hold_350ms_then_micro_drag_activates_loupe_and_left_clicks_on_release() {
    let (mut vp, mut engine) = setup_portrait();

    engine.on_touch_start(&[TouchPoint { id: 1, x: 195.0, y: 422.0 }], 1000, &mut vp);
    let _ = engine.tick(1350, &vp);

    // Move 4px (<6px): not enough to activate loupe yet
    let m1 = engine.on_touch_move(&[TouchPoint { id: 1, x: 199.0, y: 422.0 }], 1370, &mut vp);
    assert!(m1.is_empty());
    assert!(!engine.is_loupe_active());

    // Move 8px (>=6px): activates 2.5x PrecisionLoupe + haptic once
    let m2 = engine.on_touch_move(&[TouchPoint { id: 1, x: 203.0, y: 422.0 }], 1390, &mut vp);
    assert!(engine.is_loupe_active());
    assert_eq!(
        m2[0],
        GestureAction::TriggerHaptic(HapticKind::LoupeActivate)
    );
    assert!(m2
        .iter()
        .any(|a| matches!(a, GestureAction::UpdateLoupe(l) if (l.zoom - 2.5).abs() < 1e-9)));

    // Subsequent sub-pixel move updates loupe without re-firing LoupeActivate haptic
    let m3 = engine.on_touch_move(&[TouchPoint { id: 1, x: 204.5, y: 423.5 }], 1410, &mut vp);
    assert!(!m3
        .iter()
        .any(|a| matches!(a, GestureAction::TriggerHaptic(_))));
    assert!(m3.iter().any(|a| matches!(a, GestureAction::UpdateLoupe(_))));

    // Release emits pixel-accurate Left Click (button = 0) + HideLoupe
    let end = engine.on_touch_end(&[], 1450, &mut vp);
    assert!(!engine.is_loupe_active());
    assert!(matches!(
        end.as_slice(),
        [
            GestureAction::Click {
                button: 0,
                click_count: 1,
                ..
            },
            GestureAction::HideLoupe
        ]
    ));
}

#[test]
fn second_finger_cancels_precision_loupe_without_stray_click() {
    let (mut vp, mut engine) = setup_portrait();

    engine.on_touch_start(&[TouchPoint { id: 1, x: 195.0, y: 422.0 }], 1000, &mut vp);
    let _ = engine.tick(1350, &vp);
    let _ = engine.on_touch_move(&[TouchPoint { id: 1, x: 205.0, y: 422.0 }], 1380, &mut vp);
    assert!(engine.is_loupe_active());

    let pair_start = engine.on_touch_start(
        &[
            TouchPoint {
                id: 1,
                x: 205.0,
                y: 422.0,
            },
            TouchPoint {
                id: 2,
                x: 260.0,
                y: 422.0,
            },
        ],
        1400,
        &mut vp,
    );
    assert!(!engine.is_loupe_active());
    assert!(pair_start.contains(&GestureAction::HideLoupe));
    assert!(!pair_start
        .iter()
        .any(|a| matches!(a, GestureAction::Click { .. })));
}

#[test]
fn fast_drag_before_350ms_performs_direct_drag() {
    let (mut vp, mut engine) = setup_portrait();

    engine.on_touch_start(&[TouchPoint { id: 1, x: 195.0, y: 422.0 }], 1000, &mut vp);
    let mv = engine.on_touch_move(&[TouchPoint { id: 1, x: 220.0, y: 430.0 }], 1040, &mut vp);
    assert!(matches!(
        mv.as_slice(),
        [
            GestureAction::MouseDown { button: 0, .. },
            GestureAction::MoveCursor { .. }
        ]
    ));
    let up = engine.on_touch_end(&[], 1080, &mut vp);
    assert!(matches!(
        up.as_slice(),
        [GestureAction::MouseUp { button: 0, .. }]
    ));
}

#[test]
fn two_finger_scroll_vs_pinch_and_three_finger_pan_and_trackpad_toggle() {
    let (mut vp, mut engine) = setup_portrait();

    // 2-finger scroll
    engine.on_touch_start(
        &[
            TouchPoint {
                id: 1,
                x: 150.0,
                y: 400.0,
            },
            TouchPoint {
                id: 2,
                x: 230.0,
                y: 400.0,
            },
        ],
        2000,
        &mut vp,
    );
    let scr = engine.on_touch_move(
        &[
            TouchPoint {
                id: 1,
                x: 150.0,
                y: 424.0,
            },
            TouchPoint {
                id: 2,
                x: 230.0,
                y: 424.0,
            },
        ],
        2020,
        &mut vp,
    );
    assert!(matches!(scr.as_slice(), [GestureAction::Wheel { dy, .. }] if (*dy - -24.0).abs() < 1e-9));
    engine.on_touch_end(&[], 2040, &mut vp);

    // 2-finger pinch
    engine.on_touch_start(
        &[
            TouchPoint {
                id: 1,
                x: 160.0,
                y: 422.0,
            },
            TouchPoint {
                id: 2,
                x: 230.0,
                y: 422.0,
            },
        ],
        2100,
        &mut vp,
    );
    let pnc = engine.on_touch_move(
        &[
            TouchPoint {
                id: 1,
                x: 120.0,
                y: 422.0,
            },
            TouchPoint {
                id: 2,
                x: 270.0,
                y: 422.0,
            },
        ],
        2120,
        &mut vp,
    );
    assert!(matches!(pnc.as_slice(), [GestureAction::ZoomAt { .. }]));
    assert!(vp.is_zoomed());
    engine.on_touch_end(&[], 2140, &mut vp);

    // 3-finger pan
    engine.on_touch_start(
        &[
            TouchPoint {
                id: 1,
                x: 150.0,
                y: 422.0,
            },
            TouchPoint {
                id: 2,
                x: 195.0,
                y: 422.0,
            },
            TouchPoint {
                id: 3,
                x: 240.0,
                y: 422.0,
            },
        ],
        2200,
        &mut vp,
    );
    let pan = engine.on_touch_move(
        &[
            TouchPoint {
                id: 1,
                x: 170.0,
                y: 432.0,
            },
            TouchPoint {
                id: 2,
                x: 215.0,
                y: 432.0,
            },
            TouchPoint {
                id: 3,
                x: 260.0,
                y: 432.0,
            },
        ],
        2220,
        &mut vp,
    );
    assert!(matches!(pan.as_slice(), [GestureAction::PanBy { .. }]));
    engine.on_touch_end(&[], 2240, &mut vp);

    // Toggle to Trackpad mode
    let tog = engine.toggle_mode();
    assert_eq!(engine.mode(), TouchMode::Trackpad);
    assert_eq!(tog, vec![GestureAction::TriggerHaptic(HapticKind::ModeSwitch)]);
}
