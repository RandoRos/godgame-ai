#!/usr/bin/env node
/**
 * Builds the foliage textures for issue #104 (leaf-cluster canopy detail, leaf-tuft cards) from the owner's seamless
 * texture sheets in docs/art/textures/:
 *   - `broadleaf-detail.webp` 512² opaque RGB8 from `tex-leaves-broadleaf.jpg`: R = Sobel normal X, G = Sobel normal Y,
 *                             B = band-passed leaf-cluster height (1 = sunlit outer leaves, 0 = deep crevice).
 *   - `conifer-detail.webp`   the same from `tex-leaves-conifer.jpg` (needle sprays).
 *   - `leaf-cards.webp`       512² RGBA: 2×2 leaf sprigs of 256² from `tex-leaf-tufts.jpg`, black keyed to alpha, colour
 *                             un-premultiplied and bled into the transparent area so mipmaps don't fringe dark.
 *
 * The canopy maps carry no albedo on purpose: canopy hue comes from the per-vertex gradient (golden-olive tops to deep
 * forest undersides) and the shader tints it by the cluster height, so one texture fetch per triplanar plane gives
 * colour variation, AO and normal detail.
 *
 *   node scripts/textures/prepare-foliage.mjs [--src <dir>] [--out <dir>] [--check <dir>]
 *
 * Defaults: --src docs/art/textures, --out public/textures/foliage, --check /tmp (3×3 tiling / keyed previews).
 * Tools: plain Node plus ffmpeg on PATH (or $FFMPEG) with libwebp, for JPEG decode, downscale and WebP encode only.
 *
 * Pipeline for the canopy maps (the sources are already seamless 2048²):
 *  1. Box-downscale 4× to 512² in ffmpeg (an exact factor keeps the tiling seamless).
 *  2. Luminance in linear RGB, de-lit by dividing by a wide wrap-around blur (removes crown-scale baked light).
 *  3. Height = fine blur − k × cluster-scale blur, normalised on the 1st..99th percentile, then a gentle S-curve.
 *  4. Sobel normal XY from the height (wrap-around) into R, G; height into B.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => (a.startsWith('--') ? [...acc, [a.slice(2), all[i + 1]]] : acc), []),
);
const SRC = resolve(args.src ?? 'docs/art/textures');
const OUT = resolve(args.out ?? 'public/textures/foliage');
const CHECK = resolve(args.check ?? '/tmp');
const FFMPEG = process.env.FFMPEG ?? 'ffmpeg';
const N = 512;

/** Canopy detail maps. `cluster`: blur radius (px at 512²) of the cluster band; `k`: how much of it is removed. */
const CANOPIES = [
  { name: 'broadleaf', file: 'tex-leaves-broadleaf.jpg', delight: 0.7, cluster: 10, k: 0.55, normal: 2.2, gamma: 0.9 },
  { name: 'conifer', file: 'tex-leaves-conifer.jpg', delight: 0.7, cluster: 6, k: 0.5, normal: 2.6, gamma: 1.0 },
];
/** Leaf-tuft sprig cells (col, row) of the 4×4 source grid; picked for the most distinct silhouettes. */
const SPRIGS = [[0, 0], [2, 1], [1, 2], [3, 3]];
const CARD = 256;

