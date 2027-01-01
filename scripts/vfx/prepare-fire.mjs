#!/usr/bin/env node
/**
 * Builds the house-fire VFX assets (#77) from the owner's fire references:
 *   - `flames.webp`  1024×1024 RGBA flipbook, 8×4 cells of 128×256. RGB = grey "heat" (un-mixed core-preserving
 *                    intensity, 0 deep red tip .. 1 white-hot core), A = soft spark-free matte.
 *                    Rows 0–2: 24-frame seamless loop of the engulfed blaze from the reference video (connected-component
 *                    filtered so baked-in video sparks & ghost halos are removed).
 *                    Row 3: the sheet's flame tongues FR_01..FR_08 (chroma-keyed so background grid lines drop out).
 *   - `smoke.webp`   512×512 RGBA, 2×2 smoke sprites of 256² from the sheet's panel 03. RGB = soft volumetric shade,
 *                    A = billowing density.
 *   - `crackle.m4a`  6 s mono AAC loop of the video's fire crackle, cross-faded loop point, peak-normalised.
 *   - `crackle.ogg`  the same loop as Opus.
 *
 *   node scripts/vfx/prepare-fire.mjs [--video <mp4>] [--sheet <jpg>] [--out <dir>] [--check <dir>]
 *
 * Defaults: --video /tmp/firesrc/fire-reference.mp4 (not committed), --sheet docs/art/reference-fire-vfx.jpg,
 * --out public/vfx/fire, --check /tmp (keyed previews on a mid-grey background).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const VIDEO = resolve(args.video ?? '/tmp/firesrc/fire-reference.mp4');
const SHEET = resolve(args.sheet ?? 'docs/art/reference-fire-vfx.jpg');
const OUT = resolve(args.out ?? 'public/vfx/fire');
const CHECK = resolve(args.check ?? '/tmp');
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const BITEXACT = ['-fflags', '+bitexact', '-flags:v', '+bitexact', '-flags:a', '+bitexact', '-map_metadata', '-1'];

function ffmpeg(argv, input) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', ...argv], { input, maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString()}`);
  return r.stdout;
}

/** Decode a crop of an image or video frames as float RGB 0..1 (frames concatenated). */
function decodeRgb(file, vf, extra = []) {
  const buf = ffmpeg([...extra, '-i', file, '-vf', vf, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const out = new Float32Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = buf[i] / 255;
  return out;
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lum = (r, g, b) => 0.3 * r + 0.6 * g + 0.1 * b;

/**
 * Key a flame on a dark background into { heat, alpha } (premultiplied heat).
 * Uses warm chroma (R - B) and core luminance above background so neutral grey grid lines and cool dark smoke drop
 * out. When `coreDetail` is enabled (for bright video footage whose R/G channels clip to 1), blends the unclipped
 * blue/green detail into the upper heat range so the inner flame keeps sculpted luminous tongues instead of a flat
 * white blob.
 */
function keyFlame(rgb, w, h, bg, { lo = 0.1, hi = 0.44, bottomFade = 0, coreDetail = false, gridSuppress = false } = {}) {
  const heat = new Float32Array(w * h), alpha = new Float32Array(w * h);
  const bgL = lum(bg[0], bg[1], bg[2]);
  const bgWarm = bg[0] - bg[2];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, r = rgb[i * 3], g = rgb[i * 3 + 1], b = rgb[i * 3 + 2];
      const warm = Math.max(0, r - b - bgWarm) * 1.25;
      const bright = Math.max(0, lum(r, g, b) - bgL - 0.28) * 1.65;
      let a = smooth(lo, hi, Math.max(warm, bright));
      // For the sheet tongues, suppress neutral-grey background grid pixels that sit inside faint glow halos.
      if (gridSuppress) {
        const sat = Math.max(0, r - Math.min(g, b));
        a *= smooth(0.05, 0.18, sat + bright * 0.8);
      }
      if (bottomFade > 0) a *= smooth(h, h * (1 - bottomFade), y);
      const L = lum(r, g, b);
      let f = a > 0.02 ? (L - (1 - a) * bgL) / a : 0;
      f = Math.min(1, Math.max(0, f));
      if (coreDetail) {
        // Recover internal flame structure where R & G saturate: blue stays unclipped longest in fire footage.
        const unclippedCore = 0.18 * r + 0.34 * g + 0.48 * b;
        f = Math.min(1, Math.max(0, f * 0.52 + unclippedCore * 0.54));
      } else if (gridSuppress) {
        // Blend chroma warmth into heat so faint neutral grey grid lines inside translucent flame edges disappear.
        const chromaHeat = Math.min(1, (Math.max(0, r - bg[0]) * 0.55 + Math.max(0, g - bg[1]) * 0.45) * 1.25);
        f = f * 0.65 + chromaHeat * 0.35;
      }
      alpha[i] = a;
      heat[i] = f * a; // premultiplied
    }
  }
  return { heat, alpha, w, h };
}

/**
 * Keep only the main connected flame body (seeded from the bright lower-middle core) and softly dilate its mask by
 * `feather` pixels. Strips out floating sparks, detached embers and background smoke blobs baked into the video.
 */
function keepMainFlame(key, { threshold = 0.16, feather = 5 } = {}) {
  const { w, h, alpha, heat } = key;
  const n = w * h;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  let qh = 0, qt = 0;

  // Seed from all bright pixels in the central lower flame zone (x in 22%..78%, y in 42%..88%).
  const x0 = Math.floor(w * 0.22), x1 = Math.floor(w * 0.78);
  const y0 = Math.floor(h * 0.42), y1 = Math.floor(h * 0.88);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const idx = y * w + x;
      if (alpha[idx] > 0.45 && !visited[idx]) {
        visited[idx] = 1;
        queue[qt++] = idx;
      }
    }
  }

  // BFS 8-connected across pixels above `threshold`.
  while (qh < qt) {
    const idx = queue[qh++];
    const cx = idx % w, cy = (idx - cx) / w;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny < 0 || ny >= h) continue;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        if (nx < 0 || nx >= w) continue;
        const nidx = ny * w + nx;
        if (!visited[nidx] && alpha[nidx] >= threshold) {
          visited[nidx] = 1;
          queue[qt++] = nidx;
        }
      }
    }
  }

  // Multi-ring distance field (in pixels) outward from the main flame mask so its glow halo feathers smoothly.
  const dist = new Uint8Array(n);
  dist.fill(255);
  qh = 0; qt = 0;
  for (let i = 0; i < n; i++) {
    if (visited[i]) { dist[i] = 0; queue[qt++] = i; }
  }
  while (qh < qt) {
    const idx = queue[qh++];
    const d = dist[idx];
    if (d >= feather) continue;
    const cx = idx % w, cy = (idx - cx) / w;
    const nextD = d + 1;
    if (cx > 0 && dist[idx - 1] > nextD) { dist[idx - 1] = nextD; queue[qt++] = idx - 1; }
    if (cx + 1 < w && dist[idx + 1] > nextD) { dist[idx + 1] = nextD; queue[qt++] = idx + 1; }
    if (cy > 0 && dist[idx - w] > nextD) { dist[idx - w] = nextD; queue[qt++] = idx - w; }
    if (cy + 1 < h && dist[idx + w] > nextD) { dist[idx + w] = nextD; queue[qt++] = idx + w; }
  }

  for (let i = 0; i < n; i++) {
    const k = dist[i] === 0 ? 1 : dist[i] < feather ? smooth(feather, 0, dist[i]) : 0;
    alpha[i] *= k;
    heat[i] *= k;
  }
  return key;
}

