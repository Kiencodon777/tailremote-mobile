import { MODIFIERS } from "./wasm_bridge.js";

const DESKTOP_KEYS = [
  { id: "play-pause", label: "Play", testId: "dock-key-play-pause", keys: [{ code: "Space" }] },
  { id: "vol-down", label: "Vol -", testId: "dock-key-vol-down", keys: [{ code: "AudioVolumeDown" }] },
  { id: "vol-up", label: "Vol +", testId: "dock-key-vol-up", keys: [{ code: "AudioVolumeUp" }] },
  { id: "esc", label: "Esc", testId: "dock-key-esc", keys: [{ code: "Escape" }] },
  {
    id: "alt-tab",
    label: "Alt+Tab",
    testId: "dock-key-alt-tab",
    combo: { mods: ["AltLeft"], modMask: MODIFIERS.ALT, key: "Tab" },
  },
  {
    id: "ctrl-c",
    label: "Ctrl+C",
    testId: "dock-key-ctrl-c",
    combo: { mods: ["ControlLeft"], modMask: MODIFIERS.CTRL, key: "KeyC" },
  },
  {
    id: "ctrl-v",
    label: "Ctrl+V",
    testId: "dock-key-ctrl-v",
    combo: { mods: ["ControlLeft"], modMask: MODIFIERS.CTRL, key: "KeyV" },
  },
  {
    id: "ctrl-w",
    label: "Ctrl+W",
    testId: "dock-key-ctrl-w",
    combo: { mods: ["ControlLeft"], modMask: MODIFIERS.CTRL, key: "KeyW" },
  },
  { id: "win", label: "Win", testId: "dock-key-win", keys: [{ code: "MetaLeft" }] },
  { id: "enter", label: "Enter", testId: "dock-key-enter", keys: [{ code: "Enter" }] },
];

const MEDIA_KEYS = [
  { id: "rew10", label: "-10s", testId: "dock-media-rew10", keys: [{ code: "KeyJ" }] },
  { id: "fwd10", label: "+10s", testId: "dock-media-fwd10", keys: [{ code: "KeyL" }] },
  { id: "media-play", label: "Play/Pause", testId: "dock-media-play-pause", keys: [{ code: "Space" }] },
  { id: "media-vol-down", label: "Vol -", testId: "dock-media-vol-down", keys: [{ code: "AudioVolumeDown" }] },
  { id: "media-vol-up", label: "Vol +", testId: "dock-media-vol-up", keys: [{ code: "AudioVolumeUp" }] },
  { id: "fullscreen", label: "Fullscreen", testId: "dock-media-fullscreen", keys: [{ code: "KeyF" }] },
];

export class QuickDock {
  constructor({
    dockEl,
    handleEl,
    panelEl,
    keysGridEl,
    modeToggleEl,
    imeToggleEl,
    onKeyTap,
    onKeyCombo,
    onToggleIme,
    onHaptic,
  }) {
    this.dockEl = dockEl;
    this.handleEl = handleEl;
    this.panelEl = panelEl;
    this.keysGridEl = keysGridEl;
    this.modeToggleEl = modeToggleEl;
    this.imeToggleEl = imeToggleEl;
    this.onKeyTap = onKeyTap;
    this.onKeyCombo = onKeyCombo;
    this.onToggleIme = onToggleIme;
    this.onHaptic = onHaptic;

    this.open = false;
    this.mediaMode = false;
    this.swipeStart = null;

    this.bindEvents();
    this.renderKeys();
    this.syncState();
  }

  bindEvents() {
    if (this.handleEl) {
      this.handleEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.toggleOpen();
      });

      this.handleEl.addEventListener(
        "touchstart",
        (e) => {
          if (e.touches.length !== 1) return;
          this.swipeStart = {
            x: e.touches[0].clientX,
            y: e.touches[0].clientY,
          };
        },
        { passive: true }
      );

      this.handleEl.addEventListener(
        "touchend",
        (e) => {
          if (!this.swipeStart || e.changedTouches.length === 0) return;
          const dx = e.changedTouches[0].clientX - this.swipeStart.x;
          this.swipeStart = null;
          if (dx <= -20) {
            this.setOpen(true);
          } else if (dx >= 20) {
            this.setOpen(false);
          }
        },
        { passive: true }
      );
    }

    if (this.modeToggleEl) {
      this.modeToggleEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.setMediaMode(!this.mediaMode);
        this.onHaptic?.("mode_switch");
      });
    }

    if (this.imeToggleEl) {
      this.imeToggleEl.addEventListener("click", (e) => {
        e.stopPropagation();
        this.onToggleIme?.();
        this.onHaptic?.("key_tap");
      });
    }

    // Collapse dock on outside pointerdown/touchstart
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!this.open || !this.dockEl) return;
        if (!this.dockEl.contains(e.target)) {
          this.setOpen(false);
        }
      },
      { passive: true }
    );
  }

  handleEdgeSwipe(clientX, dx) {
    const vw = window.innerWidth || 390;
    if (!this.open && clientX >= vw - 36 && dx <= -24) {
      this.setOpen(true);
      return true;
    }
    if (this.open && dx >= 28) {
      this.setOpen(false);
      return true;
    }
    return false;
  }

  setOpen(next) {
    this.open = Boolean(next);
    this.syncState();
  }

  toggleOpen() {
    this.setOpen(!this.open);
    this.onHaptic?.("mode_switch");
  }

  setMediaMode(next) {
    this.mediaMode = Boolean(next);
    this.renderKeys();
    this.syncState();
  }

  syncState() {
    if (!this.dockEl) return;
    this.dockEl.dataset.open = this.open ? "true" : "false";
    this.dockEl.dataset.mode = this.mediaMode ? "media" : "desktop";
    this.dockEl.classList.toggle("open", this.open);
    this.dockEl.classList.toggle("media-mode", this.mediaMode);

    if (this.panelEl) {
      this.panelEl.hidden = !this.open;
    }
    if (this.handleEl) {
      this.handleEl.setAttribute("aria-expanded", String(this.open));
    }
    if (this.modeToggleEl) {
      this.modeToggleEl.setAttribute("aria-pressed", String(this.mediaMode));
      this.modeToggleEl.textContent = this.mediaMode ? "Desktop" : "Media / YT";
    }
  }

  renderKeys() {
    if (!this.keysGridEl) return;
    const list = this.mediaMode ? MEDIA_KEYS : DESKTOP_KEYS;
    this.keysGridEl.replaceChildren();

    for (const item of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dockKeyBtn";
      btn.dataset.testid = item.testId;
      btn.dataset.keyId = item.id;
      btn.textContent = item.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (item.combo) {
          this.onKeyCombo?.(item.combo.mods, item.combo.key, item.combo.modMask);
        } else if (item.keys) {
          for (const k of item.keys) {
            this.onKeyTap?.(k.code, k.mods || 0);
          }
        }
        this.onHaptic?.("key_tap");
      });
      this.keysGridEl.appendChild(btn);
    }
  }
}
