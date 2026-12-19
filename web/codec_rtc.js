/**
 * WebRTC SDP & Codec Negotiation Helpers for TailRemote Mobile.
 *
 * Mirrors TailRemote v2.3.0 Web client (`C:\Program Files\TailRemote\Web\app.js`):
 * - Preferred codec ordering via `RTCRtpTransceiver.setCodecPreferences`
 * - H.264 / H.265 MediaCapabilities level upgrades
 * - Opus `stereo=1` SDP `a=fmtp` injection (matches `tailrtc`'s `stereo=1;sprop-stereo=1` answer)
 * - Resilient `setLocalDescription` candidate fallback (`InvalidModificationError` safe)
 * - Mobile hardware decoder resolution caps (`maxWidth` / `maxHeight`)
 */

const H264_LEVELS = [
  [31, 3600, 108000],
  [32, 5120, 216000],
  [40, 8192, 245760],
  [42, 8704, 522240],
  [50, 22080, 589824],
  [51, 36864, 983040],
  [52, 36864, 2073600],
];

const HEVC_LEVELS = [
  [30, 36864, 552960],
  [60, 122880, 3686400],
  [63, 245760, 7372800],
  [90, 552960, 16588800],
  [93, 983040, 33177600],
  [120, 2228224, 66846720],
  [123, 2228224, 133693440],
  [150, 8912896, 267386880],
  [153, 8912896, 534773760],
  [156, 8912896, 1069547520],
];

const MC_CACHE_KEY = "tr.mc.v1";

function normalizeCodecName(mimeOrName) {
  return String(mimeOrName || "")
    .replace(/^video\//i, "")
    .replaceAll(".", "")
    .toUpperCase();
}

function clampToLevel(width, height, fps, blockSize, maxBlocks, maxBlocksPerSec, maxDim = Infinity) {
  const w0 = Math.max(2, Math.floor(width / 2) * 2);
  const h0 = Math.max(2, Math.floor(height / 2) * 2);
  const maxFrameBlocks = Math.min(maxBlocks, Math.floor(maxBlocksPerSec / Math.max(1, fps)));
  const fits = (w, h) =>
    Math.ceil(w / blockSize) * Math.ceil(h / blockSize) <= maxFrameBlocks &&
    Math.max(w, h) <= maxDim;
  if (fits(w0, h0)) return [w0, h0];
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 32; i++) {
    const mid = (lo + hi) / 2;
    const w = Math.max(2, Math.floor((w0 * mid) / 2) * 2);
    const h = Math.max(2, Math.floor((h0 * mid) / 2) * 2);
    if (fits(w, h)) lo = mid;
    else hi = mid;
  }
  return [
    Math.max(2, Math.floor((w0 * lo) / 2) * 2),
    Math.max(2, Math.floor((h0 * lo) / 2) * 2),
  ];
}

function readMcCache() {
  try {
    const raw = localStorage.getItem(MC_CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.ua === navigator.userAgent && parsed.map && typeof parsed.map === "object") {
        return parsed;
      }
    }
  } catch {
    // Ignore storage errors
  }
  return { ua: typeof navigator !== "undefined" ? navigator.userAgent : "", map: {} };
}

async function queryDecodingInfo(key, videoCfg, predicate) {
  const cache = readMcCache();
  if (typeof cache.map[key] === "boolean") return cache.map[key];
  if (!navigator?.mediaCapabilities?.decodingInfo) return false;
  const res = await navigator.mediaCapabilities
    .decodingInfo({ type: "webrtc", video: videoCfg })
    .catch(() => null);
  if (!res) return false;
  const ok = Boolean(predicate(res));
  try {
    const fresh = readMcCache();
    fresh.map[key] = ok;
    localStorage.setItem(MC_CACHE_KEY, JSON.stringify(fresh));
  } catch {
    // Ignore storage errors
  }
  return ok;
}

export function hasHevcProfile(codecs, profileId = "1") {
  for (const codec of codecs || []) {
    if (String(codec?.mimeType || "").toLowerCase() !== "video/h265") continue;
    const fmtp = new Map(
      String(codec.sdpFmtpLine || "")
        .toLowerCase()
        .split(";")
        .map((kv) => kv.trim().split("="))
    );
    if (
      (fmtp.get("profile-id") ?? "1") === profileId &&
      (fmtp.get("tier-flag") ?? "0") === "0" &&
      (fmtp.get("tx-mode") ?? "srst") === "srst"
    ) {
      return true;
    }
  }
  return false;
}

