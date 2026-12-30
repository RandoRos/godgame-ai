import { TERRAIN_LAYERS, type TerrainTextures } from './texturesTerrain';

/**
 * Photo (image) terrain layers prepared offline from the art texture sheets by
 * `scripts/textures/prepare-terrain.mjs` (see public/textures/terrain/README.md).
 *
 * Each surface ships as two small opaque RGB WebPs:
 *  - `<layer>.webp`        pre-graded sRGB albedo (ready for GPU upload)
 *  - `<layer>-detail.webp` R = Sobel normal X, G = Sobel normal Y, B = derived height
 *
 * Keeping both files opaque avoids Canvas 2D premultiplied-alpha RGB destruction while eliminating runtime
 * blur/sort/Sobel stalls at boot (~15–30 ms decode + linear byte pack instead of ~250 ms/layer).
 * Procedural fallback bytes are baked lazily via `tex.bakeProcedural` only on load failure or when the user
 * switches `terrainPhotoTextures` off.
 */
export const PHOTO_LAYERS = ['grass', 'dirt'] as const;
export type PhotoLayer = (typeof PHOTO_LAYERS)[number];
export type PhotoFlags = Record<PhotoLayer, boolean>;
export const NO_PHOTO: PhotoFlags = { grass: false, dirt: false };

/** Per-surface packing & fallback-derivation parameters (tuned against docs/art/reference-target-3.jpg). */
export interface DeriveParams {
  /** Normal strength (used by `derivePhotoLayer` runtime fallback when no pre-baked detail map is supplied). */
  normal: number;
  /** Roughness at height 0 and 1. */
  roughLo: number;
  roughHi: number;
  /** Cavity/AO at height 0 and 1 (gentle on photo grass to avoid double-darkening blade crevices). */
  cavLo: number;
  cavHi: number;
  /** Fine-detail contrast around a ~N/48 px blur (fallback runtime grade). */
  contrast: number;
  /** Saturation multiplier around per-texel luminance (fallback runtime grade). */
  saturation: number;
  /** Brightness multiplier (fallback runtime grade). */
  gain: number;
}

export const PHOTO_PARAMS: Record<PhotoLayer, DeriveParams> = {
  grass: { normal: 1.15, roughLo: 0.96, roughHi: 0.84, cavLo: 0.9, cavHi: 1.0, contrast: 0.65, saturation: 1.08, gain: 1.24 },
  dirt: { normal: 2.4, roughLo: 0.95, roughHi: 0.78, cavLo: 0.8, cavHi: 1.0, contrast: 0.88, saturation: 1.1, gain: 1.02 },
};

export function photoUrl(layer: PhotoLayer, base = '/'): string {
  return `${base.endsWith('/') ? base : `${base}/`}textures/terrain/${layer}.webp`;
}

export function photoDetailUrl(layer: PhotoLayer, base = '/'): string {
  return `${base.endsWith('/') ? base : `${base}/`}textures/terrain/${layer}-detail.webp`;
}

const sat = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Fast runtime pack (~1–2 ms at 512²) from pre-baked opaque RGB images:
 * - `albedoRgba`: pre-graded sRGB albedo RGB
 * - `detailRgba`: R = normal X, G = normal Y, B = height
 * Produces the `DataArrayTexture` albedo (RGB + height in A) and detail (normal XY + roughness + cavity).
 */
