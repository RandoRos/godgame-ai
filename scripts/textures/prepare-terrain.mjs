#!/usr/bin/env node
/**
 * Turns panels of the AI-generated texture sheets into seamless, de-lit, pre-baked 512² terrain textures:
 *   - `<name>.webp`        opaque RGB8: pre-graded sRGB albedo (ready for GPU upload, no runtime blur/grade)
 *   - `<name>-detail.webp` opaque RGB8: R = Sobel normal X, G = Sobel normal Y, B = band-passed height
 *
 * Keeping both files opaque RGB avoids HTML5 Canvas 2D premultiplied-alpha RGB destruction on dark crevices
 * while eliminating ~250 ms/layer of main-thread JS blur/sort/Sobel work at boot.
 *
 *   node scripts/textures/prepare-terrain.mjs [--sheets <dir>] [--out <dir>] [--check <dir>]
 *
 * Defaults: --sheets docs/art, --out public/textures/terrain, --check /tmp (3×3 tiling previews).
 * Sources: docs/art/reference-grass-textures.jpg (panel 01) and docs/art/reference-terrain-textures.jpg (panel 02).
 *
 * Tools: plain Node (no npm deps) plus ffmpeg on PATH (or $FFMPEG, e.g. /opt/homebrew/bin/ffmpeg) for JPEG decode
 * and WebP encode only. ffmpeg is a one-time asset-prep tool, not a project dependency; the outputs are committed.
 *
 * Pipeline per panel:
 *  1. Crop a square of S = N + M source px from the panel interior (no labels, borders or panel edges).
 *  2. Make it seamless by overlap blending with a smooth edge envelope (no hard cut at the ramp ends).
 *  3. De-light in linear RGB: divide luminance by a wide wrap-around blur (sigma ≈ N/10) and multiply by mean,
 *     plus optional linear shadow lift for foliage gaps so mipmaps stay lush in wide views.
 *  4. Resample to 512² with wrap-aware Catmull-Rom.
 *  5. Derive band-passed height and Sobel normal XY offline into `<name>-detail.webp`.
 *  6. Apply linear-space painterly grade (contrast, saturation, gain) and write `<name>.webp`.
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

/**
 * Panel crops in sheet pixels (sheets are 2688×1512). x, y = top-left of the S×S square; M = overlap.
 * Grading & normal params are tuned against docs/art/reference-target-3.jpg.
 */
const PANELS = [
  {
    name: 'grass',
    sheet: 'reference-grass-textures.jpg',
    panel: '01 lush meadow grass',
    x: 380, y: 112, S: 600, M: 110,
    delightStrength: 0.88,
    shadowLift: 0.24, // softens dark blade-gap shadows so wide mipmaps stay lush green instead of dark olive
    normal: 1.15,
    contrast: 0.65,
    saturation: 1.08,
    gain: 1.24,
  },
  {
    name: 'dirt',
    sheet: 'reference-terrain-textures.jpg',
    panel: '02 worn dirt footpath',
    x: 1650, y: 300, S: 506, M: 96,
    delightStrength: 0.82,
    shadowLift: 0.0,
    normal: 2.4,
    contrast: 0.88,
    saturation: 1.10,
    gain: 1.02,
  },
];