export function sortVideoCodecs(codecs, targetCodec, preferHevc = false, hdr = false) {
  const target = normalizeCodecName(targetCodec);
  const rank = (codec) => {
    const name = normalizeCodecName(codec?.mimeType);
    if (name !== target) {
      return (preferHevc || hdr) && name === "H264" ? 2 : 3;
    }
    const fmtp = String(codec?.sdpFmtpLine || "").toLowerCase();
    if (target === "H265" && hdr) {
      return /(?:^|;)\s*profile-id=2(?:$|;)/.test(fmtp) ? 0 : 1;
    }
    if (target === "H264" && fmtp.includes("profile-level-id=6400") && fmtp.includes("packetization-mode=1")) {
      return 0;
    }
    return 1;
  };
  return [...(codecs || [])].sort((a, b) => rank(a) - rank(b));
}

async function resolveHevcLevel(displaySize, fps, powerEfficient = true, profileId = 1) {
  if (!navigator?.mediaCapabilities?.decodingInfo) return null;
  const { pixelWidth, pixelHeight } = displaySize;
  const area = pixelWidth * pixelHeight;
  const idx = HEVC_LEVELS.findIndex(
    ([, maxSamples, maxRate]) =>
      area <= maxSamples && area * fps <= maxRate && Math.max(pixelWidth, pixelHeight) <= Math.sqrt(maxSamples * 8)
  );
  const start = idx === -1 ? HEVC_LEVELS.length - 1 : idx;
  const tag = `${profileId === 2 ? "hevc10" : "hevc"}${powerEfficient ? "" : "-s"}`;

  for (let i = start; i >= 0; i--) {
    const [levelId, maxSamples, maxRate] = HEVC_LEVELS[i];
    const [w, h] = clampToLevel(pixelWidth, pixelHeight, fps, 1, maxSamples, maxRate, Math.sqrt(maxSamples * 8));
    const cfg = {
      contentType: `video/H265;profile-id=${profileId};tx-mode=SRST;level-id=${levelId}`,
      width: w,
      height: h,
      framerate: fps,
      bitrate: Math.min(5e7, Math.round(w * h * fps * 0.12)),
    };
    const ok = await queryDecodingInfo(
      `${tag}:${levelId}:${w}x${h}@${fps}`,
      cfg,
      (info) => info.supported && info.smooth && (!powerEfficient || info.powerEfficient)
    );
    if (ok) return levelId;
  }
  return null;
}

export async function shouldPreferHevc(hostCodecs, receiverCodecs, displaySize, fps) {
  if (!Array.isArray(hostCodecs) || !hostCodecs.includes("H265")) return false;
  if (!navigator?.mediaCapabilities?.decodingInfo || !hasHevcProfile(receiverCodecs, "1")) {
    return false;
  }
  const level = await resolveHevcLevel(displaySize, fps, true, 1);
  if (!level) return false;
  const entry = HEVC_LEVELS.find(([id]) => id === level);
  if (!entry) return false;
  const [, maxSamples, maxRate] = entry;
  const [w, h] = clampToLevel(
    displaySize.pixelWidth,
    displaySize.pixelHeight,
    fps,
    1,
    maxSamples,
    maxRate,
    Math.sqrt(maxSamples * 8)
  );
  return w * h >= Math.min(displaySize.pixelWidth * displaySize.pixelHeight, 1280 * 720);
}

function patchH264Levels(sdp, replacements) {
  if (!replacements.size) return sdp;
  return sdp
    .split("\r\n")
    .map((line) =>
      line.startsWith("a=fmtp:") && line.includes("packetization-mode=1")
        ? line.replace(/profile-level-id=([0-9a-f]{6})\b/i, (full, cur) =>
            replacements.has(cur) ? `profile-level-id=${replacements.get(cur)}` : full
          )
        : line
    )
    .join("\r\n");
}

function patchHevcLevel(sdp, payloadTypes, levelId, profileId = "1") {
  if (!levelId || !payloadTypes.size) return sdp;
  return sdp
    .split("\r\n")
    .map((line) => {
      const m = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
      if (!m || !payloadTypes.has(m[1])) return line;
      const params = new Map(
        m[2]
          .toLowerCase()
          .split(";")
          .map((kv) => kv.trim().split("="))
      );
      if (
        (params.get("profile-id") ?? "1") !== profileId ||
        (params.get("tier-flag") ?? "0") !== "0" ||
        (params.get("tx-mode") ?? "srst") !== "srst"
      ) {
        return line;
      }
      const existing = Number(params.get("level-id") ?? 93);
      if (levelId <= existing) return line;
      return /\blevel-id=\d+\b/i.test(line)
        ? line.replace(/\blevel-id=\d+\b/i, `level-id=${levelId}`)
        : `${line};level-id=${levelId}`;
    })
    .join("\r\n");
}

