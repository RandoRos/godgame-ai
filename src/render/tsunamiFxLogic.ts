// Tsunami wave visual (#44), pure timeline logic: no three.js, no sim mutation, no allocation in the per-frame paths.
// tsunamiFx.ts owns the meshes and materials; this file decides where the water is at a (fractional) sim tick.
//
// The wave is drawn on a grid in the wave's own frame: `u` runs along `dir` from the point on the target line level
// with `origin` (the swell rises there), `v` runs across it. Every grid vertex gets, once when the wave appears:
//   - `arrival`: the tick the front reaches it. Land: bilinear over the centres of the sim's hit tiles (`tiles[].tick`,
//     minus ARRIVAL_LEAD so the water is over a house when the sim removes it). Sea: linear in `u`, from `castTick` at
//     the origin to `landfallTick` at the first land tiles, so the crest reaches the coast exactly at landfall.
//   - `cover`: share of the four nearest tile centres that are hit or sea (soft edge along the band, plateaus and the
//     reach limit: the sheet stops where the sim stops).
//   - `d`: inland run in tiles (the sim's `d`; negative at sea), which sets the bore height and the drain order.
// Every frame `sampleWater` turns (now - arrival) into height above the base, forward curl, foam and wetness.
import type { Terrain } from '../sim/types';
import { WATER_LEVEL } from '../sim/types';

/** The parts of a sim `Tsunami` the visual reads. */
export interface TsunamiFxSource {
  id: number;
  x: number;
  z: number;
  originX: number;
  originZ: number;
  dirX: number;
  dirZ: number;
  castTick: number;
  landfallTick: number;
  endTick: number;
  recedeTick: number;
  tiles: readonly { x: number; z: number; d: number; tick: number }[];
}

/** Grid spacing in tiles along and across the wave. */
export const GRID_DU = 0.25;
export const GRID_DV = 0.25;
/** Half width of the grid across the wave (tiles); the sim band is 3.5 each side (PACING.tsunamiHalfWidth). */
export const GRID_HALF_W = 7;
export const GRID_NV = Math.round((2 * GRID_HALF_W) / GRID_DV) + 1;
/** Vertices along the wave (fixed pool size); a wave longer than (GRID_NU_MAX - 1) * GRID_DU is clipped inland. */
export const GRID_NU_MAX = 128;
/** The grid starts this far behind the origin (tiles). */
export const GRID_BACK = 3;
/** Land: the front is drawn this many ticks before the sim hits the tile, so the water is over a house when it goes. */
export const ARRIVAL_LEAD = 0.8;
/** Ticks the wet ground and foam streaks stay after `recedeTick` (the sim has dropped the wave by then). */
export const LINGER_TICKS = 30;
/** Of the recede span, the ticks the water takes to drain from the farthest tile back to the coast. */
export const DRAIN_SHARE = 0.65;
/** Peak crest height above the sea (world units; one terrain level = 1; a cottage is about 1.2 tall). */
export const CREST_HEIGHT = 3.8;
/** Half width (tiles) of the swell at full height; it tapers to nothing at GRID_HALF_W. */
export const CREST_HALF_W = 2.4;
/** Most cascade points (terrace edges the flood pours over) a wave keeps for its white-water spray. */
export const MAX_FALLS = 48;
/** Sea surface the swell rises from (worldView WATER_Y). */
export const SEA_Y = WATER_LEVEL + 0.2;

export type TsunamiFxPhase = 'incoming' | 'landed' | 'receding' | 'linger' | 'done';

/** Phase of the visual at fractional tick `now`. 'linger' = after the sim removed the wave, wet ground fading. */
export function fxPhase(w: TsunamiFxSource, now: number): TsunamiFxPhase {
  if (now < w.landfallTick) return 'incoming';
  if (now < w.endTick) return 'landed';
  if (now < w.recedeTick) return 'receding';
  if (now < w.recedeTick + LINGER_TICKS) return 'linger';
  return 'done';
}

