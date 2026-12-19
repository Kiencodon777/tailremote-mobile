/**
 * WASM Bridge for TailRemote Mobile.
 *
 * Preferentially loads compiled Rust/WASM (`./pkg/tailremote_wasm.js`) backed by
 * `tailremote-core`, unwrapping `serde-wasm-bindgen` Map outputs cleanly into
 * plain JS objects, and falls back to wire-identical pure-JS implementations
 * only when `web/pkg/` is unavailable.
 */

export const MODIFIERS = Object.freeze({
  SHIFT: 0x01,
  CTRL: 0x02,
  ALT: 0x04,
  META: 0x08,
  CAPS_LOCK: 0x10,
});

export const BUTTON_BITS = Object.freeze([1, 4, 2, 8, 16]);

export const LOUPE_ZOOM = 2.5;
export const LOUPE_DIAMETER_PX = 128;
export const LOUPE_OFFSET_Y_PX = 84;

const textEncoder = new TextEncoder();

let wasmMod = null;
let wasmEncoder = null;
let wasmLoaded = false;
let initPromise = null;

export function unwrapWasm(value) {
  if (value instanceof Map) {
    const out = {};
    for (const [k, v] of value.entries()) {
      out[k] = unwrapWasm(v);
    }
    return out;
  }
  if (Array.isArray(value)) {
    return value.map(unwrapWasm);
  }
  return value;
}

export async function initWasmBridge() {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const mod = await import("./pkg/tailremote_wasm.js");
      if (typeof mod.default === "function") {
        await mod.default();
      }
      wasmMod = mod;
      if (typeof mod.WasmProtocolEncoder === "function") {
        wasmEncoder = new mod.WasmProtocolEncoder();
      }
      wasmLoaded = true;
    } catch {
      wasmMod = null;
      wasmEncoder = null;
      wasmLoaded = false;
    }
    return wasmLoaded;
  })();
  return initPromise;
}

export function isWasmLoaded() {
  return wasmLoaded;
}

export function getWasmModule() {
  return wasmMod;
}

export function toU16(n) {
  if (wasmMod && typeof wasmMod.to_u16 === "function") {
    return wasmMod.to_u16(n);
  }
  if (typeof n !== "number" || Number.isNaN(n) || n <= 0) return 0;
  if (n >= 1) return 65535;
  return Math.round(n * 65535);
}

export function normalizeNfc(text) {
  const s = String(text ?? "");
  if (wasmMod && typeof wasmMod.normalize_nfc === "function") {
    return wasmMod.normalize_nfc(s);
  }
  return s.normalize("NFC");
}

export function prepareUnicodeText(text) {
  const s = String(text ?? "");
  if (wasmMod && typeof wasmMod.prepare_unicode_text === "function") {
    const res = unwrapWasm(wasmMod.prepare_unicode_text(s));
    if (res && typeof res.normalized === "string") {
      return res;
    }
  }
  const normalized = s.normalize("NFC");
  const adapter = new WireProtocolAdapter();
  const packets = adapter.encodeTextChunks(normalized);
  return {
    normalized,
    clipboard_text: normalized,
    text_packets: packets.map((json) => ({ kind: "text", channel: "input", json })),
  };
}

export function decodeServerMessage(raw) {
  if (wasmMod && typeof wasmMod.decode_server_message === "function") {
    return unwrapWasm(wasmMod.decode_server_message(String(raw ?? "")));
  }
  try {
    return JSON.parse(raw);
  } catch {
    return { kind: "plain", raw };
  }
}

export function trackpadGain(frameWidth, stepPx) {
  if (wasmMod && typeof wasmMod.trackpad_gain === "function") {
    return wasmMod.trackpad_gain(frameWidth, stepPx);
  }
  const base = Math.max(1, (frameWidth || 1920) / 850);
  const accel = Math.min(2.4, 1 + Math.abs(stepPx) / 22);
  return base * accel;
}

export function createWasmViewport() {
  if (wasmMod && typeof wasmMod.WasmViewport === "function") {
    return new wasmMod.WasmViewport();
  }
  return null;
}

export function createWasmGestureEngine() {
  if (wasmMod && typeof wasmMod.WasmGestureEngine === "function") {
    return new wasmMod.WasmGestureEngine();
  }
  return null;
}

export class WireProtocolAdapter {
  constructor() {
    this.seq = 0;
  }

  nextSeq() {
    this.seq = (this.seq + 1) >>> 0;
    if (this.seq === 0) this.seq = 1;
    return this.seq;
  }

