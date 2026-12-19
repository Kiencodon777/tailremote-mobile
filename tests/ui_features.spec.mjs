import { test, expect } from "@playwright/test";
import { startMockHost } from "../scripts/mock_host.mjs";

function decodeBinaryPacket(bytes) {
  const buf = Uint8Array.from(bytes);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const opcode = dv.getUint8(0);
  if (opcode === 0x01) {
    return {
      opcode,
      kind: "mouse_move",
      modifiers: dv.getUint8(1),
      x: dv.getUint16(2, true),
      y: dv.getUint16(4, true),
      seq: dv.getUint32(6, true),
      length: buf.length,
    };
  }
  if (opcode === 0x02 || opcode === 0x03) {
    return {
      opcode,
      kind: opcode === 0x02 ? "mouse_down" : "mouse_up",
      modifiers: dv.getUint8(1),
      button: dv.getUint8(2),
      x: dv.getUint16(3, true),
      y: dv.getUint16(5, true),
      seq: dv.getUint32(7, true),
      length: buf.length,
    };
  }
  if (opcode === 0x04) {
    return {
      opcode,
      kind: "wheel",
      modifiers: dv.getUint8(1),
      flags: dv.getUint8(2),
      x: dv.getUint16(3, true),
      y: dv.getUint16(5, true),
      dx: dv.getFloat32(7, true),
      dy: dv.getFloat32(11, true),
      length: buf.length,
    };
  }
  if (opcode === 0x05 || opcode === 0x06) {
    const len = dv.getUint8(3);
    const code = new TextDecoder().decode(buf.subarray(4, 4 + len));
    return {
      opcode,
      kind: opcode === 0x05 ? "key_down" : "key_up",
      modifiers: dv.getUint8(1),
      repeat: dv.getUint8(2),
      codeLen: len,
      code,
      length: buf.length,
    };
  }
  return { opcode, length: buf.length };
}

async function attachMockDataChannels(page) {
  await page.evaluate(() => {
    window.__mockSent = [];
    const makeChannel = (name) => ({
      readyState: "open",
      send(payload) {
        if (payload instanceof Uint8Array) {
          window.__mockSent.push({
            channel: name,
            kind: "binary",
            bytes: Array.from(payload),
            ts: performance.now(),
          });
        } else {
          window.__mockSent.push({
            channel: name,
            kind: "text",
            text: String(payload),
            ts: performance.now(),
          });
        }
      },
      close() {},
    });
    window.__tailremote.attachMockChannels(makeChannel("input"), makeChannel("mouse"));
    window.__tailremote.clearSentLog();
  });
}

async function getMockSent(page) {
  return page.evaluate(() => window.__mockSent || []);
}

async function clearMockSent(page) {
  await page.evaluate(() => {
    window.__mockSent = [];
    window.__tailremote.clearSentLog();
  });
}

