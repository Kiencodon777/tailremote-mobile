import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const WEB_ROOT = path.join(REPO_ROOT, "web");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function createDefaultDisplays() {
  return [
    {
      id: "DISPLAY1",
      name: "DISPLAY1",
      width: 1920,
      height: 1080,
      pixelWidth: 1920,
      pixelHeight: 1080,
      refreshRate: 107,
      primary: true,
      isVirtual: false,
      canRestore: false,
      gpu: "NVIDIA GeForce GTX 1050 Ti",
      hdr: false,
    },
  ];
}

function buildMockAnswerSdp(offerSdp = "") {
  const normalized = String(offerSdp || "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n").filter((l) => l.length > 0);
  const fingerprintLine =
    lines.find((l) => l.startsWith("a=fingerprint:")) ||
    "a=fingerprint:sha-256 00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF";

  const mSections = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith("m=")) {
      current = [line];
      mSections.push(current);
    } else if (current) {
      current.push(line);
    }
  }

  if (mSections.length === 0) {
    return [
      "v=0",
      "o=- 1 2 IN IP4 127.0.0.1",
      "s=-",
      "t=0 0",
      "a=msid-semantic: WMS",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
      "c=IN IP4 127.0.0.1",
      "a=ice-ufrag:mockufrag1",
      "a=ice-pwd:mockpassword12345678901234",
      fingerprintLine,
      "a=setup:active",
      "a=mid:0",
      "a=sctp-port:5000",
      "a=candidate:1 1 UDP 2122260223 127.0.0.1 50000 typ host",
      "",
    ].join("\r\n");
  }

  const mids = [];
  const outSections = [];
  for (const sec of mSections) {
    const mLine = sec[0];
    const isApp = mLine.startsWith("m=application ");
    const midLine = sec.find((l) => l.startsWith("a=mid:")) || `a=mid:${mids.length}`;
    mids.push(midLine.slice("a=mid:".length));

    const kept = [
      mLine,
      "c=IN IP4 127.0.0.1",
      "a=ice-ufrag:mockufrag1",
      "a=ice-pwd:mockpassword12345678901234",
      fingerprintLine,
      "a=setup:active",
      midLine,
    ];

    if (isApp) {
      const sctpPort = sec.find((l) => l.startsWith("a=sctp-port:")) || "a=sctp-port:5000";
      const maxMsg = sec.find((l) => l.startsWith("a=max-message-size:"));
      kept.push(sctpPort);
      if (maxMsg) kept.push(maxMsg);
    } else {
      kept.push("a=sendonly");
      const rtpmaps = sec.filter(
        (l) =>
          l.startsWith("a=rtpmap:") ||
          l.startsWith("a=fmtp:") ||
          l.startsWith("a=rtcp-fb:")
      );
      // Keep first payload's codec lines so SDP negotiation matches cleanly
      const firstPayload = mLine.split(" ")[3];
      for (const l of rtpmaps) {
        if (!firstPayload || l.includes(`:${firstPayload} `)) {
          kept.push(l);
        }
      }
      kept.push("a=rtcp-mux");
    }
    kept.push("a=candidate:1 1 UDP 2122260223 127.0.0.1 50000 typ host");
    outSections.push(...kept);
  }

  const header = [
    "v=0",
    "o=- 1 2 IN IP4 127.0.0.1",
    "s=-",
    "t=0 0",
    `a=group:BUNDLE ${mids.join(" ")}`,
    "a=msid-semantic: WMS",
  ];

  return [...header, ...outSections, ""].join("\r\n");
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve(null);
      try {
        resolve(JSON.parse(raw));
      } catch {
        resolve(raw);
      }
    });
    req.on("error", reject);
  });
}

function parseCookies(cookieHeader = "") {
  const out = {};
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(payload);
}

export function createMockHostState(options = {}) {
  return {
    name: options.name || "VietKien-Mock",
    platform: options.platform || "windows",
    passcode: options.passcode || "123456",
    requireAuth: Boolean(options.requireAuth),
    authFailures: 0,
    vddInstalled: options.vddInstalled !== undefined ? Boolean(options.vddInstalled) : true,
    vddDisabled: Boolean(options.vddDisabled),
    reverseControl: Boolean(options.reverseControl),
    displays: options.displays ? structuredClone(options.displays) : createDefaultDisplays(),
    sessions: new Map(),
    clipboardText: options.clipboardText || "",
    clipboardHistory: [],
    requestLog: [],
    virtualSeq: 0,
  };
}

