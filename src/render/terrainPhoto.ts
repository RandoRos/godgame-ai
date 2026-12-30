import { TERRAIN_LAYERS, type TerrainTextures } from './texturesTerrain';

/**
 * Photo (image) terrain layers: albedo maps prepared from the texture sheets by
 * `scripts/textures/prepare-terrain.mjs` (see public/textures/terrain/README.md). At boot they are fetched, decoded,
 * and written over the procedural layers of the shared `DataArrayTexture`s. Height, normal, roughness and cavity
 * are derived here from albedo luminance, so each surface is one small WebP.
 *
 * The procedural bytes are kept, so the `terrainPhotoTextures` setting can swap back and forth live.
 */
export const PHOTO_LAYERS = ['grass', 'dirt'] as const;
export type PhotoLayer = (typeof PHOTO_LAYERS)[number];
export type PhotoFlags = Record<PhotoLayer, boolean>;
export const NO_PHOTO: PhotoFlags = { grass: false, dirt: false };

/** Per-surface derivation parameters (tuned by eye against docs/art/reference-target-3.jpg). */
export interface DeriveParams {
  /** Normal strength (slope multiplier on the 0..1 height field, per texel at 256 px). */
  normal: number;
  /** Roughness at height 0 and 1. */
  roughLo: number;
  roughHi: number;
  /** Fine-detail contrast around a ~N/48 px blur (1 = photo as is; lower = softer, less noisy at distance). */
  contrast: number;
  /** Saturation multiplier around per-texel luminance. */
  saturation: number;
  /** Brightness multiplier. */
  gain: number;
}

export const PHOTO_PARAMS: Record<PhotoLayer, DeriveParams> = {
  grass: { normal: 1.3, roughLo: 0.97, roughHi: 0.84, contrast: 0.56, saturation: 1.34, gain: 1.2 },
  dirt: { normal: 2.4, roughLo: 0.95, roughHi: 0.78, contrast: 0.85, saturation: 1.12, gain: 1.0 },
};

export function photoUrl(layer: PhotoLayer, base = '/'): string {
  return `${base.endsWith('/') ? base : `${base}/`}textures/terrain/${layer}.webp`;
}

