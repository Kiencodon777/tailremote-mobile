use tailremote_core::loupe::{
    LoupeState, SafeInsets, LOUPE_DIAMETER_PX, LOUPE_EDGE_PAD_PX,
};

#[test]
fn loupe_clamps_bottom_safe_inset_when_unflipped() {
    let radius = LOUPE_DIAMETER_PX * 0.5;
    let safe = SafeInsets {
        top: 0.0,
        right: 0.0,
        bottom: 50.0,
        left: 0.0,
    };
    let vp_h = 300.0;
    let st = LoupeState::compute(200.0, 295.0, 0.5, 0.95, 390.0, vp_h, safe, 1920.0, 1080.0);
    let max_center_y = vp_h - safe.bottom - radius - LOUPE_EDGE_PAD_PX;
    assert!(
        st.center_y <= max_center_y + 1e-9,
        "unflipped loupe center_y={} clips past bottom safe inset (max_center_y={})",
        st.center_y,
        max_center_y
    );
}

#[test]
fn loupe_clamps_offscreen_negative_finger_and_sanitizes_nan() {
    let radius = LOUPE_DIAMETER_PX * 0.5;
    let min_center_y = radius + LOUPE_EDGE_PAD_PX;
    let offscreen = LoupeState::compute(
        -100.0,
        -100.0,
        -1.0,
        -1.0,
        100.0,
        100.0,
        SafeInsets::default(),
        1920.0,
        1080.0,
    );
    assert!(
        offscreen.center_y >= min_center_y - 1e-9,
        "flipped offscreen loupe center_y={} must not go below min_center_y={}",
        offscreen.center_y,
        min_center_y
    );

    let nan_loupe = LoupeState::compute(
        f64::NAN,
        f64::NAN,
        f64::NAN,
        f64::NAN,
        390.0,
        844.0,
        SafeInsets::default(),
        1920.0,
        1080.0,
    );
    assert!(nan_loupe.center_x.is_finite(), "center_x must be finite on NaN input");
    assert!(nan_loupe.center_y.is_finite(), "center_y must be finite on NaN input");
}
