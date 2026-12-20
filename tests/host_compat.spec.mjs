import { test, expect } from "@playwright/test";
import { startMockHost } from "../scripts/mock_host.mjs";
import { generateQrPngBuffer } from "./qr_test_helper.mjs";

const LIVE_HOST_URL = "https://vietkien.tailccfb79.ts.net:7443";

test.describe("TailRemote v2.3.0 Host Compatibility & Auth/Session Flow", () => {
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

  test("enforces strict HostAuth.cpp Origin checks with zero ACAO headers", async () => {
    const statusRes = await fetch(`${mockHost.baseUrl}/api/status`);
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers.get("access-control-allow-origin")).toBeNull();
    const statusJson = await statusRes.json();
    expect(statusJson.platform).toBe("windows");
    expect(statusJson.codecs).toEqual(expect.arrayContaining(["H265", "H264"]));
    expect(statusJson.virtualDisplays).toBe(true);

    // Missing Origin on POST -> 403
    const noOriginRes = await fetch(`${mockHost.baseUrl}/api/clipboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "blocked" }),
    });
    expect(noOriginRes.status).toBe(403);

    // Mismatched Origin on POST -> 403
    const badOriginRes = await fetch(`${mockHost.baseUrl}/api/clipboard`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ text: "blocked" }),
    });
    expect(badOriginRes.status).toBe(403);

    // Matching Origin on POST -> 200 and GET /api/clipboard reflects update
    const okPost = await fetch(`${mockHost.baseUrl}/api/clipboard`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: mockHost.baseUrl,
      },
      body: JSON.stringify({ text: "Xin chào TailRemote" }),
    });
    expect(okPost.status).toBe(200);

    const okGet = await fetch(`${mockHost.baseUrl}/api/clipboard`);
    expect(okGet.status).toBe(200);
    expect(await okGet.json()).toEqual({ text: "Xin chào TailRemote" });
  });

  test("handles 401 passcode authentication and tr_direct cookie flow in browser UI", async ({
    page,
  }) => {
    await fetch(`${mockHost.baseUrl}/__mock/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requireAuth: true, passcode: "998877" }),
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await expect(page.getByTestId("connection-panel")).toBeVisible();
    await page.getByTestId("host-url-input").fill(mockHost.baseUrl);
    await page.getByTestId("connect-submit").click();

    await expect(page.getByTestId("auth-form")).toBeVisible();
    await expect(page.getByTestId("conn-badge")).toHaveAttribute("data-state", "error");

    // Wrong passcode -> shows auth error
    await page.getByTestId("auth-token-input").fill("000000");
    await page.getByTestId("auth-submit").click();
    await expect(page.getByTestId("auth-error")).toBeVisible();

    // Valid passcode -> sets tr_direct cookie and completes session negotiation
    await page.getByTestId("auth-token-input").fill("998877");
    await page.getByTestId("auth-submit").click();

    await expect(page.getByTestId("connection-panel")).toBeHidden();
    await expect(page.getByTestId("conn-badge")).toHaveAttribute("data-state", "connected");
  });

  test("handles 409 reverse-control conflict and switchDirection recovery in browser UI", async ({
    page,
  }) => {
    await fetch(`${mockHost.baseUrl}/__mock/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reverseControl: true }),
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await page.getByTestId("host-url-input").fill(mockHost.baseUrl);
    await page.getByTestId("connect-submit").click();

    await expect(page.getByTestId("reverse-control-box")).toBeVisible();
    await page.getByTestId("switch-direction-btn").click();

    await expect(page.getByTestId("connection-panel")).toBeHidden();
    await expect(page.getByTestId("conn-badge")).toHaveAttribute("data-state", "connected");

    const reqRes = await fetch(`${mockHost.baseUrl}/__mock/requests`);
    const reqJson = await reqRes.json();
    const offers = reqJson.requests.filter(
      (r) => r.method === "POST" && r.path === "/api/offer"
    );
    expect(offers.length).toBe(2);
    expect(Boolean(offers[0].body.switchDirection)).toBe(false);
    expect(offers[1].body.switchDirection).toBe(true);
  });

  test("verifies full session, /api/displays lifecycle, modes, and 412 vdd-not-installed", async () => {
    const headers = {
      "Content-Type": "application/json",
      Origin: mockHost.baseUrl,
    };

    // 1. Create virtual display
    const createDispRes = await fetch(`${mockHost.baseUrl}/api/displays`, {
      method: "POST",
      headers,
      body: JSON.stringify({ width: 780, height: 1688, hiDPI: false }),
    });
    expect(createDispRes.status).toBe(200);
    const vdd = await createDispRes.json();
    expect(vdd.isVirtual).toBe(true);
    expect(vdd.width).toBe(780);
    expect(vdd.height).toBe(1688);

    // 2. Modes probe
    const modesRes = await fetch(
      `${mockHost.baseUrl}/api/displays/${encodeURIComponent(vdd.id)}/modes`
    );
    expect(modesRes.status).toBe(200);
    const modes = await modesRes.json();
    expect(Array.isArray(modes)).toBe(true);
    expect(modes.length).toBeGreaterThan(0);

    // 3. Session offer + switch display + stats + resize + delete
    const offerRes = await fetch(`${mockHost.baseUrl}/api/offer`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        sdp: "v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n",
        displayID: "DISPLAY1",
        fps: 60,
        audio: true,
        showCursor: false,
        clientId: "compat-test-client",
      }),
    });
    expect(offerRes.status).toBe(200);
    const { sessionID } = await offerRes.json();
    expect(typeof sessionID).toBe("string");

    const switchRes = await fetch(
      `${mockHost.baseUrl}/api/sessions/${encodeURIComponent(sessionID)}/display`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ displayId: vdd.id, fps: 60, showCursor: false }),
      }
    );
    expect(switchRes.status).toBe(200);

    const resizeRes = await fetch(
      `${mockHost.baseUrl}/api/displays/${encodeURIComponent(vdd.id)}/mode`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ width: 840, height: 1820, sessionID }),
      }
    );
    expect(resizeRes.status).toBe(200);
    const resized = await resizeRes.json();
    expect(resized.width).toBe(840);
    expect(resized.height).toBe(1820);

    const statsRes = await fetch(
      `${mockHost.baseUrl}/api/sessions/${encodeURIComponent(sessionID)}/stats`
    );
    expect(statsRes.status).toBe(200);
    const stats = await statsRes.json();
    expect(stats.frameWidth).toBe(840);
    expect(stats.frameHeight).toBe(1820);

    const delDispRes = await fetch(
      `${mockHost.baseUrl}/api/displays/${encodeURIComponent(vdd.id)}`,
      { method: "DELETE", headers: { Origin: mockHost.baseUrl } }
    );
    expect(delDispRes.status).toBe(200);

    const delSessRes = await fetch(
      `${mockHost.baseUrl}/api/sessions/${encodeURIComponent(sessionID)}`,
      { method: "DELETE", headers: { Origin: mockHost.baseUrl } }
    );
    expect(delSessRes.status).toBe(200);

    // 4. 412 vdd-not-installed
    const vddMissingRes = await fetch(`${mockHost.baseUrl}/api/displays`, {
      method: "POST",
      headers: { ...headers, "x-mock-vdd-missing": "1" },
      body: JSON.stringify({ width: 780, height: 1688, hiDPI: false }),
    });
    expect(vddMissingRes.status).toBe(412);
    const vddErr = await vddMissingRes.json();
    expect(vddErr.code).toBe("vdd-not-installed");
  });

  test("read-only live TailRemote v2.3.0 host probe (skips gracefully if offline)", async () => {
    let statusRes;
    try {
      statusRes = await fetch(`${LIVE_HOST_URL}/api/status`, {
        signal: AbortSignal.timeout(4000),
      });
    } catch (err) {
      test.skip(true, `Live host ${LIVE_HOST_URL} unreachable: ${err?.message || err}`);
      return;
    }

    if (!statusRes.ok) {
      test.skip(true, `Live host returned HTTP ${statusRes.status}`);
      return;
    }

    expect(statusRes.headers.get("access-control-allow-origin")).toBeNull();
    const status = await statusRes.json();
    expect(status.platform).toBe("windows");
    expect(status.codecs).toEqual(expect.arrayContaining(["H264", "H265"]));
    expect(Array.isArray(status.displays)).toBe(true);
    expect(status.displays.length).toBeGreaterThan(0);
    expect(status.virtualDisplays).toBe(true);

    const firstDisplayId = status.displays[0].id;
    const modesRes = await fetch(
      `${LIVE_HOST_URL}/api/displays/${encodeURIComponent(firstDisplayId)}/modes`,
      { signal: AbortSignal.timeout(4000) }
    );
    expect(modesRes.status).toBe(200);
    const modes = await modesRes.json();
    expect(Array.isArray(modes)).toBe(true);
    expect(modes.length).toBeGreaterThan(0);
    expect(typeof modes[0].width).toBe("number");
    expect(typeof modes[0].height).toBe("number");
  });

  test("scans Direct LAN QR PNG via Rust WASM, auto-authenticates ?token=, and connects", async ({
    page,
  }) => {
    await fetch(`${mockHost.baseUrl}/__mock/state`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requireAuth: true, passcode: "qr_secret_123" }),
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await expect(page.getByTestId("connection-panel")).toBeVisible();
    await page.getByTestId("host-url-input").fill("");

    const qrPng = generateQrPngBuffer(`${mockHost.baseUrl}/?token=qr_secret_123`);
    await page.getByTestId("qr-file-input").setInputFiles({
      name: "tailremote-direct-qr.png",
      mimeType: "image/png",
      buffer: qrPng,
    });

    await expect(page.getByTestId("host-url-input")).toHaveValue(mockHost.baseUrl);
    await expect(page.getByTestId("connection-panel")).toBeHidden();
    await expect(page.getByTestId("conn-badge")).toHaveAttribute("data-state", "connected");
    await expect(page.getByTestId("host-sessions-info")).toContainText("VietKien-Mock");

    const reqRes = await fetch(`${mockHost.baseUrl}/__mock/requests`);
    const reqJson = await reqRes.json();
    const authCall = reqJson.requests.find((r) => r.method === "POST" && r.path === "/api/auth");
    expect(authCall).toBeTruthy();
    expect(authCall.body.token).toBe("qr_secret_123");
    const offerCall = reqJson.requests.find((r) => r.method === "POST" && r.path === "/api/offer");
    expect(offerCall).toBeTruthy();
    expect(offerCall.body.sdp).toContain("stereo=1");
  });

  test("retires superseded session via DELETE /api/sessions/{id} on overlapping connect() calls", async ({
    page,
  }) => {
    let offerIndex = 0;
    await page.route("**/api/offer", async (route) => {
      offerIndex += 1;
      if (offerIndex === 1) {
        // Trigger second connect() strictly while Attempt 1's /api/offer is in-flight
        void page.evaluate(() => {
          void window.__tailremote.app.connect();
        });
        await new Promise((r) => setTimeout(r, 200));
      }
      await route.continue();
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await page.getByTestId("host-url-input").fill(mockHost.baseUrl);

    await page.evaluate(() => {
      window.__tailremote.app.transport.setBaseUrl(window.location.origin);
      return window.__tailremote.app.connect();
    });

    await expect(page.getByTestId("connection-panel")).toBeHidden();
    await expect(page.getByTestId("conn-badge")).toHaveAttribute("data-state", "connected");
    await expect(page.getByTestId("connection-notice")).toBeHidden();

    await expect
      .poll(async () => {
        const res = await fetch(`${mockHost.baseUrl}/__mock/requests`);
        const json = await res.json();
        return {
          deletes: json.requests.filter(
            (r) => r.method === "DELETE" && r.path.startsWith("/api/sessions/")
          ).length,
          active: json.sessions.length,
        };
      })
      .toEqual({ deletes: 1, active: 1 });
  });

  test("recovers from first setRemoteDescription InvalidStateError via DELETE + H264/no-audio retry", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const origSetRemote = RTCPeerConnection.prototype.setRemoteDescription;
      let calls = 0;
      RTCPeerConnection.prototype.setRemoteDescription = async function (...args) {
        calls += 1;
        if (calls === 1) {
          throw new DOMException("The object is in an invalid state.", "InvalidStateError");
        }
        return origSetRemote.apply(this, args);
      };
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await page.getByTestId("host-url-input").fill(mockHost.baseUrl);
    await page.getByTestId("connect-submit").click();

    await expect(page.getByTestId("connection-panel")).toBeHidden();
    await expect(page.getByTestId("conn-badge")).toHaveAttribute("data-state", "connected");

    const reqRes = await fetch(`${mockHost.baseUrl}/__mock/requests`);
    const reqJson = await reqRes.json();
    const offers = reqJson.requests.filter((r) => r.method === "POST" && r.path === "/api/offer");
    const deletes = reqJson.requests.filter(
      (r) => r.method === "DELETE" && r.path.startsWith("/api/sessions/")
    );
    expect(offers.length).toBe(2);
    expect(offers[0].body.audio).toBe(true);
    expect(offers[1].body.audio).toBe(false);
    expect(offers[1].body.codec).toBe("H264");
    expect(deletes.length).toBeGreaterThanOrEqual(1);
    expect(reqJson.sessions.length).toBe(1);
  });

  test("renders active host session count in host-sessions-info badge", async ({ page }) => {
    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await page.evaluate(() => {
      window.__tailremote.setMockHostStatus({
        name: "VietKien",
        connections: 2,
        displays: [{ id: "DISPLAY1", primary: true }],
      });
    });

    await expect(page.getByTestId("host-sessions-info")).toBeVisible();
    await expect(page.getByTestId("host-sessions-info")).toContainText("VietKien");
    await expect(page.getByTestId("host-sessions-info")).toContainText("2");
  });

  test("surfaces raw Tauri Rust Err(String) messages instead of swallowing them", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = {
        invoke: async (cmd) => {
          if (cmd === "api_request") {
            throw "Không thể kết nối tới vietkien.tailccfb79.ts.net qua Tailscale. (No route to host)";
          }
          return null;
        },
      };
    });

    await page.goto(`${mockHost.baseUrl}/?stage=1`);
    await page.waitForFunction(() => window.__tailremote?.getState().wasmLoaded === true);

    await page.getByTestId("host-settings-btn").click();
    await page.getByTestId("host-url-input").fill("https://vietkien.tailccfb79.ts.net:7443");
    await page.getByTestId("connect-submit").click();

    await expect(page.getByTestId("connection-notice")).toBeVisible();
    await expect(page.getByTestId("connection-notice")).toContainText("No route to host");
    await expect(page.getByTestId("connection-notice")).not.toContainText(
      "Could not connect to TailRemote host."
    );
  });
});
