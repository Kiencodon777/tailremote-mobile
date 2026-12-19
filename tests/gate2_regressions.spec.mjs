import { test, expect } from "@playwright/test";
import { startMockHost } from "../scripts/mock_host.mjs";

test.describe("Gate 2 Regression Probes", () => {
  let mockHost;

  test.beforeAll(async () => {
    mockHost = await startMockHost({ vddInstalled: true });
  });

  test.afterAll(async () => {
    await mockHost?.close();
  });

  test.beforeEach(async () => {
    await fetch(`${mockHost.baseUrl}/__mock/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vddInstalled: true }),
    });
  });

  test("off-center pinch-zoom keeps focal point anchored under WASM ViewportState", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    const before = await page.evaluate(() => ({
      frameRect: window.__tailremote.app.viewport.frameRect,
      scale: window.__tailremote.getState().scale,
    }));
    const anchorX = 300;
    const anchorY = 480;
    const uBefore = (anchorX - before.frameRect.left) / before.frameRect.width;

    // 2-finger pinch centered at (300, 480) expanding span 60 -> 180 (3x)
    await page.evaluate(
      ({ anchorX, anchorY }) => {
        const target = document.getElementById("stage");
        const mk = (id, x, y) =>
          new Touch({
            identifier: id,
            target,
            clientX: x,
            clientY: y,
            pageX: x,
            pageY: y,
            screenX: x,
            screenY: y,
          });
        const tStart = [mk(1, anchorX - 30, anchorY), mk(2, anchorX + 30, anchorY)];
        target.dispatchEvent(
          new TouchEvent("touchstart", {
            touches: tStart,
            targetTouches: tStart,
            changedTouches: tStart,
            bubbles: true,
            cancelable: true,
          })
        );
        const tMove = [mk(1, anchorX - 90, anchorY), mk(2, anchorX + 90, anchorY)];
        target.dispatchEvent(
          new TouchEvent("touchmove", {
            touches: tMove,
            targetTouches: tMove,
            changedTouches: tMove,
            bubbles: true,
            cancelable: true,
          })
        );
        target.dispatchEvent(
          new TouchEvent("touchend", {
            touches: [],
            targetTouches: [],
            changedTouches: tMove,
            bubbles: true,
            cancelable: true,
          })
        );
      },
      { anchorX, anchorY }
    );

    const after = await page.evaluate(() => ({
      frameRect: window.__tailremote.app.viewport.frameRect,
      scale: window.__tailremote.getState().scale,
    }));
    expect(after.scale).toBeCloseTo(3.0, 2);
    const uAfter = (anchorX - after.frameRect.left) / after.frameRect.width;
    expect(uAfter).toBeCloseTo(uBefore, 2);
  });

  test("repeated Virtual Display tap resizes existing virtual display via /api/displays/{id}/mode", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.evaluate((url) => {
      window.__tailremote.app.transport.setBaseUrl(url);
      return window.__tailremote.app.connect();
    }, mockHost.baseUrl);

    // 1st click in Portrait -> POST /api/displays
    await page.getByTestId("virtual-display-btn").click();
    await expect(page.getByTestId("status-banner")).toContainText("Virtual display active");

    // Rotate to Landscape and click again -> must resize existing VDD1 via /api/displays/VDD1/mode
    await page.setViewportSize({ width: 844, height: 390 });
    await page.getByTestId("virtual-display-btn").click();
    await expect(page.getByTestId("status-banner")).toContainText("Virtual display active (1688×780)");

    const reqRes = await fetch(`${mockHost.baseUrl}/__mock/requests`);
    const reqJson = await reqRes.json();
    const creates = reqJson.requests.filter(
      (r) => r.method === "POST" && r.path === "/api/displays"
    );
    const resizes = reqJson.requests.filter(
      (r) => r.method === "POST" && /^\/api\/displays\/[^/]+\/mode$/.test(r.path)
    );
    expect(creates.length).toBe(1);
    expect(resizes.length).toBe(1);
  });

  test("WasmGestureEngine preserves HapticKind (mode_switch and loupe_activate) instead of defaulting to right_click", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.evaluate(() => {
      window.__haptics = [];
      const orig = window.__tailremote.app.transport.triggerHaptic.bind(
        window.__tailremote.app.transport
      );
      window.__tailremote.app.transport.triggerHaptic = async (kind) => {
        window.__haptics.push(kind);
        return orig(kind);
      };
    });

    // 1. Mode toggle should dispatch "mode_switch"
    await page.getByTestId("mode-toggle").click();
    await page.getByTestId("mode-toggle").click();
    const modeHaptics = await page.evaluate(() => window.__haptics.splice(0));
    expect(modeHaptics).toEqual(["mode_switch", "mode_switch"]);

    // 2. Hold 350ms -> "right_click", then micro-drag -> "loupe_activate"
    await page.evaluate(() => {
      const target = document.getElementById("stage");
      const mk = (x, y) =>
        new Touch({ identifier: 1, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y });
      const t0 = [mk(200, 400)];
      target.dispatchEvent(new TouchEvent("touchstart", { touches: t0, targetTouches: t0, changedTouches: t0, bubbles: true, cancelable: true }));
    });
    await page.waitForTimeout(380);
    await page.evaluate(() => {
      const target = document.getElementById("stage");
      const mk = (x, y) =>
        new Touch({ identifier: 1, target, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y });
      const t1 = [mk(210, 404)];
      target.dispatchEvent(new TouchEvent("touchmove", { touches: t1, targetTouches: t1, changedTouches: t1, bubbles: true, cancelable: true }));
      target.dispatchEvent(new TouchEvent("touchend", { touches: [], targetTouches: [], changedTouches: t1, bubbles: true, cancelable: true }));
    });

    const loupeHaptics = await page.evaluate(() => window.__haptics);
    expect(loupeHaptics).toEqual(["right_click", "loupe_activate"]);
  });
});
