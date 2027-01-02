/**
 * Dev-only art-direction Look settings (#83: colours; #84: sun, ambient, sky, fog), kept strictly separate from player `RenderSettings`
 * so art-tuning colours never leak into player quality presets or player settings storage.
 *
 * Pure TypeScript (no three.js or DOM imports) so UI logic and Vitest tests can import it directly.
 * All colour mappings are continuous across hex space (no `=== DEFAULT_LOOK` branches) and anchored
 * to the shipped baseline constants so promoting any tuned hex into `DEFAULT_LOOK` round-trips cleanly.
 */
export interface LookSettings {
  /** Colour-grade shadow tint (`postPipeline.ts` `uShadowTint`), hex `#rrggbb`. */
  shadowTintColor: string;
  /** Colour-grade highlight tint (`postPipeline.ts` `uHighTint`), hex `#rrggbb`. */
  highlightTintColor: string;
  /** Sun-projected god-ray tint (`postPipeline.ts` `uRayColor`), hex `#rrggbb`. */
  godRayColor: string;
  /** Sea shallow-to-deep water colour (`ocean.ts` body, subsurface scatter & adaptive `uAbsorb`), hex `#rrggbb`. */
  seaWaterColor: string;
  /** River & lake water body colour (`freshwater.ts` shallow/mid/deep ramp), hex `#rrggbb`. */
  riverWaterColor: string;
  /** Peak sun intensity (`envLight.ts`), scaled down towards the horizon. */
  sunIntensity: number;
  /** Sun colour near the horizon, at mid elevation and near noon (`envLight.ts`), hex `#rrggbb`. */
  sunColorLow: string;
  sunColorMid: string;
  sunColorHigh: string;
  /** PCF shadow filter radius at High (2048px cascades); lower tiers scale it by 0.75 / 0.5. */
  shadowSoftness: number;
  /** Hemisphere bounce light sky and ground colours (`envLight.ts`), hex `#rrggbb`. */
  hemiSkyColor: string;
  hemiGroundColor: string;
  /** Hemisphere intensity = `hemiBase + hemiRange * smoothstep(0, 0.6, sunElevationSine)`. */
  hemiBase: number;
  hemiRange: number;
  /** Physical sky radiance gain before horizon compression (`envSky.ts`); also feeds the IBL bake. */
  skyGain: number;
  /** Analytic horizon / zenith colours at day and at dusk (`envSky.ts`: fog, water, clouds, IBL ground), hex. */
  skyHorizonDay: string;
  skyHorizonDusk: string;
  skyZenithDay: string;
  skyZenithDusk: string;
  /** Brightness-neutral hue tint on the fog colour, which otherwise follows the sky horizon; hex. */
  fogTint: string;
  /** Terrain grass/meadow/cliff/rock/riverbed tints (#85, `terrainLook.ts`), hex `#rrggbb`. */
  terrainGrassBase: string;
  terrainGrassMeadow: string;
  terrainGrassMoist: string;
  terrainGrassDry: string;
  terrainGrassHigh: string;
  terrainCliffDark: string;
  terrainCliffWarm: string;
  terrainRockPeak: string;
  terrainPebble: string;
  terrainSilt: string;
  /** Foliage live multiplier tints (#85, `foliage.ts` / `vegetation.ts`), hex `#rrggbb` (`#ffffff` = baseline). */
  foliageBroadleafTint: string;
  foliageBushTint: string;
  foliageConiferTint: string;
  foliageTrunkTint: string;
}

export type LookKey = keyof LookSettings;
/** Look keys holding `#rrggbb` colours. */
export type LookColorKey = { [K in LookKey]: LookSettings[K] extends string ? K : never }[LookKey];
/** Look keys holding plain numbers. */
export type LookNumberKey = { [K in LookKey]: LookSettings[K] extends number ? K : never }[LookKey];

export interface LookRange {
  min: number;
  max: number;
  step: number;
}

/** Slider ranges for numeric Look keys; stored and pasted values are clamped to these. */
export const LOOK_RANGES: Readonly<Record<LookNumberKey, LookRange>> = {
  sunIntensity: { min: 0.5, max: 8, step: 0.05 },
  shadowSoftness: { min: 0, max: 6, step: 0.1 },
  hemiBase: { min: 0, max: 0.6, step: 0.01 },
  hemiRange: { min: 0, max: 0.6, step: 0.01 },
  skyGain: { min: 0.05, max: 0.6, step: 0.01 },
};

export function isLookNumberKey(key: string): key is LookNumberKey {
  return Object.prototype.hasOwnProperty.call(LOOK_RANGES, key);
}

