// Pure logic for the house-fire VFX (#77): flipbook atlas maths, fire profiles per house tier, the stage-to-intensity
// mapping, smoothing, LOD ranks and a fixed-capacity particle pool. No three.js, runs in Vitest. fireFx.ts draws it.

/**
 * Flame flipbook atlas `public/vfx/fire/flames.webp` (scripts/vfx/prepare-fire.mjs): 8×4 cells of 128×256.
 * Group 0 = the engulfed blaze from the reference video (24-frame seamless loop, rows 0–2, stored squashed 2:1, so
 * draw it on a square quad). Group 1 = the sheet's flame tongues FR_01..FR_08 (row 3, drawn at width 0.56 × height).
 */
export const FLIPBOOK = {
  cols: 8,
  rows: 4,
  groups: [
    { row: 0, frames: 24, fps: 24, aspect: 1 },
    { row: 3, frames: 8, fps: 9, aspect: 0.56 },
  ],
} as const;
export type FlameGroup = 0 | 1;

/** Atlas cell (column, row from the top) of a frame of a group; frames wrap, so the loop is seamless. */
export function flipbookCell(group: FlameGroup, frame: number): { col: number; row: number } {
  const g = FLIPBOOK.groups[group];
  const f = ((Math.floor(frame) % g.frames) + g.frames) % g.frames;
  return { col: f % FLIPBOOK.cols, row: g.row + Math.floor(f / FLIPBOOK.cols) };
}

/**
 * Atlas UV of quad UV (u, v) (v = 0 at the bottom of the quad) in a frame, for a texture with `flipY = false`
 * (image row 0 at texture v = 0). The TSL in fireFx.ts computes the same thing.
 */
export function flipbookUv(group: FlameGroup, frame: number, u: number, v: number): [number, number] {
  const c = flipbookCell(group, frame);
  return [(c.col + u) / FLIPBOOK.cols, (c.row + 1 - v) / FLIPBOOK.rows];
}

/** Smoke sprite atlas `smoke.webp`: 2×2 sprites of 256². */
export const SMOKE_ATLAS = { cols: 2, rows: 2 } as const;

/**
 * Where and how big fire sits on each house tier, in world units from the house base. `body` is the height where
 * the engulfed blaze is anchored (the burning roof line), `roof` the roof ridge (ignition corner, smoke start),
 * `flame` the height of the main blaze, `spread` the half-width the flames and embers cover. Hand-tuned per model;
 * the castle's bounding box includes towers and the banner pole, so its fire sits on the walls, not the pole top.
 * Index 0 is a forest fire (level 0), 1..5 the house tiers.
 */
export interface FireProfile { body: number; roof: number; flame: number; spread: number }
export const FIRE_PROFILES: readonly FireProfile[] = [
  { body: 0.25, roof: 0.75, flame: 1.5, spread: 0.32 }, // forest
  { body: 0.06, roof: 0.36, flame: 0.95, spread: 0.42 }, // tent
  { body: 0.12, roof: 0.42, flame: 1.2, spread: 0.36 }, // hut
  { body: 0.25, roof: 0.72, flame: 1.65, spread: 0.44 }, // cottage
  { body: 0.4, roof: 0.95, flame: 2.1, spread: 0.72 }, // manor
  { body: 0.5, roof: 1.15, flame: 2.5, spread: 1.08 }, // castle
];

export function fireProfile(level: number): FireProfile {
  const i = Math.min(5, Math.max(0, Math.round(level)));
  return FIRE_PROFILES[i]!;
}

/** Per-fire layer intensities, 0..1 (smoke `dark` 0 = light grey, 1 = black column). */
export interface FireLevels {
  ignite: number; engulf: number; ruin: number;
  smoke: number; dark: number; spark: number; ash: number; glow: number; scorch: number; ember: number;
}
export const LEVEL_KEYS = ['ignite', 'engulf', 'ruin', 'smoke', 'dark', 'spark', 'ash', 'glow', 'scorch', 'ember'] as const;