export function packPhotoLayer(
  albedoRgba: ArrayLike<number>,
  detailRgba: ArrayLike<number>,
  N: number,
  p: Pick<DeriveParams, 'roughLo' | 'roughHi' | 'cavLo' | 'cavHi'>,
): { albedo: Uint8Array; detail: Uint8Array } {
  const bytes = N * N * 4;
  if (albedoRgba.length !== bytes || detailRgba.length !== bytes) {
    throw new RangeError(`expected ${bytes} bytes per image, got ${albedoRgba.length} and ${detailRgba.length}`);
  }
  const albedo = new Uint8Array(bytes);
  const detail = new Uint8Array(bytes);
  const rLo = p.roughLo, rSpan = p.roughHi - p.roughLo;
  const cLo = p.cavLo, cSpan = p.cavHi - p.cavLo;
  for (let i = 0; i < bytes; i += 4) {
    const hb = detailRgba[i + 2]!;
    const h = hb / 255;
    albedo[i] = albedoRgba[i]!;
    albedo[i + 1] = albedoRgba[i + 1]!;
    albedo[i + 2] = albedoRgba[i + 2]!;
    albedo[i + 3] = hb;
    detail[i] = detailRgba[i]!;
    detail[i + 1] = detailRgba[i + 1]!;
    detail[i + 2] = Math.round(sat(rLo + rSpan * h) * 255);
    detail[i + 3] = Math.round(sat(cLo + cSpan * h) * 255);
  }
  return { albedo, detail };
}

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
  for (let k = 0; k < N * N; k++) L[k] = (0.2126 * rgba[k * 4]! + 0.7152 * rgba[k * 4 + 1]! + 0.0722 * rgba[k * 4 + 2]!) / 255;
  const fine = blurWrap(L, N, 1, 1);
  const broad = blurWrap(L, N, Math.max(2, Math.round(N / 32)), 2);
  const h = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) h[k] = fine[k]! - 0.6 * broad[k]!;
  const sorted = Float32Array.from(h).sort();
  const lo = sorted[Math.floor(sorted.length * 0.01)]!;
  const hi = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]!;
  const span = hi - lo || 1;
  for (let k = 0; k < N * N; k++) h[k] = sat((h[k]! - lo) / span);
  return h;
}

/**
 * Builds a full terrain layer from an unbaked RGBA8 albedo image (size N², tileable):
 * albedo = sRGB RGB + height in A; detail = Sobel normal XY (0.5-centred, same convention as the procedural
 * layers), roughness (lerp roughLo..roughHi by height), cavity. Used when no pre-baked `-detail.webp` is provided.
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
  const at = (x: number, y: number): number => h[((y + N) % N) * N + ((x + N) % N)]!;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const dx = gx * s, dy = gy * s;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const cav = sat(p.cavLo + (h[k]! - avg[k]!) * 0.8 + h[k]! * (p.cavHi - p.cavLo));
      albedo[k * 4] = col[k * 3]!;
      albedo[k * 4 + 1] = col[k * 3 + 1]!;
      albedo[k * 4 + 2] = col[k * 3 + 2]!;
      albedo[k * 4 + 3] = Math.round(h[k]! * 255);
      detail[k * 4] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      detail[k * 4 + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      detail[k * 4 + 2] = Math.round(sat(p.roughLo + (p.roughHi - p.roughLo) * h[k]!) * 255);
      detail[k * 4 + 3] = Math.round(cav * 255);
    }
  }
  return { albedo, detail };
}

/**
 * Art grade of a raw photo albedo, in sRGB bytes: fine contrast reduced around a local blur (softer, painterly
 * read at god-game distance), then saturation around luminance and a gain. Returns RGB8 (N² × 3).
 */