/** Area-average resample of premultiplied channels from (w, h) to (W, H). */
function resample(ch, w, h, W, H) {
  const out = new Float32Array(W * H);
  const sx = w / W, sy = h / H;
  for (let Y = 0; Y < H; Y++) {
    const y0 = Y * sy, y1 = y0 + sy;
    for (let X = 0; X < W; X++) {
      const x0 = X * sx, x1 = x0 + sx;
      let s = 0, n = 0;
      for (let y = Math.floor(y0); y < Math.ceil(y1); y++) {
        const wy = Math.min(y + 1, y1) - Math.max(y, y0);
        for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
          const wx = Math.min(x + 1, x1) - Math.max(x, x0);
          s += ch[Math.min(h - 1, y) * w + Math.min(w - 1, x)] * wx * wy;
          n += wx * wy;
        }
      }
      out[Y * W + X] = s / n;
    }
  }
  return out;
}

/** Fade the outer border of a cell to zero so no sprite edge is ever cut hard. */
function edgeFade(alpha, heat, W, H, mx, my, round = false) {
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let k;
      if (round) {
        const dx = (x + 0.5) / W * 2 - 1, dy = (y + 0.5) / H * 2 - 1;
        k = smooth(1.0, 0.5, Math.hypot(dx, dy));
      } else {
        k = smooth(0, mx, Math.min(x + 0.5, W - x - 0.5)) * smooth(0, my, Math.min(y + 0.5, H - y - 0.5));
      }
      alpha[y * W + x] *= k;
      heat[y * W + x] *= k;
    }
  }
}