/** Clamp a finite number into the key's range; anything else returns `null`. */
export function clampLookNumber(key: LookNumberKey, v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const r = LOOK_RANGES[key];
  return Math.min(r.max, Math.max(r.min, v));
}

/**
 * Normalise one Look value: colours become lowercase `#rrggbb`, numbers are clamped to `LOOK_RANGES`.
 * Invalid input returns `fallback`.
 */
export function normalizeLookValue<K extends LookKey>(key: K, v: unknown, fallback: LookSettings[K]): LookSettings[K] {
  if (isLookNumberKey(key)) {
    const n = clampLookNumber(key, v);
    return (n ?? fallback) as LookSettings[K];
  }
  return normalizeHex(v, fallback as string) as LookSettings[K];
}

/**
 * PCF filter radius for a cascade map size. `softness` is the High-tier (2048px cascade) radius; the
 * 1024px and 512px cascades scale it by 0.75 and 0.5, which reproduces the old fixed 2.0 / 1.5 / 1.0.
 */
export function shadowRadiusFor(cascadeSize: number, softness: number): number {
  const k = cascadeSize >= 2048 ? 1 : cascadeSize >= 1024 ? 0.75 : 0.5;
  return softness * k;
}

/** Defaults matching the shipped shader and light baselines (colours within 8-bit hex precision). */
export const DEFAULT_LOOK: LookSettings = {
  shadowTintColor: '#dce7ff',
  highlightTintColor: '#fff1d9',
  godRayColor: '#ffdb9e',
  seaWaterColor: '#14ada8',
  riverWaterColor: '#0d8070',
  // Sun, ambient, sky and fog (#84): the values `envLight.ts` / `envSky.ts` shipped as constants.
  sunIntensity: 3.5,
  sunColorLow: '#ff9a52',
  sunColorMid: '#ffd3a0',
  sunColorHigh: '#fff1d6',
  shadowSoftness: 2.0,
  hemiSkyColor: '#88b2e0',
  hemiGroundColor: '#6b5a3a',
  hemiBase: 0.12,
  hemiRange: 0.13,
  skyGain: 0.22,
  skyHorizonDay: '#9ec4e6',
  skyHorizonDusk: '#c98862',
  skyZenithDay: '#1d5ca8',
  skyZenithDusk: '#203864',
  fogTint: '#ffffff',
  // Terrain & foliage tints (#85): anchored to shipped `terrainLook.ts` and `vegetation.ts` baselines.
  terrainGrassBase: '#9ab078',
  terrainGrassMeadow: '#c8ba64',
  terrainGrassMoist: '#6cb868',
  terrainGrassDry: '#bfa56c',
  terrainGrassHigh: '#949c7c',
  terrainCliffDark: '#5c381f',
  terrainCliffWarm: '#8f6130',
  terrainRockPeak: '#6b5e4f',
  terrainPebble: '#a39478',
  terrainSilt: '#8a7d5e',
  foliageBroadleafTint: '#ffffff',
  foliageBushTint: '#ffffff',
  foliageConiferTint: '#ffffff',
  foliageTrunkTint: '#ffffff',
};

export interface SeaWaterPalette {
  shallow: [number, number, number];
  deep: [number, number, number];
  subsurface: [number, number, number];
  /** Per-unit-depth Beer-Lambert absorption before `waterClarity` murk scaling. */
  absorb: [number, number, number];
}

export interface RiverWaterPalette {
  shallow: [number, number, number];
  mid: [number, number, number];
  deep: [number, number, number];
}

const HEX_RE = /^#[0-9a-f]{6}$/i;

export function isValidHex(v: unknown): v is string {
  return typeof v === 'string' && HEX_RE.test(v.trim());
}

export function normalizeHex(v: unknown, fallback: string): string {
  return isValidHex(v) ? v.trim().toLowerCase() : fallback;
}

/** Decode `#rrggbb` into sRGB `[0..1, 0..1, 0..1]` components. Invalid input falls back to white. */
export function hexToRgb(hex: string): [number, number, number] {
  if (!isValidHex(hex)) return [1, 1, 1];
  const h = hex.trim();
  return [
    parseInt(h.slice(1, 3), 16) / 255,
    parseInt(h.slice(3, 5), 16) / 255,
    parseInt(h.slice(5, 7), 16) / 255,
  ];
}

