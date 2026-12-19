use tailremote_core::loupe::{
    LoupeState, SafeInsets, LOUPE_DIAMETER_PX, LOUPE_OFFSET_Y_PX, LOUPE_ZOOM,
};

#[test]
fn loupe_floats_above_finger_by_default() {
    let st = LoupeState::compute(
        200.0,
        400.0,
        0.5,
        0.5,
        390.0,
        844.0,
        SafeInsets {
            top: 47.0,
            right: 0.0,
            bottom: 34.0,
            left: 0.0,
        },
        1920.0,
        1080.0,
    );
    assert!(st.active);
    assert!(!st.flipped);
    assert!((st.zoom - LOUPE_ZOOM).abs() < 1e-9);
    assert!((st.center_x - 200.0).abs() < 1e-9);
    assert!((st.center_y - (400.0 - LOUPE_OFFSET_Y_PX)).abs() < 1e-9);
}

#[test]
fn loupe_flips_below_finger_near_top_safe_inset() {
    let safe = SafeInsets {
        top: 59.0,
        right: 0.0,
        bottom: 34.0,
        left: 0.0,
    };
    let st = LoupeState::compute(200.0, 140.0, 0.5, 0.05, 390.0, 844.0, safe, 1920.0, 1080.0);
    assert!(st.flipped);
    assert!((st.center_y - (140.0 + LOUPE_OFFSET_Y_PX)).abs() < 1e-9);
}

#[test]
fn loupe_clamps_x_and_source_rect() {
    let radius = LOUPE_DIAMETER_PX * 0.5;
    let safe = SafeInsets {
        top: 0.0,
        right: 12.0,
        bottom: 0.0,
        left: 10.0,
    };
    let left_edge = LoupeState::compute(5.0, 400.0, 0.0, 0.0, 390.0, 844.0, safe, 1920.0, 1080.0);
    assert!((left_edge.center_x - (10.0 + radius + 8.0)).abs() < 1e-9);
    assert!((left_edge.source_rect.x - 0.0).abs() < 1e-9);
    assert!((left_edge.source_rect.y - 0.0).abs() < 1e-9);

    let right_edge = LoupeState::compute(388.0, 400.0, 1.0, 1.0, 390.0, 844.0, safe, 1920.0, 1080.0);
    assert!((right_edge.center_x - (390.0 - 12.0 - radius - 8.0)).abs() < 1e-9);
    assert!((right_edge.source_rect.x + right_edge.source_rect.width - 1.0).abs() < 1e-9);
    assert!((right_edge.source_rect.y + right_edge.source_rect.height - 1.0).abs() < 1e-9);
}
