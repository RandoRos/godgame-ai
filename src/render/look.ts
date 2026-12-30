/**
 * Dev-only art-direction Look settings (#83), kept strictly separate from player `RenderSettings`
 * so art-tuning colours never leak into player quality presets or player settings storage.
 *
 * Pure TypeScript (no three.js or DOM imports) so UI logic and Vitest tests can import it directly.
 */
export interface LookSettings {
  /** Colour-grade shadow tint (`postPipeline.ts` `uShadowTint`), hex `#rrggbb`. */
  shadowTintColor: string;
  /** Colour-grade highlight tint (`postPipeline.ts` `uHighTint`), hex `#rrggbb`. */
  highlightTintColor: string;
  /** Sun-projected god-ray tint (`postPipeline.ts` `uRayColor`), hex `#rrggbb`. */
  godRayColor: string;
  /** Sea shallow-to-deep water colour (`ocean.ts` body & subsurface scatter), hex `#rrggbb`. */
  seaWaterColor: string;
  /** River & lake water body colour (`freshwater.ts` shallow/mid/deep ramp), hex `#rrggbb`. */
  riverWaterColor: string;
}

export type LookKey = keyof LookSettings;

/** Defaults matching the hard-coded shader baselines on `main` (within 8-bit hex precision). */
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

/**
 * Derive linear ocean shallow, deep, and wave-crest subsurface colours from `seaWaterColor`.
 * Returns the exact `main` shader constants when given `DEFAULT_LOOK.seaWaterColor`.
 */
export function seaWaterPalette(hex: string): SeaWaterPalette {
  if (normalizeHex(hex, DEFAULT_LOOK.seaWaterColor) === DEFAULT_LOOK.seaWaterColor) {
    return {
      shallow: linVec(0.08, 0.68, 0.66, 1.2),
      deep: linVec(0.032, 0.21, 0.36, 1.25),
      subsurface: linVec(0.2, 0.8, 0.65),
    };
  }
  const [r, g, b] = hexToRgb(hex);
  return {
    shallow: linVec(r, g, b, 1.2),
    deep: linVec(r * 0.36, g * 0.36, b * 0.44, 1.25),
    subsurface: linVec(Math.min(1, r * 1.1 + 0.1), Math.min(1, g * 1.1 + 0.1), Math.min(1, b * 1.1 + 0.1)),
  };
}

/**
 * Derive linear freshwater shallow, mid-channel, and deep-pool colours from `riverWaterColor`.
 * Returns the exact `main` shader constants when given `DEFAULT_LOOK.riverWaterColor`.
 */
export function riverWaterPalette(hex: string): RiverWaterPalette {
  if (normalizeHex(hex, DEFAULT_LOOK.riverWaterColor) === DEFAULT_LOOK.riverWaterColor) {
    return {
      shallow: linVec(0.24, 0.74, 0.62),
      mid: linVec(0.05, 0.5, 0.44),
      deep: linVec(0.02, 0.29, 0.28),
    };
  }
  const [r, g, b] = hexToRgb(hex);
  return {
    shallow: linVec(r + (1 - r) * 0.22, g + (1 - g) * 0.22, b + (1 - b) * 0.22),
    mid: linVec(r, g, b),
    deep: linVec(r * 0.52, g * 0.52, b * 0.56),
  };
}