const sat = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Wrap-around 3-tap box blur repeated `passes` times (≈ Gaussian, sigma ≈ sqrt(passes·2/3)·r). */
export function blurWrap(f: Float32Array, N: number, r: number, passes = 2): Float32Array {
  let a = Float32Array.from(f);
  const b = new Float32Array(f.length);
  const win = 2 * r + 1;
  for (let p = 0; p < passes; p++) {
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
 * Height in 0..1 from sRGB albedo luminance: bright blades, pebbles and ridges are high, gaps and cracks low.
 * Band-passed (fine noise softened, broad light/dark areas reduced) and normalised on the 1st..99th percentile.
 */
export function heightFromAlbedo(rgba: ArrayLike<number>, N: number): Float32Array {
  const L = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) L[k] = (0.2126 * rgba[k * 4] + 0.7152 * rgba[k * 4 + 1] + 0.0722 * rgba[k * 4 + 2]) / 255;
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

/**
 * Builds a full terrain layer from an RGBA8 albedo image (size N², tileable):
 * albedo = sRGB RGB + height in A; detail = Sobel normal XY (0.5-centred, same convention as the procedural
 * layers), roughness (lerp roughLo..roughHi by height), cavity (darker where lower than its neighbourhood).
 */
export function derivePhotoLayer(rgba: ArrayLike<number>, N: number, p: DeriveParams): { albedo: Uint8Array; detail: Uint8Array } {
  if (rgba.length !== N * N * 4) throw new RangeError(`expected ${N * N * 4} bytes, got ${rgba.length}`);
  const h = heightFromAlbedo(rgba, N);
  const avg = blurWrap(h, N, 2, 1);
  const col = gradeAlbedo(rgba, N, p);
  const albedo = new Uint8Array(N * N * 4);
  const detail = new Uint8Array(N * N * 4);
  // Sobel kernel sums to 8 per axis vs 2 for central differences, so /4 matches the procedural scale.
  const s = (p.normal * (N / 256)) / 4;
  const at = (x: number, y: number): number => h[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const dx = gx * s, dy = gy * s;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const cav = sat(0.82 + (h[k] - avg[k]) * 1.6 + h[k] * 0.18);
      albedo[k * 4] = col[k * 3];
      albedo[k * 4 + 1] = col[k * 3 + 1];
      albedo[k * 4 + 2] = col[k * 3 + 2];
      albedo[k * 4 + 3] = Math.round(h[k] * 255);
      detail[k * 4] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      detail[k * 4 + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      detail[k * 4 + 2] = Math.round(sat(p.roughLo + (p.roughHi - p.roughLo) * h[k]) * 255);
      detail[k * 4 + 3] = Math.round(cav * 255);
    }
  }
  return { albedo, detail };
}

/**
 * Art grade of the photo albedo, in sRGB bytes: fine contrast reduced around a local blur (softer, painterly
 * read at god-game distance), then saturation around luminance and a gain. Returns RGB8 (N² × 3).
 */
export function gradeAlbedo(rgba: ArrayLike<number>, N: number, p: Pick<DeriveParams, 'contrast' | 'saturation' | 'gain'>): Uint8Array {
  const r = Math.max(1, Math.round(N / 96));
  const ch = [0, 1, 2].map((c) => {
    const f = new Float32Array(N * N);
    for (let k = 0; k < N * N; k++) f[k] = rgba[k * 4 + c] / 255;
    return { f, b: blurWrap(f, N, r, 2) };
  });
  const out = new Uint8Array(N * N * 3);
  for (let k = 0; k < N * N; k++) {
    const v = ch.map(({ f, b }) => b[k] + (f[k] - b[k]) * p.contrast);
    const l = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
    for (let c = 0; c < 3; c++) out[k * 3 + c] = Math.round(sat((l + (v[c] - l) * p.saturation) * p.gain) * 255);
  }
  return out;
}

/** Decodes an image blob to RGBA8 at N² (browser only: createImageBitmap + OffscreenCanvas or canvas). */
export async function decodeImageRgba(blob: Blob, N: number): Promise<Uint8ClampedArray> {
  const bmp = await createImageBitmap(blob, {
    resizeWidth: N, resizeHeight: N, resizeQuality: 'high', colorSpaceConversion: 'none', premultiplyAlpha: 'none',
  });
  try {
    const canvas: OffscreenCanvas | HTMLCanvasElement = typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(N, N)
      : Object.assign(document.createElement('canvas'), { width: N, height: N });
    const ctx = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!ctx) throw new Error('2D canvas unavailable');
    ctx.drawImage(bmp, 0, 0, N, N);
    return ctx.getImageData(0, 0, N, N).data;
  } finally {
    bmp.close();
  }
}

export interface PhotoLoadOptions {
  /** Called with 0..1 as images finish. */
  onProgress?: (fraction: number) => void;
  /** Injected for tests; defaults to fetch + decodeImageRgba. */
  loadRgba?: (layer: PhotoLayer, N: number) => Promise<ArrayLike<number>>;
  /** Injected for tests; defaults to console.warn. */
  warn?: (msg: string) => void;
  base?: string;
}

export interface PhotoLayers {
  /** Which layers loaded successfully (the others stay procedural). */
  readonly loaded: PhotoFlags;
  /** Which layers currently hold photo data in the textures. */
  readonly active: PhotoFlags;
  /** Swaps photo or procedural bytes into the textures. Returns the flags now active. */
  setEnabled(on: boolean): PhotoFlags;
  /** Wall-clock ms for fetch + decode + derive (all layers, in parallel). */
  readonly loadMs: number;
}

/**
 * Loads every photo layer and keeps both photo and procedural bytes. Never rejects: a layer whose image fails
 * keeps its procedural data, with a console warning. Call `setEnabled(true)` to show the photos.
 */
export async function loadPhotoLayers(tex: TerrainTextures, opts: PhotoLoadOptions = {}): Promise<PhotoLayers> {
  const N = tex.size;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const base = opts.base ?? '/';
  const loadRgba = opts.loadRgba ?? (async (layer: PhotoLayer, n: number) => {
    const res = await fetch(photoUrl(layer, base));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return decodeImageRgba(await res.blob(), n);
  });
  const t0 = performance.now();
  let done = 0;
  const photo: Partial<Record<PhotoLayer, { albedo: Uint8Array; detail: Uint8Array }>> = {};
  const proc: Partial<Record<PhotoLayer, { albedo: Uint8Array; detail: Uint8Array }>> = {};
  await Promise.all(PHOTO_LAYERS.map(async (layer) => {
    try {
      const rgba = await loadRgba(layer, N);
      photo[layer] = derivePhotoLayer(rgba, N, PHOTO_PARAMS[layer]);
      proc[layer] = tex.readLayer(TERRAIN_LAYERS[layer]);
    } catch (e) {
      warn(`[terrain] photo texture "${layer}" failed to load (${e instanceof Error ? e.message : String(e)}); using the procedural layer`);
    }
    done++;
    opts.onProgress?.(done / PHOTO_LAYERS.length);
  }));
  const loadMs = performance.now() - t0;
  const loaded: PhotoFlags = { grass: !!photo.grass, dirt: !!photo.dirt };
  let active: PhotoFlags = { ...NO_PHOTO };
  return {
    loaded,
    get active() { return active; },
    loadMs,
    setEnabled(on) {
      const next: PhotoFlags = { grass: on && loaded.grass, dirt: on && loaded.dirt };
      for (const layer of PHOTO_LAYERS) {
        if (next[layer] === active[layer]) continue;
        const src = next[layer] ? photo[layer] : proc[layer];
        if (src) tex.writeLayer(TERRAIN_LAYERS[layer], src.albedo, src.detail);
      }
      active = next;
      return active;
    },
  };
}