function writeWebp(rgba, W, H, file, quality) {
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-i', '-', ...BITEXACT,
    '-c:v', 'libwebp', '-lossless', '0', '-quality', String(quality), '-alpha_quality', '100', file], Buffer.from(rgba.buffer));
}

/** Pack cells of premultiplied heat/alpha into an RGBA8 atlas (RGB = un-premultiplied grey, A = alpha). */
function packAtlas(cells, cols, rows, cw, ch, emptyVal = 0.08) {
  const W = cols * cw, H = rows * ch;
  const rgba = new Uint8Array(W * H * 4);
  cells.forEach((c, k) => {
    const ox = (k % cols) * cw, oy = Math.floor(k / cols) * ch;
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const a = c.alpha[y * cw + x];
        const v = a > 1e-3 ? Math.min(1, c.heat[y * cw + x] / a) : emptyVal;
        const o = ((oy + y) * W + ox + x) * 4;
        const g = Math.round(v * 255);
        rgba[o] = g; rgba[o + 1] = g; rgba[o + 2] = g; rgba[o + 3] = Math.round(Math.min(1, a) * 255);
      }
    }
  });
  return { rgba, W, H };
}

/** Composite an atlas over grey for a quick visual check (heat through a rough ramp). */
function checkImage(atlas, file, ramp) {
  const { rgba, W, H } = atlas;
  const out = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) {
    const a = rgba[i * 4 + 3] / 255, v = rgba[i * 4] / 255;
    const c = ramp(v);
    for (let k = 0; k < 3; k++) out[i * 3 + k] = Math.round(255 * ((1 - a) * 0.35 + a * c[k]));
  }
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-i', '-', file], Buffer.from(out.buffer));
}

const CW = 128, CH = 256, COLS = 8;