  encodeMouseMove(x, y, modifiers = 0, buttons = 0, mouseChannelOpen = true) {
    if (wasmEncoder && typeof wasmEncoder.encode_mouse_move === "function") {
      const res = wasmEncoder.encode_mouse_move(
        x,
        y,
        modifiers & 0xff,
        buttons & 0xff,
        Boolean(mouseChannelOpen)
      );
      return {
        channel: res.channel,
        bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
      };
    }

    const buf = new ArrayBuffer(10);
    const dv = new DataView(buf);
    dv.setUint8(0, 0x01);
    dv.setUint8(1, modifiers & 0xff);
    dv.setUint16(2, toU16(x), true);
    dv.setUint16(4, toU16(y), true);
    dv.setUint32(6, this.nextSeq(), true);
    return {
      channel: !buttons && mouseChannelOpen ? "mouse" : "input",
      bytes: new Uint8Array(buf),
    };
  }

  encodeMouseButton(action, button, x, y, modifiers = 0) {
    const isDown = action === "down" || action === 0x02;
    if (wasmEncoder && typeof wasmEncoder.encode_mouse_button === "function") {
      const res = wasmEncoder.encode_mouse_button(
        isDown,
        button & 0xff,
        x,
        y,
        modifiers & 0xff
      );
      return {
        channel: res.channel,
        bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
      };
    }

    const buf = new ArrayBuffer(11);
    const dv = new DataView(buf);
    dv.setUint8(0, isDown ? 0x02 : 0x03);
    dv.setUint8(1, modifiers & 0xff);
    dv.setUint8(2, button & 0xff);
    dv.setUint16(3, toU16(x), true);
    dv.setUint16(5, toU16(y), true);
    dv.setUint32(7, this.nextSeq(), true);
    return { channel: "input", bytes: new Uint8Array(buf) };
  }

  encodeWheel(x, y, dx, dy, pixel = true, modifiers = 0) {
    if (wasmEncoder && typeof wasmEncoder.encode_wheel === "function") {
      const res = wasmEncoder.encode_wheel(
        Number.isFinite(x) ? x : null,
        Number.isFinite(y) ? y : null,
        dx || 0,
        dy || 0,
        pixel !== false,
        modifiers & 0xff
      );
      return {
        channel: res.channel,
        bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
      };
    }

    const hasCoords = Number.isFinite(x) && Number.isFinite(y);
    const flags = (pixel !== false ? 0x01 : 0x00) | (hasCoords ? 0x02 : 0x00);
    const buf = new ArrayBuffer(15);
    const dv = new DataView(buf);
    dv.setUint8(0, 0x04);
    dv.setUint8(1, modifiers & 0xff);
    dv.setUint8(2, flags);
    dv.setUint16(3, hasCoords ? toU16(x) : 0, true);
    dv.setUint16(5, hasCoords ? toU16(y) : 0, true);
    dv.setFloat32(7, Number.isFinite(dx) && dx ? dx : 0, true);
    dv.setFloat32(11, Number.isFinite(dy) && dy ? dy : 0, true);
    return { channel: "input", bytes: new Uint8Array(buf) };
  }

  encodeKey(action, code, modifiers = 0, repeat = false) {
    if (typeof code !== "string" || code.length === 0 || code.length > 255) {
      return null;
    }
    const isDown = action === "down" || action === 0x05;
    if (wasmEncoder && typeof wasmEncoder.encode_key === "function") {
      try {
        const res = wasmEncoder.encode_key(isDown, code, modifiers & 0xff, Boolean(repeat));
        return {
          channel: res.channel,
          bytes: res.bytes instanceof Uint8Array ? res.bytes : new Uint8Array(res.bytes),
        };
      } catch {
        return null;
      }
    }

    const out = new Uint8Array(259);
    const { written } = textEncoder.encodeInto(code, out.subarray(4, 259));
    if (!written) return null;
    out[0] = isDown ? 0x05 : 0x06;
    out[1] = modifiers & 0xff;
    out[2] = repeat ? 1 : 0;
    out[3] = written;
    return { channel: "input", bytes: out.subarray(0, 4 + written) };
  }

  encodeTextChunks(text) {
    const raw = String(text ?? "");
    if (!raw) return [];

    if (wasmEncoder && typeof wasmEncoder.encode_text_chunks === "function") {
      return Array.from(wasmEncoder.encode_text_chunks(raw));
    }
    if (wasmMod && typeof wasmMod.encode_text_chunks === "function") {
      return Array.from(wasmMod.encode_text_chunks(raw));
    }

    const normalized = raw.normalize("NFC");
    const packets = [];
    let start = 0;
    while (start < normalized.length) {
      let end = Math.min(normalized.length, start + 1024);
      if (end < normalized.length) {
        const prev = normalized.charCodeAt(end - 1);
        if (prev >= 0xd800 && prev <= 0xdbff) {
          end -= 1;
        }
      }
      if (end <= start) end = start + 1;
      packets.push(JSON.stringify({ type: "text", text: normalized.slice(start, end) }));
      start = end;
    }
    return packets;
  }