const linCh = (c: number) => Math.pow(Math.min(1, Math.max(0, c)), 2.2);
const linVec = (r: number, g: number, b: number, scale = 1): [number, number, number] => [
  linCh(r) * scale,
  linCh(g) * scale,
  linCh(b) * scale,
];
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep01 = (x: number) => {
  const t = Math.min(1, Math.max(0, x));
  return t * t * (3 - 2 * t);
};
const rgbDist = (a: readonly [number, number, number], b: readonly [number, number, number]) =>
  Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Convert a hex colour into a brightness-neutral colour-grade multiplier centred around `(1, 1, 1)`
 * so tinting shadows or highlights shifts hue without darkening the image. Clamped to `[0.5, 1.5]`.
 */
export function tintFromHex(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex);
  const mean = (r + g + b) / 3;
  if (mean < 0.01) return [1, 1, 1];
  const clamp = (x: number) => Math.min(1.5, Math.max(0.5, x));
  return [clamp(r / mean), clamp(g / mean), clamp(b / mean)];
}

// Fixed baseline anchors (independent of `DEFAULT_LOOK` so editing `DEFAULT_LOOK` stays faithful).
const SHADOW_REF = tintFromHex('#dce7ff');
const SHADOW_ANCHOR: readonly [number, number, number] = [0.93, 0.98, 1.08];
const SHADOW_RATIO: readonly [number, number, number] = [
  SHADOW_ANCHOR[0] / SHADOW_REF[0],
  SHADOW_ANCHOR[1] / SHADOW_REF[1],
  SHADOW_ANCHOR[2] / SHADOW_REF[2],
];

const HIGH_REF = tintFromHex('#fff1d9');
const HIGH_ANCHOR: readonly [number, number, number] = [1.06, 1.0, 0.9];
const HIGH_RATIO: readonly [number, number, number] = [
  HIGH_ANCHOR[0] / HIGH_REF[0],
  HIGH_ANCHOR[1] / HIGH_REF[1],
  HIGH_ANCHOR[2] / HIGH_REF[2],
];

const RAY_REF = hexToRgb('#ffdb9e');
const RAY_ANCHOR: readonly [number, number, number] = [1.0, 0.86, 0.62];
const RAY_RATIO: readonly [number, number, number] = [
  RAY_ANCHOR[0] / RAY_REF[0],
  RAY_ANCHOR[1] / RAY_REF[1],
  RAY_ANCHOR[2] / RAY_REF[2],
];

/** Continuous shadow-grade multiplier; reproduces `(0.93, 0.98, 1.08)` at `#dce7ff`. */
export function shadowTintFromHex(hex: string): [number, number, number] {
  const t = tintFromHex(hex);
  return [t[0] * SHADOW_RATIO[0], t[1] * SHADOW_RATIO[1], t[2] * SHADOW_RATIO[2]];
}

/** Continuous highlight-grade multiplier; reproduces `(1.06, 1.0, 0.9)` at `#fff1d9`. */
export function highlightTintFromHex(hex: string): [number, number, number] {
  const t = tintFromHex(hex);
  return [t[0] * HIGH_RATIO[0], t[1] * HIGH_RATIO[1], t[2] * HIGH_RATIO[2]];
}

/** Continuous god-ray colour; reproduces `(1.0, 0.86, 0.62)` at `#ffdb9e`. */
export function godRayColorFromHex(hex: string): [number, number, number] {
  const c = hexToRgb(hex);
  return [c[0] * RAY_RATIO[0], c[1] * RAY_RATIO[1], c[2] * RAY_RATIO[2]];
}

const SEA_REF_RGB = hexToRgb('#14ada8');
const SEA_SHALLOW_ANCHOR = linVec(0.08, 0.68, 0.66, 1.2);
const SEA_DEEP_ANCHOR = linVec(0.032, 0.21, 0.36, 1.25);
const SEA_SUB_ANCHOR = linVec(0.2, 0.8, 0.65);
const SEA_ABSORB_ANCHOR: readonly [number, number, number] = [2.2, 0.42, 0.3];
/** Weighted mean optical depth of `SEA_ABSORB_ANCHOR` under ocean `dot(Tv, (0.25, 0.45, 0.3))`. */
const SEA_ABSORB_NEUTRAL = 0.83;

const seaLift = (c: number) => linCh(c + (1 - c) * 0.13);
const SEA_SHALLOW_K = [0, 1, 2].map((i) => SEA_SHALLOW_ANCHOR[i] / linCh(SEA_REF_RGB[i])) as [number, number, number];
const SEA_DEEP_K = [0, 1, 2].map((i) => SEA_DEEP_ANCHOR[i] / linCh(SEA_REF_RGB[i])) as [number, number, number];
const SEA_SUB_K = [0, 1, 2].map((i) => SEA_SUB_ANCHOR[i] / seaLift(SEA_REF_RGB[i])) as [number, number, number];