function ffmpeg(argv, input) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', ...argv], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString() ?? r.error}`);
  return r.stdout;
}

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (e0, e1, x) => {
  const t = sat((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linToSrgb = (c) => {
  const v = sat(c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
};
const lum = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** Decode a crop to float RGB planes 0..1 (sRGB-encoded values). */
function decodeCrop(file, x, y, S) {
  const raw = ffmpeg(['-i', file, '-vf', `crop=${S}:${S}:${x}:${y}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  if (raw.length !== S * S * 3) throw new Error(`unexpected decode size ${raw.length}`);
  const img = new Float32Array(S * S * 3);
  for (let i = 0; i < img.length; i++) img[i] = raw[i] / 255;
  return { w: S, h: S, d: img };
}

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
      // Smooth envelope pins m=0 at t=0 and m=1 at t=1 without a hard discontinuity inside the overlap.
      const env0 = sstep(0.0, 0.14, t);
      const env1 = sstep(0.86, 1.0, t);
      const m = env0 * s * (1 - env1) + env1;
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

/** Wrap-around box blur of a scalar field, `passes` passes ≈ Gaussian. */
function blurWrap(f, N, r, passes = 3) {
  let a = Float32Array.from(f), b = new Float32Array(f.length);
  const win = 2 * r + 1;
  for (let pass = 0; pass < passes; pass++) {
    for (let y = 0; y < N; y++) {
      const row = y * N;
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[row + ((k % N) + N) % N];
      for (let x = 0; x < N; x++) {
        b[row + x] = s / win;
        s += a[row + ((x + r + 1) % N)] - a[row + ((((x - r) % N) + N) % N)];
      }
    }
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += b[(((k % N) + N) % N) * N + x];
      for (let y = 0; y < N; y++) {
        a[y * N + x] = s / win;
        s += b[((y + r + 1) % N) * N + x] - b[((((y - r) % N) + N) % N) * N + x];
      }
    }
  }
  return a;
}

/**
 * Removes low-frequency luminance (baked light) in linear RGB while keeping the mean colour,
 * and optionally lifts deep micro-shadows (baked AO between grass blades) toward the local mean.
 */
function delight(img, strength, shadowLift = 0) {
  const { w: N, d } = img;
  const lin = new Float32Array(d.length);
  for (let i = 0; i < d.length; i++) lin[i] = srgbToLin(d[i]);
  const L = new Float32Array(N * N);
  let mean = 0;
  for (let k = 0; k < N * N; k++) mean += L[k] = lum(lin, k * 3);
  mean /= N * N;
  const B = blurWrap(L, N, Math.round(N / 16), 3); // 3 box passes of r ≈ sigma N/10
  const local = shadowLift > 0 ? blurWrap(L, N, Math.max(2, Math.round(N / 48)), 2) : null;
  for (let k = 0; k < N * N; k++) {
    const f = Math.min(2.2, Math.max(0.45, mean / Math.max(1e-4, B[k])));
    let g = 1 + (f - 1) * strength;
    if (local && L[k] < local[k]) {
      // Lift dark crevices gently toward local brightness without flattening highlights.
      const boost = Math.min(1.65, local[k] / Math.max(1e-4, L[k]));
      g *= 1 + (boost - 1) * shadowLift;
    }
    for (let c = 0; c < 3; c++) d[k * 3 + c] = linToSrgb(lin[k * 3 + c] * g);
  }
  return img;
}

/** Wrap-aware Catmull-Rom resample to M², returning float sRGB RGB (M² × 3). */
function resampleFloat(img, M) {
  const { w: N, d } = img;
  const out = new Float32Array(M * M * 3);
  const cr = (p0, p1, p2, p3, t) => p1 + 0.5 * t * (p2 - p0 + t * (2 * p0 - 5 * p1 + 4 * p2 - p3 + t * (3 * (p1 - p2) + p3 - p0)));
  const at = (x, y, c) => d[((((y % N) + N) % N) * N + (((x % N) + N) % N)) * 3 + c];
  for (let y = 0; y < M; y++) {
    const sy = ((y + 0.5) * N) / M - 0.5, iy = Math.floor(sy), ty = sy - iy;
    for (let x = 0; x < M; x++) {
      const sx = ((x + 0.5) * N) / M - 0.5, ix = Math.floor(sx), tx = sx - ix;
      for (let c = 0; c < 3; c++) {
        const row = (j) => cr(at(ix - 1, iy + j, c), at(ix, iy + j, c), at(ix + 1, iy + j, c), at(ix + 2, iy + j, c), tx);
        out[(y * M + x) * 3 + c] = sat(cr(row(-1), row(0), row(1), row(2), ty));
      }
    }
  }
  return out;
}

/** Band-passed height (0..1) from sRGB float RGB, normalised on 1st..99th percentile. */
function deriveHeight(srgb, N) {
  const L = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) L[k] = lum(srgb, k * 3);
  const fine = blurWrap(L, N, 1, 1);
  const broad = blurWrap(L, N, Math.max(2, Math.round(N / 32)), 2);
  const h = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) h[k] = fine[k] - 0.6 * broad[k];
  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(sorted.length * 0.01)];
  const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
  const span = hi - lo || 1;
  for (let k = 0; k < N * N; k++) h[k] = sat((h[k] - lo) / span);
  return h;
}

/** Offline detail map (opaque RGB8): R = Sobel normal X, G = Sobel normal Y, B = height. */
function bakeDetailRgb(h, N, normalStrength) {
  const out = new Uint8Array(N * N * 3);
  const s = (normalStrength * (N / 256)) / 4;
  const at = (x, y) => h[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const dx = gx * s, dy = gy * s;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      out[k * 3] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      out[k * 3 + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      out[k * 3 + 2] = Math.round(h[k] * 255);
    }
  }
  return out;
}

/** Linear-space painterly grade -> sRGB RGB8 (avoids sRGB dark-green muddying). */
function gradeAlbedoRgb(srgb, N, p) {
  const r = Math.max(1, Math.round(N / 96));
  const ch = [0, 1, 2].map((c) => {
    const f = new Float32Array(N * N);
    for (let k = 0; k < N * N; k++) f[k] = srgbToLin(srgb[k * 3 + c]);
    return { f, b: blurWrap(f, N, r, 2) };
  });
  const out = new Uint8Array(N * N * 3);
  for (let k = 0; k < N * N; k++) {
    const v0 = ch[0].b[k] + (ch[0].f[k] - ch[0].b[k]) * p.contrast;
    const v1 = ch[1].b[k] + (ch[1].f[k] - ch[1].b[k]) * p.contrast;
    const v2 = ch[2].b[k] + (ch[2].f[k] - ch[2].b[k]) * p.contrast;
    const l = 0.2126 * v0 + 0.7152 * v1 + 0.0722 * v2;
    out[k * 3] = Math.round(linToSrgb((l + (v0 - l) * p.saturation) * p.gain) * 255);
    out[k * 3 + 1] = Math.round(linToSrgb((l + (v1 - l) * p.saturation) * p.gain) * 255);
    out[k * 3 + 2] = Math.round(linToSrgb((l + (v2 - l) * p.saturation) * p.gain) * 255);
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
  delight(img, p.delightStrength, p.shadowLift);
  const srgb = resampleFloat(img, OUT_SIZE);
  const h = deriveHeight(srgb, OUT_SIZE);
  const albedoRgb = gradeAlbedoRgb(srgb, OUT_SIZE, p);
  const detailRgb = bakeDetailRgb(h, OUT_SIZE, p.normal);

  const file = join(OUT, `${p.name}.webp`);
  const detailFile = join(OUT, `${p.name}-detail.webp`);
  encode(albedoRgb, OUT_SIZE, file, 90);
  encode(detailRgb, OUT_SIZE, detailFile, 92);

  // Mean sRGB diagnostics + 3×3 tiling check image.
  let mr = 0, mg = 0, mb = 0;
  for (let k = 0; k < OUT_SIZE * OUT_SIZE; k++) {
    mr += albedoRgb[k * 3]; mg += albedoRgb[k * 3 + 1]; mb += albedoRgb[k * 3 + 2];
  }
  const px = OUT_SIZE * OUT_SIZE;
  const T = OUT_SIZE * 3, tile = new Uint8Array(T * T * 3);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) for (let c = 0; c < 3; c++)
    tile[(y * T + x) * 3 + c] = albedoRgb[((y % OUT_SIZE) * OUT_SIZE + (x % OUT_SIZE)) * 3 + c];
  const check = join(CHECK, `tx-tile3x3-${p.name}.png`);
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${T}x${T}`, '-i', '-', '-frames:v', '1', check], tile);
  console.log(
    `${p.name}: ${p.sheet} panel ${p.panel}, crop ${p.S}px @${p.x},${p.y} -> ` +
    `${file} ${(statSync(file).size / 1024).toFixed(0)} KB, detail ${(statSync(detailFile).size / 1024).toFixed(0)} KB ` +
    `(mean RGB ${(mr / px).toFixed(0)},${(mg / px).toFixed(0)},${(mb / px).toFixed(0)}); check ${check}`,
  );
}