function ffmpeg(argv, input) {
  const r = spawnSync(FFMPEG, ['-v', 'error', '-y', ...argv], { input, maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString() ?? r.error}`);
  return r.stdout;
}

const sat = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a, b, x) => { const t = sat((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const srgbToLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

/** Decode `file` (optionally through an ffmpeg filter) to RGB24 bytes. */
function decode(file, vf, w, h) {
  const raw = ffmpeg(['-i', file, '-vf', vf, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  if (raw.length !== w * h * 3) throw new Error(`unexpected decode size ${raw.length} for ${file}`);
  return raw;
}

/** Wrap-around box blur of an N×N scalar field; `passes` passes ≈ Gaussian. */
function blurWrap(f, r, passes = 3) {
  let a = Float32Array.from(f);
  const b = new Float32Array(f.length);
  const win = 2 * r + 1;
  const w = (i) => ((i % N) + N) % N;
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < N; y++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[y * N + w(k)];
      for (let x = 0; x < N; x++) {
        b[y * N + x] = s / win;
        s += a[y * N + w(x + r + 1)] - a[y * N + w(x - r)];
      }
    }
    for (let x = 0; x < N; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += b[w(k) * N + x];
      for (let y = 0; y < N; y++) {
        a[y * N + x] = s / win;
        s += b[w(y + r + 1) * N + x] - b[w(y - r) * N + x];
      }
    }
  }
  return a;
}

function canopy(c) {
  const rgb = decode(join(SRC, c.file), `scale=${N}:${N}:flags=area`, N, N);
  const L = new Float32Array(N * N);
  let mean = 0;
  for (let k = 0; k < N * N; k++) {
    mean += L[k] = 0.2126 * srgbToLin(rgb[k * 3] / 255) + 0.7152 * srgbToLin(rgb[k * 3 + 1] / 255) + 0.0722 * srgbToLin(rgb[k * 3 + 2] / 255);
  }
  mean /= N * N;
  // De-light: crown-scale light baked into the photo would print as big bright/dark blotches on every lobe.
  const wide = blurWrap(L, Math.round(N / 14), 3);
  for (let k = 0; k < N * N; k++) L[k] *= 1 + (Math.min(2.5, Math.max(0.4, mean / Math.max(1e-4, wide[k]))) - 1) * c.delight;
  // Perceptual height (sqrt ≈ sRGB-ish), band-passed: fine leaf edges minus part of the cluster-scale mean.
  for (let k = 0; k < N * N; k++) L[k] = Math.sqrt(L[k]);
  const fine = blurWrap(L, 1, 1);
  const broad = blurWrap(L, c.cluster, 2);
  const h = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) h[k] = fine[k] - c.k * broad[k];
  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(sorted.length * 0.01)], hi = sorted[Math.floor(sorted.length * 0.99)];
  let hm = 0;
  for (let k = 0; k < N * N; k++) {
    h[k] = Math.pow(sstep(0, 1, (h[k] - lo) / (hi - lo || 1)), c.gamma);
    hm += h[k];
  }
  hm /= N * N;
  // Sobel normal (wrap-around) + height.
  const out = new Uint8Array(N * N * 3);
  const s = (c.normal * (N / 256)) / 4;
  const at = (x, y) => h[(((y % N) + N) % N) * N + (((x % N) + N) % N)];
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
  const file = join(OUT, `${c.name}-detail.webp`);
  encode(out, N, N, 'rgb24', file, 92);
  // 3×3 tiling check of the height channel (grey) for seams.
  const T = N * 3, tile = new Uint8Array(T * T * 3);
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const v = out[((y % N) * N + (x % N)) * 3 + 2];
    tile.fill(v, (y * T + x) * 3, (y * T + x) * 3 + 3);
  }
  const check = join(CHECK, `tx-tile3x3-${c.name}.png`);
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${T}x${T}`, '-i', '-', '-frames:v', '1', check], tile);
  console.log(`${c.name}: ${c.file} -> ${file} ${(statSync(file).size / 1024).toFixed(0)} KB (mean height ${hm.toFixed(3)}); check ${check}`);
}

