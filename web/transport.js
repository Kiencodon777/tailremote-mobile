/**
 * Transport & Signaling Bridge for TailRemote Mobile.
 *
 * Automatically selects:
 *   - Tauri v2 IPC (`api_request`, `trigger_haptic`, `set_system_bars`) when running
 *     inside iOS/Android/Desktop Tauri WebView.
 *   - Browser same-origin `fetch()` + `navigator.vibrate()` when running as a
 *     standalone WASM PWA, surfacing explicit actionable guidance if cross-origin
 *     CORS/Origin checks fail against TailRemote v2.3.0.
 */

import { parseHostTarget } from "./wasm_bridge.js";

const CLIENT_ID_KEY = "tailremote.clientId";
const BASE_URL_KEY = "tailremote.baseUrl";
const CLIENT_ID_RE = /^[a-zA-Z0-9_-]{8,64}$/;

export class TransportError extends Error {
  constructor(message, { status = 0, code = "", authRequired = false, retryAfter = null } = {}) {
    super(message);
    this.name = "TransportError";
    this.status = status;
    this.code = code;
    this.authRequired = authRequired;
    this.retryAfter = retryAfter;
  }
}

export function isTauriRuntime() {
  return Boolean(
    typeof window !== "undefined" &&
      (window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke)
  );
}

async function tauriInvoke(cmd, args = {}) {
  const invokeFn =
    window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invokeFn !== "function") {
    throw new TransportError("Tauri IPC invoke unavailable", { code: "tauri-unavailable" });
  }
  try {
    return await invokeFn(cmd, args);
  } catch (err) {
    if (err instanceof TransportError) throw err;
    const message =
      typeof err === "string"
        ? err
        : err && typeof err.message === "string" && err.message
        ? err.message
        : String(err || "Tauri command failed");
    throw new TransportError(message, { code: "tauri-invoke-error" });
  }
}

export function parseHostInput(raw) {
  return parseHostTarget(raw);
}

export function normalizeBaseUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return "";
  try {
    return parseHostTarget(trimmed).baseUrl;
  } catch {
    try {
      const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
        ? trimmed
        : trimmed.includes(".ts.net")
        ? `https://${trimmed}`
        : `http://${trimmed}`;
      const u = new URL(withScheme);
      return u.origin;
    } catch {
      return trimmed.replace(/\/+$/, "");
    }
  }
}

export function getSavedBaseUrl() {
  try {
    return normalizeBaseUrl(localStorage.getItem(BASE_URL_KEY) || "");
  } catch {
    return "";
  }
}

export function saveBaseUrl(url) {
  try {
    const norm = normalizeBaseUrl(url);
    if (norm) {
      localStorage.setItem(BASE_URL_KEY, norm);
    } else {
      localStorage.removeItem(BASE_URL_KEY);
    }
    return norm;
  } catch {
    return normalizeBaseUrl(url);
  }
}

export function getClientId() {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY);
    if (existing && CLIENT_ID_RE.test(existing)) return existing;
  } catch {
    // Ignore storage errors
  }

  let next = "";
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.randomUUID) {
    next = cryptoObj.randomUUID();
  } else if (cryptoObj?.getRandomValues) {
    const buf = new Uint8Array(16);
    cryptoObj.getRandomValues(buf);
    next = Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
  } else {
    next = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }

  try {
    localStorage.setItem(CLIENT_ID_KEY, next);
  } catch {
    // Ignore storage errors
  }
  return next;
}

export class TransportClient {
  constructor(initialBaseUrl = "") {
    this.baseUrl = normalizeBaseUrl(initialBaseUrl || getSavedBaseUrl());
  }

  setBaseUrl(url) {
    this.baseUrl = saveBaseUrl(url);
    return this.baseUrl;
  }

  isCrossOriginBrowser() {
    if (isTauriRuntime() || !this.baseUrl || typeof window === "undefined") {
      return false;
    }
    try {
      const target = new URL(this.baseUrl, window.location.href);
      return target.origin !== window.location.origin;
    } catch {
      return false;
    }
  }

  resolveUrl(path, baseUrlOverride = null) {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const targetBase = baseUrlOverride !== null ? normalizeBaseUrl(baseUrlOverride) : this.baseUrl;
    if (!targetBase) return normalizedPath;
    return `${targetBase}${normalizedPath}`;
  }

