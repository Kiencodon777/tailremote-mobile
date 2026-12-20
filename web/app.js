import {
  BUTTON_BITS,
  MODIFIERS,
  WireProtocolAdapter,
  computeVirtualDisplayRequest,
  createWasmGestureEngine,
  createWasmViewport,
  decodeServerMessage,
  initWasmBridge,
  isWasmLoaded,
  planVirtualDisplay,
  pointAtFrame,
  prepareUnicodeText,
  trackpadGain as bridgeTrackpadGain,
  unwrapWasm,
} from "./wasm_bridge.js";
import {
  TransportClient,
  TransportError,
  buildOfferPayload,
  isTauriRuntime,
  parseHostInput,
} from "./transport.js";
import { prepareLocalOffer, resolveMobileMaxSize } from "./codec_rtc.js";
import { QrScannerController } from "./qr_scanner.js";
import { LoupeOverlay } from "./loupe_overlay.js";
import { QuickDock } from "./quick_dock.js";
import { ImeBar } from "./ime_bar.js";

const LONG_PRESS_MS = 350;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DIST_PX = 24;
const MOVE_SLOP_PX = 8;
const LOUPE_DRAG_THRESHOLD_PX = 6;

const $ = (id) => document.getElementById(id);

function dist(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function trackpadGain(frameWidth, stepPx) {
  return bridgeTrackpadGain(frameWidth, stepPx);
}

class ViewportController {
  constructor(stageEl, videoEl, fallbackEl) {
    this.stageEl = stageEl;
    this.videoEl = videoEl;
    this.fallbackEl = fallbackEl;
    this.wasmViewport = null;
    this.stageRect = null;
    this.frameRect = null;
    this.baseW = 0;
    this.baseH = 0;
    this.videoW = 1920;
    this.videoH = 1080;
    this.scale = 1;
    this.maxScale = 5;
    this.panX = 0;
    this.panY = 0;
    this.kbInset = 0;
    this.extraBottom = 0;
    this.kbShiftY = 0;
    this.kbTimer = null;
  }

  ensureWasmViewport() {
    if (!this.wasmViewport && isWasmLoaded()) {
      this.wasmViewport = createWasmViewport();
    }
    return this.wasmViewport;
  }

  getActiveMediaEl() {
    if (this.videoEl && this.videoEl.videoWidth > 0 && this.videoEl.videoHeight > 0) {
      return this.videoEl;
    }
    if (this.fallbackEl && !this.fallbackEl.hidden) {
      return this.fallbackEl;
    }
    return this.videoEl;
  }

  clampX(x, scaledW, stageW) {
    if (scaledW <= stageW) return (stageW - scaledW) / 2;
    return Math.max(stageW - scaledW, Math.min(0, x));
  }

  clampY(y, scaledH, stageH) {
    const reserved = this.kbInset > 0 || this.extraBottom > 0 ? this.kbInset + this.extraBottom : 0;
    if (scaledH <= stageH) {
      const centered = (stageH - scaledH) / 2;
      return reserved > 0 ? Math.max(centered - reserved, Math.min(centered, y)) : centered;
    }
    return Math.max(stageH - scaledH - reserved, Math.min(0, y));
  }

  syncFromWasm({ animateKb = false } = {}) {
    const wv = this.wasmViewport;
    if (!wv || !this.stageRect) return false;
    const snap = unwrapWasm(wv.snapshot());
    if (!snap || !snap.frame) return false;

    this.scale = snap.scale;
    this.maxScale = snap.max_scale;
    this.baseW = snap.base_width;
    this.baseH = snap.base_height;
    this.frameRect = snap.frame;
    this.panX = snap.frame.left - this.stageRect.left;
    this.panY = snap.frame.top - this.stageRect.top;

    for (const el of [this.videoEl, this.fallbackEl]) {
      if (!el) continue;
      el.style.width = `${this.baseW}px`;
      el.style.height = `${this.baseH}px`;
      if (animateKb) el.classList.add("kb-pan");
      el.style.transform = snap.transform_css;
    }

    if (animateKb) {
      if (this.kbTimer) clearTimeout(this.kbTimer);
      this.kbTimer = setTimeout(() => {
        this.kbTimer = null;
        this.videoEl?.classList.remove("kb-pan");
        this.fallbackEl?.classList.remove("kb-pan");
      }, 240);
    }
    return true;
  }

  measure({ animateKb = false } = {}) {
    if (!this.stageEl) return;
    const rect = this.stageEl.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    this.stageRect = rect;
    const hasLiveVideo = this.videoEl && this.videoEl.videoWidth > 0 && this.videoEl.videoHeight > 0;
    this.videoW = hasLiveVideo
      ? this.videoEl.videoWidth
      : (this.fallbackEl && this.fallbackEl.width) || 1920;
    this.videoH = hasLiveVideo
      ? this.videoEl.videoHeight
      : (this.fallbackEl && this.fallbackEl.height) || 1080;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const wv = this.ensureWasmViewport();
    if (wv) {
      wv.measure(rect.left, rect.top, rect.width, rect.height, this.videoW, this.videoH, dpr);
      if (this.syncFromWasm({ animateKb })) return;
    }

    const fitScale = Math.min(rect.width / this.videoW, rect.height / this.videoH);
    this.maxScale = Math.max(5, 2 / (fitScale * dpr));
    this.baseW = this.videoW * fitScale;
    this.baseH = this.videoH * fitScale;

    for (const el of [this.videoEl, this.fallbackEl]) {
      if (!el) continue;
      el.style.width = `${this.baseW}px`;
      el.style.height = `${this.baseH}px`;
    }

    this.applyTransform(this.scale, this.panX, this.panY, { animateKb });
  }

  applyTransform(nextScale, nextX, nextY, { animateKb = false } = {}) {
    if (!this.stageRect) return;
    this.scale = Math.max(1, Math.min(this.maxScale, nextScale));
    const scaledW = this.baseW * this.scale;
    const scaledH = this.baseH * this.scale;

    const clampedX = this.clampX(nextX, scaledW, this.stageRect.width);
    const clampedY = this.clampY(nextY, scaledH, this.stageRect.height);
    this.panX = clampedX;
    this.panY = clampedY;

    this.frameRect = {
      left: this.stageRect.left + clampedX,
      top: this.stageRect.top + clampedY,
      width: scaledW,
      height: scaledH,
    };

    const tx = `translate3d(${clampedX.toFixed(2)}px, ${clampedY.toFixed(2)}px, 0) scale(${this.scale.toFixed(4)})`;
    for (const el of [this.videoEl, this.fallbackEl]) {
      if (!el) continue;
      if (animateKb) {
        el.classList.add("kb-pan");
      }
      el.style.transform = tx;
    }

    if (animateKb) {
      if (this.kbTimer) clearTimeout(this.kbTimer);
      this.kbTimer = setTimeout(() => {
        this.kbTimer = null;
        this.videoEl?.classList.remove("kb-pan");
        this.fallbackEl?.classList.remove("kb-pan");
      }, 240);
    }
  }

  zoomAt(requestedScale, anchorClientX, anchorClientY) {
    if (!this.stageRect || !this.frameRect) this.measure();
    if (!this.stageRect || !this.frameRect) return;

    const wv = this.ensureWasmViewport();
    if (wv) {
      wv.zoom_at(requestedScale, anchorClientX, anchorClientY, anchorClientX, anchorClientY);
      if (this.syncFromWasm()) return;
    }

    const prevScale = this.scale;
    const targetScale = Math.max(1, Math.min(this.maxScale, requestedScale));
    const u = (anchorClientX - this.frameRect.left) / Math.max(1, this.frameRect.width);
    const v = (anchorClientY - this.frameRect.top) / Math.max(1, this.frameRect.height);

    const nextW = this.baseW * targetScale;
    const nextH = this.baseH * targetScale;
    const nextX = anchorClientX - this.stageRect.left - u * nextW;
    const nextY = anchorClientY - this.stageRect.top - v * nextH;

    if (Math.abs(targetScale - prevScale) < 0.0001 && targetScale === 1) {
      this.applyTransform(1, 0, 0);
      return;
    }
    this.applyTransform(targetScale, nextX, nextY);
  }

  panBy(dx, dy) {
    if (!this.stageRect) this.measure();
    const wv = this.ensureWasmViewport();
    if (wv) {
      wv.pan_by(dx, dy);
      if (this.syncFromWasm()) return;
    }
    this.applyTransform(this.scale, this.panX + dx, this.panY + dy);
  }

  setKeyboardInset(kbPx, extraBottomPx = 0, anchorClientY = null) {
    if (!this.stageRect) this.measure();
    if (!this.stageRect) return;

    const prevShift = this.kbShiftY;
    this.kbInset = Math.max(0, kbPx);
    this.extraBottom = Math.max(0, extraBottomPx);

    const totalReserved = this.kbInset + this.extraBottom;
    const wv = this.ensureWasmViewport();
    if (wv) {
      wv.set_keyboard_inset(totalReserved, anchorClientY, 12);
      if (this.syncFromWasm({ animateKb: true })) {
        this.kbShiftY = totalReserved > 0 ? totalReserved : 0;
        return;
      }
    }

    if (totalReserved <= 0) {
      this.kbShiftY = 0;
      this.applyTransform(this.scale, this.panX, this.panY + prevShift, { animateKb: true });
      return;
    }

    const safeBottom = this.stageRect.bottom - totalReserved - 12;
    const targetY =
      typeof anchorClientY === "number"
        ? anchorClientY
        : this.frameRect
        ? this.frameRect.top + this.frameRect.height * 0.85
        : this.stageRect.bottom * 0.8;

    const needed = Math.max(0, targetY - safeBottom);
    const maxAllowed = totalReserved;
    const nextShift = Math.min(maxAllowed, Math.max(needed, this.kbInset > 0 ? totalReserved * 0.65 : 0));
    const delta = nextShift - prevShift;
    this.kbShiftY = nextShift;
    this.applyTransform(this.scale, this.panX, this.panY - delta, { animateKb: true });
  }

  pointAt(clientX, clientY, crop = false) {
    if (!this.frameRect) this.measure();
    const wv = this.ensureWasmViewport();
    if (wv) {
      const pt = unwrapWasm(wv.point_at(clientX, clientY, Boolean(crop)));
      return pt && typeof pt.x === "number" && typeof pt.y === "number" ? pt : null;
    }
    return pointAtFrame(clientX, clientY, this.frameRect);
  }
}

class TailRemoteMobileApp {
  constructor() {
    this.protocol = new WireProtocolAdapter();
    this.transport = new TransportClient();
    this.touchMode = "direct"; // "direct" | "trackpad"
    this.soundEnabled = false;
    this.userInteracted = false;

    this.pc = null;
    this.inputDc = null;
    this.mouseDc = null;
    this.sessionId = null;
    this.activeSession = null;
    this.connectGen = 0;
    this.hostStatus = null;
    this.currentDisplayId = null;
    this.pendingDisplayConfig = null;

    this.cursorNorm = { x: 0.5, y: 0.5 };
    this.lastTap = { time: 0, x: 0, y: 0 };
    this.sentLog = [];
    this.lastKeyframeReq = 0;
    this.videoReadySent = false;

    this.activeTouches = new Map();
    this.usingTouchEvents = false;
    this.gestureEngine = null;
    this.holdTimer = null;
    this.remoteButtonsDown = 0;
    this.singleGesture = null;
    this.pairGesture = null;
    this.edgeSwipe = null;

    this.stageEl = $("stage");
    this.videoEl = $("screen");
    this.fallbackCanvas = $("screenFallback");
    this.touchCursorEl = $("touchCursor");
    this.modeToggleBtn = $("modeToggleBtn");
    this.virtualDisplayBtn = $("virtualDisplayBtn");
    this.soundBtn = $("soundBtn");
    this.hostSettingsBtn = $("hostSettingsBtn");
    this.connBadgeEl = $("connBadge");
    this.connBadgeTextEl = $("connBadgeText");
    this.statusBannerEl = $("statusBanner");
    this.statusBannerTextEl = $("statusBannerText");

    this.connectionModalEl = $("connectionModal");
    this.hostConnectForm = $("hostConnectForm");
    this.hostUrlInput = $("hostUrlInput");
    this.connectBtn = $("connectBtn");
    this.scanQrBtn = $("scanQrBtn");
    this.pickQrImageBtn = $("pickQrImageBtn");
    this.hostSessionsInfoEl = $("hostSessionsInfo");
    this.closeModalBtn = $("closeModalBtn");
    this.authForm = $("authForm");
    this.authTokenInput = $("authTokenInput");
    this.authErrorEl = $("authError");
    this.reverseControlBox = $("reverseControlBox");
    this.switchDirectionBtn = $("switchDirectionBtn");
    this.cancelDirectionBtn = $("cancelDirectionBtn");
    this.connectionNoticeEl = $("connectionNotice");

    this.qrScanner = new QrScannerController({
      transport: this.transport,
      modalEl: $("qrScannerModal"),
      videoEl: $("qrPreviewVideo"),
      statusEl: $("qrScannerStatus"),
      closeBtnEl: $("qrCloseBtn"),
      pickImageBtnEl: $("qrModalPickImageBtn"),
      fileInputEl: $("qrFileInput"),
      onResult: (rawText) => this.handleScannedQrText(rawText),
      onError: (msg) => this.showConnectionNotice(msg),
    });

    this.viewport = new ViewportController(this.stageEl, this.videoEl, this.fallbackCanvas);

    this.loupe = new LoupeOverlay({
      ringEl: $("contextRing"),
      overlayEl: $("loupeOverlay"),
      canvasEl: $("loupeCanvas"),
      videoEl: this.videoEl,
      fallbackCanvasEl: this.fallbackCanvas,
    });

    this.imeBar = new ImeBar({
      barEl: $("imeBar"),
      inputEl: $("imeInput"),
      sendBtnEl: $("imeSendBtn"),
      modeBtnEl: $("imeDeliveryModeBtn"),
      autoWordBtnEl: $("imeAutoWordBtn"),
      closeBtnEl: $("imeCloseBtn"),
      toggleBtnEl: $("imeToggleBtn"),
      onSendText: (text) => this.sendUnicodeText(text),
      onClipboardPaste: (text) => this.sendClipboardPaste(text),
      onLayoutChange: () => this.updateVisualViewport(),
      onHaptic: (kind) => this.transport.triggerHaptic(kind),
    });

    this.quickDock = new QuickDock({
      dockEl: $("quickDock"),
      handleEl: $("quickDockHandle"),
      panelEl: $("quickDockPanel"),
      keysGridEl: $("quickDockKeys"),
      modeToggleEl: $("quickDockModeToggle"),
      imeToggleEl: $("quickDockImeToggle"),
      onKeyTap: (code, mods) => this.sendKeyTap(code, mods),
      onKeyCombo: (modCodes, keyCode, modMask) => this.sendKeyCombo(modCodes, keyCode, modMask),
      onToggleIme: () => this.imeBar.setVisible(!this.imeBar.visible, { focus: !this.imeBar.visible }),
      onHaptic: (kind) => this.transport.triggerHaptic(kind),
    });
  }

  async init() {
    await initWasmBridge();
    this.gestureEngine = createWasmGestureEngine();
    this.paintFallbackPattern();
    this.bindUi();
    this.bindStageGestures();
    this.bindOrientationAndViewport();
    this.setTouchMode("direct", { silent: true });
    this.updateOrientation();
    this.viewport.measure();
    this.syncSafeInsetsToGestureEngine();

    if (this.hostUrlInput && this.transport.baseUrl) {
      this.hostUrlInput.value = this.transport.baseUrl;
    }

    if (!isTauriRuntime() && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    const params = new URLSearchParams(location.search);
    if (params.get("stage") === "1") {
      this.showConnectionModal(false);
    } else if (!isTauriRuntime() && !this.transport.baseUrl && location.pathname === "/") {
      // Auto-connect if served same-origin by TailRemote host
      this.tryInitialSameOriginConnect();
    }

    this.exposeDebugApi();
  }

  paintFallbackPattern() {
    if (!this.fallbackCanvas) return;
    const ctx = this.fallbackCanvas.getContext("2d");
    if (!ctx) return;
    const w = this.fallbackCanvas.width;
    const h = this.fallbackCanvas.height;
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, "#0f172a");
    grad.addColorStop(1, "#1e293b");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = "rgba(56, 189, 248, 0.14)";
    ctx.lineWidth = 1;
    for (let x = 0; x <= w; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    for (let y = 0; y <= h; y += 64) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(244, 244, 245, 0.18)";
    ctx.font = "600 28px system-ui, sans-serif";
    ctx.fillText("TailRemote Mobile Ready", 48, 72);
  }

  bindUi() {
    this.modeToggleBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = this.touchMode === "direct" ? "trackpad" : "direct";
      this.setTouchMode(next);
    });

    this.virtualDisplayBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      void this.activateVirtualDisplay();
    });

    this.soundBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.toggleSound();
    });

    this.hostSettingsBtn?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.showConnectionModal(true);
    });

    this.closeModalBtn?.addEventListener("click", () => {
      this.showConnectionModal(false);
    });

    $("statusBannerDismiss")?.addEventListener("click", () => {
      this.hideStatusBanner();
    });

    this.hostConnectForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      const raw = (this.hostUrlInput?.value || "").trim();
      let pendingToken = null;
      let preferredDisplayId = null;
      if (raw) {
        try {
          const parsed = parseHostInput(raw);
          this.transport.setBaseUrl(parsed.baseUrl);
          if (this.hostUrlInput) this.hostUrlInput.value = parsed.baseUrl;
          pendingToken = parsed.token;
          preferredDisplayId = parsed.displayId;
        } catch (err) {
          this.showConnectionNotice(
            err?.message || "Địa chỉ máy chủ TailRemote không hợp lệ."
          );
          return;
        }
      } else {
        this.transport.setBaseUrl("");
      }
      void this.connect({ pendingToken, preferredDisplayId });
    });

    this.scanQrBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      void this.qrScanner.open();
    });

    this.pickQrImageBtn?.addEventListener("click", (e) => {
      e.preventDefault();
      this.qrScanner.triggerImagePicker();
    });

    window.addEventListener("pagehide", () => {
      void this.retireSession(this.activeSession);
    });

    this.authForm?.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submitPasscode();
    });

    this.switchDirectionBtn?.addEventListener("click", () => {
      if (this.reverseControlBox) this.reverseControlBox.hidden = true;
      const gen = ++this.connectGen;
      const displayObj = this.findDisplayById(this.currentDisplayId);
      void this.startSession(displayObj || this.currentDisplayId || "primary", {
        gen,
        switchDirection: true,
      }).catch((err) => {
        if (gen !== this.connectGen) return;
        this.setConnState("error", "Offline");
        this.showConnectionNotice(err?.message || "Could not switch control direction.");
        this.showStatusBanner(err?.message || "Could not switch control direction.", "error");
      });
    });

    this.cancelDirectionBtn?.addEventListener("click", () => {
      this.reverseControlBox.hidden = true;
    });

    this.videoEl?.addEventListener("loadedmetadata", () => {
      this.fallbackCanvas.hidden = true;
      this.viewport.measure();
    });

    this.videoEl?.addEventListener("loadeddata", () => {
      this.fallbackCanvas.hidden = true;
      this.viewport.measure();
      this.notifyVideoReady();
    });

    this.videoEl?.addEventListener("playing", () => {
      this.notifyVideoReady();
    });
  }

  bindOrientationAndViewport() {
    const onResize = () => {
      this.updateOrientation();
      this.viewport.measure();
      this.syncSafeInsetsToGestureEngine();
      this.updateVisualViewport();
    };

    window.addEventListener("resize", onResize);
    window.screen?.orientation?.addEventListener?.("change", onResize);

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", () => this.updateVisualViewport());
      window.visualViewport.addEventListener("scroll", () => this.updateVisualViewport());
    }
  }

  updateOrientation() {
    const landscape = (window.innerWidth || 0) > (window.innerHeight || 0);
    const orientation = landscape ? "landscape" : "portrait";
    document.body.dataset.orientation = orientation;
    document.body.classList.toggle("is-landscape", landscape);
    document.body.classList.toggle("is-portrait", !landscape);
    void this.transport.setSystemBars({ hidden: landscape, orientation });
  }

  updateVisualViewport() {
    const vv = window.visualViewport;
    const kbInset = vv ? Math.max(0, (window.innerHeight || 0) - vv.height - vv.offsetTop) : 0;
    const imeHeight = this.imeBar.getOccupiedHeight();
    const anchorY =
      this.viewport.frameRect && this.cursorNorm
        ? this.viewport.frameRect.top + this.cursorNorm.y * this.viewport.frameRect.height
        : null;

    document.documentElement.style.setProperty("--kb-inset", `${kbInset}px`);
    this.viewport.setKeyboardInset(kbInset, imeHeight, anchorY);
  }

  syncSafeInsetsToGestureEngine() {
    if (!this.gestureEngine) return;
    const insets = this.loupe.getSafeInsets();
    this.gestureEngine.set_safe_insets(insets.top, insets.right, insets.bottom, insets.left);
  }

  setTouchMode(mode, { silent = false } = {}) {
    this.touchMode = mode === "trackpad" ? "trackpad" : "direct";
    document.body.dataset.touchMode = this.touchMode;
    document.body.classList.toggle("mode-direct", this.touchMode === "direct");
    document.body.classList.toggle("mode-trackpad", this.touchMode === "trackpad");

    if (this.gestureEngine) {
      const actions = unwrapWasm(this.gestureEngine.set_mode(this.touchMode));
      if (!silent) {
        this.executeGestureActions(actions);
      } else {
        // Still cancel any in-flight drag without emitting haptic on initial boot
        this.executeGestureActions(
          Array.isArray(actions) ? actions.filter((a) => a?.type !== "trigger_haptic") : []
        );
      }
    } else if (!silent) {
      void this.transport.triggerHaptic("mode_switch");
    }

    if (this.modeToggleBtn) {
      this.modeToggleBtn.textContent = this.touchMode === "direct" ? "Direct" : "Trackpad";
      this.modeToggleBtn.setAttribute("aria-pressed", String(this.touchMode === "trackpad"));
    }

    if (this.touchCursorEl) {
      this.touchCursorEl.hidden = this.touchMode === "direct";
      this.syncTouchCursorPosition();
    }
  }

  syncTouchCursorPosition() {
    if (!this.touchCursorEl || this.touchMode !== "trackpad" || !this.viewport.frameRect) {
      return;
    }
    const px = this.viewport.frameRect.left + this.cursorNorm.x * this.viewport.frameRect.width;
    const py = this.viewport.frameRect.top + this.cursorNorm.y * this.viewport.frameRect.height;
    this.touchCursorEl.style.left = `${px}px`;
    this.touchCursorEl.style.top = `${py}px`;
  }

  toggleSound() {
    this.soundEnabled = !this.soundEnabled;
    if (this.videoEl) {
      this.videoEl.muted = !this.soundEnabled;
      if (this.soundEnabled) {
        this.videoEl.play().catch(() => {});
      }
    }
    if (this.soundBtn) {
      this.soundBtn.textContent = this.soundEnabled ? "Sound" : "Muted";
      this.soundBtn.setAttribute("aria-pressed", String(this.soundEnabled));
    }
  }

  onFirstGesture() {
    if (this.userInteracted) return;
    this.userInteracted = true;
    if (this.videoEl) {
      this.videoEl.play().catch(() => {});
      if (this.soundEnabled) {
        this.videoEl.muted = false;
      }
    }
  }

  showConnectionModal(show) {
    if (!this.connectionModalEl) return;
    this.connectionModalEl.hidden = !show;
  }

  setConnState(state, label) {
    if (this.connBadgeEl) this.connBadgeEl.dataset.state = state;
    if (this.connBadgeTextEl) this.connBadgeTextEl.textContent = label;
  }

  showStatusBanner(message, tone = "error") {
    if (!this.statusBannerEl || !this.statusBannerTextEl) return;
    this.statusBannerEl.dataset.tone = tone;
    this.statusBannerTextEl.textContent = message;
    this.statusBannerEl.hidden = false;
  }

  hideStatusBanner() {
    if (this.statusBannerEl) this.statusBannerEl.hidden = true;
  }

  showConnectionNotice(message) {
    if (!this.connectionNoticeEl) return;
    this.connectionNoticeEl.textContent = message;
    this.connectionNoticeEl.hidden = !message;
  }

  updateHostSessionsInfo(status) {
    if (!this.hostSessionsInfoEl) return;
    if (!status || typeof status !== "object") {
      this.hostSessionsInfoEl.hidden = true;
      return;
    }
    const hostName = status.name || "TailRemote Host";
    const count = Number.isFinite(Number(status.connections))
      ? Number(status.connections)
      : Array.isArray(status.sessions)
      ? status.sessions.length
      : 0;
    this.hostSessionsInfoEl.textContent = `Máy chủ: ${hostName} · Phiên đang kết nối: ${count}`;
    this.hostSessionsInfoEl.hidden = false;
  }

  findDisplayById(displayId) {
    const displays = Array.isArray(this.hostStatus?.displays) ? this.hostStatus.displays : [];
    if (displayId) {
      const exact = displays.find((d) => d.id === displayId);
      if (exact) return exact;
    }
    return displays.find((d) => d.primary ?? d.isPrimary) || displays[0] || null;
  }

  setConnectingUi(connecting) {
    if (!this.connectBtn) return;
    this.connectBtn.disabled = Boolean(connecting);
    this.connectBtn.textContent = connecting ? "Connecting…" : "Connect";
  }

  async handleScannedQrText(rawText) {
    let parsed;
    try {
      parsed = parseHostInput(rawText);
    } catch {
      this.showConnectionNotice("Mã QR không chứa địa chỉ máy chủ TailRemote hợp lệ.");
      this.showConnectionModal(true);
      return;
    }

    if (this.hostUrlInput) {
      this.hostUrlInput.value = parsed.baseUrl;
    }
    this.transport.setBaseUrl(parsed.baseUrl);
    void this.transport.triggerHaptic("loupe_activate");
    this.showConnectionNotice("");
    await this.connect({
      pendingToken: parsed.token,
      preferredDisplayId: parsed.displayId,
    });
  }

  async tryInitialSameOriginConnect() {
    try {
      await this.connect({ quietOnError: true });
    } catch {
      // Leave connection modal open for explicit URL or LAN setup
    }
  }

  async connect({ quietOnError = false, pendingToken = null, preferredDisplayId = null } = {}) {
    const gen = ++this.connectGen;
    const prev = this.activeSession;
    this.activeSession = null;
    this.clearActiveSessionRefs();
    void this.retireSession(prev);

    this.setConnectingUi(true);
    this.setConnState("connecting", "Connecting");
    this.showConnectionNotice("");
    if (this.authForm) this.authForm.hidden = true;
    if (this.authErrorEl) this.authErrorEl.hidden = true;
    if (this.reverseControlBox) this.reverseControlBox.hidden = true;

    try {
      if (pendingToken) {
        await this.transport.apiRequest("/api/auth", {
          method: "POST",
          body: { token: pendingToken },
        });
        if (gen !== this.connectGen) return;
      }

      const status = await this.transport.apiRequest("/api/status");
      if (gen !== this.connectGen) return;

      this.hostStatus = status;
      this.updateHostSessionsInfo(status);

      const selectedDisplay = this.findDisplayById(preferredDisplayId);
      const defaultDisplayId = selectedDisplay?.id || preferredDisplayId || "primary";
      this.currentDisplayId = defaultDisplayId;

      const started = await this.startSession(selectedDisplay || defaultDisplayId, {
        gen,
        switchDirection: false,
      });
      if (gen !== this.connectGen) return;
      if (started !== false) {
        this.showConnectionModal(false);
      }
    } catch (err) {
      if (gen !== this.connectGen) return;
      if (err instanceof TransportError && err.authRequired) {
        this.setConnState("error", "Auth");
        if (this.authForm) this.authForm.hidden = false;
        this.showConnectionModal(true);
        return;
      }
      if (err instanceof TransportError && err.code === "cors-same-origin-required") {
        this.setConnState("error", "CORS");
        this.showConnectionNotice(err.message);
        this.showStatusBanner(err.message, "error");
        this.showConnectionModal(true);
        return;
      }
      this.setConnState("error", "Offline");
      if (!quietOnError) {
        const msg =
          (typeof err === "string" ? err : err?.message) ||
          "Could not connect to TailRemote host.";
        this.showConnectionNotice(msg);
        this.showStatusBanner(msg, "error");
      }
    } finally {
      if (gen === this.connectGen) {
        this.setConnectingUi(false);
      }
    }
  }

  async submitPasscode() {
    const token = this.authTokenInput?.value || "";
    if (!token) return;
    if (this.authErrorEl) this.authErrorEl.hidden = true;

    try {
      await this.transport.apiRequest("/api/auth", {
        method: "POST",
        body: { token },
      });
      this.authTokenInput.value = "";
      if (this.authForm) this.authForm.hidden = true;
      await this.connect();
    } catch (err) {
      if (this.authErrorEl) {
        this.authErrorEl.textContent = err?.message || "Incorrect passcode.";
        this.authErrorEl.hidden = false;
      }
    }
  }

  clearActiveSessionRefs() {
    this.inputDc = null;
    this.mouseDc = null;
    this.pc = null;
    this.sessionId = null;
    this.videoReadySent = false;
  }

  async retireSession(session) {
    if (!session) return;
    const alreadyRetired = Boolean(session.retired);
    session.retired = true;

    if (this.activeSession === session) {
      this.activeSession = null;
      this.clearActiveSessionRefs();
    }

    if (!alreadyRetired) {
      try {
        if (session.pc) {
          session.pc.ontrack = null;
          session.pc.onconnectionstatechange = null;
          session.pc.oniceconnectionstatechange = null;
        }
        session.inputDc?.close();
        session.mouseDc?.close();
        session.pc?.close();
      } catch {
        // Ignore WebRTC cleanup errors
      }
    }

    const idToDelete = session.id;
    session.id = null;
    if (idToDelete) {
      await this.transport
        .apiRequest(`/api/sessions/${encodeURIComponent(idToDelete)}`, {
          method: "DELETE",
          baseUrl: session.baseUrl,
        })
        .catch(() => {});
    }
  }

  closePeerConnection() {
    const current = this.activeSession;
    this.activeSession = null;
    this.clearActiveSessionRefs();
    if (current) {
      void this.retireSession(current);
    }
  }

  resumeSessionVideo(session) {
    if (!this.videoEl || this.activeSession !== session || session.retired) return;
    if (this.videoEl.srcObject !== session.remoteStream) {
      this.videoEl.srcObject = session.remoteStream;
    }
    const wantAudio = Boolean(this.soundEnabled && this.userInteracted);
    this.videoEl.muted = !wantAudio;
    this.videoEl.play().catch(() => {
      if (this.activeSession !== session || session.retired || !this.videoEl) return;
      if (!this.videoEl.muted) {
        this.videoEl.muted = true;
        this.videoEl.play().catch(() => {});
      }
    });
  }

  async startSession(
    displayOrId,
    {
      gen = ++this.connectGen,
      switchDirection = false,
      audio = true,
      forceH264 = false,
      isFallbackRetry = false,
    } = {}
  ) {
    const displayObj =
      typeof displayOrId === "object" && displayOrId !== null
        ? displayOrId
        : this.findDisplayById(displayOrId);
    const displayID =
      (typeof displayOrId === "string" && displayOrId) || displayObj?.id || "primary";

    const prev = this.activeSession;
    this.activeSession = null;
    this.clearActiveSessionRefs();
    if (prev) {
      await this.retireSession(prev);
    }
    if (gen !== this.connectGen) return false;

    this.setConnState("connecting", "Negotiating");

    let step = "init-pc";
    const pc = new RTCPeerConnection({ iceServers: [] });
    const session = {
      id: null,
      baseUrl: this.transport.baseUrl,
      pc,
      inputDc: null,
      mouseDc: null,
      remoteStream: new MediaStream(),
      retired: false,
      audio: Boolean(audio),
    };
    this.activeSession = session;
    this.pc = pc;

    try {
      step = "create-datachannels";
      const inputDc = pc.createDataChannel("input");
      const mouseDc = pc.createDataChannel("mouse", { ordered: false, maxRetransmits: 0 });
      session.inputDc = inputDc;
      session.mouseDc = mouseDc;
      this.inputDc = inputDc;
      this.mouseDc = mouseDc;

      inputDc.binaryType = "arraybuffer";
      mouseDc.binaryType = "arraybuffer";

      inputDc.addEventListener("open", () => {
        if (this.activeSession !== session || session.retired) return;
        this.setConnState("connected", "Connected");
        if (this.videoEl && this.videoEl.videoWidth > 0 && !this.videoReadySent) {
          this.notifyVideoReady();
        }
      });

      inputDc.addEventListener("message", (evt) => {
        if (this.activeSession !== session || session.retired) return;
        this.handleServerMessage(evt.data);
      });

      step = "add-transceivers";
      const videoTransceiver = pc.addTransceiver("video", { direction: "recvonly" });
      if (audio) {
        pc.addTransceiver("audio", { direction: "recvonly" });
      }

      pc.ontrack = (evt) => {
        if (this.activeSession !== session || session.retired) return;
        if (evt.track) {
          session.remoteStream.addTrack(evt.track);
          evt.track.onunmute = () => {
            if (this.activeSession === session && !session.retired && this.videoEl?.paused) {
              this.resumeSessionVideo(session);
            }
          };
        }
        if (evt.track?.kind === "video" && this.videoEl) {
          this.resumeSessionVideo(session);
          setTimeout(() => {
            if (!this.videoReadySent && this.activeSession === session && !session.retired) {
              this.requestKeyframe();
            }
          }, 2500);
        }
      };

      pc.onconnectionstatechange = () => {
        if (this.activeSession !== session || session.retired) return;
        if (pc.connectionState === "connected") {
          this.setConnState("connected", "Connected");
          if (session.remoteStream.getVideoTracks().length > 0) {
            this.resumeSessionVideo(session);
          }
        } else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          this.setConnState("error", pc.connectionState);
        }
      };

      step = "prepare-local-offer";
      const prepared = await prepareLocalOffer(pc, {
        videoTransceiver,
        hostCodecs: this.hostStatus?.codecs || [],
        display: displayObj,
        fps: 60,
        audio,
        forceH264,
      });

      if (gen !== this.connectGen || session.retired || pc.signalingState === "closed") {
        await this.retireSession(session);
        return false;
      }

      const offerSdp = pc.localDescription?.sdp || prepared.sdp;
      const maxSize = resolveMobileMaxSize(displayObj, false);
      const payload = buildOfferPayload({
        sdp: offerSdp,
        displayID,
        fps: 60,
        audio,
        showCursor: this.touchMode === "trackpad",
        codec: forceH264 ? "H264" : "auto",
        preferredCodec: prepared.preferredCodec,
        hevcLevel: prepared.hevcLevel,
        switchDirection,
        maxWidth: maxSize.maxWidth,
        maxHeight: maxSize.maxHeight,
      });

      step = "post-offer";
      const answer = await this.transport.apiRequest("/api/offer", {
        method: "POST",
        body: payload,
      });

      session.id = answer?.sessionID || null;
      if (gen !== this.connectGen || session.retired || pc.signalingState === "closed") {
        await this.retireSession(session);
        return false;
      }

      if (typeof answer?.sdp !== "string" || !answer.sdp.includes("v=0")) {
        throw new Error("Host returned an invalid WebRTC SDP answer.");
      }

      this.sessionId = session.id;
      step = "set-remote-description";
      await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });

      if (gen !== this.connectGen || session.retired) {
        await this.retireSession(session);
        return false;
      }

      this.setConnState("connected", "Connected");
      this.showConnectionModal(false);
      return true;
    } catch (err) {
      if (err instanceof TransportError && err.status === 409 && err.code === "reverse-control") {
        await this.retireSession(session);
        if (gen !== this.connectGen) return false;
        this.setConnState("error", "Busy");
        if (this.reverseControlBox) this.reverseControlBox.hidden = false;
        this.showConnectionModal(true);
        return false;
      }

      const isTransportFailure = err instanceof TransportError;
      const canFallback = !isTransportFailure && !isFallbackRetry && (audio || !forceH264);
      const sigState = pc.signalingState;
      await this.retireSession(session);

      if (gen !== this.connectGen) return false;

      if (canFallback) {
        return this.startSession(displayObj || displayID, {
          gen,
          switchDirection,
          audio: false,
          forceH264: true,
          isFallbackRetry: true,
        });
      }

      if (isTransportFailure) {
        throw err;
      }
      const detail = err?.message || String(err);
      throw new Error(`[${step}, state=${sigState}] ${detail}`);
    }
  }

  handleServerMessage(raw) {
    if (typeof raw !== "string") return;
    if (raw === "display-configuration-changed") {
      this.viewport.measure();
      return;
    }
    const msg = decodeServerMessage(raw);
    const kind = msg?.kind || msg?.type;
    if (kind === "display_configuration_changed" || kind === "display-configuration-changed") {
      this.viewport.measure();
      return;
    }
    if ((kind === "cursor_shape" || kind === "cursor-shape") && this.touchCursorEl) {
      this.touchCursorEl.dataset.shape = msg.cursor || "default";
    }
  }

  notifyVideoReady() {
    if (this.videoReadySent) return;
    if (this.inputDc?.readyState === "open") {
      this.inputDc.send("video-ready");
      this.sentLog.push({ channel: "input", text: "video-ready" });
      this.videoReadySent = true;
    }
  }

  requestKeyframe() {
    const now = performance.now();
    if (now - this.lastKeyframeReq < 300) return;
    if (this.inputDc?.readyState === "open") {
      this.inputDc.send("request-keyframe");
      this.sentLog.push({ channel: "input", text: "request-keyframe" });
      this.lastKeyframeReq = now;
    }
  }

  async activateVirtualDisplay() {
    this.hideStatusBanner();
    try {
      const latestStatus = await this.transport.apiRequest("/api/status");
      if (latestStatus && typeof latestStatus === "object") {
        this.hostStatus = latestStatus;
      }
    } catch {
      // Keep cached hostStatus if /api/status is temporarily unreachable
    }

    const platform = this.hostStatus?.platform || "windows";
    const req = computeVirtualDisplayRequest({
      viewportW: window.innerWidth || 390,
      viewportH: window.innerHeight || 844,
      dpr: window.devicePixelRatio || 1,
      platform,
      dataSaver: false,
    });

    try {
      const vddMissing = this.hostStatus?.virtualDisplayDriverInstalled === false;
      const existingVirtual = vddMissing
        ? null
        : this.hostStatus?.displays?.find((d) => d.isVirtual);
      const plan = planVirtualDisplay({
        platform,
        existingVirtualId: existingVirtual?.id ?? null,
        sessionId: this.sessionId ?? null,
        width: req.width,
        height: req.height,
        hiDPI: Boolean(req.hiDPI),
      });
      const display = await this.transport.apiRequest(plan.endpoint, {
        method: "POST",
        body: plan.body,
      });

      if (display?.id) {
        if (!this.hostStatus || typeof this.hostStatus !== "object") {
          this.hostStatus = { platform, displays: [] };
        }
        if (!Array.isArray(this.hostStatus.displays)) {
          this.hostStatus.displays = [];
        }
        const existingIdx = this.hostStatus.displays.findIndex((d) => d.id === display.id);
        if (existingIdx >= 0) {
          this.hostStatus.displays[existingIdx] = {
            ...this.hostStatus.displays[existingIdx],
            ...display,
          };
        } else {
          this.hostStatus.displays.push(display);
        }
        this.currentDisplayId = display.id;
        if (this.sessionId) {
          if (display.reconnectRequired) {
            await this.startSession(display.id, { switchDirection: false });
          } else {
            await this.transport.apiRequest(
              `/api/sessions/${encodeURIComponent(this.sessionId)}/display`,
              {
                method: "POST",
                body: {
                  displayId: display.id,
                  fps: 60,
                  updateBitrate: false,
                  showCursor: this.touchMode === "trackpad",
                },
              }
            );
          }
        }
      }

      this.showStatusBanner(
        `Virtual display active (${req.width}×${req.height})`,
        "info"
      );
      void this.transport.triggerHaptic("mode_switch");
    } catch (err) {
      if (err instanceof TransportError && (err.status === 412 || err.code === "vdd-not-installed")) {
        this.showStatusBanner(
          "Virtual Display Driver not installed on host (412 vdd-not-installed).",
          "error"
        );
        return;
      }
      this.showStatusBanner(err?.message || "Failed to configure virtual display.", "error");
    }
  }

  dispatchWirePacket(pkt) {
    if (!pkt) return;
    const isBinary = pkt.bytes instanceof Uint8Array;
    if (isBinary) {
      this.sentLog.push({
        channel: pkt.channel,
        bytes: Array.from(pkt.bytes),
      });
      const target =
        pkt.channel === "mouse" && this.mouseDc?.readyState === "open"
          ? this.mouseDc
          : this.inputDc;
      if (target?.readyState === "open") {
        target.send(pkt.bytes);
      }
    } else if (typeof pkt.text === "string") {
      this.sentLog.push({
        channel: pkt.channel || "input",
        text: pkt.text,
      });
      if (this.inputDc?.readyState === "open") {
        this.inputDc.send(pkt.text);
      }
    }
    if (this.sentLog.length > 256) {
      this.sentLog.splice(0, this.sentLog.length - 256);
    }
  }

  sendMouseMove(normX, normY, buttons = 0, modifiers = 0) {
    this.cursorNorm = {
      x: Math.max(0, Math.min(1, normX)),
      y: Math.max(0, Math.min(1, normY)),
    };
    this.syncTouchCursorPosition();
    const pkt = this.protocol.encodeMouseMove(
      this.cursorNorm.x,
      this.cursorNorm.y,
      modifiers,
      buttons,
      this.mouseDc?.readyState === "open"
    );
    this.dispatchWirePacket(pkt);
  }

  sendMouseDown(button, normX, normY, modifiers = 0) {
    this.cursorNorm = {
      x: Math.max(0, Math.min(1, normX)),
      y: Math.max(0, Math.min(1, normY)),
    };
    this.syncTouchCursorPosition();
    this.dispatchWirePacket(
      this.protocol.encodeMouseButton("down", button, this.cursorNorm.x, this.cursorNorm.y, modifiers)
    );
  }

  sendMouseUp(button, normX, normY, modifiers = 0) {
    this.cursorNorm = {
      x: Math.max(0, Math.min(1, normX)),
      y: Math.max(0, Math.min(1, normY)),
    };
    this.syncTouchCursorPosition();
    this.dispatchWirePacket(
      this.protocol.encodeMouseButton("up", button, this.cursorNorm.x, this.cursorNorm.y, modifiers)
    );
  }

  sendClick(button, normX, normY, modifiers = 0) {
    this.sendMouseDown(button, normX, normY, modifiers);
    this.sendMouseUp(button, normX, normY, modifiers);
  }

  sendWheel(normX, normY, dx, dy, modifiers = 0) {
    this.dispatchWirePacket(this.protocol.encodeWheel(normX, normY, dx, dy, true, modifiers));
  }

  sendKeyTap(code, modifiers = 0) {
    this.dispatchWirePacket(this.protocol.encodeKey("down", code, modifiers, false));
    this.dispatchWirePacket(this.protocol.encodeKey("up", code, modifiers, false));
  }

  sendKeyCombo(modCodes, keyCode, modMask) {
    for (const mc of modCodes) {
      this.dispatchWirePacket(this.protocol.encodeKey("down", mc, modMask, false));
    }
    this.dispatchWirePacket(this.protocol.encodeKey("down", keyCode, modMask, false));
    this.dispatchWirePacket(this.protocol.encodeKey("up", keyCode, modMask, false));
    for (let i = modCodes.length - 1; i >= 0; i--) {
      this.dispatchWirePacket(this.protocol.encodeKey("up", modCodes[i], 0, false));
    }
  }

  async sendUnicodeText(rawText) {
    const prepared = prepareUnicodeText(rawText);
    if (Array.isArray(prepared?.text_packets) && prepared.text_packets.length > 0) {
      for (const pkt of prepared.text_packets) {
        this.dispatchWirePacket({ channel: pkt.channel || "input", text: pkt.json });
      }
      return;
    }
    const chunks = this.protocol.encodeTextChunks(rawText);
    for (const json of chunks) {
      this.dispatchWirePacket({ channel: "input", text: json });
    }
  }

  async sendClipboardPaste(rawText) {
    const prepared = prepareUnicodeText(rawText);
    const clipText = prepared?.clipboard_text ?? rawText;
    try {
      await this.transport.apiRequest("/api/clipboard", {
        method: "POST",
        body: { text: clipText },
      });
    } catch (err) {
      this.showStatusBanner(err?.message || "Clipboard sync failed.", "error");
      return;
    }
    this.sendKeyCombo(["ControlLeft"], "KeyV", MODIFIERS.CTRL);
  }

  clearHoldTimer() {
    if (this.singleGesture?.timer) {
      clearTimeout(this.singleGesture.timer);
      this.singleGesture.timer = null;
    }
    if (this.holdTimer) {
      clearTimeout(this.holdTimer);
      this.holdTimer = null;
    }
  }

  cancelHoldAndLoupe() {
    this.clearHoldTimer();
    if (this.singleGesture) {
      this.singleGesture.holdActivated = false;
      this.singleGesture.loupeActivated = false;
    }
    if (this.gestureEngine) {
      const actions = unwrapWasm(this.gestureEngine.cancel());
      this.executeGestureActions(actions);
    }
    this.loupe.hide();
  }

  useWasmGesture() {
    return Boolean(this.gestureEngine && this.viewport.ensureWasmViewport());
  }

  toWasmTouches() {
    const out = [];
    for (const [id, pt] of this.activeTouches.entries()) {
      out.push({
        id: Math.max(0, Math.trunc(Number(id) || 0)),
        x: pt.x,
        y: pt.y,
      });
    }
    return out;
  }

  armWasmHoldTimer() {
    this.clearHoldTimer();
    const holdMs = this.touchMode === "direct" ? LONG_PRESS_MS : 480;
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      const wv = this.viewport.ensureWasmViewport();
      if (!this.gestureEngine || !wv || this.activeTouches.size !== 1) return;
      const actions = unwrapWasm(this.gestureEngine.tick(performance.now(), wv));
      this.executeGestureActions(actions);
    }, holdMs + 4);
  }

  executeGestureActions(actions) {
    if (!Array.isArray(actions) || actions.length === 0) return;
    for (const action of actions) {
      if (!action || typeof action !== "object") continue;
      switch (action.type) {
        case "move_cursor":
          this.sendMouseMove(action.norm_x, action.norm_y, this.remoteButtonsDown);
          break;
        case "mouse_down":
          this.remoteButtonsDown |= BUTTON_BITS[action.button] || 0;
          this.gestureEngine?.set_buttons_down(this.remoteButtonsDown);
          this.sendMouseDown(action.button, action.norm_x, action.norm_y);
          break;
        case "mouse_up":
          this.remoteButtonsDown &= ~(BUTTON_BITS[action.button] || 0);
          this.gestureEngine?.set_buttons_down(this.remoteButtonsDown);
          this.sendMouseUp(action.button, action.norm_x, action.norm_y);
          break;
        case "click":
          this.sendClick(action.button, action.norm_x, action.norm_y);
          break;
        case "wheel":
          this.sendWheel(action.norm_x, action.norm_y, action.dx, action.dy);
          break;
        case "zoom_at":
        case "pan_by":
          this.viewport.syncFromWasm();
          this.syncTouchCursorPosition();
          break;
        case "show_context_ring":
          this.loupe.showContextRing(action.client_x, action.client_y);
          break;
        case "trigger_haptic": {
          const kind = Object.keys(action).find((k) => k !== "type") || "right_click";
          void this.transport.triggerHaptic(kind);
          break;
        }
        case "update_loupe":
          this.loupe.hideContextRing();
          this.loupe.show({
            fingerX: action.finger_x,
            fingerY: action.finger_y,
            normX: action.norm_x,
            normY: action.norm_y,
            frameRect: this.viewport.frameRect,
          });
          break;
        case "hide_loupe":
          this.loupe.hide();
          break;
      }
    }
  }

  startSingleTouch(id, x, y) {
    this.onFirstGesture();
    const g = {
      id,
      startX: x,
      startY: y,
      lastX: x,
      lastY: y,
      startTime: performance.now(),
      holdActivated: false,
      holdAnchor: null,
      loupeActivated: false,
      dragging: false,
      timer: null,
    };

    const holdMs = this.touchMode === "direct" ? LONG_PRESS_MS : 480;
    g.timer = setTimeout(() => {
      if (this.singleGesture !== g) return;
      g.timer = null;
      if (dist({ x: g.lastX, y: g.lastY }, { x: g.startX, y: g.startY }) >= MOVE_SLOP_PX) {
        return;
      }
      if (this.touchMode === "direct") {
        g.holdActivated = true;
        g.holdAnchor = { x: g.lastX, y: g.lastY };
        this.loupe.showContextRing(g.lastX, g.lastY);
        void this.transport.triggerHaptic("right_click");
      } else {
        g.dragging = true;
        this.sendMouseDown(0, this.cursorNorm.x, this.cursorNorm.y);
        void this.transport.triggerHaptic("right_click");
      }
    }, holdMs);

    this.singleGesture = g;
  }

  moveSingleTouch(x, y) {
    const g = this.singleGesture;
    if (!g) return;
    const dx = x - g.lastX;
    const dy = y - g.lastY;
    g.lastX = x;
    g.lastY = y;

    if (this.touchMode === "trackpad") {
      if (dist({ x, y }, { x: g.startX, y: g.startY }) >= MOVE_SLOP_PX) {
        this.clearHoldTimer();
      }
      const gain = trackpadGain(this.viewport.frameRect?.width || 1920, Math.hypot(dx, dy));
      const w = Math.max(1, this.viewport.frameRect?.width || window.innerWidth || 390);
      const h = Math.max(1, this.viewport.frameRect?.height || window.innerHeight || 844);
      const nextX = this.cursorNorm.x + (dx * gain) / w;
      const nextY = this.cursorNorm.y + (dy * gain) / h;
      this.sendMouseMove(nextX, nextY, g.dragging ? 1 : 0);
      return;
    }

    // Direct Touch mode
    if (g.holdActivated) {
      if (!g.loupeActivated && dist({ x, y }, g.holdAnchor) >= LOUPE_DRAG_THRESHOLD_PX) {
        g.loupeActivated = true;
        this.loupe.hideContextRing();
        void this.transport.triggerHaptic("loupe_activate");
      }
      if (g.loupeActivated) {
        const norm = this.viewport.pointAt(x, y) || this.cursorNorm;
        this.loupe.show({
          fingerX: x,
          fingerY: y,
          normX: norm.x,
          normY: norm.y,
          frameRect: this.viewport.frameRect,
        });
        this.sendMouseMove(norm.x, norm.y, 0);
      }
      return;
    }

    if (!g.dragging && dist({ x, y }, { x: g.startX, y: g.startY }) >= MOVE_SLOP_PX) {
      this.clearHoldTimer();
      g.dragging = true;
      const startNorm = this.viewport.pointAt(g.startX, g.startY) || this.cursorNorm;
      this.sendMouseDown(0, startNorm.x, startNorm.y);
    }

    if (g.dragging) {
      const norm = this.viewport.pointAt(x, y) || this.cursorNorm;
      this.sendMouseMove(norm.x, norm.y, 1);
    }
  }

  endSingleTouch(x, y) {
    const g = this.singleGesture;
    if (!g) return;
    this.clearHoldTimer();
    this.singleGesture = null;

    if (this.touchMode === "trackpad") {
      if (g.dragging) {
        this.sendMouseUp(0, this.cursorNorm.x, this.cursorNorm.y);
      } else if (dist({ x, y }, { x: g.startX, y: g.startY }) < MOVE_SLOP_PX) {
        this.sendClick(0, this.cursorNorm.x, this.cursorNorm.y);
      }
      return;
    }

    const norm = this.viewport.pointAt(x, y) || this.cursorNorm;

    if (g.loupeActivated) {
      this.loupe.hide();
      this.sendClick(0, norm.x, norm.y);
      return;
    }

    if (g.holdActivated) {
      this.loupe.hide();
      this.sendClick(2, norm.x, norm.y);
      return;
    }

    if (g.dragging) {
      this.sendMouseUp(0, norm.x, norm.y);
      return;
    }

    // Short tap -> Left Click (with double-tap tracking)
    const now = performance.now();
    const isDouble =
      now - this.lastTap.time <= DOUBLE_TAP_MS &&
      dist({ x, y }, this.lastTap) <= DOUBLE_TAP_DIST_PX;
    this.lastTap = { time: isDouble ? 0 : now, x, y };
    this.sendClick(0, norm.x, norm.y);
  }

  startPairGesture() {
    const pts = Array.from(this.activeTouches.values());
    if (pts.length < 2) return;
    const [a, b] = pts;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const span = dist(a, b);
    this.pairGesture = {
      count: pts.length,
      startMid: mid,
      lastMid: mid,
      startSpan: span,
      lastSpan: span,
      totalTravel: 0,
      totalSpread: 0,
      mode: null, // "pinch" | "scroll" | "pan"
    };
  }

  movePairGesture() {
    const pg = this.pairGesture;
    const pts = Array.from(this.activeTouches.values());
    if (!pg || pts.length < 2) return;

    const [a, b] = pts;
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const span = dist(a, b);
    const dx = mid.x - pg.lastMid.x;
    const dy = mid.y - pg.lastMid.y;
    const dSpan = span - pg.lastSpan;

    pg.totalTravel += Math.hypot(dx, dy);
    pg.totalSpread += Math.abs(dSpan);
    pg.lastMid = mid;
    pg.lastSpan = span;

    if (pts.length >= 3) {
      pg.mode = "pan";
      this.viewport.panBy(dx, dy);
      return;
    }

    if (!pg.mode && Math.max(pg.totalSpread, pg.totalTravel) >= 12) {
      if (pg.totalSpread >= pg.totalTravel * 0.7 && pg.totalSpread >= 10) {
        pg.mode = "pinch";
      } else {
        pg.mode = "scroll";
      }
    }

    if (pg.mode === "pinch" && pg.lastSpan > 0) {
      const prevSpan = Math.max(1, span - dSpan);
      const factor = span / prevSpan;
      this.viewport.zoomAt(this.viewport.scale * factor, mid.x, mid.y);
    } else if (pg.mode === "scroll") {
      const norm = this.viewport.pointAt(mid.x, mid.y) || this.cursorNorm;
      this.sendWheel(norm.x, norm.y, -dx, -dy);
    }
  }

  endPairGesture() {
    const pg = this.pairGesture;
    if (!pg) return;
    if (!pg.mode && pg.count === 2 && pg.totalTravel < MOVE_SLOP_PX) {
      const norm = this.viewport.pointAt(pg.startMid.x, pg.startMid.y) || this.cursorNorm;
      this.sendClick(2, norm.x, norm.y);
    }
    this.pairGesture = null;
  }

  bindStageGestures() {
    if (!this.stageEl) return;

    // Touch Events (real mobile + Playwright touchscreen + synthetic TouchEvent)
    this.stageEl.addEventListener(
      "touchstart",
      (e) => {
        e.preventDefault();
        this.usingTouchEvents = true;
        for (const t of e.changedTouches) {
          this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
        }

        if (this.activeTouches.size === 1) {
          const t = e.changedTouches[0];
          const vw = window.innerWidth || 390;
          if (t.clientX >= vw - 28) {
            this.edgeSwipe = { startX: t.clientX, lastX: t.clientX };
          } else {
            this.edgeSwipe = null;
          }
        } else {
          this.edgeSwipe = null;
        }

        if (this.useWasmGesture()) {
          this.onFirstGesture();
          const wv = this.viewport.ensureWasmViewport();
          if (this.activeTouches.size === 1) {
            this.armWasmHoldTimer();
          } else {
            this.clearHoldTimer();
          }
          const actions = unwrapWasm(
            this.gestureEngine.on_touch_start(this.toWasmTouches(), performance.now(), wv)
          );
          this.executeGestureActions(actions);
          return;
        }

        if (this.activeTouches.size === 1) {
          const t = e.changedTouches[0];
          this.startSingleTouch(t.identifier, t.clientX, t.clientY);
        } else if (this.activeTouches.size >= 2) {
          // Cancel single-finger hold / loupe immediately when 2nd finger lands!
          this.cancelHoldAndLoupe();
          this.singleGesture = null;
          this.startPairGesture();
        }
      },
      { passive: false }
    );

    this.stageEl.addEventListener(
      "touchmove",
      (e) => {
        e.preventDefault();
        for (const t of e.changedTouches) {
          if (this.activeTouches.has(t.identifier)) {
            this.activeTouches.set(t.identifier, { x: t.clientX, y: t.clientY });
          }
        }

        if (this.edgeSwipe && e.changedTouches.length === 1) {
          const cx = e.changedTouches[0].clientX;
          this.edgeSwipe.lastX = cx;
          if (this.quickDock.handleEdgeSwipe(this.edgeSwipe.startX, cx - this.edgeSwipe.startX)) {
            this.cancelHoldAndLoupe();
            this.singleGesture = null;
            this.edgeSwipe = null;
            return;
          }
        }

        if (this.useWasmGesture()) {
          const wv = this.viewport.ensureWasmViewport();
          const actions = unwrapWasm(
            this.gestureEngine.on_touch_move(this.toWasmTouches(), performance.now(), wv)
          );
          this.executeGestureActions(actions);
          return;
        }

        if (this.activeTouches.size === 1 && this.singleGesture) {
          const pt = this.activeTouches.get(this.singleGesture.id) || e.changedTouches[0];
          if (pt) this.moveSingleTouch(pt.x ?? pt.clientX, pt.y ?? pt.clientY);
        } else if (this.activeTouches.size >= 2) {
          this.movePairGesture();
        }
      },
      { passive: false }
    );

    const onTouchFinish = (e) => {
      e.preventDefault();
      for (const t of e.changedTouches) {
        this.activeTouches.delete(t.identifier);
      }

      if (this.useWasmGesture()) {
        const remaining = this.toWasmTouches();
        if (remaining.length === 0) {
          this.edgeSwipe = null;
          this.clearHoldTimer();
          setTimeout(() => {
            if (this.activeTouches.size === 0) {
              this.usingTouchEvents = false;
            }
          }, 50);
        }
        const wv = this.viewport.ensureWasmViewport();
        const actions = unwrapWasm(
          this.gestureEngine.on_touch_end(remaining, performance.now(), wv)
        );
        this.executeGestureActions(actions);
        return;
      }

      if (this.activeTouches.size === 0) {
        this.edgeSwipe = null;
        if (this.pairGesture) {
          this.endPairGesture();
        } else if (this.singleGesture && e.changedTouches.length > 0) {
          const t = e.changedTouches[0];
          this.endSingleTouch(t.clientX, t.clientY);
        }
        setTimeout(() => {
          if (this.activeTouches.size === 0) {
            this.usingTouchEvents = false;
          }
        }, 50);
      } else if (this.activeTouches.size === 1 && this.pairGesture) {
        this.endPairGesture();
      }
    };

    this.stageEl.addEventListener("touchend", onTouchFinish, { passive: false });
    this.stageEl.addEventListener("touchcancel", (e) => {
      for (const t of e.changedTouches) {
        this.activeTouches.delete(t.identifier);
      }
      this.cancelHoldAndLoupe();
      this.singleGesture = null;
      this.pairGesture = null;
      this.edgeSwipe = null;
      this.usingTouchEvents = false;
    });

    // Pointer Events (mouse/stylus or direct PointerEvent tests when TouchEvent isn't driving)
    this.stageEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "touch" && this.usingTouchEvents) return;
      if (e.pointerType === "mouse" && e.button !== 0) {
        const norm = this.viewport.pointAt(e.clientX, e.clientY) || this.cursorNorm;
        this.sendMouseDown(e.button, norm.x, norm.y);
        return;
      }
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.useWasmGesture()) {
        this.onFirstGesture();
        const wv = this.viewport.ensureWasmViewport();
        if (this.activeTouches.size === 1) {
          this.armWasmHoldTimer();
        } else {
          this.clearHoldTimer();
        }
        const actions = unwrapWasm(
          this.gestureEngine.on_touch_start(this.toWasmTouches(), performance.now(), wv)
        );
        this.executeGestureActions(actions);
        return;
      }
      if (this.activeTouches.size === 1) {
        this.startSingleTouch(e.pointerId, e.clientX, e.clientY);
      } else {
        this.cancelHoldAndLoupe();
        this.singleGesture = null;
        this.startPairGesture();
      }
    });

    this.stageEl.addEventListener("pointermove", (e) => {
      if (e.pointerType === "touch" && this.usingTouchEvents) return;
      if (!this.activeTouches.has(e.pointerId)) return;
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.useWasmGesture()) {
        const wv = this.viewport.ensureWasmViewport();
        const actions = unwrapWasm(
          this.gestureEngine.on_touch_move(this.toWasmTouches(), performance.now(), wv)
        );
        this.executeGestureActions(actions);
        return;
      }
      if (this.activeTouches.size === 1 && this.singleGesture) {
        this.moveSingleTouch(e.clientX, e.clientY);
      } else if (this.activeTouches.size >= 2) {
        this.movePairGesture();
      }
    });

    const onPointerFinish = (e) => {
      if (e.pointerType === "touch" && this.usingTouchEvents) return;
      if (e.pointerType === "mouse" && e.button !== 0) {
        const norm = this.viewport.pointAt(e.clientX, e.clientY) || this.cursorNorm;
        this.sendMouseUp(e.button, norm.x, norm.y);
        return;
      }
      if (!this.activeTouches.has(e.pointerId)) return;
      this.activeTouches.delete(e.pointerId);
      if (this.useWasmGesture()) {
        const remaining = this.toWasmTouches();
        if (remaining.length === 0) this.clearHoldTimer();
        const wv = this.viewport.ensureWasmViewport();
        const actions = unwrapWasm(
          this.gestureEngine.on_touch_end(remaining, performance.now(), wv)
        );
        this.executeGestureActions(actions);
        return;
      }
      if (this.activeTouches.size === 0) {
        if (this.pairGesture) {
          this.endPairGesture();
        } else if (this.singleGesture) {
          this.endSingleTouch(e.clientX, e.clientY);
        }
      }
    };

    this.stageEl.addEventListener("pointerup", onPointerFinish);
    this.stageEl.addEventListener("pointercancel", () => {
      if (this.usingTouchEvents) return;
      this.activeTouches.clear();
      this.cancelHoldAndLoupe();
      this.singleGesture = null;
      this.pairGesture = null;
    });

    this.stageEl.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const norm = this.viewport.pointAt(e.clientX, e.clientY) || this.cursorNorm;
        this.sendWheel(norm.x, norm.y, e.deltaX, e.deltaY);
      },
      { passive: false }
    );

    this.stageEl.addEventListener("contextmenu", (e) => {
      e.preventDefault();
    });
  }

  exposeDebugApi() {
    window.__tailremote = {
      app: this,
      getState: () => ({
        wasmLoaded: isWasmLoaded(),
        touchMode: this.touchMode,
        orientation: document.body.dataset.orientation,
        scale: this.viewport.scale,
        panX: this.viewport.panX,
        panY: this.viewport.panY,
        kbInset: this.viewport.kbInset,
        kbShiftY: this.viewport.kbShiftY,
        loupeActive: this.loupe.active,
        loupeState: this.loupe.lastState,
        quickDockOpen: this.quickDock.open,
        quickDockMediaMode: this.quickDock.mediaMode,
        imeVisible: this.imeBar.visible,
        imeDeliveryMode: this.imeBar.deliveryMode,
        sentLog: this.sentLog,
      }),
      clearSentLog: () => {
        this.sentLog.length = 0;
      },
      attachMockChannels: (inputDc, mouseDc) => {
        this.inputDc = inputDc;
        this.mouseDc = mouseDc;
      },
      setMockHostStatus: (status) => {
        this.hostStatus = status;
        this.updateHostSessionsInfo(status);
      },
    };
  }
}

const app = new TailRemoteMobileApp();
window.addEventListener("DOMContentLoaded", () => {
  void app.init();
});