/** Along-wave frame of a wave: grid origin (on the target line, level with `origin`), unit dir and across axis. */
export interface WaveFrame {
  ox: number; oz: number;
  dx: number; dz: number;
  /** Across axis (dir rotated +90°). */
  px: number; pz: number;
  /** `u` of the first land (mean over d = 0 tiles); the crest reaches it at landfall. */
  uCoast: number;
  /** Grid length in vertices along `u` (<= GRID_NU_MAX). */
  nu: number;
  /** Largest `d` among the hit tiles (drain order). */
  dMax: number;
}

export function waveFrame(w: TsunamiFxSource, out: WaveFrame): WaveFrame {
  let dx = w.dirX, dz = w.dirZ;
  const l = Math.hypot(dx, dz) || 1;
  dx /= l; dz /= l;
  // Project the origin onto the line through the target along dir.
  const a = (w.originX - w.x) * dx + (w.originZ - w.z) * dz;
  out.ox = w.x + dx * a; out.oz = w.z + dz * a;
  out.dx = dx; out.dz = dz; out.px = -dz; out.pz = dx;
  let uc = 0, nc = 0, uMax = 0, dMax = 0;
  for (const t of w.tiles) {
    const u = (t.x + 0.5 - out.ox) * dx + (t.z + 0.5 - out.oz) * dz;
    if (t.d < 0.5) { uc += u; nc++; }
    if (u > uMax) uMax = u;
    if (t.d > dMax) dMax = t.d;
  }
  out.uCoast = nc > 0 ? uc / nc - 0.5 : Math.max(1, uMax);
  out.nu = Math.min(GRID_NU_MAX, Math.max(8, Math.ceil((uMax + 3.5 + GRID_BACK) / GRID_DU) + 1));
  out.dMax = Math.max(1, dMax);
  return out;
}

/** World (x, z) of grid vertex (i along, j across). */
export function gridX(f: WaveFrame, i: number, j: number): number {
  return f.ox + f.dx * (i * GRID_DU - GRID_BACK) + f.px * (j * GRID_DV - GRID_HALF_W);
}
export function gridZ(f: WaveFrame, i: number, j: number): number {
  return f.oz + f.dz * (i * GRID_DU - GRID_BACK) + f.pz * (j * GRID_DV - GRID_HALF_W);
}

/** Static per-vertex data of a wave (GRID_NU_MAX * GRID_NV entries each; only `nu` rows are used). */
export interface WaveField {
  frame: WaveFrame;
  ground: Float32Array;
  arrival: Float32Array;
  d: Float32Array;
  cover: Float32Array;
  /** 1 where the ground is below the sea surface. */
  sea: Uint8Array;
  /** 0..1 taper of the sea swell toward the grid's side edges. */
  taper: Float32Array;
  /**
   * 0..1 shoaling of the sea swell: 1 in open water, falling over the last tiles before the shore ahead (along dir).
   * Where the shore ahead is dry land outside the plan (a cliff or a headland the wave doesn't run over) the swell
   * breaks to nothing there, so it never stands against the rock as a wall.
   */
  shore: Float32Array;
  /** 0..1 surf burst where the breaking swell meets a dry shore. */
  burst: Float32Array;
  /**
   * 0..1 edge mask, 0 on vertices at a cliff face (steep ground between grid neighbours). The sheet is cut there so it
   * never drapes a stretched glassy wall over a terrace step or a sea cliff.
   */
  flat: Float32Array;
  /** Land only: 0..1 value noise that fingers the front (arrival earlier by up to FRONT_JITTER ticks). */
  jit: Float32Array;
  /** Cascade points: x, z, drop (world units), grid vertex index per point; `nFalls` used. */
  falls: Float32Array;
  nFalls: number;
}

/** Ticks the fingered front may run ahead of the sim tile ticks (never behind, so houses are under water when hit). */
export const FRONT_JITTER = 1.4;

/** Smooth 2D value noise in [0, 1) on a unit lattice (hash2 corners, smoothstep blend). */
export function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const ax = x - x0, az = z - z0;
  const sx = ax * ax * (3 - 2 * ax), sz = az * az * (3 - 2 * az);
  const h = (a: number, b: number) => hash2(seed + (x0 + a) * 73856093, z0 + b);
  return (h(0, 0) * (1 - sx) + h(1, 0) * sx) * (1 - sz) + (h(0, 1) * (1 - sx) + h(1, 1) * sx) * sz;
}