// ---- Flames from the video: 32 frames from 5.83 s (frame 140), crop 400×400 at (440, 110) over the logs,
// squashed 2:1 into 128×256 cells. Connected-component filtering removes baked-in sparks and smoke ghosts;
// coreDetail recovers internal tongue structure where R/G clip. Last 8 frames cross-fade into the first 8.
const VID = { x: 440, y: 110, w: 400, h: 400, first: 140, loop: 24, fade: 8 };
const VBG = [35 / 255, 38 / 255, 42 / 255];
function videoFrames() {
  const n = VID.loop + VID.fade;
  const raw = decodeRgb(VIDEO, `select='between(n\\,${VID.first}\\,${VID.first + n - 1})',crop=${VID.w}:${VID.h}:${VID.x}:${VID.y}`, []);
  const fs = VID.w * VID.h * 3;
  const frames = [];
  for (let k = 0; k < n; k++) {
    const key = keyFlame(raw.subarray(k * fs, (k + 1) * fs), VID.w, VID.h, VBG, {
      lo: 0.16, hi: 0.50, bottomFade: 0.36, coreDetail: true,
    });
    // High BFS threshold breaks the dim orange smoke bridge so floating video sparks detach and drop out,
    // while the 12 px feather preserves the soft fiery halo around the real flame tongues.
    keepMainFlame(key, { threshold: 0.48, feather: 12 });
    const heat = resample(key.heat, VID.w, VID.h, CW, CH), alpha = resample(key.alpha, VID.w, VID.h, CW, CH);
    edgeFade(alpha, heat, CW, CH, 10, 12);
    frames.push({ heat, alpha });
  }
  const loop = [];
  for (let i = 0; i < VID.loop; i++) {
    if (i >= VID.fade) { loop.push(frames[i]); continue; }
    const t = (i + 1) / (VID.fade + 1);
    const a = frames[i], b = frames[i + VID.loop];
    const heat = new Float32Array(CW * CH), alpha = new Float32Array(CW * CH);
    for (let j = 0; j < heat.length; j++) { heat[j] = b.heat[j] * (1 - t) + a.heat[j] * t; alpha[j] = b.alpha[j] * (1 - t) + a.alpha[j] * t; }
    loop.push({ heat, alpha });
  }
  return loop;
}

// ---- Flames from the sheet, panel 01: FR_01..FR_08 cells (sheet px, 2688×1512).
// Chroma-isolated keying + grid suppression + connected-component cleanup eliminate background grid lines & specks.
const SHEET_CELLS = { x0: 102, y0: 324, dx: 302, dy: 248, w: 120, h: 216, cx: 139, top: 4 };
const SBG = [30 / 255, 32 / 255, 36 / 255];
function sheetFrames() {
  const out = [];
  for (let k = 0; k < 8; k++) {
    const col = k % 4, row = Math.floor(k / 4);
    const x = SHEET_CELLS.x0 + col * SHEET_CELLS.dx + SHEET_CELLS.cx - SHEET_CELLS.w / 2;
    const y = SHEET_CELLS.y0 + row * SHEET_CELLS.dy + SHEET_CELLS.top;
    const raw = decodeRgb(SHEET, `crop=${SHEET_CELLS.w}:${SHEET_CELLS.h}:${x}:${y}`);
    const key = keyFlame(raw, SHEET_CELLS.w, SHEET_CELLS.h, SBG, {
      lo: 0.13, hi: 0.44, bottomFade: 0.05, gridSuppress: true,
    });
    keepMainFlame(key, { threshold: 0.12, feather: 5 });
    const heat = resample(key.heat, SHEET_CELLS.w, SHEET_CELLS.h, CW, CH), alpha = resample(key.alpha, SHEET_CELLS.w, SHEET_CELLS.h, CW, CH);
    edgeFade(alpha, heat, CW, CH, 8, 8);
    out.push({ heat, alpha });
  }
  return out;
}

// ---- Smoke from the sheet, panel 03: four 230² billowing cauliflower & wisp crops, keyed above dark background.
const SMOKE = [[535, 955, 235], [685, 1005, 235], [475, 1085, 235], [620, 920, 220]];
function smokeSprites() {
  const S = 256;
  return SMOKE.map(([x, y, s]) => {
    const raw = decodeRgb(SHEET, `crop=${s}:${s}:${x}:${y}`);
    const heat = new Float32Array(s * s), alpha = new Float32Array(s * s);
    const bgL = lum(SBG[0], SBG[1], SBG[2]);
    for (let i = 0; i < s * s; i++) {
      const r = raw[i * 3], g = raw[i * 3 + 1], b = raw[i * 3 + 2];
      const L = lum(r, g, b);
      const a = smooth(0.015, 0.22, L - bgL) * 0.96;
      // Neutralise warm underlight baked into the reference so runtime controls top-lit grey + warm underside cleanly.
      const grey = Math.min(L, b * 0.45 + g * 0.45 + r * 0.10 + 0.03);
      const f = a > 0.02 ? (grey - (1 - a) * bgL) / a : 0;
      alpha[i] = a;
      heat[i] = Math.min(1, Math.max(0.12, f * 1.85)) * a;
    }
    const h2 = resample(heat, s, s, S, S), a2 = resample(alpha, s, s, S, S);
    edgeFade(a2, h2, S, S, 0, 0, true);
    return { heat: h2, alpha: a2 };
  });
}