/**
 * Continuously derive linear ocean shallow/deep/subsurface scatter colours and adaptive Beer-Lambert
 * absorption from `seaWaterColor`.
 *
 * Reproduces the shipped ocean shader constants at `#14ada8`, and smoothly relaxes `absorb` from
 * teal-tuned `(2.2, 0.42, 0.3)` toward achromatic `0.83` for off-teal picks so `1 - Tv` in shallow
 * water does not skew non-teal colours red while keeping `waterClarity` transparency consistent.
 */
export function seaWaterPalette(hex: string): SeaWaterPalette {
  const rgb = hexToRgb(hex);
  const offTeal = smoothstep01(rgbDist(rgb, SEA_REF_RGB) / 0.35);
  const shallow: [number, number, number] = [0, 0, 0];
  const deep: [number, number, number] = [0, 0, 0];
  const subsurface: [number, number, number] = [0, 0, 0];
  const absorb: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const lin = linCh(rgb[i]);
    shallow[i] = lin * lerp(SEA_SHALLOW_K[i], 1.2, offTeal);
    deep[i] = lin * lerp(SEA_DEEP_K[i], 0.18, offTeal);
    subsurface[i] = seaLift(rgb[i]) * lerp(SEA_SUB_K[i], 1.0, offTeal);
    absorb[i] = lerp(SEA_ABSORB_ANCHOR[i], SEA_ABSORB_NEUTRAL, offTeal);
  }
  return { shallow, deep, subsurface, absorb };
}

const RIVER_REF_RGB = hexToRgb('#0d8070');
const RIVER_SHALLOW_ANCHOR = linVec(0.24, 0.74, 0.62);
const RIVER_MID_ANCHOR = linVec(0.05, 0.5, 0.44);
const RIVER_DEEP_ANCHOR = linVec(0.02, 0.29, 0.28);

const riverLift = (c: number) => linCh(c + (1 - c) * 0.2);
const RIVER_SHALLOW_K = [0, 1, 2].map((i) => RIVER_SHALLOW_ANCHOR[i] / riverLift(RIVER_REF_RGB[i])) as [number, number, number];
const RIVER_MID_K = [0, 1, 2].map((i) => RIVER_MID_ANCHOR[i] / linCh(RIVER_REF_RGB[i])) as [number, number, number];
const RIVER_DEEP_K = [0, 1, 2].map((i) => RIVER_DEEP_ANCHOR[i] / linCh(RIVER_REF_RGB[i])) as [number, number, number];

/**
 * Continuously derive linear freshwater shallow, mid-channel, and deep-pool colours from `riverWaterColor`.
 * Reproduces the shipped freshwater shader constants at `#0d8070`.
 */
export function riverWaterPalette(hex: string): RiverWaterPalette {
  const rgb = hexToRgb(hex);
  const offTeal = smoothstep01(rgbDist(rgb, RIVER_REF_RGB) / 0.35);
  const shallow: [number, number, number] = [0, 0, 0];
  const mid: [number, number, number] = [0, 0, 0];
  const deep: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const lin = linCh(rgb[i]);
    shallow[i] = riverLift(rgb[i]) * lerp(RIVER_SHALLOW_K[i], 1.35, offTeal);
    mid[i] = lin * lerp(RIVER_MID_K[i], 1.0, offTeal);
    deep[i] = lin * lerp(RIVER_DEEP_K[i], 0.3, offTeal);
  }
  return { shallow, mid, deep };
}

export type TerrainLookKey =
  | 'terrainGrassBase' | 'terrainGrassMeadow' | 'terrainGrassMoist' | 'terrainGrassDry' | 'terrainGrassHigh'
  | 'terrainCliffDark' | 'terrainCliffWarm' | 'terrainRockPeak' | 'terrainPebble' | 'terrainSilt';

export type FoliageLookKey =
  | 'foliageBroadleafTint' | 'foliageBushTint' | 'foliageConiferTint' | 'foliageTrunkTint';

type Vec3Tuple = [number, number, number];

export interface TerrainLookPalette {
  procBase: Vec3Tuple;
  procMeadow: Vec3Tuple;
  procMoist: Vec3Tuple;
  procDry: Vec3Tuple;
  procHigh: Vec3Tuple;
  photoBase: Vec3Tuple;
  photoMeadow: Vec3Tuple;
  photoMoist: Vec3Tuple;
  photoDry: Vec3Tuple;
  photoHigh: Vec3Tuple;
  cliffDark: Vec3Tuple;
  cliffShadow: Vec3Tuple;
  cliffWarm: Vec3Tuple;
  cliffPale: Vec3Tuple;
  peakLight: Vec3Tuple;
  peakDark: Vec3Tuple;
  pebbleLight: Vec3Tuple;
  pebbleDark: Vec3Tuple;
  siltLight: Vec3Tuple;
  siltDark: Vec3Tuple;
}

