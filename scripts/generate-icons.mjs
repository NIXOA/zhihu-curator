// Generates crisp PNG extension icons (16/32/48/128) without external dependencies.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(rootDir, 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}
function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function inPolygon(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}
function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const len2 = dx * dx + dy * dy || 1;
  let t = ((px - ax) * dx + (py - ay) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx, cy = ay + t * dy;
  return Math.hypot(px - cx, py - cy);
}
function roundedRectAlpha(x, y, r) {
  // x,y in [0,1]
  const cx = Math.min(Math.max(x, r), 1 - r);
  const cy = Math.min(Math.max(y, r), 1 - r);
  const d = Math.hypot(x - cx, y - cy);
  return d <= r ? 1 : 0;
}

const shield = [
  [0.5, 0.13],
  [0.8, 0.24],
  [0.8, 0.5],
  [0.72, 0.68],
  [0.5, 0.88],
  [0.28, 0.68],
  [0.2, 0.5],
  [0.2, 0.24],
];
const checkA = [0.35, 0.5];
const checkB = [0.46, 0.62];
const checkC = [0.67, 0.37];

function sampleIcon(x, y) {
  // returns [r,g,b,a] 0..255, x/y in 0..1
  if (roundedRectAlpha(x, y, 0.23) < 0.5) return [0, 0, 0, 0];
  // background gradient indigo -> violet
  const t = Math.min(1, Math.max(0, (x + y) / 2));
  let r = Math.round(79 + (124 - 79) * t);
  let g = Math.round(70 + (58 - 70) * t);
  let b = Math.round(229 + (237 - 229) * t);
  // subtle highlight top-left
  const hl = Math.max(0, 1 - Math.hypot(x - 0.25, y - 0.2) / 0.65) * 0.18;
  r = Math.min(255, r + hl * 255);
  g = Math.min(255, g + hl * 255);
  b = Math.min(255, b + hl * 255);

  if (inPolygon(x, y, shield)) {
    // shield white with slight translucent tint
    r = 255; g = 255; b = 255;
    const d = Math.min(
      distToSegment(x, y, checkA[0], checkA[1], checkB[0], checkB[1]),
      distToSegment(x, y, checkB[0], checkB[1], checkC[0], checkC[1]),
    );
    if (d < 0.055) {
      r = 67; g = 56; b = 202;
    }
  }
  return [r, g, b, 255];
}

function renderIcon(size) {
  const ss = 4;
  const rgba = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const [sr, sg, sb, sa] = sampleIcon(x, y);
          r += sr * sa;
          g += sg * sa;
          b += sb * sa;
          a += sa;
        }
      }
      const n = ss * ss;
      const alpha = a / n;
      const idx = (py * size + px) * 4;
      if (alpha > 0) {
        rgba[idx] = Math.round(r / a);
        rgba[idx + 1] = Math.round(g / a);
        rgba[idx + 2] = Math.round(b / a);
        rgba[idx + 3] = Math.round(alpha);
      }
    }
  }
  return encodePng(size, size, rgba);
}

for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  const outPath = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(outPath, png);
  console.log(`generated ${outPath} (${png.length} bytes)`);
}
