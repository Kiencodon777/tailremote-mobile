import {
  LOUPE_DIAMETER_PX,
  LOUPE_ZOOM,
  computeLoupeState,
} from "./wasm_bridge.js";

export class LoupeOverlay {
  constructor({ ringEl, overlayEl, canvasEl, videoEl, fallbackCanvasEl = null }) {
    this.ringEl = ringEl;
    this.overlayEl = overlayEl;
    this.canvasEl = canvasEl;
    this.videoEl = videoEl;
    this.fallbackCanvasEl = fallbackCanvasEl;
    this.ctx = canvasEl ? canvasEl.getContext("2d", { alpha: false }) : null;
    this.active = false;
    this.lastState = null;

    if (this.canvasEl) {
      this.canvasEl.width = LOUPE_DIAMETER_PX;
      this.canvasEl.height = LOUPE_DIAMETER_PX;
    }
  }

  showContextRing(clientX, clientY) {
    if (!this.ringEl) return;
    this.ringEl.style.left = `${clientX}px`;
    this.ringEl.style.top = `${clientY}px`;
    this.ringEl.hidden = false;
    this.ringEl.dataset.active = "true";
    // Restart CSS pulse cleanly
    this.ringEl.classList.remove("pulse");
    void this.ringEl.offsetWidth;
    this.ringEl.classList.add("pulse");
  }

  hideContextRing() {
    if (!this.ringEl) return;
    this.ringEl.hidden = true;
    this.ringEl.dataset.active = "false";
    this.ringEl.classList.remove("pulse");
  }

  getSafeInsets() {
    const cs = getComputedStyle(document.documentElement);
    const num = (prop) => parseFloat(cs.getPropertyValue(prop)) || 0;
    return {
      top: num("--sat"),
      right: num("--sar"),
      bottom: num("--sab"),
      left: num("--sal"),
    };
  }

  show({ fingerX, fingerY, normX, normY, frameRect }) {
    if (!this.overlayEl || !this.canvasEl || !this.ctx) return null;

    const frameW =
      (this.videoEl && this.videoEl.videoWidth) ||
      (frameRect && frameRect.width) ||
      1920;
    const frameH =
      (this.videoEl && this.videoEl.videoHeight) ||
      (frameRect && frameRect.height) ||
      1080;

    const state = computeLoupeState({
      fingerX,
      fingerY,
      normX,
      normY,
      viewportW: window.innerWidth || 390,
      viewportH: window.innerHeight || 844,
      safeInsets: this.getSafeInsets(),
      frameWidth: frameW,
      frameHeight: frameH,
    });

    this.active = true;
    this.lastState = state;

    this.overlayEl.hidden = false;
    this.overlayEl.dataset.active = "true";
    this.overlayEl.dataset.flipped = state.flipped ? "true" : "false";
    this.overlayEl.dataset.normX = String(state.normX.toFixed(5));
    this.overlayEl.dataset.normY = String(state.normY.toFixed(5));
    this.overlayEl.style.left = `${state.centerX}px`;
    this.overlayEl.style.top = `${state.centerY}px`;

    this.renderMagnifiedFrame(state, frameRect);
    return state;
  }

