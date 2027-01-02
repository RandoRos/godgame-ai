#!/usr/bin/env node
/**
 * Turns the seamless 2048² building material textures in docs/art/textures/ into small pre-baked 512² tiles for the
 * entity (house/prop) shader, #105:
 *   - `<name>.webp`        opaque RGB8: graded "detail albedo" in sRGB, normalised so its mean luminance is sRGB 128
 *                          (linear ≈ 0.216). The shader multiplies each part's vertex colour by texel / mean, so the
 *                          palette (and tribe tint) still comes from the models and the texture adds the variation.
 *   - `<name>-detail.webp` opaque RGB8: R = Sobel normal X, G = Sobel normal Y, B = band-passed height
 *                          (same layout as public/textures/terrain).
 *
 *   node scripts/textures/prepare-buildings.mjs [--src <dir>] [--out <dir>] [--check <dir>]
 *
 * Defaults: --src docs/art/textures, --out public/textures/buildings, --check /tmp (3×3 tiling previews).
 *
 * Tools: plain Node (no npm deps) plus ffmpeg on PATH (or $FFMPEG) for JPEG decode, the 4× box downsample and WebP
 * encode. ffmpeg is a one-time asset-prep tool, not a project dependency; the outputs are committed.
 *
 * Pipeline per texture (the sources are already seamless, so there is no crop or seam blend):
 *  1. Decode and box-downsample 2048² -> 512² in ffmpeg (`flags=area`: exact 4×4 averages, so the tile stays seamless).
 *  2. De-light in linear RGB: divide luminance by a wide wrap-around blur and multiply by the mean. This flattens the
 *     large dark weathered patches (thatch) and the soft baked light so per-building offsets hide the repeat.
 *  3. Optional spot suppression (plaster): pixels much darker than a local blur are pulled part way back, so the
 *     brown chips that repeat when tiled read as faint marks in albedo (they stay in the height/normal map).
 *     Thatch also gets a horizontal-only flatten (see `flattenX`) that removes its repeating dark patches.
 *  4. Derive band-passed height and the Sobel normal XY into `<name>-detail.webp`.
 *  5. Grade in linear space (contrast around a local blur, saturation, then scale to the mean-128 target).
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const SRC = resolve(args.src ?? 'docs/art/textures');
const OUT = resolve(args.out ?? 'public/textures/buildings');
const CHECK = resolve(args.check ?? '/tmp');
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const N = 512;
/** sRGB 128 in linear: every detail albedo is scaled so its mean luminance lands here (`BUILDING_ALBEDO_MEAN`). */
const TARGET_MEAN = 0.2158605;

/**
 * Order = layer index in the runtime DataArrayTexture (`BUILDING_LAYERS` in src/render/texturesBuildings.ts).
 * Tuned by eye against docs/art/reference-architecture.jpg and the end-goal images.
 */
const MATERIALS = [
  { name: 'stone', file: 'tex-stone-masonry.jpg', delight: 0.7, despot: 0, normal: 2.6, contrast: 0.85, saturation: 0.9 },
  { name: 'thatch', file: 'tex-thatch.jpg', delight: 1.0, despot: 0, flattenX: 0.85, normal: 2.2, contrast: 0.8, saturation: 0.95 },
  { name: 'plaster', file: 'tex-plaster.jpg', delight: 0.8, despot: 0.8, normal: 1.6, contrast: 0.75, saturation: 0.8 },
  { name: 'timber', file: 'tex-timber.jpg', delight: 0.8, despot: 0, normal: 1.8, contrast: 0.85, saturation: 0.85 },
  { name: 'shingle', file: 'tex-roof-shingles.jpg', delight: 0.8, despot: 0, normal: 2.2, contrast: 0.85, saturation: 0.85 },
  { name: 'slate', file: 'tex-roof-slate.jpg', delight: 0.8, despot: 0, normal: 2.0, contrast: 0.85, saturation: 0.85 },
];

function ffmpeg(argv, input) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', ...argv], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString() ?? r.error}`);
  return r.stdout;
}

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const linToSrgb = (c) => {
  const v = sat(c);
  return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
};
const lumAt = (d, k) => 0.2126 * d[k * 3] + 0.7152 * d[k * 3 + 1] + 0.0722 * d[k * 3 + 2];

