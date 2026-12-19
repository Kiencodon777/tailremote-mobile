use tailremote_core::{
    clipboard_ime::{prepare_clipboard_paste_sequence, prepare_unicode_text},
    displays::{
        compute_phone_virtual_display_request, plan_virtual_display_action, VirtualDisplayAction,
    },
    protocol::ProtocolEncoder,
    viewport::{DisplayMode, Point, Rect, ViewportState},
};

#[test]
fn landscape_vs_portrait_display_mode_and_autopan() {
    let mut vp = ViewportState::new();
    vp.measure(
        Rect {
            left: 0.0,
            top: 0.0,
            width: 844.0,
            height: 390.0,
        },
        1920.0,
        1080.0,
        3.0,
    );
    assert_eq!(vp.display_mode(), DisplayMode::LandscapeEdgeToEdge);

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
    assert_eq!(vp.display_mode(), DisplayMode::PortraitZoomToRead);

    let initial_top = vp.frame().unwrap().top;
    vp.set_keyboard_inset(320.0, Some(520.0), Some(36.0));
    let shifted_top = vp.frame().unwrap().top;
    assert!(shifted_top < initial_top, "Auto-Pan must shift frame upward");

    // Dismissing keyboard restores frame top
    vp.set_keyboard_inset(0.0, None, None);
    assert!((vp.frame().unwrap().top - initial_top).abs() < 1e-9);
}

#[test]
fn point_at_uses_width_minus_one_and_handles_1x1() {
    let mut vp = ViewportState::new();
    vp.measure(
        Rect {
            left: 10.0,
            top: 20.0,
            width: 1.0,
            height: 1.0,
        },
        1.0,
        1.0,
        1.0,
    );
    let p = vp.point_at(10.0, 20.0, false).unwrap();
    assert_eq!(p, Point { x: 0.0, y: 0.0 });
    let p2 = vp.point_at(11.0, 21.0, true).unwrap();
    assert_eq!(p2, Point { x: 1.0, y: 1.0 });
}

#[test]
fn phone_virtual_display_request_enforces_even_dims_min_640_and_aspect_ratio() {
    // Small portrait phone at DPR 1: 390x844 -> min axis scaled >= 640
    let req = compute_phone_virtual_display_request(390.0, 844.0, 1.0, "windows", false);
    assert!(req.width >= 640 && req.height >= 640);
    assert_eq!(req.width % 2, 0);
    assert_eq!(req.height % 2, 0);
    assert!(!req.hi_dpi);
    let orig_ratio = 390.0 / 844.0;
    let out_ratio = req.width as f64 / req.height as f64;
    assert!((orig_ratio - out_ratio).abs() < 0.01);

    // High DPR iPhone capped to 2160x3840 in portrait
    let req_hi = compute_phone_virtual_display_request(430.0, 932.0, 3.0, "windows", false);
    assert!(req_hi.width <= 2160 && req_hi.height <= 3840);
    assert!(req_hi.width >= 640 && req_hi.height >= 640);
    assert_eq!(req_hi.width % 2, 0);
    assert_eq!(req_hi.height % 2, 0);

    // Data Saver cap 1080x1920
    let req_ds = compute_phone_virtual_display_request(844.0, 390.0, 3.0, "windows", true);
    assert!(req_ds.width <= 1920 && req_ds.height <= 1080);

    // Endpoint routing: Windows/Linux uses /api/displays/{id}/mode, macOS uses /api/displays/virtual/mode
    let win_resize = plan_virtual_display_action("windows", Some("disp-v1"), Some("sess-1"), req);
    assert!(matches!(
        win_resize,
        VirtualDisplayAction::ResizeExisting { ref endpoint, .. } if endpoint == "/api/displays/disp-v1/mode"
    ));

    let mac_resize = plan_virtual_display_action("macos", Some("disp-v1"), Some("sess-1"), req);
    assert!(matches!(
        mac_resize,
        VirtualDisplayAction::ResizeExisting { ref endpoint, .. } if endpoint == "/api/displays/virtual/mode"
    ));

    let create_new = plan_virtual_display_action("windows", None, None, req);
    assert!(matches!(
        create_new,
        VirtualDisplayAction::CreateNew { ref endpoint, .. } if endpoint == "/api/displays"
    ));
}

#[test]
fn vietnamese_nfd_normalizes_to_nfc_and_builds_paste_plan() {
    let nfd = "Tie\u{0302}\u{0301}ng Vie\u{0323}\u{0302}t co\u{0301} da\u{0302}\u{0301}u";
    let prep = prepare_unicode_text(nfd);
    assert_eq!(prep.normalized, "Tiếng Việt có dấu");
    assert_eq!(prep.text_packets.len(), 1);

    let enc = ProtocolEncoder::new();
    let plan = prepare_clipboard_paste_sequence(&enc, nfd, false);
    assert_eq!(plan.clipboard_text, "Tiếng Việt có dấu");
    assert_eq!(plan.paste_keys.len(), 2);
}