function leafCards() {
  const A = CARD * 2;
  const out = new Uint8Array(A * A * 4);
  const cell = 512;
  SPRIGS.forEach(([cx, cy], i) => {
    const rgb = decode(join(SRC, 'tex-leaf-tufts.jpg'), `crop=${cell}:${cell}:${cx * cell}:${cy * cell},scale=${CARD}:${CARD}:flags=area`, CARD, CARD);
    const ox = (i % 2) * CARD, oy = Math.floor(i / 2) * CARD;
    const a = new Float32Array(CARD * CARD);
    const col = new Float32Array(CARD * CARD * 3);
    for (let k = 0; k < CARD * CARD; k++) {
      const r = rgb[k * 3] / 255, g = rgb[k * 3 + 1] / 255, b = rgb[k * 3 + 2] / 255;
      // Key pure black to alpha (JPEG noise floor ~0.05); leaves are at least ~0.2 in their brightest channel.
      const m = Math.max(r, g, b);
      let al = sstep(0.05, 0.2, m);
      // 8 px guard band at the cell edge so neighbours never bleed through bilinear/mip sampling.
      const x = k % CARD, y = Math.floor(k / CARD);
      if (x < 8 || y < 8 || x >= CARD - 8 || y >= CARD - 8) al = 0;
      a[k] = al;
      // Un-premultiply over black.
      const inv = al > 0.02 ? 1 / Math.max(al, 0.2) : 0;
      col[k * 3] = sat(r * inv); col[k * 3 + 1] = sat(g * inv); col[k * 3 + 2] = sat(b * inv);
    }
    // Bleed colour into transparent texels (iterative 4-neighbour dilation), so mips stay leaf-green at the edges.
    const has = new Uint8Array(CARD * CARD);
    for (let k = 0; k < CARD * CARD; k++) has[k] = a[k] > 0.3 ? 1 : 0;
    for (let it = 0; it < 24; it++) {
      const add = [];
      for (let y = 0; y < CARD; y++) for (let x = 0; x < CARD; x++) {
        const k = y * CARD + x;
        if (has[k]) continue;
        let n = 0, r = 0, g = 0, b = 0;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= CARD || yy >= CARD) continue;
          const j = yy * CARD + xx;
          if (!has[j]) continue;
          n++; r += col[j * 3]; g += col[j * 3 + 1]; b += col[j * 3 + 2];
        }
        if (n) add.push([k, r / n, g / n, b / n]);
      }
      for (const [k, r, g, b] of add) { has[k] = 1; col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b; }
    }
    for (let y = 0; y < CARD; y++) for (let x = 0; x < CARD; x++) {
      const k = y * CARD + x, o = ((oy + y) * A + ox + x) * 4;
      out[o] = Math.round(col[k * 3] * 255);
      out[o + 1] = Math.round(col[k * 3 + 1] * 255);
      out[o + 2] = Math.round(col[k * 3 + 2] * 255);
      out[o + 3] = Math.round(a[k] * 255);
    }
  });
  const file = join(OUT, 'leaf-cards.webp');
  encode(out, A, A, 'rgba', file, 90);
  // Keyed preview over mid grey.
  const prev = new Uint8Array(A * A * 3);
  for (let k = 0; k < A * A; k++) for (let c = 0; c < 3; c++) prev[k * 3 + c] = Math.round(out[k * 4 + c] * out[k * 4 + 3] / 255 + 128 * (1 - out[k * 4 + 3] / 255));
  const check = join(CHECK, 'tx-leaf-cards.png');
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${A}x${A}`, '-i', '-', '-frames:v', '1', check], prev);
  console.log(`leaf-cards: tex-leaf-tufts.jpg cells ${JSON.stringify(SPRIGS)} -> ${file} ${(statSync(file).size / 1024).toFixed(0)} KB; check ${check}`);
}

function encode(px, w, h, fmt, file, quality) {
  const extra = fmt === 'rgba' ? ['-pix_fmt', 'yuva420p', '-alpha_quality', '100'] : [];
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', fmt, '-s', `${w}x${h}`, '-i', '-', '-c:v', 'libwebp', '-quality', String(quality),
    '-compression_level', '6', ...extra, '-frames:v', '1', file], px);
}

mkdirSync(OUT, { recursive: true });
for (const c of CANOPIES) canopy(c);
leafCards();