export function createWaveField(): WaveField {
  const n = GRID_NU_MAX * GRID_NV;
  return {
    frame: { ox: 0, oz: 0, dx: 1, dz: 0, px: 0, pz: 1, uCoast: 1, nu: 8, dMax: 1 },
    ground: new Float32Array(n), arrival: new Float32Array(n), d: new Float32Array(n), cover: new Float32Array(n),
    sea: new Uint8Array(n), taper: new Float32Array(n),
    shore: new Float32Array(n), burst: new Float32Array(n), flat: new Float32Array(n),
    jit: new Float32Array(n), falls: new Float32Array(MAX_FALLS * 4), nFalls: 0,
  };
}

function maxCorner(t: Terrain, x: number, z: number): number {
  const s = t.size + 1, h = t.heights;
  return Math.max(h[z * s + x]!, h[z * s + x + 1]!, h[(z + 1) * s + x]!, h[(z + 1) * s + x + 1]!);
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Fill `field` for wave `w` on `terrain` (once per wave, and again if the terrain changes under it). `ground` gives the
 * rendered surface height (worldView groundY). `tileTick`/`tileD` are scratch arrays of at least size*size entries.
 */
export function buildWaveField(
  w: TsunamiFxSource, terrain: Terrain, ground: (x: number, z: number) => number, field: WaveField,
  tileTick: Float32Array, tileD: Float32Array,
): void {
  const f = waveFrame(w, field.frame);
  const n = terrain.size;
  tileTick.fill(NaN, 0, n * n);
  for (const t of w.tiles) {
    if (t.x < 0 || t.z < 0 || t.x >= n || t.z >= n) continue;
    tileTick[t.z * n + t.x] = t.tick - ARRIVAL_LEAD;
    tileD[t.z * n + t.x] = t.d;
  }
  const travel = Math.max(1, w.landfallTick - w.castTick);
  const uc = Math.max(0.5, f.uCoast);
  // Arrival and d of tile (tx, tz), or NaN when the wave never reaches it (dry land outside the plan).
  let outD = 0;
  // Set per vertex: ground above the sea (beach, cliff face or top) takes water only from the sim's hit tiles, so sea
  // tiles along a coast the wave never floods don't drape a curtain or sawtooth up the shore.
  let onLand = false;
  const tileArrival = (tx: number, tz: number): number => {
    const cx = tx + 0.5, cz = tz + 0.5;
    const u = (cx - f.ox) * f.dx + (cz - f.oz) * f.dz; // u from the grid origin
    const inMap = tx >= 0 && tz >= 0 && tx < n && tz < n;
    if (inMap) {
      const k = tz * n + tx;
      const tt = tileTick[k]!;
      if (tt === tt) { outD = tileD[k]!; return tt; }
      if (onLand || maxCorner(terrain, tx, tz) > WATER_LEVEL) return NaN;
    } else if (onLand) return NaN;
    // Sea (or off the map, which is sea): the crest runs from the origin (castTick) to the coast (landfallTick).
    outD = u - uc;
    if (u <= uc) return w.castTick + travel * u / uc; // behind the origin: passed before the cast (back slope)
    return w.landfallTick + (u - uc) * 3 - ARRIVAL_LEAD;
  };
  for (let i = 0; i < f.nu; i++) {
    for (let j = 0; j < GRID_NV; j++) {
      const k = i * GRID_NV + j;
      const x = gridX(f, i, j), z = gridZ(f, i, j);
      const g = ground(x, z);
      field.ground[k] = g;
      field.sea[k] = g < SEA_Y - 0.03 ? 1 : 0;
      onLand = field.sea[k] === 0;
      field.taper[k] = crestTaper(j * GRID_DV - GRID_HALF_W) * smooth(0, GRID_BACK, i * GRID_DU)
        * smooth(0, 2.5, (f.nu - 1 - i) * GRID_DU); // no cut-off wall where open sea runs past the far end
      // Bilinear over the four nearest tile centres.
      const fx = x - 0.5, fz = z - 0.5;
      const i0 = Math.floor(fx), j0 = Math.floor(fz);
      const ax = fx - i0, az = fz - j0;
      let cw = 0, aw = 0, dw = 0;
      for (let b = 0; b < 2; b++) {
        for (let a = 0; a < 2; a++) {
          const wgt = (a ? ax : 1 - ax) * (b ? az : 1 - az);
          if (wgt <= 0) continue;
          const at = tileArrival(i0 + a, j0 + b);
          if (at !== at) continue;
          cw += wgt; aw += wgt * at; dw += wgt * outD;
        }
      }
      field.cover[k] = cw;
      field.arrival[k] = cw > 1e-4 ? aw / cw : Infinity;
      field.d[k] = cw > 1e-4 ? dw / cw : 0;
      field.jit[k] = onLand ? 0.65 * valueNoise(x * 1.3, z * 1.3, 11) + 0.35 * valueNoise(x * 3.1, z * 3.1, 23) : 0;
    }
  }
  // Cliff mask: the steepest ground step to a 4-neighbour (water height counts as the ground at sea). A step between
  // two wet vertices (flooded land or sea on both sides) is kept: the sheet drapes down it as a cascade (the shader
  // turns steep land water into falling white water). Only a step up to dry land cuts the sheet.
  const wetV = (k: number): boolean => field.sea[k] === 1 || field.cover[k]! >= 0.3;
  field.nFalls = 0;
  for (let i = 0; i < f.nu; i++) {
    for (let j = 0; j < GRID_NV; j++) {
      const k = i * GRID_NV + j;
      const g = Math.max(field.ground[k]!, SEA_Y);
      const wk = wetV(k);
      let step = 0, drop = 0;
      const nb = (n: number): void => {
        const d = g - Math.max(field.ground[n]!, SEA_Y);
        if (wk && wetV(n)) { if (d > drop) drop = d; return; }
        step = Math.max(step, Math.abs(d));
      };
      if (i > 0) nb(k - GRID_NV);
      if (i < f.nu - 1) nb(k + GRID_NV);
      if (j > 0) nb(k - 1);
      if (j < GRID_NV - 1) nb(k + 1);
      field.flat[k] = 1 - smooth(0.3, 0.5, step);
      // A flooded lip over a drop of half a level or more: a cascade point (thinned to one per ~0.75 tiles).
      if (drop >= 0.45 && field.sea[k] === 0 && field.cover[k]! >= 0.5 && field.nFalls < MAX_FALLS && (i + j) % 3 === 0) {
        const o = field.nFalls++ * 4;
        field.falls[o] = gridX(f, i, j); field.falls[o + 1] = gridZ(f, i, j);
        field.falls[o + 2] = drop; field.falls[o + 3] = k;
      }
    }
  }
  // Widen the cut into a soft ramp over the next grid steps (two min-passes; `shore` is free scratch until below).
  for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? field.flat : field.shore, dst = pass === 0 ? field.shore : field.flat;
    for (let i = 0; i < f.nu; i++) {
      for (let j = 0; j < GRID_NV; j++) {
        const k = i * GRID_NV + j;
        let m = 1;
        if (i > 0) m = Math.min(m, src[k - GRID_NV]!);
        if (i < f.nu - 1) m = Math.min(m, src[k + GRID_NV]!);
        if (j > 0) m = Math.min(m, src[k - 1]!);
        if (j < GRID_NV - 1) m = Math.min(m, src[k + 1]!);
        dst[k] = Math.min(src[k]!, 0.45 + 0.55 * m);
      }
    }
  }
  // Shoaling / breaking: scan each column from the far end back toward the origin, tracking the nearest shore ahead.
  for (let j = 0; j < GRID_NV; j++) {
    let landI = -1, landWet = false;
    for (let i = f.nu - 1; i >= 0; i--) {
      const k = i * GRID_NV + j;
      if (!field.sea[k]) {
        landI = i; landWet = field.cover[k]! >= 0.3;
        field.shore[k] = 1; field.burst[k] = 0;
        continue;
      }
      if (landI < 0) { field.shore[k] = 1; field.burst[k] = 0; continue; }
      const dist = (landI - i) * GRID_DU;
      // Wet shore: the swell keeps most of its height and rides on into the land bore. Dry shore: it breaks.
      field.shore[k] = landWet ? 0.6 + 0.4 * smooth(0, 2.5, dist) : smooth(0.3, 3.2, dist);
      field.burst[k] = landWet ? 0 : 1 - smooth(0, 1.6, dist);
    }
  }
}

