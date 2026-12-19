import zlib from "node:zlib";

// Minimal ISO/IEC 18004 QR encoder (Version 3 & 4, ECC-L, Byte mode, Mask 0)
// + zero-dependency PNG encoder for Playwright E2E QR scanner tests.

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, ecLen) {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (const byte of data) {
    const factor = byte ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < ecLen; i++) {
        rem[i] ^= gfMul(gen[i + 1], factor);
      }
    }
  }
  return rem;
}

function selectSpec(byteLen) {
  if (byteLen <= 53) return { size: 29, align: 22, dataCw: 55, ecCw: 15 }; // V3-L
  if (byteLen <= 78) return { size: 33, align: 26, dataCw: 80, ecCw: 20 }; // V4-L
  throw new Error(`Payload too long for test QR helper (${byteLen} bytes)`);
}

function encodeQrMatrix(text) {
  const bytes = Buffer.from(String(text), "utf8");
  const { size, align, dataCw, ecCw } = selectSpec(bytes.length);

  // Build bit stream: Byte mode (0100), 8-bit length, payload, terminator, pad bytes
  const bits = [];
  const pushBits = (val, count) => {
    for (let i = count - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const capacityBits = dataCw * 8;
  pushBits(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(dataCw);
  let di = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i + b];
    data[di++] = v;
  }
  const pads = [0xec, 0x11];
  let pi = 0;
  while (di < dataCw) data[di++] = pads[pi++ % 2];

  const ecc = rsComputeEcc(data, ecCw);
  const codewords = new Uint8Array(dataCw + ecCw);
  codewords.set(data, 0);
  codewords.set(ecc, dataCw);

  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        const inSquare = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        setFn(r, c, inSquare && (inBorder || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment pattern (V3: (22,22), V4: (26,26))
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      setFn(align + dr, align + dc, dist !== 1);
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    if (!reserved[6][i]) setFn(6, i, i % 2 === 0);
    if (!reserved[i][6]) setFn(i, 6, i % 2 === 0);
  }

  // Dark module + reserve format info positions
  setFn(size - 8, 8, true);
  const fmtA = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const fmtB = [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8], [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5], [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
  const FMT_BITS = 0x77c4; // ECC-L (01) + Mask 0 (000)
  for (let i = 0; i < 15; i++) {
    const bit = ((FMT_BITS >> (14 - i)) & 1) === 1;
    setFn(fmtA[i][0], fmtA[i][1], bit);
    setFn(fmtB[i][0], fmtB[i][1], bit);
  }

  // Zigzag data placement with Mask 0: (r + c) % 2 === 0
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (reserved[r][c]) continue;
        const cwIdx = bitIdx >> 3;
        const bit = cwIdx < codewords.length ? (codewords[cwIdx] >> (7 - (bitIdx & 7))) & 1 : 0;
        bitIdx++;
        const masked = (r + c) % 2 === 0 ? bit ^ 1 : bit;
        modules[r][c] = masked;
      }
    }
    upward = !upward;
  }

  return { size, modules };
}

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

export function generateQrPngBuffer(text, { scale = 8, quietZone = 4, invert = false } = {}) {
  const { size, modules } = encodeQrMatrix(text);
  const dim = (size + quietZone * 2) * scale;
  const stride = dim + 1;
  const raw = Buffer.alloc(stride * dim);

  for (let y = 0; y < dim; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type None
    const my = Math.floor(y / scale) - quietZone;
    for (let x = 0; x < dim; x++) {
      const mx = Math.floor(x / scale) - quietZone;
      const isDark =
        mx >= 0 && mx < size && my >= 0 && my < size ? modules[my][mx] === 1 : false;
      const black = invert ? !isDark : isDark;
      raw[rowStart + 1 + x] = black ? 0 : 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(dim, 0);
  ihdr.writeUInt32BE(dim, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