  async apiRequest(path, { method = "GET", body, headers = {}, signal, baseUrl = null } = {}) {
    const normalizedPath = path.startsWith("/") ? path : `/${path}`;
    const effectiveBaseUrl = baseUrl !== null ? normalizeBaseUrl(baseUrl) : this.baseUrl;

    if (isTauriRuntime()) {
      if (!effectiveBaseUrl) {
        throw new TransportError("Enter your TailRemote host URL (Tailscale Serve or LAN IP).", {
          code: "missing-host-url",
        });
      }
      const res = await tauriInvoke("api_request", {
        baseUrl: effectiveBaseUrl,
        path: normalizedPath,
        method,
        body: body !== undefined ? JSON.stringify(body) : null,
        headers,
      });

      const status = Number(res?.status ?? 0);
      let data = res?.data ?? null;
      if (typeof data === "string" && data.length > 0) {
        try {
          data = JSON.parse(data);
        } catch {
          // Keep text payload
        }
      }

      if (status < 200 || status >= 300) {
        throw new TransportError(
          (data && typeof data === "object" && data.error) ||
            res?.error ||
            `Host returned HTTP ${status}`,
          {
            status,
            code: (data && typeof data === "object" && data.code) || "",
            authRequired: status === 401 || Boolean(data?.authRequired),
            retryAfter: res?.headers?.["retry-after"] || null,
          }
        );
      }
      return data;
    }

    const url = this.resolveUrl(normalizedPath, effectiveBaseUrl || null);
    const reqHeaders = { ...headers };
    if (body !== undefined && !reqHeaders["Content-Type"]) {
      reqHeaders["Content-Type"] = "application/json";
    }

    let response;
    try {
      response = await fetch(url, {
        method,
        credentials: "include",
        cache: "no-store",
        headers: reqHeaders,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (err) {
      if (this.isCrossOriginBrowser()) {
        throw new TransportError(
          "Cross-origin request blocked by browser CORS / TailRemote same-origin policy. " +
            "Host TailRemote PWA on the same origin (or via a reverse proxy rewriting Origin + CORS headers), " +
            "or use the native TailRemote Mobile Tauri app.",
          { code: "cors-same-origin-required" }
        );
      }
      throw new TransportError(err?.message || "Network request failed", {
        code: "network-error",
      });
    }

    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = text;
      }
    }

    if (!response.ok) {
      throw new TransportError(
        (data && typeof data === "object" && data.error) ||
          `Host returned HTTP ${response.status}`,
        {
          status: response.status,
          code: (data && typeof data === "object" && data.code) || "",
          authRequired: response.status === 401 || Boolean(data?.authRequired),
          retryAfter: response.headers.get("retry-after"),
        }
      );
    }

    return data;
  }

  async triggerHaptic(kind = "right_click") {
    if (isTauriRuntime()) {
      try {
        await tauriInvoke("trigger_haptic", { kind });
      } catch {
        // Best-effort on native
      }
      return;
    }

    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      try {
        const ms =
          kind === "right_click"
            ? 20
            : kind === "loupe_activate"
            ? 12
            : kind === "mode_switch"
            ? 8
            : 6;
        navigator.vibrate(ms);
      } catch {
        // Ignore browser vibration restrictions
      }
    }
  }

  async setSystemBars({ hidden, orientation }) {
    if (!isTauriRuntime()) return;
    try {
      await tauriInvoke("set_system_bars", {
        hidden: Boolean(hidden),
        orientation: orientation || "portrait",
      });
    } catch {
      // Best-effort on native
    }
  }

  async scanNativeQr() {
    if (!isTauriRuntime()) {
      return { supported: false, cancelled: false, text: null };
    }
    try {
      const res = await tauriInvoke("scan_qr");
      return {
        supported: Boolean(res?.supported),
        cancelled: Boolean(res?.cancelled),
        text: typeof res?.text === "string" && res.text.trim() ? res.text.trim() : null,
      };
    } catch {
      return { supported: false, cancelled: false, text: null };
    }
  }

  async decodeQrRgbaNative(width, height, rgbaBytes) {
    if (!isTauriRuntime()) return null;
    try {
      const res = await tauriInvoke("core_decode_qr_rgba", {
        width,
        height,
        rgba: Array.from(rgbaBytes),
      });
      return typeof res === "string" && res.trim() ? res.trim() : null;
    } catch {
      return null;
    }
  }
}

export function buildOfferPayload({
  sdp,
  displayID,
  fps = 60,
  audio = true,
  showCursor = false,
  maxBitrateMbps = null,
  codec = "auto",
  preferredCodec = null,
  hevcLevel = null,
  hdr = false,
  switchDirection = false,
  maxWidth = null,
  maxHeight = null,
}) {
  const payload = {
    sdp,
    displayID,
    fps,
    audio: Boolean(audio),
    showCursor: Boolean(showCursor),
    clientId: getClientId(),
  };
  if (maxBitrateMbps) payload.maxBitrateMbps = maxBitrateMbps;
  if (codec && codec !== "auto") payload.codec = codec;
  if (preferredCodec) payload.preferredCodec = preferredCodec;
  if (hevcLevel) payload.hevcLevel = hevcLevel;
  if (hdr) payload.hdr = true;
  if (switchDirection) payload.switchDirection = true;
  if (maxWidth && maxHeight) {
    payload.maxWidth = maxWidth;
    payload.maxHeight = maxHeight;
  }
  return payload;
}