/** Per-frame, per-wave scalars `sampleWater` needs (computed once per frame by `waveClock`). */
export interface WaveClock {
  now: number;
  /** 0..1 progress from cast to landfall. */
  prog: number;
  /** Sea crest height (world units) before the across taper. */
  crest: number;
  /** 0..1 crest growth with the collapse left out (drives the surf burst at dry shores). */
  crestBase: number;
  /** 1 while the wave holds water, fading to 0 as it drains. */
  drain0: number;
  /** Tick the drain starts at the farthest tile (endTick). */
  drainStart: number;
  /** Ticks the drain takes to reach the coast. */
  drainSpan: number;
  /** Wet-ground fade 1 -> 0 over the end of the recede and the linger. */
  wetFade: number;
  dMax: number;
  landfall: number;
  /** Speed of the sea crest (tiles per tick); converts tick offsets to the swell's shape in tiles. */
  speed: number;
  /** 0..1 how far the lip curls forward (grows as the wave nears the coast). */
  curl: number;
  /** 0..1 breaking: the face turns to white water over the last ticks before landfall and the collapse. */
  breaking: number;
}

export function waveClock(w: TsunamiFxSource, now: number, dMax: number, out: WaveClock, uCoast = 9): WaveClock {
  const travel = Math.max(1, w.landfallTick - w.castTick);
  const prog = Math.min(1, Math.max(0, (now - w.castTick) / travel));
  // Rises out of the sea quickly, then keeps growing as it shoals toward the coast.
  const grow = 0.28 + 0.72 * Math.pow(smooth(0, 1, prog * 1.15), 0.8);
  // The crest collapses into the land bore over the first ticks after landfall.
  const collapse = 1 - smooth(w.landfallTick - 0.5, w.landfallTick + 3.5, now);
  out.speed = Math.max(0.5, uCoast) / travel;
  out.curl = 0.45 + 0.55 * smooth(0.3, 0.95, prog);
  out.breaking = smooth(w.landfallTick - 4, w.landfallTick + 1, now);
  out.now = now;
  out.prog = prog;
  out.crest = CREST_HEIGHT * grow * collapse;
  out.crestBase = grow;
  out.drainStart = w.endTick;
  out.drainSpan = Math.max(4, (w.recedeTick - w.endTick) * DRAIN_SHARE);
  out.drain0 = 1 - smooth(w.endTick, w.recedeTick, now);
  out.wetFade = 1 - smooth(w.recedeTick - 8, w.recedeTick + LINGER_TICKS, now);
  out.dMax = dMax;
  out.landfall = w.landfallTick;
  return out;
}