/**
 * Ensures every Opus `a=fmtp` inside `m=audio` includes `stereo=1`, matching
 * TailRemote's `tailrtc/src/sdp_answer.c` answer format so WebKit accepts the answer cleanly.
 */
export function applyOpusStereo(sdp) {
  if (typeof sdp !== "string" || !sdp.includes("m=audio ")) return sdp;
  const lines = sdp.split("\r\n");
  const out = [];

  for (let i = 0; i < lines.length; ) {
    if (!lines[i].startsWith("m=audio ")) {
      out.push(lines[i++]);
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !lines[end].startsWith("m=")) end++;
    const section = lines.slice(i, end);

    const opusPts = new Set();
    for (const line of section) {
      const m = /^a=rtpmap:(\d+)\s+opus\/48000\/2\b/i.exec(line);
      if (m) opusPts.add(m[1]);
    }
    if (!opusPts.size) {
      out.push(...section);
      i = end;
      continue;
    }

    const existingFmtp = new Set();
    for (const line of section) {
      const m = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
      if (m && opusPts.has(m[1])) existingFmtp.add(m[1]);
    }

    for (const line of section) {
      const m = /^a=fmtp:(\d+)\s+(.*)$/.exec(line);
      if (m && opusPts.has(m[1])) {
        const params = m[2].trim();
        if (!params) {
          out.push(`a=fmtp:${m[1]} stereo=1`);
        } else if (/(?:^|;)\s*stereo=/i.test(params)) {
          out.push(line);
        } else {
          out.push(params.endsWith(";") ? `a=fmtp:${m[1]} ${params}stereo=1` : `a=fmtp:${m[1]} ${params};stereo=1`);
        }
        continue;
      }
      out.push(line);
      const rtp = /^a=rtpmap:(\d+)\s+opus\/48000\/2\b/i.exec(line);
      if (rtp && !existingFmtp.has(rtp[1])) {
        out.push(`a=fmtp:${rtp[1]} stereo=1`);
      }
    }
    i = end;
  }

  return out.join("\r\n");
}

async function applyOfferCandidates(pc, rawOffer, candidates) {
  const seen = new Set();
  for (const sdp of candidates) {
    if (typeof sdp !== "string" || seen.has(sdp)) continue;
    seen.add(sdp);
    try {
      await pc.setLocalDescription(sdp === rawOffer.sdp ? rawOffer : { type: rawOffer.type, sdp });
      return;
    } catch (err) {
      if (sdp === rawOffer.sdp) throw err;
      // On WebKit/Chromium, modified SDP lines can reject with InvalidModificationError or
      // OperationError — continue down the candidate chain to raw `offer`.
      const recoverable =
        err?.name === "InvalidModificationError" ||
        err?.name === "OperationError" ||
        err?.name === "InvalidAccessError";
      if (!recoverable) throw err;
    }
  }
}

export function resolveMobileMaxSize(display, dataSaver = false) {
  const maxLong = dataSaver ? 1920 : 3840;
  const maxShort = dataSaver ? 1080 : 2160;
  const w = Number(display?.pixelWidth ?? display?.width) || 0;
  const h = Number(display?.pixelHeight ?? display?.height) || 0;
  if (w > 0 && h > 0 && h > w) {
    return { maxWidth: maxShort, maxHeight: maxLong };
  }
  return { maxWidth: maxLong, maxHeight: maxShort };
}

/**
 * Configures video transceiver codec preferences, creates an SDP offer, applies Opus stereo
 * and MediaCapabilities level upgrades, calls `pc.setLocalDescription(...)`, and returns the
 * canonical `pc.localDescription.sdp` plus signaling hints.
 */
