import * as THREE from 'three';
import { decodeImageRgba, packPhotoLayer, type DeriveParams } from './terrainPhoto';

/**
 * Building surface textures (#105): a small shared set of tileable detail maps for the entity shader
 * (`makeEntityMaterial` in propsKit.ts), prepared offline by `scripts/textures/prepare-buildings.mjs` from
 * `docs/art/textures/tex-*.jpg` (see public/textures/buildings/README.md).
 *
 * Two RGBA8 `DataArrayTexture`s with one layer per material (`BUILDING_LAYERS`), same layout as the terrain arrays:
 * - albedo (sRGB): RGB = "detail albedo" whose mean luminance is sRGB 128 (`BUILDING_ALBEDO_MEAN` in linear), A = height
 * - detail (linear): R,G = tangent-space normal XY (0.5-centred), B = roughness, A = cavity
 *
 * The shader multiplies each part's vertex colour by albedo / mean, so the palette and tribe tint still come from the
 * models and the texture only adds variation. Until the images arrive (or if they fail) every layer is neutral
 * (albedo = mean, flat normal), which renders the plain vertex colours.
 *
 * Memory: 6 layers × 512² × 4 B × 2 arrays = 12 MiB, 16 MiB with mips. Download: about 1.2 MB of WebP.
 */
export const BUILDING_LAYERS = { stone: 0, thatch: 1, plaster: 2, timber: 3, shingle: 4, slate: 5 } as const;
export type BuildingLayer = keyof typeof BUILDING_LAYERS;
export const BUILDING_LAYER_NAMES = Object.keys(BUILDING_LAYERS) as BuildingLayer[];
export const BUILDING_TEX_SIZE = 512;
/** Linear luminance every prepared albedo is normalised to (sRGB 128). Must match TARGET_MEAN in the prep script. */
export const BUILDING_ALBEDO_MEAN = 0.2158605;

/**
 * Texture repeat in model design units (the `aMat.zw` pattern coordinates), per layer: [u, v].
 * Stone: ~12 courses per tile (course ≈ 0.062, chunky blocks as in the castle references). Thatch: 8 courses (≈ 0.07). Timber: 12 planks (≈ 0.03 wide).
 * Beams (`MAT.WOOD`) stretch the timber tile along the grain; see `WOOD_TILE`.
 */
export const BUILDING_TILE: Record<BuildingLayer, readonly [number, number]> = {
  stone: [0.75, 0.75],
  thatch: [0.56, 0.56],
  plaster: [0.7, 0.7],
  timber: [0.36, 0.36],
  shingle: [0.36, 0.36],
  slate: [0.34, 0.34],
};
/** Timber tile for beams and posts: wider planks so a plank seam rarely splits a beam, grain stretched 2×. */
export const WOOD_TILE: readonly [number, number] = [0.6, 1.2];

/** Roughness and cavity from the baked height (low = mortar, gaps, cracks). */
export const BUILDING_PARAMS: Record<BuildingLayer, Pick<DeriveParams, 'roughLo' | 'roughHi' | 'cavLo' | 'cavHi'>> = {
  stone: { roughLo: 0.96, roughHi: 0.74, cavLo: 0.62, cavHi: 1.0 },
  thatch: { roughLo: 0.98, roughHi: 0.8, cavLo: 0.7, cavHi: 1.0 },
  plaster: { roughLo: 0.95, roughHi: 0.84, cavLo: 0.86, cavHi: 1.0 },
  timber: { roughLo: 0.92, roughHi: 0.7, cavLo: 0.74, cavHi: 1.0 },
  shingle: { roughLo: 0.94, roughHi: 0.72, cavLo: 0.76, cavHi: 1.0 },
  slate: { roughLo: 0.86, roughHi: 0.6, cavLo: 0.76, cavHi: 1.0 },
};

export function buildingAlbedoUrl(layer: BuildingLayer, base = '/'): string {
  return `${base.endsWith('/') ? base : `${base}/`}textures/buildings/${layer}.webp`;
}

export function buildingDetailUrl(layer: BuildingLayer, base = '/'): string {
  return `${base.endsWith('/') ? base : `${base}/`}textures/buildings/${layer}-detail.webp`;
}

export interface BuildingTextures {
  albedo: THREE.DataArrayTexture;
  detail: THREE.DataArrayTexture;
  readonly size: number;
  /** Layers holding image data (false = neutral placeholder). */
  readonly loaded: Record<BuildingLayer, boolean>;
  /** Overwrites one layer (RGBA8, size² texels each) and flags both textures for upload. */
  writeLayer(layer: number, albedo: Uint8Array, detail: Uint8Array): void;
  dispose(): void;
}

const LAYER_COUNT = BUILDING_LAYER_NAMES.length;

/** Neutral layer bytes: albedo = the normalisation mean (ratio 1), flat normal, mid roughness, no cavity. */
function neutralLayer(N: number): { albedo: Uint8Array; detail: Uint8Array } {
  const albedo = new Uint8Array(N * N * 4);
  const detail = new Uint8Array(N * N * 4);
  for (let i = 0; i < albedo.length; i += 4) {
    albedo[i] = albedo[i + 1] = albedo[i + 2] = 128;
    albedo[i + 3] = 128;
    detail[i] = detail[i + 1] = 128;
    detail[i + 2] = 230;
    detail[i + 3] = 255;
  }
  return { albedo, detail };
}