/** Sea crest height (before the across taper) at tick `t`, as waveClock computes it. */
export function crestHeightAt(w: TsunamiFxSource, t: number): number {
  const travel = Math.max(1, w.landfallTick - w.castTick);
  const prog = Math.min(1, Math.max(0, (t - w.castTick) / travel));
  const grow = 0.28 + 0.72 * Math.pow(smooth(0, 1, prog * 1.15), 0.8);
  return CREST_HEIGHT * grow * (1 - smooth(w.landfallTick - 0.5, w.landfallTick + 3.5, t));
}

/** Across taper of the crest at `v` tiles from the centre line (1 inside CREST_HALF_W, 0 at GRID_HALF_W). */
export function crestTaper(v: number): number {
  const e = smooth(GRID_HALF_W, CREST_HALF_W, Math.abs(v));
  // Rounded shoulders, and a crest line that rises and dips along its length (no ruler-straight wall).
  return e * (1.4 - 0.4 * e) * e * (0.74 + 0.26 * valueNoise(v * 0.55 + 3.7, 0.5, 5));
}

/** Land sheet lift above the ground (against z-fighting); the water base is max(ground + LAND_LIFT, SEA_Y). */
export const LAND_LIFT = 0.025;

/** Base height of the water at a vertex: the sea surface at sea, just above the ground on land. */
export function waterBase(ground: number, sea: boolean): number {
  return sea ? SEA_Y : Math.max(ground + LAND_LIFT, SEA_Y);
}

