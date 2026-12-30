// Pure minimap math and terrain colouring. No DOM or three.js, so it runs in Vitest.
import { WATER_LEVEL } from '../sim/types';

export interface MapTransform {
  /** Terrain size in tiles. */
  size: number;
  /** Canvas side in pixels (square). */
  px: number;
  /** Rotation (radians) applied to world (x, z) before scaling. Equal to the camera yaw so "forward" is up. */
  angle: number;
  /** Pixels per world unit. */
  scale: number;
}

/**
 * Transform for a square minimap. With `rotate`, the map turns with the camera yaw so the camera's
 * forward direction points up. It is zoomed slightly past the fit-at-45-degrees scale; the clipped corners are open sea.
 */
export function mapTransform(size: number, px: number, yaw: number, rotate: boolean): MapTransform {
  return rotate
    ? { size, px, angle: yaw, scale: px / (size * 1.2) }
    : { size, px, angle: 0, scale: px / size };
}

/** World (x, z) to canvas pixels. */
export function worldToMap(x: number, z: number, t: MapTransform): { x: number; y: number } {
  const dx = x - t.size / 2;
  const dz = z - t.size / 2;
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  return { x: t.px / 2 + (dx * c - dz * s) * t.scale, y: t.px / 2 + (dx * s + dz * c) * t.scale };
}

/** Canvas pixels to world (x, z); inverse of worldToMap. */
export function mapToWorld(px: number, py: number, t: MapTransform): { x: number; z: number } {
  const u = (px - t.px / 2) / t.scale;
  const v = (py - t.px / 2) / t.scale;
  const c = Math.cos(t.angle);
  const s = Math.sin(t.angle);
  return { x: t.size / 2 + u * c + v * s, z: t.size / 2 - u * s + v * c };
}

/** Flash period (ms) of burning houses on the minimap (#77). */
export const FIRE_FLASH_MS = 500;

/**
 * Minimap marker for a fire (#77): burning houses (stages 1-2) flash between bright orange and dark red every
 * FIRE_FLASH_MS/2; ruins (stage 3) are a small charcoal dot; forest fires (level 0) are drawn only while burning.
 * Returns null when nothing is drawn. `radius` is in CSS pixels (scale by devicePixelRatio).
 */
export function fireMarker(stage: number, level: number, nowMs: number): { fill: string; radius: number } | null {
  if (stage >= 3) return level > 0 ? { fill: '#2a2320', radius: 1.4 + level * 0.3 } : null;
  const on = Math.floor(nowMs / (FIRE_FLASH_MS / 2)) % 2 === 0;
  const radius = level > 0 ? 2 + level * 0.5 : 1.3;
  return { fill: on ? '#ffb23a' : '#9a1e10', radius: on ? radius + 0.8 : radius };
}

type RGB = [number, number, number];

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const mix = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const sat = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

const DEEP: RGB = [14, 64, 118];
const SHALLOW: RGB = [52, 190, 206];
const SAND: RGB = [226, 206, 148];
const GRASS_LO: RGB = [128, 196, 76];
const GRASS_MID: RGB = [88, 160, 56];
const GRASS_HI: RGB = [62, 124, 44];
const ROCK: RGB = [150, 140, 126];
const CLIFF: RGB = [132, 96, 62];

/** Colour for a (continuous) surface height. `cliff` 0..1 blends toward exposed earth. */
export function heightColor(h: number, cliff = 0): RGB {
  let c: RGB;
  const w = WATER_LEVEL + 0.2;
  if (h <= w) return mix(DEEP, SHALLOW, sat((h + 4) / (w + 4)) ** 1.6);
  if (h < 1) c = SAND;
  else if (h < 4) c = mix(GRASS_LO, GRASS_MID, (h - 1) / 3);
  else if (h < 9) c = mix(GRASS_MID, GRASS_HI, (h - 4) / 5);
  else c = mix(GRASS_HI, ROCK, sat((h - 9) / 3));
  return cliff > 0 ? mix(c, CLIFF, sat(cliff)) : c;
}

/**
 * RGBA pixels for the terrain, `ppt` pixels per tile, row-major (z down). Height is bilinear inside each
 * tile; sloped tiles read as cliffs (earth colour) and every tile gets hillshade lit from the top-left.
 */
export function terrainPixels(heights: ArrayLike<number>, size: number, ppt = 4): Uint8ClampedArray {
  const n = size + 1;
  const W = size * ppt;
  const out = new Uint8ClampedArray(W * W * 4);
  for (let tz = 0; tz < size; tz++) {
    for (let tx = 0; tx < size; tx++) {
      const h00 = heights[tz * n + tx]!;
      const h10 = heights[tz * n + tx + 1]!;
      const h01 = heights[(tz + 1) * n + tx]!;
      const h11 = heights[(tz + 1) * n + tx + 1]!;
      const gx = (h10 + h11 - h00 - h01) / 2;
      const gz = (h01 + h11 - h00 - h10) / 2;
      const steep = Math.max(Math.abs(gx), Math.abs(gz));
      const shade = Math.min(1.35, Math.max(0.6, 1 - (gx + gz) * 0.16));
      for (let sz = 0; sz < ppt; sz++) {
        const fz = (sz + 0.5) / ppt;
        for (let sx = 0; sx < ppt; sx++) {
          const fx = (sx + 0.5) / ppt;
          const h = lerp(lerp(h00, h10, fx), lerp(h01, h11, fx), fz);
          const water = h <= WATER_LEVEL + 0.2;
          const c = heightColor(h, water ? 0 : steep * 0.6);
          const k = water ? 1 : shade;
          const i = ((tz * ppt + sz) * W + tx * ppt + sx) * 4;
          out[i] = c[0] * k;
          out[i + 1] = c[1] * k;
          out[i + 2] = c[2] * k;
          out[i + 3] = 255;
        }
      }
    }
  }
  return out;
}