export function createBuildingTextures(N = BUILDING_TEX_SIZE): BuildingTextures {
  const layerBytes = N * N * 4;
  const alb = new Uint8Array(layerBytes * LAYER_COUNT);
  const det = new Uint8Array(layerBytes * LAYER_COUNT);
  const neutral = neutralLayer(N);
  for (let l = 0; l < LAYER_COUNT; l++) {
    alb.set(neutral.albedo, l * layerBytes);
    det.set(neutral.detail, l * layerBytes);
  }
  const mk = (data: Uint8Array, srgb: boolean): THREE.DataArrayTexture => {
    const t = new THREE.DataArrayTexture(data, N, N, LAYER_COUNT);
    t.format = THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 4;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.name = srgb ? 'building-albedo' : 'building-detail';
    t.needsUpdate = true;
    return t;
  };
  const albedo = mk(alb, true);
  const detail = mk(det, false);
  const loaded = Object.fromEntries(BUILDING_LAYER_NAMES.map((n) => [n, false])) as Record<BuildingLayer, boolean>;
  return {
    albedo,
    detail,
    size: N,
    loaded,
    writeLayer(layer, a, d) {
      if (layer < 0 || layer >= LAYER_COUNT) throw new RangeError(`building layer ${layer} out of range`);
      if (a.length !== layerBytes || d.length !== layerBytes) throw new RangeError('building layer size mismatch');
      alb.set(a, layer * layerBytes);
      det.set(d, layer * layerBytes);
      loaded[BUILDING_LAYER_NAMES[layer]!] = true;
      albedo.needsUpdate = true;
      detail.needsUpdate = true;
    },
    dispose() {
      albedo.dispose();
      detail.dispose();
    },
  };
}

export interface BuildingLoadOptions {
  base?: string;
  /** Injected for tests; defaults to fetch + decodeImageRgba. */
  loadRgba?: (url: string, N: number) => Promise<ArrayLike<number>>;
  warn?: (msg: string) => void;
}

async function fetchDecoded(url: string, N: number): Promise<Uint8ClampedArray> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return decodeImageRgba(await res.blob(), N);
}

/**
 * Fetches and packs every layer. Never rejects: a failed layer stays neutral (plain vertex colours) with a warning.
 * Resolves with the wall-clock load time in ms.
 */
export async function loadBuildingTextures(tex: BuildingTextures, opts: BuildingLoadOptions = {}): Promise<number> {
  const N = tex.size;
  const base = opts.base ?? '/';
  const load = opts.loadRgba ?? fetchDecoded;
  const warn = opts.warn ?? ((m: string) => console.warn(m));
  const t0 = performance.now();
  await Promise.all(BUILDING_LAYER_NAMES.map(async (name) => {
    try {
      const [a, d] = await Promise.all([load(buildingAlbedoUrl(name, base), N), load(buildingDetailUrl(name, base), N)]);
      const packed = packPhotoLayer(a, d, N, BUILDING_PARAMS[name]);
      tex.writeLayer(BUILDING_LAYERS[name], packed.albedo, packed.detail);
    } catch (e) {
      warn(`[buildings] texture "${name}" failed to load (${e instanceof Error ? e.message : String(e)}); using plain colours`);
    }
  }));
  return performance.now() - t0;
}

let shared: BuildingTextures | null = null;
let sharedReady: Promise<void> | null = null;
let sharedRefs = 0;

/**
 * The process-wide building texture set used by every entity material. The first call creates neutral arrays and,
 * in a browser, starts loading the images (the arrays update in place when they arrive). In Vitest/Node nothing is
 * fetched.
 */
export function getBuildingTextures(): BuildingTextures {
  if (shared) return shared;
  shared = createBuildingTextures();
  if (typeof window !== 'undefined' && typeof fetch === 'function' && typeof createImageBitmap === 'function') {
    const tex = shared;
    sharedReady = loadBuildingTextures(tex, { base: import.meta.env.BASE_URL }).then((ms) => {
      const ok = BUILDING_LAYER_NAMES.filter((n) => tex.loaded[n]);
      console.info(`[buildings] textures ${ok.join(' ') || '-'} in ${Math.round(ms)} ms`);
    });
  } else {
    sharedReady = Promise.resolve();
  }
  return shared;
}

/** Acquires a ref-counted handle to the shared building textures; pair with `releaseBuildingTextures()`. */
export function acquireBuildingTextures(): BuildingTextures {
  const tex = getBuildingTextures();
  sharedRefs++;
  return tex;
}

/** Releases one handle to the shared building textures; disposes the GPU arrays once the last holder disposes. */
export function releaseBuildingTextures(): void {
  if (sharedRefs <= 0) return;
  sharedRefs--;
  if (sharedRefs === 0 && shared) {
    shared.dispose();
    shared = null;
    sharedReady = null;
  }
}

/** Resolves once the shared building textures have finished loading (or failed cleanly). */
export function waitForBuildingTextures(): Promise<void> {
  return sharedReady ?? Promise.resolve();
}