/**
 * Water at one grid vertex. Writes `out` = [height above `waterBase`, forward curl (tiles along dir), foam 0..1,
 * wet 0..1, crest translucency 0..1, flow sign (+1 inland, -1 draining)]. On land the rolling swell still shows where
 * its surface stands above the ground (it rides up beaches and continues into the land bore instead of ending in a
 * wall at the coastline).
 */
export function sampleWater(
  c: WaveClock, arrival: number, d: number, cover: number, sea: boolean, taper: number, ground: number, out: Float32Array,
  shore = 1, burst = 0,
): void {
  out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0; out[4] = 0; out[5] = 1;
  if (cover < 0.3 || !(arrival < Infinity)) return;
  const s = c.now - arrival;
  const cv = smooth(0.3, 0.75, cover);
  const flowSign = c.now < c.drainStart ? 1 : -1;
  // ---- Rolling swell: concave front face, a broad crest, a long back slope; dies after landfall.
  let hs = 0, fs = 0, foamS = 0, transS = 0;
  const H = c.crest * taper * shore;
  if (H > 1e-3 || sea) {
    // Shape in tiles: x > 0 ahead of the crest. A steep concave face, a lip that curls forward over it, a long back.
    const x = -s * (c.speed > 0 ? c.speed : 0.3);
    const Lf = 0.42 * H + 0.35, Lb = 1.5 * H + 2.5, lipW = 0.3 * H + 0.35;
    if (x >= 0 && x < Lf) { const t = 1 - x / Lf; hs = H * t * t * (1.6 - 0.6 * t); }
    else if (x < 0 && x > -Lb) { const b = -x / Lb; hs = H * (1 - b) * (1 - b) * (1 + b * 0.6); }
    // Curl: vertices just behind the crest are thrown forward over the face and droop at the tip.
    if (x <= 0.05 && x > -lipW) {
      const lp = 1 + Math.min(0, x) / lipW;
      const cu = c.curl * (1 - 0.55 * c.breaking);
      fs = cu * H * 0.34 * lp * Math.sqrt(lp);
      hs += cu * H * (0.1 * lp - 0.22 * lp * lp * lp * lp);
    }
    // Raised water left behind the passing crest (sea only), settling as the wave drains.
    if (sea && s > 0) hs += 0.12 * smooth(0, 3, s) * c.drain0 * taper;
    hs *= cv;
    fs *= cv;
    // Thick white-water lip over the crest, churn at the foot of the face, a fading wake behind; when breaking the
    // whole face turns white.
    const cap = smooth(0.32 * Lf, 0.02 * Lf, x) * (1 - smooth(-lipW - 0.2, -lipW - 2.8, x) * 0.55);
    const foot = 0.45 * smooth(Lf * 1.2, Lf * 0.92, x) * (1 - smooth(Lf * 0.85, Lf * 0.55, x));
    const backFoam = x < -lipW ? 0.34 * Math.exp((x + lipW) / 4) : 0;
    const brk = c.breaking * smooth(Lf * 1.15, Lf * 0.7, x);
    // Surf burst where the breaking swell meets a dry shore: a churned white band at the rock foot.
    const surf = burst * c.crestBase * smooth(-1.2, 0, s) * (1 - smooth(1.5, 7, s)) * c.drain0;
    foamS = Math.min(1, (Math.max(cap * (0.55 + 0.45 * c.prog), foot, brk) + backFoam * c.drain0) * taper + surf * taper);
    if (sea && surf > 0) hs += 0.18 * surf * taper;
    // Sun through the thin upper face, under the lip (peaks a third of the way down the face).
    transS = smooth(0.85 * Lf, 0.35 * Lf, x) * smooth(-0.05 * Lf, 0.12 * Lf, x) * Math.min(1, H / 1.2);
  }
  if (sea) {
    out[0] = hs; out[1] = fs; out[2] = foamS; out[4] = transS; out[5] = flowSign;
    return;
  }
  // ---- Land bore and sheet.
  const swellAbove = SEA_Y + hs - waterBase(ground, false);
  let h = 0, fl = 0, foamL = 0, transL = 0, wet = 0;
  const dd = Math.max(0, d);
  const draining = c.now > c.drainStart;
  if (s >= -0.5) {
    const k = Math.min(1, Math.max(0.25, 1 - dd / 8));
    const bore = 0.14 + 0.4 * k;
    const sheet = 0.07 + 0.11 * k;
    if (s < 0) h = bore * 0.35 * ((s + 0.5) / 0.5) ** 2;
    else if (s < 1.2) h = bore * (0.35 + 0.65 * smooth(0, 1.2, s));
    else h = sheet + (bore - sheet) * Math.exp(-(s - 1.2) / 3);
    // Landfall plunge: the collapsing crest piles up on the first tiles.
    const plunge = dd < 3 ? (1 - dd / 3) * Math.exp(-Math.max(0, s) / 2.2) * smooth(-0.5, 0.6, s) : 0;
    h += 0.9 * plunge;
    // Drain: the farthest tiles empty first, the coast last; the sheet thins as it goes.
    const tDrain = c.drainStart + c.drainSpan * (1 - Math.min(1, dd / c.dMax));
    if (c.now > tDrain) h *= Math.exp(-(c.now - tDrain) / 2.5);
    h *= cv;
    const lx = s / 0.8;
    fl = bore * 0.35 * Math.max(0, 1 - lx * lx);
    const front = smooth(-0.6, -0.1, s) * (1 - smooth(0.5, 2.2, s));
    const churn = s > 0 ? 0.16 + 0.26 * Math.exp(-s / 4) : 0;
    // Draining: the sheet thins into foam streaks that outlast the water a little.
    const streaks = draining ? 0.3 * (1 - smooth(tDrain, tDrain + 10 + LINGER_TICKS * 0.6, c.now)) : 0;
    foamL = Math.min(1, Math.max(front, plunge, churn * (c.now > tDrain ? Math.exp(-(c.now - tDrain) / 4) : 1), streaks) * cv);
    wet = s > 0 ? smooth(0, 2, s) * c.wetFade * cv : 0;
    transL = smooth(-0.5, 0, s) * (1 - smooth(0.2, 1.4, s)) * 0.6;
  }
  if (swellAbove > h) {
    out[0] = swellAbove; out[1] = fs; out[2] = Math.max(foamS, foamL); out[4] = transS;
  } else {
    out[0] = h; out[1] = fl; out[2] = foamL; out[4] = transL;
  }
  out[3] = wet;
  out[5] = draining ? -1 : 1;
}

/** Crest position along the wave (tiles from the grid origin) at `now` while incoming; -Infinity otherwise. */
export function crestU(w: TsunamiFxSource, f: WaveFrame, now: number): number {
  if (now < w.castTick || now >= w.landfallTick + 2) return -Infinity;
  const travel = Math.max(1, w.landfallTick - w.castTick);
  return Math.max(0.5, f.uCoast) * Math.min(1.05, (now - w.castTick) / travel);
}

/** Deterministic hash of two integers to [0, 1). */
export function hash2(a: number, b: number): number {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul((b | 0) + 0x165667b1, 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}

/**
 * Binary search: index of the first tile with `tick >= t` (tiles are sorted by tick, as the sim stores them).
 */
export function firstTileAt(tiles: readonly { tick: number }[], t: number): number {
  let lo = 0, hi = tiles.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (tiles[m]!.tick < t) lo = m + 1; else hi = m;
  }
  return lo;
}