/** Decode + 4× area downsample to N² linear RGB floats. */
function decode(file) {
  const raw = ffmpeg(['-i', file, '-vf', `scale=${N}:${N}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  if (raw.length !== N * N * 3) throw new Error(`unexpected decode size ${raw.length}`);
  const lin = new Float32Array(N * N * 3);
  for (let i = 0; i < lin.length; i++) lin[i] = srgbToLin(raw[i] / 255);
  return lin;
}

/** Wrap-around box blur of a scalar field, `passes` passes ≈ Gaussian. */
function blurWrap(f, r, passes = 3) {
  let a = Float32Array.from(f);
  const b = new Float32Array(f.length);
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

function luminance(lin) {
  const L = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) L[k] = lumAt(lin, k);
  return L;
}

/** Removes low-frequency luminance (baked light, big stains) in linear RGB, keeping the mean. */
function delight(lin, strength) {
  const L = luminance(lin);
  let mean = 0;
  for (let k = 0; k < N * N; k++) mean += L[k];
  mean /= N * N;
  const B = blurWrap(L, Math.round(N / 16), 3);
  for (let k = 0; k < N * N; k++) {
    const f = Math.min(2.2, Math.max(0.45, mean / Math.max(1e-4, B[k])));
    const g = 1 + (f - 1) * strength;
    for (let c = 0; c < 3; c++) lin[k * 3 + c] *= g;
  }
}

/** Pulls isolated dark spots (chips) part way toward the local mean. Thin cracks mostly survive (small area). */
function despot(lin, strength) {
  if (strength <= 0) return;
  const L = luminance(lin);
  const local = blurWrap(L, 14, 2);
  const chroma = [0, 1, 2].map((c) => {
    const f = new Float32Array(N * N);
    for (let k = 0; k < N * N; k++) f[k] = lin[k * 3 + c];
    return blurWrap(f, 14, 2);
  });
  for (let k = 0; k < N * N; k++) {
    const d = (local[k] - L[k]) / Math.max(1e-4, local[k]); // 0 = as bright as the surroundings
    const t = sat((d - 0.06) / 0.2) * strength;
    for (let c = 0; c < 3; c++) lin[k * 3 + c] += (chroma[c][k] - lin[k * 3 + c]) * t;
  }
}

/**
 * Flattens medium-scale stains along x only (thatch): each channel is divided by a wrap-around horizontal blur and
 * multiplied by its row mean, so the horizontal course lines (row structure) survive while patches a few strands
 * wide lose their tone and tint.
 */
function flattenX(lin, strength) {
  if (!strength) return;
  const r = Math.round(N / 20);
  for (let c = 0; c < 3; c++) {
    for (let y = 0; y < N; y++) {
      const row = new Float32Array(N);
      let mean = 0;
      for (let x = 0; x < N; x++) mean += row[x] = lin[(y * N + x) * 3 + c];
      mean /= N;
      // Three box passes along the row ≈ Gaussian.
      let a = row, b = new Float32Array(N);
      for (let pass = 0; pass < 3; pass++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += a[((k % N) + N) % N];
        for (let x = 0; x < N; x++) {
          b[x] = s / (2 * r + 1);
          s += a[(x + r + 1) % N] - a[(((x - r) % N) + N) % N];
        }
        [a, b] = [b, a];
      }
      for (let x = 0; x < N; x++) {
        const f = Math.min(2, Math.max(0.5, mean / Math.max(1e-5, a[x])));
        lin[(y * N + x) * 3 + c] *= 1 + (f - 1) * strength;
      }
    }
  }
}

/** Band-passed height (0..1) from sRGB luminance, normalised on the 1st..99th percentile. */
function deriveHeight(lin) {
  const L = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) L[k] = linToSrgb(lumAt(lin, k));
  const fine = blurWrap(L, 1, 1);
  const broad = blurWrap(L, Math.max(2, Math.round(N / 32)), 2);
  const h = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) h[k] = fine[k] - 0.6 * broad[k];
  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(sorted.length * 0.01)];
  const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))];
  const span = hi - lo || 1;
  for (let k = 0; k < N * N; k++) h[k] = sat((h[k] - lo) / span);
  return h;
}

/** Detail map (opaque RGB8): R = Sobel normal X, G = Sobel normal Y, B = height. Same convention as terrain. */
function bakeDetail(h, normalStrength) {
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

/** Linear grade (contrast around a local blur, saturation), then scale to the mean-128 target -> sRGB RGB8. */
function grade(lin, p) {
  const r = Math.max(1, Math.round(N / 96));
  const ch = [0, 1, 2].map((c) => {
    const f = new Float32Array(N * N);
    for (let k = 0; k < N * N; k++) f[k] = lin[k * 3 + c];
    return { f, b: blurWrap(f, r, 2) };
  });
  const g = new Float32Array(N * N * 3);
  let mean = 0;
  for (let k = 0; k < N * N; k++) {
    const v = ch.map(({ f, b }) => Math.max(0, b[k] + (f[k] - b[k]) * p.contrast));
    const l = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    for (let c = 0; c < 3; c++) g[k * 3 + c] = Math.max(0, l + (v[c] - l) * p.saturation);
    mean += l;
  }
  mean /= N * N;
  const gain = TARGET_MEAN / mean;
  const out = new Uint8Array(N * N * 3);
  let clipped = 0;
  for (let i = 0; i < g.length; i++) {
    const v = g[i] * gain;
    if (v > 1) clipped++;
    out[i] = Math.round(linToSrgb(v) * 255);
  }
  return { out, gain, clipped: clipped / g.length };
}

function encode(rgb, size, file, quality) {
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${size}x${size}`, '-i', '-', '-c:v', 'libwebp', '-quality', String(quality),
    '-compression_level', '6', '-frames:v', '1', file], rgb);
}

function tile3x3(rgb, file) {
  const T = N * 3, tile = new Uint8Array(T * T * 3);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) for (let c = 0; c < 3; c++)
    tile[(y * T + x) * 3 + c] = rgb[((y % N) * N + (x % N)) * 3 + c];
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${T}x${T}`, '-i', '-', '-frames:v', '1', file], tile);
}

mkdirSync(OUT, { recursive: true });
for (const p of MATERIALS) {
  const lin = decode(join(SRC, p.file));
  delight(lin, p.delight);
  despot(lin, p.despot);
  flattenX(lin, p.flattenX ?? 0);
  const h = deriveHeight(lin);
  const { out: albedo, gain, clipped } = grade(lin, p);
  const detail = bakeDetail(h, p.normal);
  const file = join(OUT, `${p.name}.webp`);
  const detailFile = join(OUT, `${p.name}-detail.webp`);
  encode(albedo, N, file, 90);
  encode(detail, N, detailFile, 92);
  const check = join(CHECK, `bt-tile3x3-${p.name}.png`);
  tile3x3(albedo, check);
  console.log(
    `${p.name}: ${p.file} -> ${file} ${(statSync(file).size / 1024).toFixed(0)} KB, ` +
    `detail ${(statSync(detailFile).size / 1024).toFixed(0)} KB (gain ${gain.toFixed(2)}, clipped ${(clipped * 100).toFixed(2)}%); check ${check}`,
  );
}