  encodeMagnify(phase, x, y, amount) {
    if (wasmEncoder && typeof wasmEncoder.encode_magnify === "function") {
      return wasmEncoder.encode_magnify(phase, x, y, amount);
    }
    return JSON.stringify({ type: "magnify", phase, x, y, amount });
  }

  encodeSas() {
    if (wasmEncoder && typeof wasmEncoder.encode_sas === "function") {
      return wasmEncoder.encode_sas();
    }
    return JSON.stringify({ type: "sas" });
  }
}

export function computeLoupeState({
  fingerX,
  fingerY,
  normX,
  normY,
  viewportW,
  viewportH,
  safeInsets = { top: 0, right: 0, bottom: 0, left: 0 },
  frameWidth = 1920,
  frameHeight = 1080,
}) {
  if (wasmMod && typeof wasmMod.compute_loupe === "function") {
    const res = unwrapWasm(
      wasmMod.compute_loupe(
        fingerX,
        fingerY,
        normX,
        normY,
        viewportW,
        viewportH,
        safeInsets.top || 0,
        safeInsets.right || 0,
        safeInsets.bottom || 0,
        safeInsets.left || 0,
        frameWidth,
        frameHeight
      )
    );
    if (res && typeof res === "object") {
      return res;
    }
  }

  const radius = LOUPE_DIAMETER_PX / 2;
  const safeTop = safeInsets.top || 0;
  const safeBottom = safeInsets.bottom || 0;
  const safeLeft = safeInsets.left || 0;
  const safeRight = safeInsets.right || 0;

  let centerY = fingerY - LOUPE_OFFSET_Y_PX;
  let flipped = false;
  if (centerY - radius < safeTop + 8) {
    flipped = true;
    centerY = Math.min(viewportH - safeBottom - radius - 8, fingerY + LOUPE_OFFSET_Y_PX);
  }
  const minX = safeLeft + radius + 8;
  const maxX = Math.max(minX, viewportW - safeRight - radius - 8);
  const centerX = Math.max(minX, Math.min(maxX, fingerX));

  const spanX = Math.min(1, LOUPE_DIAMETER_PX / LOUPE_ZOOM / Math.max(1, frameWidth));
  const spanY = Math.min(1, LOUPE_DIAMETER_PX / LOUPE_ZOOM / Math.max(1, frameHeight));
  const clampedX = Math.max(0, Math.min(1, normX));
  const clampedY = Math.max(0, Math.min(1, normY));

  return {
    active: true,
    fingerX,
    fingerY,
    centerX,
    centerY,
    zoom: LOUPE_ZOOM,
    normX: clampedX,
    normY: clampedY,
    flipped,
    sourceRect: {
      x: Math.max(0, Math.min(1 - spanX, clampedX - spanX / 2)),
      y: Math.max(0, Math.min(1 - spanY, clampedY - spanY / 2)),
      width: spanX,
      height: spanY,
    },
  };
}

export function computeVirtualDisplayRequest({
  viewportW,
  viewportH,
  dpr = 1,
  platform = "windows",
  dataSaver = false,
}) {
  if (wasmMod && typeof wasmMod.compute_virtual_display === "function") {
    const res = unwrapWasm(
      wasmMod.compute_virtual_display(
        viewportW,
        viewportH,
        dpr,
        platform,
        Boolean(dataSaver)
      )
    );
    if (res && typeof res.width === "number" && typeof res.height === "number") {
      return res;
    }
  }

  const scale = Math.max(1, dpr || 1);
  let width = Math.max(2, Math.round((viewportW * scale) / 2) * 2);
  let height = Math.max(2, Math.round((viewportH * scale) / 2) * 2);

  const minAxis = platform === "macos" ? 600 : 640;
  if (width < minAxis || height < minAxis) {
    const factor = Math.max(minAxis / width, minAxis / height);
    width = Math.max(minAxis, Math.round((width * factor) / 2) * 2);
    height = Math.max(minAxis, Math.round((height * factor) / 2) * 2);
  }

  const maxLong = dataSaver ? 1920 : 3840;
  const maxShort = dataSaver ? 1080 : 2160;
  const isPortrait = height > width;
  const capW = isPortrait ? maxShort : maxLong;
  const capH = isPortrait ? maxLong : maxShort;
  if (width > capW || height > capH) {
    const down = Math.min(capW / width, capH / height);
    width = Math.max(minAxis, Math.floor((width * down) / 2) * 2);
    height = Math.max(minAxis, Math.floor((height * down) / 2) * 2);
  }

  return {
    width,
    height,
    hiDPI: platform === "macos" ? scale >= 1.5 : false,
  };
}

