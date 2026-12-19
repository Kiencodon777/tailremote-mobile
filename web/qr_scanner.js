import { decodeQrRgba } from "./wasm_bridge.js";

/**
 * Cross-platform QR Scanner controller for TailRemote Mobile:
 * - iOS native Tauri: invokes `AVFoundation` camera + photo sheet (`transport.scanNativeQr()`).
 * - Android / Web PWA / Desktop: opens `#qrScannerModal` live camera viewfinder
 *   (`getUserMedia` -> `BarcodeDetector` + pure-Rust WASM `rqrr` `decodeQrRgba`),
 *   and supports direct QR screenshot import (`<input type="file" accept="image/*">`).
 */
export class QrScannerController {
  constructor({
    transport,
    modalEl,
    videoEl,
    statusEl,
    closeBtnEl,
    pickImageBtnEl,
    fileInputEl,
    onResult,
    onError,
  }) {
    this.transport = transport;
    this.modalEl = modalEl;
    this.videoEl = videoEl;
    this.statusEl = statusEl;
    this.closeBtnEl = closeBtnEl;
    this.pickImageBtnEl = pickImageBtnEl;
    this.fileInputEl = fileInputEl;
    this.onResult = onResult;
    this.onError = onError;

    this.stream = null;
    this.scanTimer = null;
    this.scanningFrame = false;
    this.openState = false;
    this.barcodeDetector = null;
    this.canvas = document.createElement("canvas");
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });

    if (typeof window !== "undefined" && typeof window.BarcodeDetector === "function") {
      try {
        this.barcodeDetector = new window.BarcodeDetector({ formats: ["qr_code"] });
      } catch {
        this.barcodeDetector = null;
      }
    }

    this.closeBtnEl?.addEventListener("click", () => this.close());
    this.pickImageBtnEl?.addEventListener("click", () => this.triggerImagePicker());
    this.fileInputEl?.addEventListener("change", (evt) => {
      const file = evt.target?.files?.[0];
      if (evt.target) evt.target.value = "";
      if (file) {
        void this.decodeImageFile(file);
      }
    });
  }

  setStatus(message) {
    if (this.statusEl) {
      this.statusEl.textContent = message;
    }
  }

  triggerImagePicker() {
    this.fileInputEl?.click();
  }

  async open() {
    // 1. Prefer native iOS AVFoundation camera + photo sheet inside Tauri iOS.
    try {
      const nativeRes = await this.transport?.scanNativeQr?.();
      if (nativeRes && nativeRes.supported) {
        if (!nativeRes.cancelled && nativeRes.text) {
          await this.onResult?.(nativeRes.text);
        }
        return;
      }
    } catch {
      // Fall through to in-app Web camera / image QR scanner
    }

    // 2. Web / Android in-app camera modal + image picker fallback.
    this.openState = true;
    if (this.modalEl) this.modalEl.hidden = false;
    this.setStatus("Đang khởi động camera…");
    await this.startWebCamera();
  }

  close() {
    this.openState = false;
    if (this.scanTimer) {
      clearTimeout(this.scanTimer);
      this.scanTimer = null;
    }
    this.scanningFrame = false;
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors
        }
      }
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    if (this.modalEl) {
      this.modalEl.hidden = true;
    }
  }

  async startWebCamera() {
    if (!navigator?.mediaDevices?.getUserMedia) {
      this.setStatus(
        "Trình duyệt không hỗ trợ mở camera trực tiếp. Bấm \"Chọn ảnh QR\" để quét ảnh chụp màn hình."
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      if (!this.openState) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }

      this.stream = stream;
      if (this.videoEl) {
        this.videoEl.srcObject = stream;
        await this.videoEl.play().catch(() => {});
      }
      this.setStatus("Đưa camera vào mã QR trên ứng dụng TailRemote PC");
      this.scheduleNextFrame();
    } catch {
      this.setStatus(
        "Không mở được camera (chưa cấp quyền hoặc không có camera). Bấm \"Chọn ảnh QR\" để đọc ảnh mã QR."
      );
    }
  }

  scheduleNextFrame() {
    if (!this.openState) return;
    this.scanTimer = setTimeout(() => {
      void this.scanCurrentVideoFrame();
    }, 110);
  }

  async scanCurrentVideoFrame() {
    if (!this.openState || this.scanningFrame) return;
    const video = this.videoEl;
    if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      this.scheduleNextFrame();
      return;
    }

    this.scanningFrame = true;
    try {
      const decoded = await this.decodeSource(video, video.videoWidth, video.videoHeight, 640);
      if (decoded && this.openState) {
        this.close();
        await this.onResult?.(decoded);
        return;
      }
    } catch {
      // Ignore single-frame decode errors
    } finally {
      this.scanningFrame = false;
    }

    if (this.openState) {
      this.scheduleNextFrame();
    }
  }

  async decodeSource(source, srcWidth, srcHeight, maxDim = 1024) {
    if (this.barcodeDetector) {
      try {
        const hits = await this.barcodeDetector.detect(source);
        const match = hits?.find((item) => typeof item?.rawValue === "string" && item.rawValue.trim());
        if (match) return match.rawValue.trim();
      } catch {
        // Fall through to Rust WASM rqrr decoder
      }
    }

    if (!this.ctx || !srcWidth || !srcHeight) return null;
    const scale = Math.min(1, maxDim / Math.max(srcWidth, srcHeight));
    const w = Math.max(1, Math.round(srcWidth * scale));
    const h = Math.max(1, Math.round(srcHeight * scale));
    this.canvas.width = w;
    this.canvas.height = h;
    this.ctx.drawImage(source, 0, 0, w, h);
    const imgData = this.ctx.getImageData(0, 0, w, h);

    const wasmDecoded = decodeQrRgba(w, h, imgData.data);
    if (wasmDecoded) return wasmDecoded;

    if (typeof this.transport?.decodeQrRgbaNative === "function") {
      try {
        const nativeDecoded = await this.transport.decodeQrRgbaNative(w, h, imgData.data);
        if (nativeDecoded) return nativeDecoded;
      } catch {
        // Ignore native decode error
      }
    }

    return null;
  }

  async decodeImageFile(file) {
    try {
      const bitmapOrImg = await this.loadImageSource(file);
      const width = bitmapOrImg.width || bitmapOrImg.naturalWidth;
      const height = bitmapOrImg.height || bitmapOrImg.naturalHeight;
      try {
        const decoded = await this.decodeSource(bitmapOrImg, width, height, 1024);
        if (decoded) {
          this.close();
          await this.onResult?.(decoded);
        } else {
          const msg = "Không tìm thấy mã QR trong ảnh đã chọn. Hãy chọn ảnh rõ nét hơn.";
          this.setStatus(msg);
          this.onError?.(msg);
        }
      } finally {
        if (typeof bitmapOrImg.close === "function") {
          bitmapOrImg.close();
        }
      }
    } catch {
      const msg = "Không thể đọc tệp ảnh QR đã chọn.";
      this.setStatus(msg);
      this.onError?.(msg);
    }
  }

  loadImageSource(file) {
    if (typeof createImageBitmap === "function") {
      return createImageBitmap(file).catch(() => this.loadViaHtmlImage(file));
    }
    return this.loadViaHtmlImage(file);
  }

  loadViaHtmlImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = (err) => {
        URL.revokeObjectURL(url);
        reject(err);
      };
      img.src = url;
    });
  }
}