export async function prepareLocalOffer(
  pc,
  {
    videoTransceiver,
    hostCodecs = [],
    display = null,
    fps = 60,
    audio = true,
    forceH264 = false,
  } = {}
) {
  const displaySize = {
    pixelWidth: Math.max(2, Math.floor(Math.round(Number(display?.pixelWidth || display?.width || 1920)) / 2) * 2),
    pixelHeight: Math.max(2, Math.floor(Math.round(Number(display?.pixelHeight || display?.height || 1080)) / 2) * 2),
  };

  const receiverCodecs =
    typeof RTCRtpReceiver !== "undefined" && typeof RTCRtpReceiver.getCapabilities === "function"
      ? RTCRtpReceiver.getCapabilities("video")?.codecs || []
      : [];

  const preferHevc =
    !forceH264 && (await shouldPreferHevc(hostCodecs, receiverCodecs, displaySize, fps));
  const targetCodec = forceH264 ? "H264" : preferHevc ? "H265" : "H264";

  if (
    receiverCodecs.length > 0 &&
    videoTransceiver &&
    typeof videoTransceiver.setCodecPreferences === "function"
  ) {
    try {
      videoTransceiver.setCodecPreferences(
        sortVideoCodecs(receiverCodecs, targetCodec, preferHevc, false)
      );
    } catch {
      // Some WebKit / mock WebRTC engines reject partial codec lists; ignore safely.
    }
  }

  const offer = await pc.createOffer();
  const baseSdp = offer.sdp || "";

  if (!navigator?.mediaCapabilities?.decodingInfo || !baseSdp) {
    const stereoSdp = audio ? applyOpusStereo(baseSdp) : baseSdp;
    await applyOfferCandidates(pc, offer, [stereoSdp, baseSdp]);
    return {
      sdp: pc.localDescription?.sdp || baseSdp,
      preferredCodec: forceH264 ? "H264" : preferHevc ? "H265" : null,
      hevcLevel: null,
    };
  }

  const h264Upgrades = new Map();
  const macroblocks =
    Math.ceil(displaySize.pixelWidth / 16) * Math.ceil(displaySize.pixelHeight / 16);
  const h264Idx = H264_LEVELS.findIndex(
    ([, maxMb, maxMbRate]) => macroblocks <= maxMb && macroblocks * fps <= maxMbRate
  );
  const h264MaxIdx = h264Idx === -1 ? H264_LEVELS.length - 1 : h264Idx;
  const h264Goal = H264_LEVELS[h264MaxIdx][0];
  const h264Ids = new Set(
    [...baseSdp.matchAll(/profile-level-id=((?:42e0|4d00|4d40|640c|6400)[0-9a-f]{2})\b/gi)].map(
      (m) => m[1]
    )
  );

  const h264Task = Promise.all(
    [...h264Ids].map(async (id) => {
      const currentLevel = parseInt(id.slice(-2), 16);
      if (currentLevel >= h264Goal) return;
      for (let i = h264MaxIdx; i >= 0; i--) {
        const [lvl, maxMb, maxMbRate] = H264_LEVELS[i];
        if (lvl <= currentLevel) break;
        const upgraded = id.slice(0, 4) + lvl.toString(16).padStart(2, "0");
        const [w, h] = clampToLevel(displaySize.pixelWidth, displaySize.pixelHeight, fps, 16, maxMb, maxMbRate);
        const ok = await queryDecodingInfo(
          `h264:${upgraded}:${w}x${h}@${fps}`,
          {
            contentType: `video/H264;packetization-mode=1;profile-level-id=${upgraded}`,
            width: w,
            height: h,
            framerate: fps,
            bitrate: Math.min(5e7, Math.round(w * h * fps * 0.12)),
          },
          (info) => info.supported && info.smooth
        );
        if (ok) {
          h264Upgrades.set(id, upgraded);
          break;
        }
      }
    })
  );

  const hevcPts = new Set(
    !forceH264
      ? [...baseSdp.matchAll(/^a=rtpmap:(\d+)\s+(?:H265|HEVC)\/90000\b/gim)].map((m) => m[1])
      : []
  );
  const hevcTask = hevcPts.size
    ? resolveHevcLevel(displaySize, fps, true, 1)
    : Promise.resolve(null);

  const [, hevcLevel] = await Promise.all([h264Task, hevcTask]);
  const withH264 = patchH264Levels(baseSdp, h264Upgrades);
  const withHevc = patchHevcLevel(withH264, hevcPts, hevcLevel, "1");
  const candidates = audio
    ? [applyOpusStereo(withHevc), applyOpusStereo(withH264), withHevc, withH264, applyOpusStereo(baseSdp), baseSdp]
    : [withHevc, withH264, baseSdp];

  await applyOfferCandidates(pc, offer, candidates);

  return {
    sdp: pc.localDescription?.sdp || baseSdp,
    preferredCodec: forceH264 ? "H264" : preferHevc ? "H265" : null,
    hevcLevel: forceH264 ? null : hevcLevel,
  };
}