export function gradeAlbedo(rgba: ArrayLike<number>, N: number, p: Pick<DeriveParams, 'contrast' | 'saturation' | 'gain'>): Uint8Array {
  const r = Math.max(1, Math.round(N / 96));
  const ch = [0, 1, 2].map((c) => {
    const f = new Float32Array(N * N);
    for (let k = 0; k < N * N; k++) f[k] = rgba[k * 4 + c]! / 255;
    return { f, b: blurWrap(f, N, r, 2) };
  });
  const out = new Uint8Array(N * N * 3);
  for (let k = 0; k < N * N; k++) {
    const v = ch.map(({ f, b }) => b[k]! + (f[k]! - b[k]!) * p.contrast);
    const l = 0.2126 * v[0]! + 0.7152 * v[1]! + 0.0722 * v[2]!;
    for (let c = 0; c < 3; c++) out[k * 3 + c] = Math.round(sat((l + (v[c]! - l) * p.saturation) * p.gain) * 255);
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
  /** Called with 0..1 as layers finish. */
  onProgress?: (fraction: number) => void;
  /** Injected for tests; defaults to fetch + decodeImageRgba for `<layer>.webp`. */
  loadRgba?: (layer: PhotoLayer, N: number) => Promise<ArrayLike<number>>;
  /** Injected for tests; defaults to fetch + decodeImageRgba for `<layer>-detail.webp`. */
  loadDetailRgba?: (layer: PhotoLayer, N: number) => Promise<ArrayLike<number>>;
  /** Injected for tests; defaults to console.warn. */
  warn?: (msg: string) => void;
  base?: string;
}

export interface PhotoLayers {
  /** Which layers loaded successfully (the others fall back to procedural). */
  readonly loaded: PhotoFlags;
  /** Which layers currently hold photo data in the textures. */
  readonly active: PhotoFlags;
  /** Swaps photo or procedural bytes into the textures. Returns the flags now active. */
  setEnabled(on: boolean): PhotoFlags;
  /** Wall-clock ms for fetch + decode + pack (all layers, in parallel). */
  readonly loadMs: number;
}

async function fetchDecoded(url: string, N: number): Promise<Uint8ClampedArray> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return decodeImageRgba(await res.blob(), N);
}

/**
 * Loads every pre-baked photo layer (`<layer>.webp` + `<layer>-detail.webp`). Never rejects: a layer whose
 * image fails falls back to procedural bytes (baked lazily if skipped at startup) with a console warning.
 * Procedural backups for loaded layers are only generated on demand if `setEnabled(false)` is called later.
 */
export async function loadPhotoLayers(tex: TerrainTextures, opts: PhotoLoadOptions = {}): Promise<PhotoLayers> {
  const N = tex.size;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const base = opts.base ?? '/';
  const loadAlbedo = opts.loadRgba ?? ((layer: PhotoLayer, n: number) => fetchDecoded(photoUrl(layer, base), n));
  const loadDetail = opts.loadDetailRgba ?? (opts.loadRgba
    ? null
    : ((layer: PhotoLayer, n: number) => fetchDecoded(photoDetailUrl(layer, base), n)));
  const t0 = performance.now();
  let done = 0;
  const photo: Partial<Record<PhotoLayer, { albedo: Uint8Array; detail: Uint8Array }>> = {};
  const proc: Partial<Record<PhotoLayer, { albedo: Uint8Array; detail: Uint8Array }>> = {};
  const getProc = (layer: PhotoLayer) => (proc[layer] ??= tex.bakeProcedural(TERRAIN_LAYERS[layer]));
  await Promise.all(PHOTO_LAYERS.map(async (layer) => {
    try {
      if (loadDetail) {
        const [albRgba, detRgba] = await Promise.all([loadAlbedo(layer, N), loadDetail(layer, N)]);
        photo[layer] = packPhotoLayer(albRgba, detRgba, N, PHOTO_PARAMS[layer]);
      } else {
        const albRgba = await loadAlbedo(layer, N);
        photo[layer] = derivePhotoLayer(albRgba, N, PHOTO_PARAMS[layer]);
      }
    } catch (e) {
      warn(`[terrain] photo texture "${layer}" failed to load (${e instanceof Error ? e.message : String(e)}); using the procedural layer`);
      // Ensure skipped layers are populated with procedural bytes on fallback.
      const fallback = getProc(layer);
      tex.writeLayer(TERRAIN_LAYERS[layer], fallback.albedo, fallback.detail);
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
        const idx = TERRAIN_LAYERS[layer];
        if (next[layer] === active[layer] && tex.isPopulated(idx)) continue;
        const src = next[layer] ? photo[layer] : getProc(layer);
        if (src) tex.writeLayer(idx, src.albedo, src.detail);
      }
      active = next;
      return active;
    },
  };
}
