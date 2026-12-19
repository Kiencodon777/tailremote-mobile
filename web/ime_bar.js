import { MODIFIERS, normalizeNfc } from "./wasm_bridge.js";

export class ImeBar {
  constructor({
    barEl,
    inputEl,
    sendBtnEl,
    modeBtnEl,
    autoWordBtnEl,
    closeBtnEl,
    toggleBtnEl,
    onSendText,
    onClipboardPaste,
    onLayoutChange,
    onHaptic,
  }) {
    this.barEl = barEl;
    this.inputEl = inputEl;
    this.sendBtnEl = sendBtnEl;
    this.modeBtnEl = modeBtnEl;
    this.autoWordBtnEl = autoWordBtnEl;
    this.closeBtnEl = closeBtnEl;
    this.toggleBtnEl = toggleBtnEl;
    this.onSendText = onSendText;
    this.onClipboardPaste = onClipboardPaste;
    this.onLayoutChange = onLayoutChange;
    this.onHaptic = onHaptic;

    this.visible = false;
    this.composing = false;
    this.deliveryMode = "text"; // "text" | "clipboard"
    this.autoWord = false;
    this.sending = false;

    this.bindEvents();
    this.syncState();
  }

  bindEvents() {
    if (this.toggleBtnEl) {
      this.toggleBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.setVisible(!this.visible, { focus: !this.visible });
        this.onHaptic?.("mode_switch");
      });
    }

    if (this.closeBtnEl) {
      this.closeBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.setVisible(false);
      });
    }

    if (this.modeBtnEl) {
      this.modeBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.deliveryMode = this.deliveryMode === "text" ? "clipboard" : "text";
        this.syncState();
        this.onHaptic?.("mode_switch");
      });
    }

    if (this.autoWordBtnEl) {
      this.autoWordBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.autoWord = !this.autoWord;
        this.syncState();
      });
    }

    if (this.sendBtnEl) {
      this.sendBtnEl.addEventListener("click", (e) => {
        e.stopPropagation();
        void this.submit();
      });
    }

    if (this.barEl) {
      for (const evtName of ["pointerdown", "touchstart", "touchend", "mousedown", "click"]) {
        this.barEl.addEventListener(evtName, (e) => {
          e.stopPropagation();
        });
      }
    }

    if (this.inputEl) {
      this.inputEl.addEventListener("compositionstart", () => {
        this.composing = true;
        this.barEl?.setAttribute("data-composing", "true");
      });

      this.inputEl.addEventListener("compositionend", () => {
        this.composing = false;
        this.barEl?.setAttribute("data-composing", "false");
        // Intentionally do NOT auto-send on compositionend by default (iOS/Android Telex/VNI safety).
      });

      // Never intercept Backspace/Delete or intermediate keys as remote HID packets.
      for (const evtName of ["keydown", "keyup", "keypress", "beforeinput"]) {
        this.inputEl.addEventListener(evtName, (e) => {
          e.stopPropagation();
          if (
            evtName === "keydown" &&
            e.key === "Enter" &&
            !e.shiftKey &&
            !e.isComposing &&
            !this.composing
          ) {
            e.preventDefault();
            void this.submit();
          }
        });
      }

      this.inputEl.addEventListener("input", (e) => {
        e.stopPropagation();
        if (
          this.autoWord &&
          !e.isComposing &&
          !this.composing &&
          this.inputEl.value.endsWith(" ") &&
          this.inputEl.value.trim().length > 0
        ) {
          void this.submit();
        }
      });

      this.inputEl.addEventListener("focus", () => {
        this.onLayoutChange?.();
      });

      this.inputEl.addEventListener("blur", () => {
        this.onLayoutChange?.();
      });
    }
  }

  setVisible(next, { focus = false } = {}) {
    this.visible = Boolean(next);
    this.syncState();
    if (this.visible && focus && this.inputEl) {
      this.inputEl.focus({ preventScroll: true });
    } else if (!this.visible && this.inputEl) {
      this.inputEl.blur();
    }
    this.onLayoutChange?.();
  }

  syncState() {
    if (this.barEl) {
      this.barEl.hidden = !this.visible;
      this.barEl.dataset.visible = this.visible ? "true" : "false";
      this.barEl.dataset.deliveryMode = this.deliveryMode;
    }
    if (this.toggleBtnEl) {
      this.toggleBtnEl.setAttribute("aria-pressed", String(this.visible));
    }
    if (this.modeBtnEl) {
      this.modeBtnEl.textContent = this.deliveryMode === "clipboard" ? "Clip+Paste" : "Direct Text";
      this.modeBtnEl.dataset.mode = this.deliveryMode;
    }
    if (this.autoWordBtnEl) {
      this.autoWordBtnEl.setAttribute("aria-pressed", String(this.autoWord));
    }
  }

  getOccupiedHeight() {
    if (!this.visible || !this.barEl) return 0;
    return this.barEl.getBoundingClientRect().height || 0;
  }

  async submit() {
    if (!this.inputEl || this.sending) return false;
    const raw = this.inputEl.value;
    if (!raw || raw.length === 0) return false;

    const normalized = normalizeNfc(raw);
    if (!normalized) return false;

    this.sending = true;
    try {
      if (this.deliveryMode === "clipboard") {
        await this.onClipboardPaste?.(normalized, MODIFIERS.CTRL);
      } else {
        await this.onSendText?.(normalized);
      }
      this.inputEl.value = "";
      this.onHaptic?.("key_tap");
      return true;
    } finally {
      this.sending = false;
    }
  }
}