// ---- Crackle loop: 7 s from 2.5 s, mono 48 kHz; equal-power 1 s cross-fade -> 6 s seamless loop.
const AUDIO = { start: 2.5, loop: 6, fade: 1, rate: 48000, peakDb: -1.5 };
function crackle() {
  const buf = ffmpeg(['-ss', String(AUDIO.start), '-t', String(AUDIO.loop + AUDIO.fade), '-i', VIDEO, '-map', '0:a', '-ac', '1', '-ar', String(AUDIO.rate), '-f', 'f32le', '-']);
  const src = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
  const L = AUDIO.loop * AUDIO.rate, F = AUDIO.fade * AUDIO.rate;
  if (src.length < L + F) throw new Error(`audio too short: ${src.length}`);
  const out = new Float32Array(L);
  for (let i = 0; i < L; i++) out[i] = src[i];
  for (let i = 0; i < F; i++) {
    const t = (i + 0.5) / F;
    out[i] = src[i] * Math.sin(t * Math.PI / 2) + src[i + L] * Math.cos(t * Math.PI / 2);
  }
  let mean = 0;
  for (let i = 0; i < L; i++) mean += out[i];
  mean /= L;
  let peak = 0;
  for (let i = 0; i < L; i++) { out[i] -= mean; peak = Math.max(peak, Math.abs(out[i])); }
  const g = Math.pow(10, AUDIO.peakDb / 20) / Math.max(1e-6, peak);
  for (let i = 0; i < L; i++) out[i] *= g;
  const pcm = Buffer.from(out.buffer);
  const common = ['-f', 'f32le', '-ar', String(AUDIO.rate), '-ac', '1', '-i', '-', ...BITEXACT];
  ffmpeg([...common, '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', join(OUT, 'crackle.m4a')], pcm);
  ffmpeg([...common, '-c:a', 'libopus', '-b:a', '48k', join(OUT, 'crackle.ogg')], pcm);
}

mkdirSync(OUT, { recursive: true });
const flames = packAtlas([...videoFrames(), ...sheetFrames()], COLS, 4, CW, CH, 0.06);
writeWebp(flames.rgba, flames.W, flames.H, join(OUT, 'flames.webp'), 90);
const smoke = packAtlas(smokeSprites(), 2, 2, 256, 256, 0.45);
writeWebp(smoke.rgba, smoke.W, smoke.H, join(OUT, 'smoke.webp'), 86);
crackle();

const fireRamp = (v) => [Math.min(1, v * 2.2), Math.min(1, Math.max(0, v * 1.6 - 0.35)), Math.min(1, Math.max(0, v * 2 - 1.3))];
checkImage(flames, join(CHECK, 'vfx-check-flames.png'), fireRamp);
checkImage(smoke, join(CHECK, 'vfx-check-smoke.png'), (v) => [v * 0.6, v * 0.6, v * 0.62]);
writeFileSync(join(CHECK, 'vfx-check.txt'), 'see vfx-check-*.png\n');
for (const f of ['flames.webp', 'smoke.webp', 'crackle.m4a', 'crackle.ogg']) {
  console.log(`${f}: ${(statSync(join(OUT, f)).size / 1024).toFixed(1)} KB`);
}
