#!/usr/bin/env node
/**
 * Turns panels of the AI-generated texture sheets into seamless, de-lit 512² terrain albedo maps.
 *
 *   node scripts/textures/prepare-terrain.mjs [--sheets <dir>] [--out <dir>] [--check <dir>]
 *
 * Defaults: --sheets docs/art, --out public/textures/terrain, --check /tmp (3×3 tiling previews).
 * Sources: docs/art/reference-grass-textures.jpg (panel 01) and docs/art/reference-terrain-textures.jpg (panel 02).
 *
 * Tools: plain Node (no npm deps) plus ffmpeg on PATH (or $FFMPEG, e.g. /opt/homebrew/bin/ffmpeg) for JPEG decode
 * and WebP encode only. ffmpeg is a one-time asset-prep tool, not a project dependency; the outputs are committed.
 *
 * Pipeline per panel (all pixel work here, in float sRGB):
 *  1. Crop a square of S = N + M source px from the panel interior (no labels, borders or panel edges).
 *  2. Make it seamless by overlap blending: output pixel x < M mixes source[x] with source[x + N], so out[0]
 *     continues out[N-1]. The mask is a noisy, luminance-aware ramp (brighter pixel wins, like blades over gaps),
 *     which hides the seam better than a linear cross-fade and ghosts less. Done along x, then along y.
 *  3. De-light: divide luminance by a wide wrap-around blur (sigma ≈ N/10) and multiply by the mean, so baked
 *     sun gradients and vignetting go and the engine supplies light and AO. Hue and fine detail stay.
 *  4. Resample to 512² with wrap-aware bicubic and encode WebP (quality 90).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const SHEETS = resolve(args.sheets ?? 'docs/art');
const OUT = resolve(args.out ?? 'public/textures/terrain');
const CHECK = resolve(args.check ?? '/tmp');
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const OUT_SIZE = 512;

/** Panel crops in sheet pixels (sheets are 2688×1512). x, y = top-left of the S×S square; M = overlap. */
const PANELS = [
  { name: 'grass', sheet: 'reference-grass-textures.jpg', panel: '01 lush meadow grass', x: 380, y: 112, S: 600, M: 110, strength: 0.85 },
  { name: 'dirt', sheet: 'reference-terrain-textures.jpg', panel: '02 worn dirt footpath', x: 1650, y: 300, S: 506, M: 96, strength: 0.8 },
];

function ffmpeg(argv, input) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', ...argv], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString() ?? r.error}`);
  return r.stdout;
}