  renderMagnifiedFrame(state, frameRect) {
    const ctx = this.ctx;
    const size = LOUPE_DIAMETER_PX;
    const half = size / 2;
    ctx.fillStyle = "#09090b";
    ctx.fillRect(0, 0, size, size);

    const hasVideo =
      this.videoEl &&
      this.videoEl.readyState >= 2 &&
      this.videoEl.videoWidth > 0 &&
      this.videoEl.videoHeight > 0;
    const hasFallback =
      !hasVideo &&
      this.fallbackCanvasEl &&
      !this.fallbackCanvasEl.hidden &&
      this.fallbackCanvasEl.width > 0 &&
      this.fallbackCanvasEl.height > 0;

    const source = hasVideo ? this.videoEl : hasFallback ? this.fallbackCanvasEl : null;

    if (source) {
      const srcFullW = hasVideo ? this.videoEl.videoWidth : this.fallbackCanvasEl.width;
      const srcFullH = hasVideo ? this.videoEl.videoHeight : this.fallbackCanvasEl.height;
      const dispW = Math.max(1, frameRect?.width || srcFullW);
      const dispH = Math.max(1, frameRect?.height || srcFullH);

      // 128px output at 2.5x zoom corresponds to 51.2 CSS px on the rendered frame.
      const sampleCssSpan = size / LOUPE_ZOOM;
      const sampleSrcW = (sampleCssSpan / dispW) * srcFullW;
      const sampleSrcH = (sampleCssSpan / dispH) * srcFullH;

      const centerSrcX = state.normX * srcFullW;
      const centerSrcY = state.normY * srcFullH;

      const desiredLeft = centerSrcX - sampleSrcW / 2;
      const desiredTop = centerSrcY - sampleSrcH / 2;
      const desiredRight = desiredLeft + sampleSrcW;
      const desiredBottom = desiredTop + sampleSrcH;

      const clampedLeft = Math.max(0, desiredLeft);
      const clampedTop = Math.max(0, desiredTop);
      const clampedRight = Math.min(srcFullW, desiredRight);
      const clampedBottom = Math.min(srcFullH, desiredBottom);

      const drawSrcW = clampedRight - clampedLeft;
      const drawSrcH = clampedBottom - clampedTop;

      if (drawSrcW > 0 && drawSrcH > 0) {
        const dstX = ((clampedLeft - desiredLeft) / sampleSrcW) * size;
        const dstY = ((clampedTop - desiredTop) / sampleSrcH) * size;
        const dstW = (drawSrcW / sampleSrcW) * size;
        const dstH = (drawSrcH / sampleSrcH) * size;

        ctx.imageSmoothingEnabled = false;
        try {
          ctx.drawImage(
            source,
            clampedLeft,
            clampedTop,
            drawSrcW,
            drawSrcH,
            dstX,
            dstY,
            dstW,
            dstH
          );
        } catch {
          // Cross-origin or transient decode error; fall back to grid below
          this.drawFallbackPattern(ctx, size, state);
        }
      }
    } else {
      this.drawFallbackPattern(ctx, size, state);
    }

    // Crisp 1px crosshair with dark outline for visibility on light or dark desktops
    ctx.save();
    ctx.strokeStyle = "rgba(9, 9, 11, 0.85)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(half - 14, half + 0.5);
    ctx.lineTo(half - 3, half + 0.5);
    ctx.moveTo(half + 3, half + 0.5);
    ctx.lineTo(half + 14, half + 0.5);
    ctx.moveTo(half + 0.5, half - 14);
    ctx.lineTo(half + 0.5, half - 3);
    ctx.moveTo(half + 0.5, half + 3);
    ctx.lineTo(half + 0.5, half + 14);
    ctx.stroke();

    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(half - 14, half + 0.5);
    ctx.lineTo(half - 3, half + 0.5);
    ctx.moveTo(half + 3, half + 0.5);
    ctx.lineTo(half + 14, half + 0.5);
    ctx.moveTo(half + 0.5, half - 14);
    ctx.lineTo(half + 0.5, half - 3);
    ctx.moveTo(half + 0.5, half + 3);
    ctx.lineTo(half + 0.5, half + 14);
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(half - 1, half - 1, 2, 2);
    ctx.restore();
  }

  drawFallbackPattern(ctx, size, state) {
    ctx.fillStyle = "#111827";
    ctx.fillRect(0, 0, size, size);
    const step = 16;
    const ox = -((state.normX * 400) % step);
    const oy = -((state.normY * 400) % step);
    ctx.strokeStyle = "rgba(56, 189, 248, 0.25)";
    ctx.lineWidth = 1;
    for (let x = ox; x < size; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, size);
      ctx.stroke();
    }
    for (let y = oy; y < size; y += step) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y);
      ctx.stroke();
    }
  }

  hide() {
    this.active = false;
    this.lastState = null;
    this.hideContextRing();
    if (!this.overlayEl) return;
    this.overlayEl.hidden = true;
    this.overlayEl.dataset.active = "false";
    this.overlayEl.dataset.flipped = "false";
  }
}
