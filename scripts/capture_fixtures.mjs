#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const FIXTURES_DIR = path.join(ROOT_DIR, "fixtures");
const HOST_APP_JS = "C:\\Program Files\\TailRemote\\Web\\app.js";

function toHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function createSandbox() {
  const listenersByTarget = new WeakMap();

  function makeEl(tag = "div") {
    const attrs = new Map();
    const classes = new Set();
    const children = [];
    const listeners = new Map();
    const style = {};
    let rect = { left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844 };

    const el = {
      tagName: String(tag).toUpperCase(),
      hidden: false,
      value: "",
      textContent: "",
      innerHTML: "",
      title: "",
      disabled: false,
      open: false,
      className: "",
      style,
      dataset: {},
      children,
      videoWidth: 1920,
      videoHeight: 1080,
      isConnected: true,
      get content() {
        return { firstElementChild: makeEl("div") };
      },
      classList: {
        add: (...a) => a.forEach((x) => classes.add(x)),
        remove: (...a) => a.forEach((x) => classes.delete(x)),
        toggle: (x, f) =>
          f === undefined
            ? classes.has(x)
              ? (classes.delete(x), false)
              : (classes.add(x), true)
            : (f ? classes.add(x) : classes.delete(x), !!f),
        contains: (x) => classes.has(x),
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) ?? null,
      removeAttribute: (k) => attrs.delete(k),
      hasAttribute: (k) => attrs.has(k),
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener: (type, fn) => {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
      dispatchEvent: (ev) => {
        const list = listeners.get(ev.type) || [];
        for (const fn of list) fn(ev);
        return true;
      },
      __listeners: listeners,
      __setRect: (r) => {
        rect = {
          left: r.left,
          top: r.top,
          width: r.width,
          height: r.height,
          right: r.left + r.width,
          bottom: r.top + r.height,
        };
      },
      append: (...a) => children.push(...a),
      appendChild: (a) => (children.push(a), a),
      prepend: () => {},
      replaceChildren: () => {},
      remove: () => {},
      focus: () => {},
      blur: () => {},
      click: () => {},
      setSelectionRange: () => {},
      getBoundingClientRect: () => ({ ...rect }),
      querySelector: () => makeEl(),
      querySelectorAll: () => [],
      closest: () => null,
      contains: () => false,
      cloneNode: () => makeEl(tag),
    };
    listenersByTarget.set(el, listeners);
    return el;
  }

  const els = new Map();
  const doc = {
    body: makeEl("body"),
    documentElement: makeEl("html"),
    hidden: false,
    visibilityState: "visible",
    activeElement: null,
    fullscreenElement: null,
    getElementById: (id) => {
      if (!els.has(id)) els.set(id, makeEl("div"));
      return els.get(id);
    },
    querySelector: () => makeEl(),
    querySelectorAll: () => [],
    createElement: (tag) => makeEl(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  let nowMs = 1000;
  let nextTimerId = 1;
  const timers = new Map();
  const resizeObservers = [];

  const sandbox = {
    console,
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Set,
    Map,
    Uint8Array,
    ArrayBuffer,
    DataView,
    JSON,
    Error,
    TypeError,
    RegExp,
    Promise,
    Date,
    TextEncoder,
    TextDecoder,
    encodeURIComponent,
    decodeURIComponent,
    URL: globalThis.URL,
    URLSearchParams: globalThis.URLSearchParams,
    document: doc,
    navigator: {
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      platform: "iPhone",
      maxTouchPoints: 5,
      language: "en-US",
      languages: ["en-US"],
      clipboard: {},
    },
    screen: {
      width: 390,
      height: 844,
      orientation: { type: "portrait-primary", addEventListener: () => {} },
    },
    devicePixelRatio: 3,
    innerWidth: 390,
    innerHeight: 844,
    outerWidth: 390,
    outerHeight: 844,
    visualViewport: {
      width: 390,
      height: 844,
      offsetTop: 0,
      offsetLeft: 0,
      pageTop: 0,
      pageLeft: 0,
      scale: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    location: {
      origin: "https://localhost:7443",
      protocol: "https:",
      host: "localhost:7443",
      pathname: "/",
      search: "",
      hash: "",
    },
    history: { replaceState: () => {}, pushState: () => {} },
    performance: { now: () => nowMs },
    matchMedia: (q) => ({
      matches: false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    ResizeObserver: class {
      constructor(cb) {
        this.cb = cb;
        resizeObservers.push(this);
      }
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    fetch: () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => "",
      }),
    setTimeout: (fn, ms = 0) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: nowMs + Math.max(0, Number(ms) || 0) });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id);
    },
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
    AbortController: globalThis.AbortController,
    Event: class {
      constructor(t) {
        this.type = t;
      }
    },
    CustomEvent: class {
      constructor(t, o) {
        this.type = t;
        this.detail = o?.detail;
      }
    },
    RTCPeerConnection: class {},
    __makeEl: makeEl,
    __setNow: (ms) => {
      nowMs = ms;
    },
    __advanceMs: (delta) => {
      const target = nowMs + delta;
      while (true) {
        let nextId = null;
        let nextAt = Infinity;
        for (const [id, entry] of timers.entries()) {
          if (entry.at <= target && entry.at < nextAt) {
            nextAt = entry.at;
            nextId = id;
          }
        }
        if (nextId === null) break;
        const entry = timers.get(nextId);
        timers.delete(nextId);
        nowMs = Math.max(nowMs, entry.at);
        entry.fn();
      }
      nowMs = target;
    },
    __clearTimers: () => {
      timers.clear();
    },
  };

  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const code = fs.readFileSync(HOST_APP_JS, "utf8");
  vm.runInNewContext(code, sandbox, { filename: "app.js" });
  return sandbox;
}

function makeMockChannel(name, open = true) {
  const sent = [];
  return {
    name,
    readyState: open ? "open" : "closed",
    bufferedAmount: 0,
    bufferedAmountLowThreshold: 0,
    addEventListener: () => {},
    send: (payload) => {
      if (typeof payload === "string") {
        sent.push({ channel: name, kind: "text", json: payload });
      } else if (payload instanceof ArrayBuffer) {
        sent.push({
          channel: name,
          kind: "binary",
          hex: toHex(new Uint8Array(payload)),
        });
      } else if (ArrayBuffer.isView(payload)) {
        sent.push({
          channel: name,
          kind: "binary",
          hex: toHex(
            new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
          ),
        });
      }
    },
    __sent: sent,
  };
}

function captureProtocolVectors(sb) {
  const toU16Cases = [
    { input: null, tag: "NaN", expected: sb.Xe(NaN) },
    { input: "NaN", tag: "NaN", expected: sb.Xe(NaN) },
    { input: "Infinity", tag: "Infinity", expected: sb.Xe(Infinity) },
    { input: "-Infinity", tag: "-Infinity", expected: sb.Xe(-Infinity) },
    { input: -0.25, tag: "finite", expected: sb.Xe(-0.25) },
    { input: 0.0, tag: "finite", expected: sb.Xe(0.0) },
    { input: -0.0, tag: "finite", expected: sb.Xe(-0.0) },
    { input: 0.00001, tag: "finite", expected: sb.Xe(0.00001) },
    { input: 0.123456789, tag: "finite", expected: sb.Xe(0.123456789) },
    { input: 0.5, tag: "finite", expected: sb.Xe(0.5) },
    { input: 0.99999, tag: "finite", expected: sb.Xe(0.99999) },
    { input: 1.0, tag: "finite", expected: sb.Xe(1.0) },
    { input: 1.5, tag: "finite", expected: sb.Xe(1.5) },
    { input: 2.0, tag: "finite", expected: sb.Xe(2.0) },
  ].map((c) => {
    // Verify DataView.setUint16 behavior for NaN -> 0
    const dv = new DataView(new ArrayBuffer(2));
    const val = c.tag === "NaN" ? NaN : c.tag === "Infinity" ? Infinity : c.tag === "-Infinity" ? -Infinity : c.input;
    dv.setUint16(0, sb.Xe(val), true);
    return {
      input: c.tag === "finite" ? c.input : c.tag,
      u16: dv.getUint16(0, true),
    };
  });

  function runIsolatedSend(mouseOpen, fn) {
    sb.__clearTimers();
    sb.__setNow(10000);
    const inputCh = makeMockChannel("input", true);
    const mouseCh = makeMockChannel("mouse", mouseOpen);
    const send = sb.qt(inputCh, mouseCh);
    fn(send, inputCh, mouseCh);
    sb.__clearTimers();
    const combined = [...inputCh.__sent, ...mouseCh.__sent];
    return combined;
  }

  // Pointer moves: run each independent move in fresh sender (or reset) so seq=1..N is exact, plus multi-move seq test
  const moveCoords = [
    { x: 0.0, y: 0.0 },
    { x: 0.5, y: 0.5 },
    { x: 1.0, y: 1.0 },
    { x: -0.25, y: 1.5 },
    { x: "NaN", y: "NaN" },
    { x: "Infinity", y: "-Infinity" },
    { x: 0.123456789, y: 0.987654321 },
  ];

  const parseNum = (v) =>
    v === "NaN" ? NaN : v === "Infinity" ? Infinity : v === "-Infinity" ? -Infinity : v;

  const pointerMoveCases = [];
  for (const coord of moveCoords) {
    for (const modifiers of [0, 1, 2, 4, 8, 16, 31, 255]) {
      for (const [buttons, mouseOpen] of [
        [0, true],
        [0, false],
        [1, true],
        [2, true],
      ]) {
        const out = runIsolatedSend(mouseOpen, (send) => {
          send({
            type: "pointer",
            action: "move",
            x: parseNum(coord.x),
            y: parseNum(coord.y),
            modifiers,
            buttons,
          });
        });
        pointerMoveCases.push({
          x: coord.x,
          y: coord.y,
          modifiers,
          buttons,
          mouse_channel_open: mouseOpen,
          expected: out[0],
        });
      }
    }
  }

  // Edge non-dedup & multi-step pointerSeq sequence
  const sequenceMoves = (() => {
    sb.__clearTimers();
    sb.__setNow(20000);
    const all = [];
    const inputCh = makeMockChannel("input", true);
    const mouseCh = makeMockChannel("mouse", true);
    const origInputSend = inputCh.send;
    const origMouseSend = mouseCh.send;
    inputCh.send = (p) => {
      origInputSend(p);
      all.push(inputCh.__sent[inputCh.__sent.length - 1]);
    };
    mouseCh.send = (p) => {
      origMouseSend(p);
      all.push(mouseCh.__sent[mouseCh.__sent.length - 1]);
    };
    const send = sb.qt(inputCh, mouseCh);
    const steps = [
      { action: "move", x: 0.0, y: 0.5, modifiers: 0, buttons: 0, dt: 0 },
      { action: "move", x: 0.0, y: 0.5, modifiers: 0, buttons: 0, dt: 50 }, // edge x=0.0 must NOT dedup!
      { action: "move", x: 1.0, y: 0.5, modifiers: 0, buttons: 0, dt: 50 },
      { action: "move", x: 1.0, y: 0.5, modifiers: 0, buttons: 0, dt: 50 }, // edge x=1.0 must NOT dedup!
      { action: "down", button: 0, x: 0.25, y: 0.75, modifiers: 1, buttons: 1, dt: 50 },
      { action: "move", x: 0.3, y: 0.8, modifiers: 1, buttons: 1, dt: 50 },
      { action: "up", button: 0, x: 0.3, y: 0.8, modifiers: 1, buttons: 0, dt: 50 },
    ];
    for (const st of steps) {
      sb.__setNow(20000 + st.dt * (all.length + 1));
      sb.__clearTimers();
      send({ type: "pointer", ...st });
    }
    sb.__clearTimers();
    return { steps, expected: all };
  })();

  // Pointer seq wraparound near u32::MAX using exact JS expression from qt():
  // ye=()=>(s=s+1>>>0,s===0&&(s=1),s)
  const pointerSeqWraparound = (() => {
    let s = 0xfffffffd;
    const ye = () => ((s = (s + 1) >>> 0), s === 0 && (s = 1), s);
    const results = [];
    for (let i = 0; i < 4; i++) {
      const seq = ye();
      const buf = new ArrayBuffer(10);
      const dv = new DataView(buf);
      dv.setUint8(0, 1);
      dv.setUint8(1, 0);
      dv.setUint16(2, sb.Xe(0.5), true);
      dv.setUint16(4, sb.Xe(0.5), true);
      dv.setUint32(6, seq, true);
      results.push({ seq, hex: toHex(new Uint8Array(buf)) });
    }
    return results;
  })();

  // Pointer buttons down/up
  const pointerButtonCases = [];
  for (const action of ["down", "up"]) {
    for (const button of [0, 1, 2, 3, 4]) {
      for (const modifiers of [0, 1, 2, 4, 8, 16, 255]) {
        for (const coord of [
          { x: 0.0, y: 0.0 },
          { x: 0.5, y: 0.5 },
          { x: 1.0, y: 1.0 },
          { x: -0.1, y: 1.2 },
          { x: "NaN", y: 0.5 },
        ]) {
          const out = runIsolatedSend(true, (send) => {
            send({
              type: "pointer",
              action,
              button,
              x: parseNum(coord.x),
              y: parseNum(coord.y),
              modifiers,
            });
          });
          pointerButtonCases.push({
            action,
            button,
            x: coord.x,
            y: coord.y,
            modifiers,
            expected: out[0],
          });
        }
      }
    }
  }

  // Wheel cases
  const wheelCases = [];
  for (const pixel of [true, false]) {
    for (const coord of [
      { x: 0.5, y: 0.25 },
      { x: 0.0, y: 1.0 },
      { x: "NaN", y: 0.5 },
      { x: null, y: null },
    ]) {
      for (const delta of [
        { dx: 0.0, dy: 0.0 },
        { dx: -0.0, dy: 12.5 },
        { dx: 12.5, dy: -120.25 },
        { dx: 0.0001, dy: -2000.0 },
        { dx: "NaN", dy: 10.0 },
      ]) {
        for (const modifiers of [0, 2, 4, 15, 255]) {
          const out = runIsolatedSend(true, (send) => {
            send({
              type: "wheel",
              x: coord.x === null ? null : parseNum(coord.x),
              y: coord.y === null ? null : parseNum(coord.y),
              dx: parseNum(delta.dx),
              dy: parseNum(delta.dy),
              pixel,
              modifiers,
            });
          });
          wheelCases.push({
            x: coord.x,
            y: coord.y,
            dx: delta.dx,
            dy: delta.dy,
            pixel,
            modifiers,
            expected: out[0],
          });
        }
      }
    }
  }

  // Key down/up cases (including UTF-8 truncation at 255 bytes & UTF-16 length > 255 rejection)
  const keyCodes = [
    "KeyA",
    "Enter",
    "NumpadEnter",
    "ControlLeft",
    "MetaLeft",
    "MediaPlayPause",
    "AudioVolumeUp",
    "Escape",
    "Lang1",
    "A".repeat(255),
    "a".repeat(253) + "ệ", // UTF-16 len = 254, UTF-8 = 256 -> truncated at scalar boundary to 253 bytes
    "a".repeat(252) + "😀", // UTF-16 len = 254, UTF-8 = 256 -> truncated before 4-byte emoji to 252 bytes
    "ệ".repeat(100), // UTF-16 len = 100, UTF-8 = 300 -> truncated to 85*3 = 255 bytes
    "😀",
    "", // rejected (empty) -> qt sends JSON fallback
    "A".repeat(256), // rejected (UTF-16 length > 255) -> qt sends JSON fallback
    "a".repeat(254) + "😀", // UTF-16 len = 256 -> rejected by length<=255 guard -> JSON fallback
  ];

  const keyCases = [];
  for (const action of ["down", "up"]) {
    for (const code of keyCodes) {
      for (const repeat of [false, true]) {
        for (const modifiers of [0, 1, 6, 255]) {
          // Keep matrix reasonable for giant strings
          if (code.length > 20 && modifiers !== 0 && modifiers !== 255) continue;
          const out = runIsolatedSend(true, (send) => {
            send({ type: "key", action, code, modifiers, repeat });
          });
          keyCases.push({
            action,
            code,
            modifiers,
            repeat,
            expected: out[0],
          });
        }
      }
    }
  }

  // Text chunking (exact loop from app.js line 46224):
  // let M="";for(let R of b)M.length+R.length>1024&&(N({type:"text",text:M}),M=""),M+=R;M&&N({type:"text",text:M})
  function jsChunkText(b) {
    const out = [];
    let M = "";
    for (const R of b) {
      if (M.length + R.length > 1024) {
        out.push(JSON.stringify({ type: "text", text: M }));
        M = "";
      }
      M += R;
    }
    if (M) out.push(JSON.stringify({ type: "text", text: M }));
    return out;
  }

  const textInputs = [
    "Tieng Viet co dau",
    "Tiếng Việt có dấu: ăâđêôơư ằắẳẵặ",
    "Tie\u0302\u0301ng Vie\u0323\u0302t co\u0301 da\u0302\u0301u",
    "a".repeat(1023) + "😀" + "b".repeat(10),
    "😀".repeat(600),
    "ă".repeat(1025),
    "",
  ];

  const textCases = textInputs.map((input) => ({
    raw: input,
    nfc: input.normalize("NFC"),
    raw_chunks: jsChunkText(input),
    nfc_chunks: jsChunkText(input.normalize("NFC")),
  }));

  const magnifyCases = [
    { phase: "begin", x: 0.5, y: 0.5, amount: 0.0 },
    { phase: "change", x: 0.42, y: 0.68, amount: 0.15 },
    { phase: "end", x: 0.42, y: 0.68, amount: 0.0 },
  ].map((m) => ({
    ...m,
    expected: runIsolatedSend(true, (send) => send({ type: "magnify", ...m }))[0],
  }));

  const sasCase = {
    expected: runIsolatedSend(true, (send) => send({ type: "sas" }))[0],
  };

  return {
    meta: {
      source: HOST_APP_JS,
      protocol_version: "2.3.0",
    },
    to_u16: toU16Cases,
    pointer_moves: pointerMoveCases,
    sequence_moves: sequenceMoves,
    pointer_seq_wraparound: pointerSeqWraparound,
    pointer_buttons: pointerButtonCases,
    wheel: wheelCases,
    keys: keyCases,
    text_chunks: textCases,
    magnify: magnifyCases,
    sas: sasCase,
  };
}

function captureViewportVectors(sb) {
  function runZoomScenario(name, cfg, ops) {
    sb.__clearTimers();
    const stage = sb.__makeEl("div");
    const video = sb.__makeEl("video");
    stage.__setRect(cfg.stage);
    video.videoWidth = cfg.video.w;
    video.videoHeight = cfg.video.h;
    sb.devicePixelRatio = cfg.dpr;

    const zoom = sb.Pn(stage, video);
    const snap = () => ({
      viewport: zoom.viewport,
      frame: zoom.frame,
      scale: zoom.scale,
      is_zoomed: zoom.isZoomed,
      keyboard_inset: zoom.keyboardInset,
      transform: video.style.transform || "",
      css_width: video.style.width || "",
      css_height: video.style.height || "",
    });

    const steps = [{ op: "init", state: snap() }];
    for (const op of ops) {
      if (op.op === "zoom_at") {
        zoom.zoomAt(op.scale, op.anchor, op.target ?? op.anchor);
      } else if (op.op === "pan_by") {
        zoom.panBy(op.dx, op.dy);
      } else if (op.op === "keyboard_inset") {
        zoom.setKeyboardInset(op.inset, op.anchor_client_y, op.margin);
      } else if (op.op === "resize") {
        stage.__setRect(op.stage);
        video.videoWidth = op.video.w;
        video.videoHeight = op.video.h;
        sb.devicePixelRatio = op.dpr;
        // Trigger resize listener registered on video/window
        video.dispatchEvent({ type: "resize" });
      }
      steps.push({ ...op, state: snap() });
    }
    sb.__clearTimers();
    return { name, config: cfg, steps };
  }

  const zoomScenarios = [
    runZoomScenario(
      "landscape_fit_and_zoom",
      {
        stage: { left: 0, top: 0, width: 844, height: 390 },
        video: { w: 1920, h: 1080 },
        dpr: 3,
      },
      [
        { op: "zoom_at", scale: 2.5, anchor: { x: 422, y: 195 } },
        { op: "pan_by", dx: -80, dy: -40 },
        { op: "pan_by", dx: 5000, dy: 5000 },
        { op: "zoom_at", scale: 100.0, anchor: { x: 100, y: 100 } },
        { op: "zoom_at", scale: 1.0, anchor: { x: 422, y: 195 } },
      ]
    ),
    runZoomScenario(
      "portrait_fit_zoom_and_autopan",
      {
        stage: { left: 0, top: 0, width: 390, height: 844 },
        video: { w: 1920, h: 1080 },
        dpr: 3,
      },
      [
        { op: "keyboard_inset", inset: 320, anchor_client_y: 450, margin: undefined }, // below safeBottom
        { op: "keyboard_inset", inset: 0, anchor_client_y: null, margin: undefined }, // restore
        { op: "zoom_at", scale: 3.0, anchor: { x: 195, y: 422 } },
        { op: "keyboard_inset", inset: 340, anchor_client_y: 720, margin: 48 }, // zoomed + below safeBottom
        { op: "resize", stage: { left: 0, top: 0, width: 844, height: 390 }, video: { w: 1920, h: 1080 }, dpr: 3 },
        { op: "keyboard_inset", inset: 0, anchor_client_y: null, margin: undefined },
      ]
    ),
    runZoomScenario(
      "portrait_anchor_above_safe_bottom",
      {
        stage: { left: 0, top: 0, width: 390, height: 844 },
        video: { w: 1920, h: 1080 },
        dpr: 3,
      },
      [
        { op: "keyboard_inset", inset: 300, anchor_client_y: 350, margin: 36 }, // above safeBottom (844-300-36=508)
        { op: "keyboard_inset", inset: 300, anchor_client_y: 620, margin: 36 }, // below safeBottom
      ]
    ),
  ];

  // pointAt normalization matching app.js line 74228:
  // (r-E.left)/Math.max(1,E.width-1)
  function jsPointAt(viewport, frame, clientX, clientY, crop = false) {
    if (!frame) return null;
    if (
      (!crop &&
        (clientX < viewport.left ||
          clientX >= viewport.left + viewport.width ||
          clientY < viewport.top ||
          clientY >= viewport.top + viewport.height)) ||
      (!crop &&
        (clientX < frame.left ||
          clientX > frame.left + frame.width ||
          clientY < frame.top ||
          clientY > frame.top + frame.height))
    ) {
      return null;
    }
    const ex = (clientX - frame.left) / Math.max(1, frame.width - 1);
    const ey = (clientY - frame.top) / Math.max(1, frame.height - 1);
    return { x: sb.Xn(ex), y: sb.Xn(ey) };
  }

  const pointAtCases = [
    {
      viewport: { left: 0, top: 0, width: 390, height: 844 },
      frame: { left: 0, top: 312.3125, width: 390, height: 219.375 },
      points: [
        { cx: 0, cy: 312.3125, crop: false },
        { cx: 389, cy: 530.6875, crop: false },
        { cx: 195, cy: 422, crop: false },
        { cx: 10, cy: 100, crop: false }, // outside frame -> null
        { cx: -20, cy: 100, crop: true }, // cropped -> clamped 0
        { cx: 500, cy: 900, crop: true }, // cropped -> clamped 1
      ],
    },
    {
      viewport: { left: 0, top: 0, width: 10, height: 10 },
      frame: { left: 2, top: 2, width: 1, height: 1 }, // Math.max(1, width-1) guard
      points: [
        { cx: 2, cy: 2, crop: false },
        { cx: 3, cy: 3, crop: false },
      ],
    },
  ].map((group) => ({
    ...group,
    points: group.points.map((p) => ({
      ...p,
      expected: jsPointAt(group.viewport, group.frame, p.cx, p.cy, p.crop),
    })),
  }));

  // Display mode cases: ko (normalizeMacVirtualTarget), Je (viewerMatchTarget), Dn (resolveOfferMaxSize)
  const macNormalizeCases = [
    { width: 390, height: 844, hiDPI: true },
    { width: 390, height: 844, hiDPI: false },
    { width: 1920, height: 1080, hiDPI: false },
    { width: 320, height: 480, hiDPI: true },
    { width: 5000, height: 3000, hiDPI: true },
  ].map((inp) => ({ input: inp, expected: sb.ko(inp) }));

  const viewerMatchCases = [];
  for (const [screenW, screenH, dpr, orient] of [
    [390, 844, 3, "portrait-primary"],
    [844, 390, 3, "landscape-primary"],
    [412, 915, 2.625, "portrait-primary"],
    [1280, 800, 1, "landscape-primary"],
  ]) {
    sb.screen.width = screenW;
    sb.screen.height = screenH;
    sb.screen.orientation.type = orient;
    sb.devicePixelRatio = dpr;
    for (const platform of ["windows", "macos", "linux"]) {
      for (const virtualDisplay of [false, true]) {
        viewerMatchCases.push({
          screen_w: screenW,
          screen_h: screenH,
          dpr,
          orientation: orient,
          platform,
          virtual_display: virtualDisplay,
          expected: sb.Je(platform, { virtual: virtualDisplay }),
        });
      }
    }
  }

  const offerMaxCases = [];
  for (const isTouch of [true, false]) {
    for (const dataSaver of [false, true]) {
      for (const disp of [
        { pixelWidth: 1920, pixelHeight: 1080 },
        { pixelWidth: 1080, pixelHeight: 2340 },
        null,
      ]) {
        sb.screen.width = 390;
        sb.screen.height = 844;
        sb.devicePixelRatio = 3;
        offerMaxCases.push({
          is_touch: isTouch,
          data_saver: dataSaver,
          display: disp,
          screen_w: 390,
          screen_h: 844,
          dpr: 3,
          expected: sb.Dn(isTouch, disp, dataSaver),
        });
      }
    }
  }

  return {
    zoom_scenarios: zoomScenarios,
    point_at: pointAtCases,
    mac_virtual_normalize: macNormalizeCases,
    viewer_match_target: viewerMatchCases,
    offer_max_size: offerMaxCases,
  };
}

function captureGestureVectors(sb) {
  // Capture trackpadGain (Lo) values directly from app.js
  const trackpadGainCases = [];
  for (const frameWidth of [390, 844, 1200, 1920]) {
    for (const stepPx of [0, 1, 3, 6, 9, 12, 24]) {
      trackpadGainCases.push({
        frame_width: frameWidth,
        step_px: stepPx,
        expected: sb.Lo(frameWidth, stepPx),
      });
    }
  }

  // Drive Nn (upstream touch input) in sandboxed VM to capture exact upstream touch semantics
  function runNnScenario(name, modeName, events) {
    sb.__clearTimers();
    sb.__setNow(50000);
    const stage = sb.__makeEl("div");
    stage.__setRect({ left: 0, top: 0, width: 390, height: 844 });
    const video = sb.__makeEl("video");
    video.videoWidth = 1920;
    video.videoHeight = 1080;
    sb.devicePixelRatio = 3;
    const zoom = sb.Pn(stage, video);

    const emitted = [];
    const state = {
      pos: { x: 0.5, y: 0.5 },
      buttons: 0,
      latched: new Set(),
    };
    const softKeyboard = sb.__makeEl("textarea");

    sb.Nn({
      stage,
      zoom,
      touchViewer: true,
      touchCursor: null,
      softKeyboard,
      mode: () => modeName,
      state,
      modifiers: () => 0,
      pointAt: (cx, cy, crop = false) => {
        const f = zoom.frame;
        const v = zoom.viewport;
        if (!f || !v) return null;
        if (
          !crop &&
          (cx < f.left || cx > f.left + f.width || cy < f.top || cy > f.top + f.height)
        ) {
          return null;
        }
        return {
          x: sb.Xn((cx - f.left) / Math.max(1, f.width - 1)),
          y: sb.Xn((cy - f.top) / Math.max(1, f.height - 1)),
        };
      },
      pointer: (action, button, mods) => {
        if (action === "down") state.buttons |= [1, 4, 2, 8, 16][button] || 0;
        if (action === "up") state.buttons &= ~([1, 4, 2, 8, 16][button] || 0);
        emitted.push({
          kind: "pointer",
          action,
          button,
          x: state.pos.x,
          y: state.pos.y,
          modifiers: mods,
        });
      },
      send: (pkt) => {
        emitted.push({ kind: "send", ...pkt });
      },
      transmit: () => {},
      emitKey: () => {},
      enqueue: () => {},
      paste: () => {},
      keyTap: () => {},
      clearLatched: () => {},
      consumeLatched: () => [],
      releaseLatchedCodes: () => {},
      onBeforePaste: () => {},
      onRemoteClipboardAction: () => {},
    });

    for (const ev of events) {
      if (ev.advance_ms) {
        sb.__advanceMs(ev.advance_ms);
      }
      stage.dispatchEvent({
        type: ev.type,
        cancelable: true,
        preventDefault: () => {},
        targetTouches: ev.touches.map((t) => ({
          identifier: t.id,
          clientX: t.x,
          clientY: t.y,
        })),
      });
    }
    sb.__clearTimers();
    return {
      name,
      mode: modeName,
      viewport: zoom.viewport,
      frame: zoom.frame,
      final_scale: zoom.scale,
      events,
      emitted,
    };
  }

  const upstreamTouchScenarios = [
    runNnScenario("direct_tap", "direct", [
      { type: "touchstart", touches: [{ id: 1, x: 195, y: 422 }] },
      { type: "touchend", advance_ms: 80, touches: [] },
    ]),
    runNnScenario("direct_drag", "direct", [
      { type: "touchstart", touches: [{ id: 1, x: 195, y: 422 }] },
      { type: "touchmove", advance_ms: 20, touches: [{ id: 1, x: 220, y: 430 }] },
      { type: "touchmove", advance_ms: 20, touches: [{ id: 1, x: 250, y: 440 }] },
      { type: "touchend", advance_ms: 20, touches: [] },
    ]),
    runNnScenario("two_finger_tap_right_click", "direct", [
      {
        type: "touchstart",
        touches: [
          { id: 1, x: 160, y: 420 },
          { id: 2, x: 220, y: 420 },
        ],
      },
      { type: "touchend", advance_ms: 60, touches: [] },
    ]),
    runNnScenario("two_finger_scroll", "direct", [
      {
        type: "touchstart",
        touches: [
          { id: 1, x: 160, y: 400 },
          { id: 2, x: 220, y: 400 },
        ],
      },
      {
        type: "touchmove",
        advance_ms: 16,
        touches: [
          { id: 1, x: 160, y: 425 },
          { id: 2, x: 220, y: 425 },
        ],
      },
      { type: "touchend", advance_ms: 16, touches: [] },
    ]),
    runNnScenario("two_finger_pinch_zoom", "direct", [
      {
        type: "touchstart",
        touches: [
          { id: 1, x: 160, y: 422 },
          { id: 2, x: 230, y: 422 },
        ],
      },
      {
        type: "touchmove",
        advance_ms: 16,
        touches: [
          { id: 1, x: 120, y: 422 },
          { id: 2, x: 270, y: 422 },
        ],
      },
      { type: "touchend", advance_ms: 16, touches: [] },
    ]),
    runNnScenario("three_finger_pan", "direct", [
      {
        type: "touchstart",
        touches: [
          { id: 1, x: 150, y: 420 },
          { id: 2, x: 195, y: 420 },
          { id: 3, x: 240, y: 420 },
        ],
      },
      {
        type: "touchmove",
        advance_ms: 16,
        touches: [
          { id: 1, x: 170, y: 430 },
          { id: 2, x: 215, y: 430 },
          { id: 3, x: 260, y: 430 },
        ],
      },
      { type: "touchend", advance_ms: 16, touches: [] },
    ]),
    runNnScenario("trackpad_tap_and_hold_drag", "trackpad", [
      { type: "touchstart", touches: [{ id: 1, x: 195, y: 422 }] },
      { type: "touchend", advance_ms: 60, touches: [] },
      { type: "touchstart", advance_ms: 200, touches: [{ id: 1, x: 195, y: 422 }] },
      { type: "touchmove", advance_ms: 500, touches: [{ id: 1, x: 225, y: 440 }] },
      { type: "touchend", advance_ms: 20, touches: [] },
    ]),
  ];

  return {
    trackpad_gain: trackpadGainCases,
    upstream_touch_scenarios: upstreamTouchScenarios,
  };
}

function main() {
  if (!fs.existsSync(HOST_APP_JS)) {
    console.error(`Missing host app.js at ${HOST_APP_JS}`);
    process.exit(1);
  }
  fs.mkdirSync(FIXTURES_DIR, { recursive: true });

  const sb = createSandbox();

  const protocolVectors = captureProtocolVectors(sb);
  const viewportVectors = captureViewportVectors(sb);
  const gestureVectors = captureGestureVectors(sb);

  fs.writeFileSync(
    path.join(FIXTURES_DIR, "protocol_vectors.json"),
    JSON.stringify(protocolVectors, null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(FIXTURES_DIR, "viewport_vectors.json"),
    JSON.stringify(viewportVectors, null, 2) + "\n",
    "utf8"
  );
  fs.writeFileSync(
    path.join(FIXTURES_DIR, "gesture_vectors.json"),
    JSON.stringify(gestureVectors, null, 2) + "\n",
    "utf8"
  );

  console.log(
    `[capture_fixtures] Wrote protocol (${protocolVectors.pointer_moves.length} moves, ${protocolVectors.pointer_buttons.length} buttons, ${protocolVectors.wheel.length} wheel, ${protocolVectors.keys.length} keys), viewport (${viewportVectors.zoom_scenarios.length} scenarios), gesture (${gestureVectors.upstream_touch_scenarios.length} scenarios).`
  );
  process.exit(0);
}

main();