/** Decode a crop to float RGB planes 0..1 (sRGB-encoded values). */
function decodeCrop(file, x, y, S) {
  const raw = ffmpeg(['-i', file, '-vf', `crop=${S}:${S}:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  if (raw.length !== S * S * 3) throw new Error(`unexpected decode size ${raw.length}`);
  const img = new Float32Array(S * S * 3);
  for (let i = 0; i < img.length; i++) img[i] = raw[i] / 255;
  return { w: S, h: S, d: img };
}

const lum = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
function hash(x, y) {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** 1D smooth value noise. */
function noise1(t) {
  const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f);
  return hash(i, 17) * (1 - u) + hash(i + 1, 17) * u;
}

/** Overlap-blend along x: (w, h) -> (w - M, h), periodic in x. Transposed calls do y. */
function seamX(img, M) {
  const { w, h, d } = img;
  const N = w - M;
  const out = new Float32Array(N * h * 3);
  for (let y = 0; y < h; y++) {
    // The ramp centre wanders per row so the transition is not a straight line.
    const wob = (noise1(y / 23) - 0.5) * 0.5 + (noise1(y / 7 + 40) - 0.5) * 0.2;
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 3;
      const a = (y * w + x) * 3;
      if (x >= M) {
        out[o] = d[a]; out[o + 1] = d[a + 1]; out[o + 2] = d[a + 2];
        continue;
      }
      const b = (y * w + x + N) * 3;
      const t = x / M; // 0 -> source[x+N] (continues the right edge), 1 -> source[x]
      const k = sat((t - 0.5 + wob * 0.6 + (lum(d, a) - lum(d, b)) * 2.0) * 3 + 0.5);
      const s = k * k * (3 - 2 * k);
      // Hard ends so the seam property is exact.
      const m = t < 0.08 ? 0 : t > 0.92 ? 1 : s;
      for (let c = 0; c < 3; c++) out[o + c] = d[b + c] * (1 - m) + d[a + c] * m;
    }
  }
  return { w: N, h, d: out };
}

function transpose(img) {
  const { w, h, d } = img;
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) out[(x * h + y) * 3 + c] = d[(y * w + x) * 3 + c];
  return { w: h, h: w, d: out };
}

/** Wrap-around box blur of a scalar field, 3 passes ≈ Gaussian. */
function blurWrap(f, N, r) {
  let a = Float32Array.from(f), b = new Float32Array(f.length);
  const win = 2 * r + 1;
  for (let pass = 0; pass < 3; pass++) {
    for (let y = 0; y < N; y++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[y * N + ((k + N) % N)];
      for (let x = 0; x < N; x++) {
        b[y * N + x] = s / win;
        s += a[y * N + ((x + r + 1) % N)] - a[y * N + ((x - r + N) % N)];
      }
    }
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += b[((k + N) % N) * N + x];
      for (let y = 0; y < N; y++) {
        a[y * N + x] = s / win;
        s += b[((y + r + 1) % N) * N + x] - b[((y - r + N) % N) * N + x];
      }
    }
  }
  return a;
}

/** Removes low-frequency luminance (baked light) while keeping the mean colour. */
function delight(img, strength) {
  const { w: N, d } = img;
  const L = new Float32Array(N * N);
  let mean = 0;
  for (let k = 0; k < N * N; k++) mean += L[k] = lum(d, k * 3);
  mean /= N * N;
  const B = blurWrap(L, N, Math.round(N / 16)); // 3 box passes of r ≈ sigma N/10
  for (let k = 0; k < N * N; k++) {
    const f = Math.min(1.6, Math.max(0.6, mean / Math.max(1e-3, B[k])));
    const g = 1 + (f - 1) * strength;
    for (let c = 0; c < 3; c++) d[k * 3 + c] = sat(d[k * 3 + c] * g);
  }
  return img;
}

/** Wrap-aware Catmull-Rom resample to OUT_SIZE². */
function resample(img, M) {
  const { w: N, d } = img;
  const out = new Uint8Array(M * M * 3);
  const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const at = (x, y, c) => d[((((y % N) + N) % N) * N + (((x % N) + N) % N)) * 3 + c];
  for (let y = 0; y < M; y++) {
    const sy = ((y + 0.5) * N) / M - 0.5, iy = Math.floor(sy), ty = sy - iy;
    for (let x = 0; x < M; x++) {
      const sx = ((x + 0.5) * N) / M - 0.5, ix = Math.floor(sx), tx = sx - ix;
      for (let c = 0; c < 3; c++) {
        const row = (j) => cr(at(ix - 1, iy + j, c), at(ix, iy + j, c), at(ix + 1, iy + j, c), at(ix + 2, iy + j, c), tx);
        out[(y * M + x) * 3 + c] = Math.round(sat(cr(row(-1), row(0), row(1), row(2), ty)) * 255);
      }
    }
  }
  return out;
}

function encode(rgb, size, file, quality = 90) {
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${size}x${size}`, '-i', '-', '-c:v', 'libwebp', '-quality', String(quality),
    '-compression_level', '6', '-frames:v', '1', file], rgb);
}

mkdirSync(OUT, { recursive: true });
for (const p of PANELS) {
  let img = decodeCrop(join(SHEETS, p.sheet), p.x, p.y, p.S);
  img = transpose(seamX(transpose(seamX(img, p.M)), p.M));
  delight(img, p.strength);
  const rgb = resample(img, OUT_SIZE);
  const file = join(OUT, `${p.name}.webp`);
  encode(rgb, OUT_SIZE, file);
  // 3×3 tiling check image.
  const T = OUT_SIZE * 3, tile = new Uint8Array(T * T * 3);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) for (let c = 0; c < 3; c++)
    tile[(y * T + x) * 3 + c] = rgb[((y % OUT_SIZE) * OUT_SIZE + (x % OUT_SIZE)) * 3 + c];
  const check = join(CHECK, `tx-tile3x3-${p.name}.png`);
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${T}x${T}`, '-i', '-', '-frames:v', '1', check], tile);
  console.log(`${p.name}: ${p.sheet} panel ${p.panel}, crop ${p.S}px @${p.x},${p.y} (seam overlap ${p.M}) -> ${file} ` +
    `${OUT_SIZE}² ${(statSync(file).size / 1024).toFixed(0)} KB; tiling check ${check}`);
}