export async function startMockHost(options = {}) {
  const host = options.host || "127.0.0.1";
  const port = options.port ?? 0;
  const webRoot = path.resolve(options.webRoot || WEB_ROOT);
  const state = createMockHostState(options);

  let serverOrigin = "";

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url || "/", `http://${req.headers.host || `${host}:${port}`}`);
    const pathname = urlObj.pathname;
    const method = (req.method || "GET").toUpperCase();
    const expectedOrigin = req.headers.host ? `http://${req.headers.host}` : serverOrigin;

    // Test-only harness endpoints (not part of /api/*)
    if (pathname === "/__mock/state" && method === "POST") {
      const body = (await readBody(req)) || {};
      if (typeof body.requireAuth === "boolean") state.requireAuth = body.requireAuth;
      if (typeof body.vddInstalled === "boolean") state.vddInstalled = body.vddInstalled;
      if (typeof body.vddDisabled === "boolean") state.vddDisabled = body.vddDisabled;
      if (typeof body.reverseControl === "boolean") state.reverseControl = body.reverseControl;
      if (typeof body.passcode === "string") state.passcode = body.passcode;
      if (typeof body.platform === "string") state.platform = body.platform;
      if (typeof body.clipboardText === "string") state.clipboardText = body.clipboardText;
      if (Array.isArray(body.displays)) state.displays = structuredClone(body.displays);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/__mock/reset" && method === "POST") {
      const body = (await readBody(req)) || {};
      const fresh = createMockHostState(body);
      Object.assign(state, fresh);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === "/__mock/requests" && method === "GET") {
      return sendJson(res, 200, {
        requests: state.requestLog,
        clipboardHistory: state.clipboardHistory,
        sessions: Array.from(state.sessions.values()),
        displays: state.displays,
      });
    }

    // TailRemote HTTP API routes (/api/*)
    if (pathname.startsWith("/api/")) {
      const body = method === "GET" || method === "HEAD" ? null : await readBody(req);
      state.requestLog.push({
        method,
        path: pathname,
        body,
        origin: req.headers.origin || null,
        ts: Date.now(),
      });

      // Strict Origin validation mirroring HostAuth.cpp:270 (no ACAO headers ever!)
      if (method !== "GET" && method !== "HEAD") {
        const origin = req.headers.origin;
        if (!origin || origin !== expectedOrigin) {
          return sendJson(res, 403, {
            error: "Cross-origin request rejected (Origin mismatch).",
            code: "origin-mismatch",
          });
        }
      }

      // Direct auth cookie check
      if (pathname === "/api/auth" && method === "POST") {
        const token = typeof body?.token === "string" ? body.token : "";
        if (token && token === state.passcode) {
          state.authFailures = 0;
          return sendJson(
            res,
            200,
            { ok: true },
            {
              "Set-Cookie": `tr_direct=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/`,
            }
          );
        }
        state.authFailures += 1;
        if (state.authFailures >= 5) {
          return sendJson(
            res,
            429,
            { error: "Too many failed passcode attempts." },
            { "Retry-After": "60" }
          );
        }
        return sendJson(res, 401, {
          error: "Invalid passcode.",
          authRequired: true,
        });
      }

      if (state.requireAuth) {
        const cookies = parseCookies(req.headers.cookie || "");
        if (cookies.tr_direct !== state.passcode) {
          return sendJson(res, 401, {
            error: "Authentication required.",
            authRequired: true,
          });
        }
      }

      // GET /api/status (matching live TailRemote v2.3.0 schema)
      if (pathname === "/api/status" && method === "GET") {
        return sendJson(res, 200, {
          name: state.name,
          platform: state.platform,
          deviceType: "desktop",
          url: serverOrigin,
          screenRecording: true,
          accessibility: true,
          codecs: ["H265", "H264"],
          sameDevice: false,
          localSettings: false,
          displays: state.displays,
          connections: state.sessions.size,
          networkError: "",
          launchAtLogin: true,
          remoteUnlock: true,
          displayModes: true,
          virtualDisplays: true,
          virtualDisplayDriverInstalled: state.vddInstalled,
          virtualDisplayDriverDisabled: state.vddDisabled,
          sessions: Array.from(state.sessions.values()).map((s) => ({
            id: s.id,
            displayId: s.displayId,
            fps: s.fps,
          })),
          update: {
            current: "2.3.0",
            state: "up-to-date",
          },
          direct: {
            enabled: state.requireAuth,
            port: server.address()?.port || 7444,
            addresses: [
              {
                interface: "Loopback",
                address: "127.0.0.1",
                label: "Mock · 127.0.0.1",
                url: serverOrigin,
              },
            ],
          },
          lan: [],
        });
      }

      // POST /api/offer
      if (pathname === "/api/offer" && method === "POST") {
        const forceReverse =
          req.headers["x-mock-reverse-control"] === "1" || state.reverseControl;
        if (forceReverse && !body?.switchDirection) {
          return sendJson(res, 409, {
            code: "reverse-control",
            error: "Another viewer is currently controlling this host.",
          });
        }
        if (body?.switchDirection) {
          state.reverseControl = false;
        }
        const sessionId = crypto.randomUUID();
        const session = {
          id: sessionId,
          displayId: body?.displayID || state.displays[0]?.id || "DISPLAY1",
          fps: Number(body?.fps || 60),
          showCursor: Boolean(body?.showCursor),
          clientId: body?.clientId || "mock-client",
          createdAt: Date.now(),
        };
        state.sessions.set(sessionId, session);
        return sendJson(res, 200, {
          sessionID: sessionId,
          sdp: buildMockAnswerSdp(body?.sdp || ""),
        });
      }

      // /api/sessions/{id}/...
      const sessionDisplayMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/display$/);
      if (sessionDisplayMatch && method === "POST") {
        const sid = decodeURIComponent(sessionDisplayMatch[1]);
        const session = state.sessions.get(sid);
        if (!session) {
          return sendJson(res, 404, { error: "Session not found" });
        }
        session.displayId = body?.displayId || body?.displayID || session.displayId;
        if (body?.fps) session.fps = Number(body.fps);
        if (typeof body?.showCursor === "boolean") session.showCursor = body.showCursor;
        return sendJson(res, 200, { ok: true, displayId: session.displayId });
      }

      const sessionStatsMatch = pathname.match(/^\/api\/sessions\/([^/]+)\/stats$/);
      if (sessionStatsMatch && method === "GET") {
        const sid = decodeURIComponent(sessionStatsMatch[1]);
        const session = state.sessions.get(sid);
        if (!session) {
          return sendJson(res, 404, { error: "Session not found" });
        }
        const disp =
          state.displays.find((d) => d.id === session.displayId) || state.displays[0];
        return sendJson(res, 200, {
          sessionID: sid,
          encoderImplementation: "NVENC H.265",
          powerEfficientEncoder: true,
          framesEncoded: 1800,
          frameWidth: disp?.width || 1920,
          frameHeight: disp?.height || 1080,
          fps: session.fps,
          networkPath: "direct",
        });
      }

      const sessionDeleteMatch = pathname.match(/^\/api\/sessions\/([^/]+)$/);
      if (sessionDeleteMatch && method === "DELETE") {
        const sid = decodeURIComponent(sessionDeleteMatch[1]);
        if (!state.sessions.has(sid)) {
          return sendJson(res, 404, { error: "Session not found" });
        }
        state.sessions.delete(sid);
        return sendJson(res, 200, {});
      }

      // POST /api/displays (create virtual display)
      if (pathname === "/api/displays" && method === "POST") {
        const vddMissing =
          req.headers["x-mock-vdd-missing"] === "1" || !state.vddInstalled;
        if (vddMissing) {
          return sendJson(res, 412, {
            error: "Virtual Display Driver is not installed on host.",
            code: "vdd-not-installed",
          });
        }
        const w = Number(body?.width);
        const h = Number(body?.height);
        if (
          !Number.isInteger(w) ||
          !Number.isInteger(h) ||
          w < 640 ||
          h < 640 ||
          w > 32768 ||
          h > 32768 ||
          w % 2 !== 0 ||
          h % 2 !== 0
        ) {
          return sendJson(res, 400, {
            error: "Width and height must be even integers between 640 and 32768.",
            code: "invalid-dimensions",
          });
        }
        state.virtualSeq += 1;
        const disp = {
          id: `VDD${state.virtualSeq}`,
          name: "Virtual Display",
          width: w,
          height: h,
          pixelWidth: w,
          pixelHeight: h,
          refreshRate: 60,
          primary: false,
          isVirtual: true,
          canRestore: false,
          gpu: "TailRemote Virtual Display",
          hdr: false,
          reconnectRequired: false,
        };
        state.displays.push(disp);
        return sendJson(res, 200, disp);
      }

      // GET /api/displays/{id}/modes
      const modesMatch = pathname.match(/^\/api\/displays\/([^/]+)\/modes$/);
      if (modesMatch && method === "GET") {
        const id = decodeURIComponent(modesMatch[1]);
        const disp = state.displays.find((d) => d.id === id);
        if (!disp) {
          return sendJson(res, 404, { error: "Display not found" });
        }
        return sendJson(res, 200, [
          { width: disp.width, height: disp.height },
          { width: 1920, height: 1080 },
          { width: 1600, height: 900 },
          { width: 1280, height: 720 },
        ]);
      }

      // POST /api/displays/{id}/mode
      const setModeMatch = pathname.match(/^\/api\/displays\/([^/]+)\/mode$/);
      if (setModeMatch && method === "POST") {
        const id = decodeURIComponent(setModeMatch[1]);
        const disp = state.displays.find((d) => d.id === id);
        if (!disp) {
          return sendJson(res, 404, { error: "Display not found" });
        }
        if (body?.restore) {
          disp.width = 1920;
          disp.height = 1080;
          disp.pixelWidth = 1920;
          disp.pixelHeight = 1080;
          return sendJson(res, 200, disp);
        }
        const w = Number(body?.width);
        const h = Number(body?.height);
        if (!Number.isInteger(w) || !Number.isInteger(h) || w < 640 || h < 640) {
          return sendJson(res, 400, { error: "Invalid mode dimensions" });
        }
        disp.width = w;
        disp.height = h;
        disp.pixelWidth = w;
        disp.pixelHeight = h;
        return sendJson(res, 200, disp);
      }

      // DELETE /api/displays/{id}
      const deleteDispMatch = pathname.match(/^\/api\/displays\/([^/]+)$/);
      if (deleteDispMatch && method === "DELETE") {
        const id = decodeURIComponent(deleteDispMatch[1]);
        const idx = state.displays.findIndex((d) => d.id === id);
        if (idx === -1) {
          return sendJson(res, 404, { error: "Display not found" });
        }
        if (!state.displays[idx].isVirtual) {
          return sendJson(res, 400, { error: "Cannot delete physical display" });
        }
        state.displays.splice(idx, 1);
        return sendJson(res, 200, { ok: true });
      }

      // GET / POST /api/clipboard
      if (pathname === "/api/clipboard" && method === "GET") {
        return sendJson(res, 200, { text: state.clipboardText });
      }
      if (pathname === "/api/clipboard" && method === "POST") {
        const text = typeof body?.text === "string" ? body.text : "";
        state.clipboardText = text;
        state.clipboardHistory.push({ text, ts: Date.now() });
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 404, { error: `Unknown endpoint: ${method} ${pathname}` });
    }

    // Static web/ serving
    const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    let filePath = path.resolve(webRoot, relPath);
    if (!filePath.startsWith(webRoot)) {
      res.writeHead(403);
      return res.end("Forbidden");
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(webRoot, "index.html");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Cache-Control": "no-store",
    });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise((resolve) => server.listen(port, host, resolve));
  const addr = server.address();
  serverOrigin = `http://${host}:${addr.port}`;

  return {
    server,
    state,
    port: addr.port,
    baseUrl: serverOrigin,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      ),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT || 4173);
  const host = process.env.HOST || "127.0.0.1";
  const instance = await startMockHost({ host, port });
  console.log(`TailRemote v2.3.0 mock host listening at ${instance.baseUrl}`);
}
