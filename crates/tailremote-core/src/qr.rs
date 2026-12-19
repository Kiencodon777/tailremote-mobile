use serde::{Deserialize, Serialize};
use url::Url;

/// Normalized TailRemote connection target extracted from a scanned QR code or pasted URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedHostTarget {
    pub base_url: String,
    pub token: Option<String>,
    pub display_id: Option<String>,
}

fn extract_candidate_url(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(pos) = trimmed.find("https://") {
        let slice = &trimmed[pos..];
        return slice.split_whitespace().next().unwrap_or(slice);
    }
    if let Some(pos) = trimmed.find("http://") {
        let slice = &trimmed[pos..];
        return slice.split_whitespace().next().unwrap_or(slice);
    }
    trimmed
}

/// Parses and validates a TailRemote host URL (Tailscale Serve HTTPS, Direct LAN HTTP with
/// optional `?token=<secret>`, or bare host[:port] shorthand) into a normalized target.
pub fn parse_tailremote_qr_payload(raw: &str) -> Result<ParsedHostTarget, String> {
    let candidate = extract_candidate_url(raw)
        .trim()
        .trim_matches(|c| c == '"' || c == '\'' || c == '<' || c == '>');
    if candidate.is_empty() {
        return Err("Empty TailRemote host URL".to_string());
    }

    let has_scheme = candidate.contains("://");
    if !has_scheme {
        // Reject explicit non-HTTP URI schemes like `javascript:alert(1)` or `mailto:foo@bar`.
        if let Some(colon_idx) = candidate.find(':') {
            let before = &candidate[..colon_idx];
            let after = &candidate[colon_idx + 1..];
            let looks_like_port = !after.is_empty()
                && after
                    .split(['/', '?', '#'])
                    .next()
                    .map(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
                    .unwrap_or(false);
            let is_ipv6_literal = candidate.starts_with('[');
            if !looks_like_port
                && !is_ipv6_literal
                && !before.is_empty()
                && before.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
                && !before.contains('.')
            {
                return Err(format!("Unsupported URL scheme '{before}'"));
            }
        }
    }

    let with_scheme = if has_scheme {
        candidate.to_string()
    } else if candidate.to_ascii_lowercase().contains(".ts.net") {
        format!("https://{candidate}")
    } else {
        format!("http://{candidate}")
    };

    let parsed = Url::parse(&with_scheme).map_err(|e| format!("Invalid host URL: {e}"))?;
    match parsed.scheme() {
        "http" | "https" => {}
        other => return Err(format!("Unsupported URL scheme '{other}'")),
    }

    let host = parsed
        .host_str()
        .ok_or_else(|| "Host URL must include a hostname or IP address".to_string())?;
    if host.is_empty() {
        return Err("Host URL must include a hostname or IP address".to_string());
    }

    let base_url = parsed.origin().ascii_serialization();
    if base_url == "null" {
        return Err("Unable to determine origin from host URL".to_string());
    }

    let token = parsed
        .query_pairs()
        .find(|(k, _)| k.eq_ignore_ascii_case("token"))
        .map(|(_, v)| v.trim().to_string())
        .filter(|v| !v.is_empty());

    let display_id = parsed.path_segments().and_then(|mut segs| {
        if segs.next() == Some("display") {
            segs.next()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        } else {
            None
        }
    });

    Ok(ParsedHostTarget {
        base_url,
        token,
        display_id,
    })
}

/// Decodes the first QR code found in an RGBA pixel buffer (length `>= width * height * 4`).
/// Runs a normal BT.601 luma pass first and falls back to an inverted-luma pass so dark-mode
/// TailRemote QR screenshots decode just as reliably as standard black-on-white QR codes.
pub fn decode_qr_rgba(width: u32, height: u32, rgba: &[u8]) -> Result<Option<String>, String> {
    if width == 0 || height == 0 {
        return Err("QR image dimensions must be positive".to_string());
    }
    let w = width as usize;
    let h = height as usize;
    let required = w
        .checked_mul(h)
        .and_then(|px| px.checked_mul(4))
        .ok_or_else(|| "QR image dimensions overflow".to_string())?;
    if rgba.len() < required {
        return Err(format!(
            "RGBA buffer too small: expected at least {required} bytes, got {}",
            rgba.len()
        ));
    }

    let mut normal = rqrr::PreparedImage::prepare_from_greyscale(w, h, |x, y| {
        let idx = (y * w + x) * 4;
        let r = rgba[idx] as u32;
        let g = rgba[idx + 1] as u32;
        let b = rgba[idx + 2] as u32;
        ((77 * r + 150 * g + 29 * b) >> 8) as u8
    });
    for grid in normal.detect_grids() {
        if let Ok((_meta, content)) = grid.decode() {
            let trimmed = content.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(Some(trimmed));
            }
        }
    }

    let mut inverted = rqrr::PreparedImage::prepare_from_greyscale(w, h, |x, y| {
        let idx = (y * w + x) * 4;
        let r = rgba[idx] as u32;
        let g = rgba[idx + 1] as u32;
        let b = rgba[idx + 2] as u32;
        let luma = ((77 * r + 150 * g + 29 * b) >> 8) as u8;
        255u8.saturating_sub(luma)
    });
    for grid in inverted.detect_grids() {
        if let Ok((_meta, content)) = grid.decode() {
            let trimmed = content.trim().to_string();
            if !trimmed.is_empty() {
                return Ok(Some(trimmed));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use qrcode::{Color, QrCode};

    fn render_qr_rgba(payload: &str, scale: usize, quiet_zone: usize, invert: bool) -> (u32, u32, Vec<u8>) {
        let code = QrCode::new(payload.as_bytes()).expect("valid QR payload");
        let modules = code.width();
        let total = (modules + quiet_zone * 2) * scale;
        let mut rgba = vec![0u8; total * total * 4];

        for y in 0..total {
            for x in 0..total {
                let mx = x / scale;
                let my = y / scale;
                let dark = if mx >= quiet_zone
                    && mx < quiet_zone + modules
                    && my >= quiet_zone
                    && my < quiet_zone + modules
                {
                    code[(mx - quiet_zone, my - quiet_zone)] == Color::Dark
                } else {
                    false
                };
                let is_black = if invert { !dark } else { dark };
                let v = if is_black { 0u8 } else { 255u8 };
                let idx = (y * total + x) * 4;
                rgba[idx] = v;
                rgba[idx + 1] = v;
                rgba[idx + 2] = v;
                rgba[idx + 3] = 255;
            }
        }
        (total as u32, total as u32, rgba)
    }

    #[test]
    fn parses_tailscale_https_and_shorthand_urls() {
        let full = parse_tailremote_qr_payload("https://vietkien.tailccfb79.ts.net:7443/").unwrap();
        assert_eq!(full.base_url, "https://vietkien.tailccfb79.ts.net:7443");
        assert_eq!(full.token, None);
        assert_eq!(full.display_id, None);

        let bare = parse_tailremote_qr_payload("vietkien.tailccfb79.ts.net:7443").unwrap();
        assert_eq!(bare.base_url, "https://vietkien.tailccfb79.ts.net:7443");
        assert_eq!(bare.token, None);

        let with_display =
            parse_tailremote_qr_payload("https://vietkien.tailccfb79.ts.net:7443/display/vdd-1")
                .unwrap();
        assert_eq!(with_display.base_url, "https://vietkien.tailccfb79.ts.net:7443");
        assert_eq!(with_display.display_id.as_deref(), Some("vdd-1"));
    }

    #[test]
    fn parses_direct_lan_qr_with_token() {
        let direct =
            parse_tailremote_qr_payload("http://192.168.1.15:7444/?token=sec_12345").unwrap();
        assert_eq!(direct.base_url, "http://192.168.1.15:7444");
        assert_eq!(direct.token.as_deref(), Some("sec_12345"));
        assert_eq!(direct.display_id, None);

        let embedded = parse_tailremote_qr_payload(
            "TailRemote Host: http://192.168.1.2:7444/?token=abc999 ready",
        )
        .unwrap();
        assert_eq!(embedded.base_url, "http://192.168.1.2:7444");
        assert_eq!(embedded.token.as_deref(), Some("abc999"));
    }

    #[test]
    fn rejects_invalid_or_non_http_schemes() {
        assert!(parse_tailremote_qr_payload("").is_err());
        assert!(parse_tailremote_qr_payload("javascript:alert(1)").is_err());
        assert!(parse_tailremote_qr_payload("ftp://192.168.1.2:21").is_err());
    }

    #[test]
    fn decodes_standard_and_inverted_qr_rgba_buffers() {
        let payload = "https://vietkien.tailccfb79.ts.net:7443/";
        let (w, h, rgba) = render_qr_rgba(payload, 6, 4, false);
        assert_eq!(decode_qr_rgba(w, h, &rgba).unwrap().as_deref(), Some(payload));

        let direct_payload = "http://10.0.0.2:7444/?token=direct_secret_42";
        let (iw, ih, inv_rgba) = render_qr_rgba(direct_payload, 6, 4, true);
        assert_eq!(
            decode_qr_rgba(iw, ih, &inv_rgba).unwrap().as_deref(),
            Some(direct_payload)
        );
    }

    #[test]
    fn returns_none_on_blank_image_and_errors_on_short_buffer() {
        let blank = vec![255u8; 64 * 64 * 4];
        assert_eq!(decode_qr_rgba(64, 64, &blank).unwrap(), None);
        assert!(decode_qr_rgba(0, 64, &blank).is_err());
        assert!(decode_qr_rgba(64, 64, &[0u8; 10]).is_err());
    }
}