export interface FoliageLookPalette {
  broadleaf: Vec3Tuple;
  bush: Vec3Tuple;
  conifer: Vec3Tuple;
  trunk: Vec3Tuple;
}

/** Ratio-anchored RGB scale: reproduces `anchor` exactly at `refHex`, scales continuously with any hex pick. */
function anchoredRgb(hex: string, refHex: string, anchor: readonly [number, number, number]): Vec3Tuple {
  const c = hexToRgb(hex);
  const r = hexToRgb(refHex);
  return [
    (c[0] / Math.max(1e-4, r[0])) * anchor[0],
    (c[1] / Math.max(1e-4, r[1])) * anchor[1],
    (c[2] / Math.max(1e-4, r[2])) * anchor[2],
  ];
}

/**
 * Continuously derive all terrain shader colour uniforms from Look hex picks (#85).
 * Reproduces every shipped literal in `terrainLook.ts` exactly at `DEFAULT_LOOK`.
 */
export function terrainLookPalette(look: Pick<LookSettings, TerrainLookKey>): TerrainLookPalette {
  return {
    procBase:    anchoredRgb(look.terrainGrassBase,   '#9ab078', [1.1, 1.12, 0.62]),
    procMeadow:  anchoredRgb(look.terrainGrassMeadow, '#c8ba64', [1.5, 1.22, 0.4]),
    procMoist:   anchoredRgb(look.terrainGrassMoist,  '#6cb868', [0.62, 1.18, 0.48]),
    procDry:     anchoredRgb(look.terrainGrassDry,    '#bfa56c', [1.25, 1.05, 0.56]),
    procHigh:    anchoredRgb(look.terrainGrassHigh,   '#949c7c', [0.85, 0.86, 0.66]),
    photoBase:   anchoredRgb(look.terrainGrassBase,   '#9ab078', [1.0, 1.13, 0.94]),
    photoMeadow: anchoredRgb(look.terrainGrassMeadow, '#c8ba64', [1.3, 1.25, 0.72]),
    photoMoist:  anchoredRgb(look.terrainGrassMoist,  '#6cb868', [0.78, 1.2, 0.8]),
    photoDry:    anchoredRgb(look.terrainGrassDry,    '#bfa56c', [1.18, 1.08, 0.82]),
    photoHigh:   anchoredRgb(look.terrainGrassHigh,   '#949c7c', [0.94, 1.0, 0.88]),
    cliffDark:   anchoredRgb(look.terrainCliffDark,   '#5c381f', [0.36, 0.22, 0.12]),
    cliffShadow: anchoredRgb(look.terrainCliffDark,   '#5c381f', [0.25, 0.16, 0.1]),
    cliffWarm:   anchoredRgb(look.terrainCliffWarm,   '#8f6130', [0.56, 0.38, 0.19]),
    cliffPale:   anchoredRgb(look.terrainCliffWarm,   '#8f6130', [0.6, 0.49, 0.34]),
    peakLight:   anchoredRgb(look.terrainRockPeak,    '#6b5e4f', [0.42, 0.37, 0.31]),
    peakDark:    anchoredRgb(look.terrainRockPeak,    '#6b5e4f', [0.3, 0.25, 0.2]),
    pebbleLight: anchoredRgb(look.terrainPebble,      '#a39478', [0.64, 0.58, 0.47]),
    pebbleDark:  anchoredRgb(look.terrainPebble,      '#a39478', [0.38, 0.36, 0.32]),
    siltLight:   anchoredRgb(look.terrainSilt,        '#8a7d5e', [0.54, 0.49, 0.37]),
    siltDark:    anchoredRgb(look.terrainSilt,        '#8a7d5e', [0.38, 0.39, 0.29]),
  };
}

/**
 * Convert foliage Look hex picks into linear RGB multipliers (`#ffffff` -> `[1, 1, 1]`, bit-identical baseline, #85).
 */
export function foliageLookPalette(look: Pick<LookSettings, FoliageLookKey>): FoliageLookPalette {
  const toLin = (hex: string): Vec3Tuple => {
    const [r, g, b] = hexToRgb(hex);
    return linVec(r, g, b);
  };
  return {
    broadleaf: toLin(look.foliageBroadleafTint),
    bush:      toLin(look.foliageBushTint),
    conifer:   toLin(look.foliageConiferTint),
    trunk:     toLin(look.foliageTrunkTint),
  };
}