export function zeroLevels(): FireLevels {
  return { ignite: 0, engulf: 0, ruin: 0, smoke: 0, dark: 0, spark: 0, ash: 0, glow: 0, scorch: 0, ember: 0 };
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

/**
 * Target intensities for a sim fire stage (1 ignition, 2 engulfed, 3 ruin; anything else = out) at progress `p`
 * (0..1 through the stage). Stage 1 grows a small roof fire; stage 2 peaks quickly and eases off at the end; stage 3
 * smoulders down to nothing. Values are written into `out` (no allocation).
 */
export function stageTargets(stage: number, p: number, out: FireLevels): FireLevels {
  const q = clamp01(p);
  for (const k of LEVEL_KEYS) out[k] = 0;
  if (stage === 1) {
    out.ignite = 0.42 + 0.58 * q;
    out.smoke = 0.38 + 0.32 * q;
    out.dark = 0.18 + 0.22 * q;
    out.spark = 0.18 + 0.24 * q;
    out.glow = 0.22 + 0.28 * q;
    out.scorch = 0.22 + 0.3 * q;
    out.ember = 0.15;
  } else if (stage === 2) {
    out.engulf = q < 0.08 ? 0.65 + 0.35 * (q / 0.08) : q > 0.8 ? 1 - 0.35 * ((q - 0.8) / 0.2) : 1;
    out.smoke = 1;
    out.dark = 1;
    out.spark = q > 0.8 ? 1 - 0.4 * ((q - 0.8) / 0.2) : 1;
    out.ash = 0.9;
    out.glow = 1;
    out.scorch = 0.6 + 0.4 * q;
    out.ember = 0.65 + 0.35 * q;
  } else if (stage === 3) {
    const k = Math.pow(1 - q, 1.3);
    out.ruin = Math.pow(1 - q, 0.8);
    out.smoke = 0.28 + 0.52 * k;
    out.dark = 0.28;
    out.spark = 0.35 * k;
    out.ash = 0.45 * k;
    out.glow = 0.45 * k;
    out.scorch = 1 - 0.4 * clamp01((q - 0.7) / 0.3);
    out.ember = 0.2 + 0.8 * k;
  }
  return out;
}

/** Seconds for a level to close ~63% of the gap to its target; ~1 s to settle on a stage change. */
export const LEVEL_TAU = 0.3;

/** Frame-rate independent exponential approach of `cur` toward `target`. */
export function approach(cur: number, target: number, dt: number, tau = LEVEL_TAU): number {
  if (dt <= 0) return cur;
  return target + (cur - target) * Math.exp(-dt / tau);
}

/** Smooth every level of `cur` toward `target` in place; returns the largest level left (for retiring fires). */
export function approachLevels(cur: FireLevels, target: FireLevels, dt: number, tau = LEVEL_TAU): number {
  let max = 0;
  for (const k of LEVEL_KEYS) {
    const v = approach(cur[k], target[k], dt, tau);
    cur[k] = v < 1e-3 && target[k] === 0 ? 0 : v;
    if (cur[k] > max) max = cur[k];
  }
  return max;
}

/** Fires nearer the camera than this many get the full emitter budget; the rest get `FAR_LOD`. */
export const FULL_FIRES = 10;
/** Emission scale for fires beyond FULL_FIRES (flame licks, sparks, smoke, ash) and their flame slot budget. */
export const FAR_LOD = 0.35;

/** Emission scale for a fire by its rank in distance order (0 = nearest). */
export function lodScale(rank: number): number {
  return rank < FULL_FIRES ? 1 : FAR_LOD;
}

/**
 * Fixed-capacity struct-of-arrays particle pool: `stride` floats per particle in one Float32Array, live particles packed
 * at the front. `spawn` returns the slot offset or -1 when full; `kill` swap-removes. No allocation after creation.
 */
export class ParticlePool {
  readonly data: Float32Array;
  readonly capacity: number;
  readonly stride: number;
  count = 0;
  constructor(capacity: number, stride: number) {
    this.capacity = capacity;
    this.stride = stride;
    this.data = new Float32Array(capacity * stride);
  }
  /** Offset of a new particle (fields zeroed), or -1 if the pool is full. */
  spawn(): number {
    if (this.count >= this.capacity) return -1;
    const o = this.count++ * this.stride;
    this.data.fill(0, o, o + this.stride);
    return o;
  }
  /** Remove particle `i` (index, not offset) by moving the last one into its place. */
  kill(i: number): void {
    const last = --this.count;
    if (i !== last) this.data.copyWithin(i * this.stride, last * this.stride, (last + 1) * this.stride);
  }
  clear(): void { this.count = 0; }
}

/** Emission accumulator: adds `rate * dt` and returns how many whole particles to spawn now. */
export function emitCount(acc: { v: number }, rate: number, dt: number): number {
  acc.v += Math.max(0, rate) * Math.max(0, dt);
  const n = Math.floor(acc.v);
  acc.v -= n;
  return n;
}

/** Cheap deterministic hash to 0..1. */
export function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Smooth 1D value noise around 0 (−1..1), for flicker and turbulence. */
export function flicker(t: number, seed: number): number {
  return 0.5 * Math.sin(t * 7.3 + seed * 11) + 0.3 * Math.sin(t * 13.1 + seed * 5.7) + 0.2 * Math.sin(t * 23.7 + seed * 2.3);
}
