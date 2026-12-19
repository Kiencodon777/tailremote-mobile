use serde::Deserialize;
use serde_json::Value;
use std::fs;
use std::path::PathBuf;
use tailremote_core::{
    displays::{normalize_mac_virtual_target, resolve_offer_max_size, viewer_match_target},
    gesture::{trackpad_gain, GestureAction, GestureEngine, TouchMode, TouchPoint},
    protocol::{to_u16, ButtonAction, KeyAction, MagnifyPhase, ProtocolEncoder, WirePacket},
    viewport::{Point, Rect, ViewportState},
};

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("fixtures")
}

fn hex_encode(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn parse_f64(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap(),
        Value::String(s) => match s.as_str() {
            "NaN" => f64::NAN,
            "Infinity" => f64::INFINITY,
            "-Infinity" => f64::NEG_INFINITY,
            other => panic!("unexpected float string: {other}"),
        },
        Value::Null => f64::NAN,
        other => panic!("unexpected float value: {other:?}"),
    }
}

fn parse_opt_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Null => None,
        other => Some(parse_f64(other)),
    }
}

fn assert_near(actual: f64, expected: f64, ctx: &str) {
    assert!(
        (actual - expected).abs() <= 1e-9,
        "{ctx}: expected {expected}, got {actual}"
    );
}

#[derive(Deserialize)]
struct ExpectedFrame {
    channel: String,
    kind: String,
    #[serde(default)]
    hex: Option<String>,
    #[serde(default)]
    json: Option<String>,
}

fn assert_packet_matches(pkt: &WirePacket, exp: &ExpectedFrame, ctx: &str) {
    assert_eq!(pkt.channel().as_str(), exp.channel, "{ctx}: channel mismatch");
    match (pkt, exp.kind.as_str()) {
        (WirePacket::Binary { bytes, .. }, "binary") => {
            let actual_hex = hex_encode(bytes);
            let exp_hex = exp.hex.as_deref().expect("missing expected hex");
            assert_eq!(actual_hex, exp_hex, "{ctx}: binary hex mismatch");
        }
        (WirePacket::Text { json, .. }, "text") => {
            let exp_json = exp.json.as_deref().expect("missing expected json");
            let actual_v: Value = serde_json::from_str(json).expect("valid actual json");
            let exp_v: Value = serde_json::from_str(exp_json).expect("valid expected json");
            assert_eq!(actual_v, exp_v, "{ctx}: json payload mismatch");
            assert_eq!(json, exp_json, "{ctx}: exact json string mismatch");
        }
        _ => panic!("{ctx}: packet kind mismatch"),
    }
}

