/**
 * Dev-only art-direction Look settings (#83), kept strictly separate from player `RenderSettings`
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
}

export type LookKey = keyof LookSettings;

/** Defaults matching the shipped shader baselines (within 8-bit hex precision). */
export const DEFAULT_LOOK: LookSettings = {
  shadowTintColor: '#dce7ff',
  highlightTintColor: '#fff1d9',
  godRayColor: '#ffdb9e',
  seaWaterColor: '#14ada8',
  riverWaterColor: '#0d8070',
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