export function planVirtualDisplay({
  platform = "windows",
  existingVirtualId = null,
  sessionId = null,
  width,
  height,
  hiDPI = false,
}) {
  if (wasmMod && typeof wasmMod.plan_virtual_display === "function") {
    const res = unwrapWasm(
      wasmMod.plan_virtual_display(
        platform,
        existingVirtualId ?? null,
        sessionId ?? null,
        width,
        height,
        Boolean(hiDPI)
      )
    );
    if (res && res.endpoint && res.body) {
      return res;
    }
  }

  if (existingVirtualId) {
    if (platform === "macos") {
      return {
        action: "resize_existing",
        endpoint: "/api/displays/virtual/mode",
        body: { width, height, hiDPI: Boolean(hiDPI) },
      };
    }
    return {
      action: "resize_existing",
      endpoint: `/api/displays/${encodeURIComponent(existingVirtualId)}/mode`,
      body: {
        width,
        height,
        ...(sessionId ? { sessionID: sessionId } : {}),
      },
    };
  }

  return {
    action: "create_new",
    endpoint: "/api/displays",
    body: { width, height, hiDPI: Boolean(hiDPI) },
  };
}

export function pointAtFrame(clientX, clientY, frame) {
  if (!frame || frame.width <= 0 || frame.height <= 0) return null;
  if (wasmMod && typeof wasmMod.point_at_frame === "function") {
    const res = unwrapWasm(
      wasmMod.point_at_frame(clientX, clientY, frame.left, frame.top, frame.width, frame.height)
    );
    if (res && typeof res.x === "number" && typeof res.y === "number") {
      return res;
    }
  }
  const w = Math.max(1, frame.width - 1);
  const h = Math.max(1, frame.height - 1);
  const x = Math.max(0, Math.min(1, (clientX - frame.left) / w));
  const y = Math.max(0, Math.min(1, (clientY - frame.top) / h));
  return { x, y };
}

export function parseHostTarget(raw) {
  const text = String(raw ?? "").trim();
  if (!text) {
    throw new Error("Empty TailRemote host URL");
  }
  if (wasmMod && typeof wasmMod.wasm_parse_host_target === "function") {
    const res = unwrapWasm(wasmMod.wasm_parse_host_target(text));
    if (res && typeof res.baseUrl === "string") {
      return {
        baseUrl: res.baseUrl,
        token: res.token || null,
        displayId: res.displayId || null,
      };
    }
  }

  let candidate = text;
  const httpsPos = text.indexOf("https://");
  const httpPos = text.indexOf("http://");
  if (httpsPos >= 0) {
    candidate = text.slice(httpsPos).split(/\s+/)[0];
  } else if (httpPos >= 0) {
    candidate = text.slice(httpPos).split(/\s+/)[0];
  }
  candidate = candidate.replace(/^["'<]+|["'>]+$/g, "").trim();
  if (!candidate) {
    throw new Error("Empty TailRemote host URL");
  }

  if (!candidate.includes("://")) {
    const colon = candidate.indexOf(":");
    if (colon > 0 && !candidate.startsWith("[")) {
      const before = candidate.slice(0, colon);
      const after = candidate.slice(colon + 1).split(/[/?#]/)[0];
      const looksLikePort = /^\d+$/.test(after);
      if (!looksLikePort && /^[a-zA-Z0-9+.-]+$/.test(before) && !before.includes(".")) {
        throw new Error(`Unsupported URL scheme '${before}'`);
      }
    }
  }

  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)
    ? candidate
    : candidate.toLowerCase().includes(".ts.net")
    ? `https://${candidate}`
    : `http://${candidate}`;

  const u = new URL(withScheme);
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new Error(`Unsupported URL scheme '${u.protocol.replace(/:$/, "")}'`);
  }
  if (!u.hostname || u.origin === "null") {
    throw new Error("Invalid TailRemote host URL");
  }

  let token = null;
  for (const [k, v] of u.searchParams.entries()) {
    if (k.toLowerCase() === "token" && v.trim()) {
      token = v.trim();
      break;
    }
  }
  const segs = u.pathname.split("/").filter(Boolean);
  const displayId = segs[0] === "display" && segs[1] ? decodeURIComponent(segs[1]) : null;
  return { baseUrl: u.origin, token, displayId };
}

export function decodeQrRgba(width, height, rgbaBytes) {
  if (!wasmMod || typeof wasmMod.wasm_decode_qr_rgba !== "function") {
    return null;
  }
  const arr = rgbaBytes instanceof Uint8Array ? rgbaBytes : new Uint8Array(rgbaBytes);
  const decoded = wasmMod.wasm_decode_qr_rgba(width >>> 0, height >>> 0, arr);
  return typeof decoded === "string" && decoded.trim() ? decoded.trim() : null;
}