#[test]
fn replay_protocol_vectors_byte_exact() {
    let raw = fs::read_to_string(fixtures_dir().join("protocol_vectors.json"))
        .expect("read protocol_vectors.json");
    let root: Value = serde_json::from_str(&raw).expect("parse protocol_vectors.json");

    // 1. to_u16
    for (idx, item) in root["to_u16"].as_array().unwrap().iter().enumerate() {
        let inp = parse_f64(&item["input"]);
        let exp = item["u16"].as_u64().unwrap() as u16;
        assert_eq!(to_u16(inp), exp, "to_u16[{idx}] failed for {inp:?}");
    }

    // 2. pointer_moves (isolated)
    for (idx, item) in root["pointer_moves"].as_array().unwrap().iter().enumerate() {
        let x = parse_f64(&item["x"]);
        let y = parse_f64(&item["y"]);
        let modifiers = item["modifiers"].as_u64().unwrap() as u8;
        let buttons = item["buttons"].as_u64().unwrap() as u8;
        let mouse_open = item["mouse_channel_open"].as_bool().unwrap();
        let exp: ExpectedFrame = serde_json::from_value(item["expected"].clone()).unwrap();

        let mut enc = ProtocolEncoder::new();
        let pkt = enc.encode_mouse_move(x, y, modifiers, buttons, mouse_open);
        assert_packet_matches(&pkt, &exp, &format!("pointer_moves[{idx}]"));
    }

    // 3. sequence_moves
    {
        let seq_obj = &root["sequence_moves"];
        let steps = seq_obj["steps"].as_array().unwrap();
        let expected = seq_obj["expected"].as_array().unwrap();
        assert_eq!(steps.len(), expected.len());
        let mut enc = ProtocolEncoder::new();
        for (idx, (step, exp_val)) in steps.iter().zip(expected.iter()).enumerate() {
            let action = step["action"].as_str().unwrap();
            let x = parse_f64(&step["x"]);
            let y = parse_f64(&step["y"]);
            let modifiers = step["modifiers"].as_u64().unwrap() as u8;
            let pkt = match action {
                "move" => {
                    let buttons = step["buttons"].as_u64().unwrap() as u8;
                    enc.encode_mouse_move(x, y, modifiers, buttons, true)
                }
                "down" => {
                    let button = step["button"].as_u64().unwrap() as u8;
                    enc.encode_mouse_button(ButtonAction::Down, button, x, y, modifiers)
                }
                "up" => {
                    let button = step["button"].as_u64().unwrap() as u8;
                    enc.encode_mouse_button(ButtonAction::Up, button, x, y, modifiers)
                }
                other => panic!("unknown step action: {other}"),
            };
            let exp: ExpectedFrame = serde_json::from_value(exp_val.clone()).unwrap();
            assert_packet_matches(&pkt, &exp, &format!("sequence_moves[{idx}]"));
        }
    }

    // 4. pointer_seq_wraparound (0xFFFFFFFE -> 0xFFFFFFFF -> 1 -> 2)
    {
        let mut enc = ProtocolEncoder::with_initial_seq(0xFFFFFFFD);
        for (idx, item) in root["pointer_seq_wraparound"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
        {
            let exp_seq = item["seq"].as_u64().unwrap() as u32;
            let exp_hex = item["hex"].as_str().unwrap();
            let pkt = enc.encode_mouse_move(0.5, 0.5, 0, 0, true);
            assert_eq!(enc.pointer_seq(), exp_seq, "wraparound[{idx}] seq");
            if let WirePacket::Binary { bytes, .. } = pkt {
                assert_eq!(hex_encode(&bytes), exp_hex, "wraparound[{idx}] hex");
            } else {
                panic!("expected binary packet");
            }
        }
    }

    // 5. pointer_buttons
    for (idx, item) in root["pointer_buttons"].as_array().unwrap().iter().enumerate() {
        let action = match item["action"].as_str().unwrap() {
            "down" => ButtonAction::Down,
            "up" => ButtonAction::Up,
            other => panic!("unknown button action: {other}"),
        };
        let button = item["button"].as_u64().unwrap() as u8;
        let x = parse_f64(&item["x"]);
        let y = parse_f64(&item["y"]);
        let modifiers = item["modifiers"].as_u64().unwrap() as u8;
        let exp: ExpectedFrame = serde_json::from_value(item["expected"].clone()).unwrap();

        let mut enc = ProtocolEncoder::new();
        let pkt = enc.encode_mouse_button(action, button, x, y, modifiers);
        assert_packet_matches(&pkt, &exp, &format!("pointer_buttons[{idx}]"));
    }

    // 6. wheel
    for (idx, item) in root["wheel"].as_array().unwrap().iter().enumerate() {
        let x = parse_opt_f64(&item["x"]);
        let y = parse_opt_f64(&item["y"]);
        let dx = parse_f64(&item["dx"]) as f32;
        let dy = parse_f64(&item["dy"]) as f32;
        let pixel = item["pixel"].as_bool().unwrap();
        let modifiers = item["modifiers"].as_u64().unwrap() as u8;
        let exp: ExpectedFrame = serde_json::from_value(item["expected"].clone()).unwrap();

        let enc = ProtocolEncoder::new();
        let pkt = enc.encode_wheel(x, y, dx, dy, pixel, modifiers);
        assert_packet_matches(&pkt, &exp, &format!("wheel[{idx}]"));
    }

    // 7. keys (including UTF-8 scalar truncation at 255 bytes & UTF-16 >255 rejection)
    for (idx, item) in root["keys"].as_array().unwrap().iter().enumerate() {
        let action = match item["action"].as_str().unwrap() {
            "down" => KeyAction::Down,
            "up" => KeyAction::Up,
            other => panic!("unknown key action: {other}"),
        };
        let code = item["code"].as_str().unwrap();
        let modifiers = item["modifiers"].as_u64().unwrap() as u8;
        let repeat = item["repeat"].as_bool().unwrap();
        let exp: ExpectedFrame = serde_json::from_value(item["expected"].clone()).unwrap();

        let enc = ProtocolEncoder::new();
        let res = enc.encode_key(action, code, modifiers, repeat);
        if exp.kind == "binary" {
            let pkt = res.unwrap_or_else(|e| panic!("keys[{idx}] unexpected error: {e}"));
            assert_packet_matches(&pkt, &exp, &format!("keys[{idx}]"));
        } else {
            assert!(
                res.is_err(),
                "keys[{idx}] expected ProtocolError for rejected key code (len16={})",
                code.encode_utf16().count()
            );
        }
    }

    // 8. text_chunks (raw + NFC)
    for (idx, item) in root["text_chunks"].as_array().unwrap().iter().enumerate() {
        let raw_text = item["raw"].as_str().unwrap();
        let nfc_text = item["nfc"].as_str().unwrap();
        assert_eq!(tailremote_core::normalize_nfc(raw_text), nfc_text);

        let enc = ProtocolEncoder::new();
        let raw_pkts = enc.encode_text_chunks(raw_text);
        let exp_raw = item["raw_chunks"].as_array().unwrap();
        assert_eq!(raw_pkts.len(), exp_raw.len(), "text_chunks[{idx}] raw len");
        for (c_idx, (pkt, exp_s)) in raw_pkts.iter().zip(exp_raw.iter()).enumerate() {
            let exp_str = exp_s.as_str().unwrap();
            match pkt {
                WirePacket::Text { json, .. } => {
                    assert_eq!(json, exp_str, "text_chunks[{idx}].raw[{c_idx}]")
                }
                _ => panic!("expected text packet"),
            }
        }

        let nfc_pkts = tailremote_core::prepare_unicode_text(raw_text).text_packets;
        let exp_nfc = item["nfc_chunks"].as_array().unwrap();
        assert_eq!(nfc_pkts.len(), exp_nfc.len(), "text_chunks[{idx}] nfc len");
        for (c_idx, (pkt, exp_s)) in nfc_pkts.iter().zip(exp_nfc.iter()).enumerate() {
            let exp_str = exp_s.as_str().unwrap();
            match pkt {
                WirePacket::Text { json, .. } => {
                    assert_eq!(json, exp_str, "text_chunks[{idx}].nfc[{c_idx}]")
                }
                _ => panic!("expected text packet"),
            }
        }
    }

    // 9. magnify & sas
    for (idx, item) in root["magnify"].as_array().unwrap().iter().enumerate() {
        let phase = match item["phase"].as_str().unwrap() {
            "begin" => MagnifyPhase::Begin,
            "change" => MagnifyPhase::Change,
            "end" => MagnifyPhase::End,
            other => panic!("unknown magnify phase: {other}"),
        };
        let x = item["x"].as_f64().unwrap();
        let y = item["y"].as_f64().unwrap();
        let amount = item["amount"].as_f64().unwrap();
        let exp: ExpectedFrame = serde_json::from_value(item["expected"].clone()).unwrap();
        let enc = ProtocolEncoder::new();
        let pkt = enc.encode_magnify(phase, x, y, amount);
        assert_packet_matches(&pkt, &exp, &format!("magnify[{idx}]"));
    }

    {
        let exp: ExpectedFrame = serde_json::from_value(root["sas"]["expected"].clone()).unwrap();
        let enc = ProtocolEncoder::new();
        let pkt = enc.encode_sas();
        assert_packet_matches(&pkt, &exp, "sas");
    }
}

#[test]
fn replay_viewport_vectors_exact() {
    let raw = fs::read_to_string(fixtures_dir().join("viewport_vectors.json"))
        .expect("read viewport_vectors.json");
    let root: Value = serde_json::from_str(&raw).expect("parse viewport_vectors.json");

    // 1. zoom_scenarios
    for scenario in root["zoom_scenarios"].as_array().unwrap() {
        let name = scenario["name"].as_str().unwrap();
        let cfg = &scenario["config"];
        let mut vp = ViewportState::new();
        vp.measure(
            Rect {
                left: cfg["stage"]["left"].as_f64().unwrap(),
                top: cfg["stage"]["top"].as_f64().unwrap(),
                width: cfg["stage"]["width"].as_f64().unwrap(),
                height: cfg["stage"]["height"].as_f64().unwrap(),
            },
            cfg["video"]["w"].as_f64().unwrap(),
            cfg["video"]["h"].as_f64().unwrap(),
            cfg["dpr"].as_f64().unwrap(),
        );

        for (step_idx, step) in scenario["steps"].as_array().unwrap().iter().enumerate() {
            let op = step["op"].as_str().unwrap();
            match op {
                "init" => {}
                "zoom_at" => {
                    let scale = step["scale"].as_f64().unwrap();
                    let anchor = Point {
                        x: step["anchor"]["x"].as_f64().unwrap(),
                        y: step["anchor"]["y"].as_f64().unwrap(),
                    };
                    vp.zoom_at(scale, anchor, anchor);
                }
                "pan_by" => {
                    vp.pan_by(step["dx"].as_f64().unwrap(), step["dy"].as_f64().unwrap());
                }
                "keyboard_inset" => {
                    let inset = step["inset"].as_f64().unwrap();
                    let anchor_y = step["anchor_client_y"].as_f64();
                    let margin = step.get("margin").and_then(|v| v.as_f64());
                    vp.set_keyboard_inset(inset, anchor_y, margin);
                }
                "resize" => {
                    vp.measure(
                        Rect {
                            left: step["stage"]["left"].as_f64().unwrap(),
                            top: step["stage"]["top"].as_f64().unwrap(),
                            width: step["stage"]["width"].as_f64().unwrap(),
                            height: step["stage"]["height"].as_f64().unwrap(),
                        },
                        step["video"]["w"].as_f64().unwrap(),
                        step["video"]["h"].as_f64().unwrap(),
                        step["dpr"].as_f64().unwrap(),
                    );
                }
                other => panic!("unknown zoom op: {other}"),
            }

            let st = &step["state"];
            let frame = vp.frame().expect("frame present");
            let exp_frame = &st["frame"];
            assert_near(
                frame.left,
                exp_frame["left"].as_f64().unwrap(),
                &format!("{name}[{step_idx}].frame.left"),
            );
            assert_near(
                frame.top,
                exp_frame["top"].as_f64().unwrap(),
                &format!("{name}[{step_idx}].frame.top"),
            );
            assert_near(
                frame.width,
                exp_frame["width"].as_f64().unwrap(),
                &format!("{name}[{step_idx}].frame.width"),
            );
            assert_near(
                frame.height,
                exp_frame["height"].as_f64().unwrap(),
                &format!("{name}[{step_idx}].frame.height"),
            );
            assert_near(
                vp.scale(),
                st["scale"].as_f64().unwrap(),
                &format!("{name}[{step_idx}].scale"),
            );
            assert_eq!(
                vp.is_zoomed(),
                st["is_zoomed"].as_bool().unwrap(),
                "{name}[{step_idx}].is_zoomed"
            );
            assert_near(
                vp.keyboard_inset(),
                st["keyboard_inset"].as_f64().unwrap(),
                &format!("{name}[{step_idx}].keyboard_inset"),
            );
        }
    }

    // 2. point_at
    for (g_idx, group) in root["point_at"].as_array().unwrap().iter().enumerate() {
        let vp_rect = Rect {
            left: group["viewport"]["left"].as_f64().unwrap(),
            top: group["viewport"]["top"].as_f64().unwrap(),
            width: group["viewport"]["width"].as_f64().unwrap(),
            height: group["viewport"]["height"].as_f64().unwrap(),
        };
        let frame_rect = Rect {
            left: group["frame"]["left"].as_f64().unwrap(),
            top: group["frame"]["top"].as_f64().unwrap(),
            width: group["frame"]["width"].as_f64().unwrap(),
            height: group["frame"]["height"].as_f64().unwrap(),
        };
        for (p_idx, pt) in group["points"].as_array().unwrap().iter().enumerate() {
            let cx = pt["cx"].as_f64().unwrap();
            let cy = pt["cy"].as_f64().unwrap();
            let crop = pt["crop"].as_bool().unwrap();

            let actual = ViewportState::point_at_rects(vp_rect, frame_rect, cx, cy, crop);
            if pt["expected"].is_null() {
                assert!(
                    actual.is_none(),
                    "point_at[{g_idx}][{p_idx}] expected None, got {actual:?}"
                );
            } else {
                let act = actual.expect("expected Some(Point)");
                assert_near(
                    act.x,
                    pt["expected"]["x"].as_f64().unwrap(),
                    &format!("point_at[{g_idx}][{p_idx}].x"),
                );
                assert_near(
                    act.y,
                    pt["expected"]["y"].as_f64().unwrap(),
                    &format!("point_at[{g_idx}][{p_idx}].y"),
                );
            }
        }
    }

    // 3. mac_virtual_normalize
    for (idx, item) in root["mac_virtual_normalize"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let inp = &item["input"];
        let exp = &item["expected"];
        let out = normalize_mac_virtual_target(
            inp["width"].as_u64().unwrap() as u32,
            inp["height"].as_u64().unwrap() as u32,
            inp["hiDPI"].as_bool().unwrap(),
        );
        assert_eq!(out.width, exp["width"].as_u64().unwrap() as u32, "mac[{idx}].w");
        assert_eq!(out.height, exp["height"].as_u64().unwrap() as u32, "mac[{idx}].h");
        assert_eq!(out.hi_dpi, exp["hiDPI"].as_bool().unwrap(), "mac[{idx}].hiDPI");
    }

    // 4. viewer_match_target
    for (idx, item) in root["viewer_match_target"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        let out = viewer_match_target(
            item["platform"].as_str().unwrap(),
            item["screen_w"].as_f64().unwrap(),
            item["screen_h"].as_f64().unwrap(),
            item["dpr"].as_f64().unwrap(),
            None,
            item["virtual_display"].as_bool().unwrap(),
        );
        let exp = &item["expected"];
        assert_eq!(out.width, exp["width"].as_u64().unwrap() as u32, "vm[{idx}].w");
        assert_eq!(out.height, exp["height"].as_u64().unwrap() as u32, "vm[{idx}].h");
        assert_eq!(out.hi_dpi, exp["hiDPI"].as_bool().unwrap(), "vm[{idx}].hiDPI");
    }

    // 5. offer_max_size
    for (idx, item) in root["offer_max_size"].as_array().unwrap().iter().enumerate() {
        let disp = &item["display"];
        let pw = disp.get("pixelWidth").and_then(|v| v.as_u64()).map(|v| v as u32);
        let ph = disp.get("pixelHeight").and_then(|v| v.as_u64()).map(|v| v as u32);
        let out = resolve_offer_max_size(
            item["is_touch"].as_bool().unwrap(),
            pw,
            ph,
            item["screen_w"].as_f64().unwrap(),
            item["screen_h"].as_f64().unwrap(),
            item["dpr"].as_f64().unwrap(),
            item["data_saver"].as_bool().unwrap(),
        );
        let exp = &item["expected"];
        let actual = out.expect("OfferMaxSize");
        assert_eq!(
            actual.max_width,
            exp["maxWidth"].as_u64().unwrap() as u32,
            "offer[{idx}].maxWidth"
        );
        assert_eq!(
            actual.max_height,
            exp["maxHeight"].as_u64().unwrap() as u32,
            "offer[{idx}].maxHeight"
        );
    }
}

#[test]
fn replay_gesture_vectors_exact() {
    let raw = fs::read_to_string(fixtures_dir().join("gesture_vectors.json"))
        .expect("read gesture_vectors.json");
    let root: Value = serde_json::from_str(&raw).expect("parse gesture_vectors.json");

    // 1. trackpad_gain
    for (idx, item) in root["trackpad_gain"].as_array().unwrap().iter().enumerate() {
        let fw = item["frame_width"].as_f64().unwrap();
        let step = item["step_px"].as_f64().unwrap();
        let exp = item["expected"].as_f64().unwrap();
        assert_near(trackpad_gain(fw, step), exp, &format!("trackpad_gain[{idx}]"));
    }

    // 2. upstream_touch_scenarios
    for scenario in root["upstream_touch_scenarios"].as_array().unwrap() {
        let name = scenario["name"].as_str().unwrap();
        let mode = match scenario["mode"].as_str().unwrap() {
            "direct" => TouchMode::Direct,
            "trackpad" => TouchMode::Trackpad,
            other => panic!("unknown touch mode: {other}"),
        };

        let mut vp = ViewportState::new();
        let vp_val = &scenario["viewport"];
        vp.measure(
            Rect {
                left: vp_val["left"].as_f64().unwrap(),
                top: vp_val["top"].as_f64().unwrap(),
                width: vp_val["width"].as_f64().unwrap(),
                height: vp_val["height"].as_f64().unwrap(),
            },
            1920.0,
            1080.0,
            3.0,
        );

        let mut engine = GestureEngine::new();
        engine.set_mode(mode);

        let mut now_ms: u64 = 50000;
        let mut emitted_wire_events: Vec<Value> = Vec::new();

        for ev in scenario["events"].as_array().unwrap() {
            if let Some(adv) = ev.get("advance_ms").and_then(|v| v.as_u64()) {
                now_ms += adv;
            }
            let touches: Vec<TouchPoint> = ev["touches"]
                .as_array()
                .unwrap()
                .iter()
                .map(|t| TouchPoint {
                    id: t["id"].as_u64().unwrap(),
                    x: t["x"].as_f64().unwrap(),
                    y: t["y"].as_f64().unwrap(),
                })
                .collect();

            let actions = match ev["type"].as_str().unwrap() {
                "touchstart" => engine.on_touch_start(&touches, now_ms, &mut vp),
                "touchmove" => engine.on_touch_move(&touches, now_ms, &mut vp),
                "touchend" => engine.on_touch_end(&touches, now_ms, &mut vp),
                other => panic!("unknown touch event: {other}"),
            };

            for act in actions {
                match act {
                    GestureAction::MoveCursor { norm_x, norm_y } => {
                        emitted_wire_events.push(serde_json::json!({
                            "kind": "pointer",
                            "action": "move",
                            "button": 0,
                            "x": norm_x,
                            "y": norm_y,
                            "modifiers": 0
                        }));
                    }
                    GestureAction::MouseDown {
                        button,
                        norm_x,
                        norm_y,
                        ..
                    } => {
                        emitted_wire_events.push(serde_json::json!({
                            "kind": "pointer",
                            "action": "down",
                            "button": button,
                            "x": norm_x,
                            "y": norm_y,
                            "modifiers": 0
                        }));
                    }
                    GestureAction::MouseUp {
                        button,
                        norm_x,
                        norm_y,
                        ..
                    } => {
                        emitted_wire_events.push(serde_json::json!({
                            "kind": "pointer",
                            "action": "up",
                            "button": button,
                            "x": norm_x,
                            "y": norm_y,
                            "modifiers": 0
                        }));
                    }
                    GestureAction::Click {
                        button,
                        norm_x,
                        norm_y,
                        ..
                    } => {
                        emitted_wire_events.push(serde_json::json!({
                            "kind": "pointer",
                            "action": "down",
                            "button": button,
                            "x": norm_x,
                            "y": norm_y,
                            "modifiers": 0
                        }));
                        emitted_wire_events.push(serde_json::json!({
                            "kind": "pointer",
                            "action": "up",
                            "button": button,
                            "x": norm_x,
                            "y": norm_y,
                            "modifiers": 0
                        }));
                    }
                    GestureAction::Wheel {
                        norm_x,
                        norm_y,
                        dx,
                        dy,
                    } => {
                        emitted_wire_events.push(serde_json::json!({
                            "kind": "send",
                            "type": "wheel",
                            "x": norm_x,
                            "y": norm_y,
                            "dx": dx,
                            "dy": dy,
                            "modifiers": 0
                        }));
                    }
                    GestureAction::ZoomAt { .. } | GestureAction::PanBy { .. } => {}
                    _ => {}
                }
            }
        }

        assert_near(
            vp.scale(),
            scenario["final_scale"].as_f64().unwrap(),
            &format!("{name}.final_scale"),
        );

        let expected = scenario["emitted"].as_array().unwrap();
        assert_eq!(
            emitted_wire_events.len(),
            expected.len(),
            "{name}: emitted event count mismatch: actual={emitted_wire_events:?}, expected={expected:?}"
        );
        for (i, (act, exp)) in emitted_wire_events.iter().zip(expected.iter()).enumerate() {
            assert_eq!(act["kind"], exp["kind"], "{name}[{i}].kind");
            if exp["kind"] == "pointer" {
                assert_eq!(act["action"], exp["action"], "{name}[{i}].action");
                assert_eq!(act["button"], exp["button"], "{name}[{i}].button");
                assert_near(
                    act["x"].as_f64().unwrap(),
                    exp["x"].as_f64().unwrap(),
                    &format!("{name}[{i}].x"),
                );
                assert_near(
                    act["y"].as_f64().unwrap(),
                    exp["y"].as_f64().unwrap(),
                    &format!("{name}[{i}].y"),
                );
            } else {
                assert_eq!(act["type"], exp["type"], "{name}[{i}].type");
                assert_near(
                    act["dx"].as_f64().unwrap(),
                    exp["dx"].as_f64().unwrap(),
                    &format!("{name}[{i}].dx"),
                );
                assert_near(
                    act["dy"].as_f64().unwrap(),
                    exp["dy"].as_f64().unwrap(),
                    &format!("{name}[{i}].dy"),
                );
            }
        }
    }
}