async function dispatchTouch(page, type, activePoints, changedPoints = activePoints) {
  await page.evaluate(
    ({ type, activePoints, changedPoints }) => {
      const target = document.getElementById("stage");
      const toTouch = (pt) =>
        new Touch({
          identifier: pt.id,
          target,
          clientX: pt.x,
          clientY: pt.y,
          pageX: pt.x,
          pageY: pt.y,
          screenX: pt.x,
          screenY: pt.y,
          radiusX: 8,
          radiusY: 8,
          force: 1,
        });
      const touches = activePoints.map(toTouch);
      const changedTouches = changedPoints.map(toTouch);
      const evt = new TouchEvent(type, {
        touches,
        targetTouches: touches,
        changedTouches,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(evt);
    },
    { type, activePoints, changedPoints }
  );
}

test.describe("TailRemote Mobile UI & WASM Core Features", () => {
  let mockHost;

  test.beforeAll(async () => {
    mockHost = await startMockHost({ vddInstalled: true });
  });

  test.afterAll(async () => {
    await mockHost?.close();
  });

  test.beforeEach(async ({ page }) => {
    await fetch(`${mockHost.baseUrl}/__mock/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vddInstalled: true }),
    });

    await page.addInitScript(() => {
      if (window.visualViewport) {
        const proto = Object.getPrototypeOf(window.visualViewport);
        const origDesc = Object.getOwnPropertyDescriptor(proto, "height");
        let overrideHeight = null;
        window.__setMockVisualViewportHeight = (nextH) => {
          overrideHeight = nextH;
          window.visualViewport.dispatchEvent(new Event("resize"));
        };
        if (origDesc?.get) {
          Object.defineProperty(proto, "height", {
            configurable: true,
            get() {
              return overrideHeight !== null ? overrideHeight : origDesc.get.call(this);
            },
          });
        }
      }
    });
  });

  test("loads real Rust WASM without errors and defaults to Direct Touch with Trackpad toggle", async ({
    page,
  }) => {
    const pageErrors = [];
    const consoleErrors = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);

    const body = page.locator("body");
    await expect(body).toHaveAttribute("data-touch-mode", "direct");
    await expect(body).toHaveClass(/mode-direct/);
    await expect(page.getByTestId("touch-cursor")).toBeHidden();
    await expect(page.getByTestId("mode-toggle")).toHaveText("Direct");

    // Toggle Direct -> Trackpad
    await page.getByTestId("mode-toggle").click();
    await expect(body).toHaveAttribute("data-touch-mode", "trackpad");
    await expect(page.getByTestId("touch-cursor")).toBeVisible();
    await expect(page.getByTestId("mode-toggle")).toHaveText("Trackpad");

    // Toggle Trackpad -> Direct
    await page.getByTestId("mode-toggle").click();
    await expect(body).toHaveAttribute("data-touch-mode", "direct");
    await expect(page.getByTestId("touch-cursor")).toBeHidden();
  });

  test("supports tap, double-tap, and 350ms long-press right click with context ring", async ({
    page,
  }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);
    await attachMockDataChannels(page);

    // 1. Single Tap -> Left Click (0x02/0x03 button=0)
    await dispatchTouch(page, "touchstart", [{ id: 1, x: 195, y: 422 }]);
    await page.waitForTimeout(30);
    await dispatchTouch(page, "touchend", [], [{ id: 1, x: 195, y: 422 }]);

    let sent = await getMockSent(page);
    const tapPackets = sent.map((p) => decodeBinaryPacket(p.bytes));
    expect(tapPackets.length).toBe(2);
    expect(tapPackets[0]).toMatchObject({ opcode: 0x02, button: 0, length: 11 });
    expect(tapPackets[1]).toMatchObject({ opcode: 0x03, button: 0, length: 11 });
    expect(tapPackets[0].x).toBeGreaterThan(30000);
    expect(tapPackets[0].x).toBeLessThan(35500);

    // 2. Double Tap -> two consecutive Left Click down+up pairs within 300ms
    await clearMockSent(page);
    await dispatchTouch(page, "touchstart", [{ id: 2, x: 195, y: 422 }]);
    await dispatchTouch(page, "touchend", [], [{ id: 2, x: 195, y: 422 }]);
    await page.waitForTimeout(60);
    await dispatchTouch(page, "touchstart", [{ id: 3, x: 197, y: 423 }]);
    await dispatchTouch(page, "touchend", [], [{ id: 3, x: 197, y: 423 }]);

    sent = await getMockSent(page);
    const dblPackets = sent.map((p) => decodeBinaryPacket(p.bytes));
    expect(dblPackets.map((p) => [p.opcode, p.button])).toEqual([
      [0x02, 0],
      [0x03, 0],
      [0x02, 0],
      [0x03, 0],
    ]);

    // 3. 350ms Long-Press -> Context Ring visible + Right Click (button=2) on release
    await clearMockSent(page);
    await dispatchTouch(page, "touchstart", [{ id: 4, x: 180, y: 400 }]);
    await page.waitForTimeout(390);
    await expect(page.getByTestId("context-ring")).toBeVisible();
    await expect(page.getByTestId("context-ring")).toHaveAttribute("data-active", "true");

    await dispatchTouch(page, "touchend", [], [{ id: 4, x: 180, y: 400 }]);
    await expect(page.getByTestId("context-ring")).toBeHidden();

    sent = await getMockSent(page);
    const rightClickPackets = sent.map((p) => decodeBinaryPacket(p.bytes));
    expect(rightClickPackets.map((p) => [p.opcode, p.button])).toEqual([
      [0x02, 2],
      [0x03, 2],
    ]);
  });

  test("Precision Loupe 2.5x activates on hold + micro-drag, flips near top, clicks left on release, and cancels on 2nd finger", async ({
    page,
  }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);
    await attachMockDataChannels(page);

    // Hold 350ms -> micro-drag >= 6px
    await dispatchTouch(page, "touchstart", [{ id: 10, x: 200, y: 400 }]);
    await page.waitForTimeout(380);
    await expect(page.getByTestId("context-ring")).toBeVisible();

    await dispatchTouch(page, "touchmove", [{ id: 10, x: 210, y: 404 }]);
    const loupe = page.getByTestId("precision-loupe");
    await expect(loupe).toBeVisible();
    await expect(loupe).toHaveAttribute("data-active", "true");
    await expect(loupe).toHaveAttribute("data-flipped", "false");

    let state = await page.evaluate(() => window.__tailremote.getState());
    expect(state.loupeActive).toBe(true);
    expect(state.loupeState.zoom).toBe(2.5);
    expect(state.loupeState.centerY).toBeCloseTo(404 - 84, 1);

    // Drag near top edge -> loupe flips below finger (+84px)
    await dispatchTouch(page, "touchmove", [{ id: 10, x: 210, y: 60 }]);
    await expect(loupe).toHaveAttribute("data-flipped", "true");
    state = await page.evaluate(() => window.__tailremote.getState());
    expect(state.loupeState.centerY).toBeCloseTo(60 + 84, 1);

    // Release -> pixel-accurate Left Click (button=0) and hides loupe
    await clearMockSent(page);
    await dispatchTouch(page, "touchend", [], [{ id: 10, x: 210, y: 60 }]);
    await expect(loupe).toBeHidden();
    await expect(loupe).toHaveAttribute("data-active", "false");

    const sent = await getMockSent(page);
    const clickPkts = sent.map((p) => decodeBinaryPacket(p.bytes));
    expect(clickPkts.map((p) => [p.opcode, p.button])).toEqual([
      [0x02, 0],
      [0x03, 0],
    ]);

    // 2nd finger down cancels loupe without firing stray click
    await clearMockSent(page);
    await dispatchTouch(page, "touchstart", [{ id: 11, x: 190, y: 420 }]);
    await page.waitForTimeout(380);
    await dispatchTouch(page, "touchmove", [{ id: 11, x: 198, y: 420 }]);
    await expect(loupe).toBeVisible();

    await dispatchTouch(
      page,
      "touchstart",
      [
        { id: 11, x: 198, y: 420 },
        { id: 12, x: 240, y: 420 },
      ],
      [{ id: 12, x: 240, y: 420 }]
    );
    await expect(loupe).toBeHidden();
    await expect(loupe).toHaveAttribute("data-active", "false");

    await dispatchTouch(
      page,
      "touchend",
      [],
      [
        { id: 11, x: 198, y: 420 },
        { id: 12, x: 240, y: 420 },
      ]
    );
    const cancelSent = (await getMockSent(page)).map((p) => decodeBinaryPacket(p.bytes));
    expect(cancelSent.some((p) => p.opcode === 0x02 && p.button === 0)).toBe(false);
  });

  test("2-finger smooth scroll emits 0x04 wheel packets and 2-finger pinch zooms ViewportState", async ({
    page,
  }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);
    await attachMockDataChannels(page);

    // 2-finger scroll (parallel move)
    await dispatchTouch(page, "touchstart", [
      { id: 20, x: 160, y: 400 },
      { id: 21, x: 220, y: 400 },
    ]);
    await dispatchTouch(page, "touchmove", [
      { id: 20, x: 160, y: 360 },
      { id: 21, x: 220, y: 360 },
    ]);
    await dispatchTouch(page, "touchmove", [
      { id: 20, x: 160, y: 330 },
      { id: 21, x: 220, y: 330 },
    ]);
    await dispatchTouch(
      page,
      "touchend",
      [],
      [
        { id: 20, x: 160, y: 330 },
        { id: 21, x: 220, y: 330 },
      ]
    );

    const scrollPkts = (await getMockSent(page)).map((p) => decodeBinaryPacket(p.bytes));
    const wheels = scrollPkts.filter((p) => p.opcode === 0x04);
    expect(wheels.length).toBeGreaterThanOrEqual(1);
    expect(wheels[0].length).toBe(15);
    expect(wheels[0].flags & 0x01).toBe(1);
    expect(wheels[0].dy).toBeGreaterThan(0);

    // 2-finger pinch (spread apart) -> ViewportState scale > 1.2
    const beforeScale = (await page.evaluate(() => window.__tailremote.getState())).scale;
    expect(beforeScale).toBe(1);

    await dispatchTouch(page, "touchstart", [
      { id: 30, x: 165, y: 420 },
      { id: 31, x: 225, y: 420 },
    ]);
    await dispatchTouch(page, "touchmove", [
      { id: 30, x: 120, y: 420 },
      { id: 31, x: 270, y: 420 },
    ]);
    await dispatchTouch(page, "touchmove", [
      { id: 30, x: 90, y: 420 },
      { id: 31, x: 300, y: 420 },
    ]);
    await dispatchTouch(
      page,
      "touchend",
      [],
      [
        { id: 30, x: 90, y: 420 },
        { id: 31, x: 300, y: 420 },
      ]
    );

    const afterScale = (await page.evaluate(() => window.__tailremote.getState())).scale;
    expect(afterScale).toBeGreaterThan(1.5);
  });

  test("Landscape fills 100% edge-to-edge without cursor and Portrait supports /api/displays + 412 + Auto-Pan", async ({
    page,
  }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    // Landscape 844x390
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(page.locator("body")).toHaveClass(/is-landscape/);
    await expect(page.locator("body")).toHaveAttribute("data-orientation", "landscape");
    const stageBox = await page.getByTestId("stage").boundingBox();
    expect(stageBox.width).toBeCloseTo(844, 0);
    expect(stageBox.height).toBeCloseTo(390, 0);
    await expect(page.getByTestId("touch-cursor")).toBeHidden();

    // Portrait 390x844
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator("body")).toHaveClass(/is-portrait/);
    await expect(page.locator("body")).toHaveAttribute("data-orientation", "portrait");

    // 1-Tap Virtual Display -> POST /api/displays with even dimensions matching phone aspect ratio
    await page.getByTestId("virtual-display-btn").click();
    await expect(page.getByTestId("status-banner")).toBeVisible();
    await expect(page.getByTestId("status-banner")).toContainText("Virtual display active");

    const reqLogRes = await fetch(`${mockHost.baseUrl}/__mock/requests`);
    const reqLog = await reqLogRes.json();
    const displayPost = reqLog.requests.find(
      (r) => r.method === "POST" && r.path === "/api/displays"
    );
    expect(displayPost).toBeTruthy();
    expect(displayPost.body.width).toBeGreaterThanOrEqual(640);
    expect(displayPost.body.height).toBeGreaterThan(displayPost.body.width);
    expect(displayPost.body.width % 2).toBe(0);
    expect(displayPost.body.height % 2).toBe(0);

    // 412 vdd-not-installed handling
    await fetch(`${mockHost.baseUrl}/__mock/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vddInstalled: false }),
    });
    await page.getByTestId("virtual-display-btn").click();
    await expect(page.getByTestId("status-banner")).toContainText("412 vdd-not-installed");

    // Portrait Auto-Pan when virtual keyboard shrinks visualViewport
    await page.evaluate(() => {
      window.__tailremote.app.cursorNorm = { x: 0.5, y: 0.95 };
      window.__tailremote.app.viewport.measure();
    });
    const beforeState = await page.evaluate(() => ({
      state: window.__tailremote.getState(),
      transform: document.getElementById("screenFallback").style.transform,
    }));

    await page.evaluate(() => {
      window.__setMockVisualViewportHeight(440);
    });
    await page.waitForTimeout(50);

    const afterState = await page.evaluate(() => ({
      state: window.__tailremote.getState(),
      transform: document.getElementById("screenFallback").style.transform,
      kbVar: document.documentElement.style.getPropertyValue("--kb-inset"),
    }));

    expect(afterState.state.kbInset).toBeGreaterThan(350);
    expect(afterState.state.kbShiftY).toBeGreaterThan(0);
    expect(afterState.state.panY).toBeLessThan(beforeState.state.panY);
    expect(afterState.kbVar).not.toBe("0px");

    // Dismiss keyboard restores panY
    await page.evaluate(() => {
      window.__setMockVisualViewportHeight(844);
    });
    await page.waitForTimeout(50);
    const restored = await page.evaluate(() => window.__tailremote.getState());
    expect(restored.kbInset).toBe(0);
    expect(restored.panY).toBeCloseTo(beforeState.state.panY, 1);
  });

  test("Floating Quick Dock emits exact 0x05/0x06 HID sequences in Desktop and Media/YouTube modes", async ({
    page,
  }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);
    await attachMockDataChannels(page);

    const dock = page.getByTestId("quick-dock");
    await expect(dock).toHaveAttribute("data-open", "false");
    await page.getByTestId("quick-dock-toggle").click();
    await expect(dock).toHaveAttribute("data-open", "true");
    await expect(dock).toHaveAttribute("data-mode", "desktop");

    const singleTapCases = [
      ["dock-key-play-pause", "Space"],
      ["dock-key-vol-down", "AudioVolumeDown"],
      ["dock-key-vol-up", "AudioVolumeUp"],
      ["dock-key-esc", "Escape"],
      ["dock-key-win", "MetaLeft"],
      ["dock-key-enter", "Enter"],
    ];

    for (const [testId, code] of singleTapCases) {
      await clearMockSent(page);
      await page.getByTestId(testId).click();
      const pkts = (await getMockSent(page)).map((p) => decodeBinaryPacket(p.bytes));
      expect(pkts).toEqual([
        expect.objectContaining({ opcode: 0x05, modifiers: 0, code }),
        expect.objectContaining({ opcode: 0x06, modifiers: 0, code }),
      ]);
    }

    const comboCases = [
      ["dock-key-alt-tab", "AltLeft", "Tab", 0x04],
      ["dock-key-ctrl-c", "ControlLeft", "KeyC", 0x02],
      ["dock-key-ctrl-v", "ControlLeft", "KeyV", 0x02],
      ["dock-key-ctrl-w", "ControlLeft", "KeyW", 0x02],
    ];

    for (const [testId, modCode, keyCode, modMask] of comboCases) {
      await clearMockSent(page);
      await page.getByTestId(testId).click();
      const pkts = (await getMockSent(page)).map((p) => decodeBinaryPacket(p.bytes));
      expect(pkts).toEqual([
        expect.objectContaining({ opcode: 0x05, modifiers: modMask, code: modCode }),
        expect.objectContaining({ opcode: 0x05, modifiers: modMask, code: keyCode }),
        expect.objectContaining({ opcode: 0x06, modifiers: modMask, code: keyCode }),
        expect.objectContaining({ opcode: 0x06, modifiers: 0, code: modCode }),
      ]);
    }

    // Switch to Media / YouTube Mode
    await page.getByTestId("quick-dock-media-toggle").click();
    await expect(dock).toHaveAttribute("data-mode", "media");

    const mediaCases = [
      ["dock-media-rew10", "KeyJ"],
      ["dock-media-fwd10", "KeyL"],
      ["dock-media-play-pause", "Space"],
      ["dock-media-vol-down", "AudioVolumeDown"],
      ["dock-media-vol-up", "AudioVolumeUp"],
      ["dock-media-fullscreen", "KeyF"],
    ];

    for (const [testId, code] of mediaCases) {
      await clearMockSent(page);
      await page.getByTestId(testId).click();
      const pkts = (await getMockSent(page)).map((p) => decodeBinaryPacket(p.bytes));
      expect(pkts).toEqual([
        expect.objectContaining({ opcode: 0x05, modifiers: 0, code }),
        expect.objectContaining({ opcode: 0x06, modifiers: 0, code }),
      ]);
    }
  });

  test("Vietnamese Telex/VNI IME bar stays silent mid-composition, normalizes NFD->NFC, and awaits /api/clipboard before Ctrl+V", async ({
    page,
  }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);
    await attachMockDataChannels(page);

    await page.getByTestId("ime-toggle-button").click();
    const imeBar = page.getByTestId("ime-bar");
    await expect(imeBar).toHaveAttribute("data-visible", "true");
    await expect(imeBar).toHaveAttribute("data-delivery-mode", "text");

    // 1. Mid-composition + Backspace must emit ZERO remote packets
    await clearMockSent(page);
    const imeInput = page.getByTestId("ime-input");
    await imeInput.evaluate((el) => {
      el.dispatchEvent(new CompositionEvent("compositionstart", { data: "" }));
      el.value = "Tie";
      el.dispatchEvent(new InputEvent("input", { data: "e", isComposing: true, bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", bubbles: true }));
      el.value = "Tiê";
      el.dispatchEvent(new InputEvent("input", { data: "ê", isComposing: true, bubbles: true }));
      el.dispatchEvent(new CompositionEvent("compositionend", { data: "Tiê" }));
    });
    expect(await getMockSent(page)).toEqual([]);

    // 2. Submit NFD + full Vietnamese diacritic string in Direct Text mode
    const nfdSample = "Tie\u0302\u0301ng Vie\u0323\u0302t co\u0301 da\u0302\u0301u: ăâđêôơư ằắẳẵặ";
    const expectedNfc = "Tiếng Việt có dấu: ăâđêôơư ằắẳẵặ";
    await imeInput.fill(nfdSample);
    await page.getByTestId("ime-send-button").click();

    await expect(imeInput).toHaveValue("");
    const textSent = await getMockSent(page);
    expect(textSent.length).toBe(1);
    expect(textSent[0].channel).toBe("input");
    expect(JSON.parse(textSent[0].text)).toEqual({
      type: "text",
      text: expectedNfc,
    });

    // 3. Clipboard Paste mode: POST /api/clipboard MUST resolve BEFORE Ctrl+V HID frames
    await clearMockSent(page);
    let clipboardResolvedAt = 0;
    await page.route("**/api/clipboard", async (route) => {
      await new Promise((r) => setTimeout(r, 60));
      const resp = await route.fetch();
      clipboardResolvedAt = await page.evaluate(() => performance.now());
      await route.fulfill({ response: resp });
    });

    await page.getByTestId("ime-delivery-mode").click();
    await expect(imeBar).toHaveAttribute("data-delivery-mode", "clipboard");

    await imeInput.fill(nfdSample);
    await page.getByTestId("ime-send-button").click();

    await expect(imeInput).toHaveValue("");
    const clipSent = await getMockSent(page);
    expect(clipSent.length).toBe(4);
    expect(clipSent[0].ts).toBeGreaterThanOrEqual(clipboardResolvedAt);

    const decoded = clipSent.map((p) => decodeBinaryPacket(p.bytes));
    expect(decoded).toEqual([
      expect.objectContaining({ opcode: 0x05, modifiers: 0x02, code: "ControlLeft" }),
      expect.objectContaining({ opcode: 0x05, modifiers: 0x02, code: "KeyV" }),
      expect.objectContaining({ opcode: 0x06, modifiers: 0x02, code: "KeyV" }),
      expect.objectContaining({ opcode: 0x06, modifiers: 0, code: "ControlLeft" }),
    ]);

    const reqRes = await fetch(`${mockHost.baseUrl}/__mock/requests`);
    const reqJson = await reqRes.json();
    expect(reqJson.clipboardHistory.at(-1).text).toBe(expectedNfc);
  });
});
