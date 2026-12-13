// Draws the app icon (a rounded square with three board columns) into build/icon.png, then icon.icns.
// Pure Node (zlib) plus the macOS iconutil/sips tools; nothing to install. Run: node build/make-icon.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const N = 1024, SS = 3; // output size, supersampling per axis
const px = new Uint8Array(N * N * 4);

const rr = (x, y, cx, cy, hw, hh, r) => { // signed distance to a rounded rectangle: <0 inside
  const qx = Math.abs(x - cx) - (hw - r), qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const mix = (a, b, t) => a + (b - a) * t;
const margin = 100, half = (N - 2 * margin) / 2; // macOS icon grid: the art sits inside a 824px square
const bars = [{ cx: 330, h: 300, top: 360 }, { cx: 512, h: 420, top: 300 }, { cx: 694, h: 220, top: 390 }];

for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
  let r = 0, g = 0, b = 0, a = 0;
  for (let sj = 0; sj < SS; sj++) for (let si = 0; si < SS; si++) {
    const x = i + (si + 0.5) / SS, y = j + (sj + 0.5) / SS;
    if (rr(x, y, N / 2, N / 2, half, half, 185) > 0) continue;
    const t = (x * 0.35 + y * 0.65) / N; // diagonal gradient, indigo to blue
    let cr = mix(70, 37, t), cg = mix(70, 99, t), cb = mix(229, 235, t);
    for (const bar of bars) {
      if (rr(x, y, bar.cx, bar.top + bar.h / 2, 62, bar.h / 2, 36) <= 0) { cr = 255; cg = 255; cb = 255; }
    }
    r += cr; g += cg; b += cb; a += 1;
  }
  const o = (j * N + i) * 4, n = SS * SS;
  if (a) { px[o] = r / a; px[o + 1] = g / a; px[o + 2] = b / a; px[o + 3] = Math.round(255 * a / n); }
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const v of buf) c = crcTable[(c ^ v) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]); };
const raw = Buffer.alloc((N * 4 + 1) * N);
for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; Buffer.from(px.buffer, y * N * 4, N * 4).copy(raw, y * (N * 4 + 1) + 1); }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
const out = path.join(here, 'icon.png');
fs.writeFileSync(out, png);

const set = path.join(fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'cb-icon-')), 'icon.iconset');
fs.mkdirSync(set);
for (const s of [16, 32, 128, 256, 512]) {
  execFileSync('sips', ['-z', String(s), String(s), out, '--out', path.join(set, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
  execFileSync('sips', ['-z', String(s * 2), String(s * 2), out, '--out', path.join(set, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
}
execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(here, 'icon.icns')]);
console.log('wrote build/icon.png and build/icon.icns');
