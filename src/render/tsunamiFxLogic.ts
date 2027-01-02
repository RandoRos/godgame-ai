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
import { PACING } from '../sim/pacing';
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

/**
 * Grid spacing in tiles along and across the wave. Across is a third of a tile (was a quarter on the 7-tile band): the
 * 14-tile band's grid is 32 tiles wide, and at 1/3 it keeps the old 97 columns, so the per-frame CPU cost stays put.
 * Along stays a quarter tile (the crest profile, the foot and the running front need it).
 */
export const GRID_DU = 0.25;
export const GRID_DV = 1 / 3;
/** Half width (tiles) of the swell at full height: the sim's band (PACING.tsunamiHalfWidth, 7 = a 14-tile band). */
export const CREST_HALF_W = PACING.tsunamiHalfWidth;
/**
 * Tiles past the band over which the crest tapers to a rounded point and the side swell breaks as surf on the shore
 * beside the band (the crest reaches 0 at GRID_HALF_W - 0.75).
 */
export const CREST_END_W = 9;
/**
 * Half width of the grid across the wave (tiles, a whole number of GRID_DV steps): the band plus the tapered ends. The
 * swell at sea is wider than the band, the water on land stays on the band.
 */
export const GRID_HALF_W = Math.ceil((CREST_HALF_W + CREST_END_W) / GRID_DV - 1e-6) * GRID_DV;
export const GRID_NV = Math.round((2 * GRID_HALF_W) / GRID_DV) + 1;
/** Vertices along the wave (fixed pool size); a wave longer than (GRID_NU_MAX - 1) * GRID_DU is clipped inland. */
export const GRID_NU_MAX = 128;
/** The grid starts this far behind the origin (tiles). */
export const GRID_BACK = 3;
/**
 * Land: the front is drawn this many ticks before the sim hits the tile, so the water is over a house when it goes and
 * is already running inland between the houses a few ticks after landfall. With FRONT_JITTER the front runs at most
 * ARRIVAL_LEAD + FRONT_JITTER = 3 ticks (about one tile at the sim's ~3 ticks per tile) ahead of the sim.
 */
export const ARRIVAL_LEAD = 2;
/** Ticks the wet ground and foam streaks stay after `recedeTick` (the sim has dropped the wave by then). */
export const LINGER_TICKS = 30;
/** Of the recede span, the ticks the water takes to drain from the farthest tile back to the coast. */
export const DRAIN_SHARE = 0.65;
/** Peak crest height above the sea (world units; one terrain level = 1; a cottage is about 1.2 tall). */
export const CREST_HEIGHT = 5.2;
/**
 * Ticks the crest's ends (at GRID_HALF_W) lag its centre: the crest line bows toward the coast instead of running
 * ruler-straight. Scaled with the grid width (4 ticks at the old 12-tile half width) so the wider wave keeps the same
 * bow shape instead of a flatter arc.
 */
export const CREST_BOW = 4 * GRID_HALF_W / 12;
/**
 * Ticks after landfall until the crest has collapsed into the land bore. Long enough that the falling wave still shows
 * behind the landfall plume for the first ticks, instead of the plume standing alone as a white wall.
 */
export const COLLAPSE_TICKS = 8.5;
/** Ticks after landfall the crest holds full height before it starts to collapse (the curl falls forward onto land). */
export const COLLAPSE_HOLD = 1;
/** Most cascade points (terrace edges the flood pours over) a wave keeps for its white-water spray. */
export const MAX_FALLS = 48;
/** Sea surface the swell rises from (worldView WATER_Y). */
export const SEA_Y = WATER_LEVEL + 0.2;

export type TsunamiFxPhase = 'incoming' | 'landed' | 'receding' | 'linger' | 'done';

/**
 * Ticks before landfall during which the visible wave wall rises offshore and rolls into the coast (3.5 s).
 * When `tsunamiTravelTicks` is longer (7 s), the earlier half is the warning lead before the wave appears on the horizon.
 */
export const WAVE_APPROACH_TICKS = 35;

/** Tick the visible swell leaves its offshore origin (`castTick` for short waves, `landfallTick - WAVE_APPROACH_TICKS` for longer warnings). */
export function waveStartTick(w: TsunamiFxSource): number {
  return Math.max(w.castTick, w.landfallTick - WAVE_APPROACH_TICKS);
}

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
  /**
   * Land only: signed distance (tiles) to the edge of the flooded outline, > 0 inside. Built from the box distance to
   * the sim's hit tiles, pushed in and out by two scales of noise and by the ground (water spills into lower ground and
   * backs off higher ground), and clamped so it never reaches more than OUTLINE_SPILL tiles past a hit tile.
   */
  edge: Float32Array;
  /**
   * Sea-timeline arrival at every vertex (the crest's own clock, smooth across the coast). The swell's shape uses it
   * on land as well, so the crest riding up onto the land keeps a clean line instead of the tile-stepped, fingered
   * land front.
   */
  seaArr: Float32Array;
  /** Land only: 0..1 low-ground mask (hollows below their surroundings, broken by noise) where puddles stay. */
  low: Float32Array;
  /** Cascade points: x, z, drop (world units), grid vertex index per point; `nFalls` used. */
  falls: Float32Array;
  nFalls: number;
}

/** Ticks the fingered front may run ahead of the sim tile ticks (never behind, so houses are under water when hit). */
export const FRONT_JITTER = 1;
/** Most the flooded outline reaches past the sim's hit tiles (tiles): the water on land stays truthful to the sim. */
export const OUTLINE_SPILL = 1;
/** Most the outline backs off inside the hit tiles (tiles), so only a thin rim of a hit tile can show dry. */
export const OUTLINE_SHRINK = 0.7;

/** Ticks the crest at `v` tiles across the wave lags the centre line (0 on the line, CREST_BOW at the grid side). */
export function crestLag(v: number): number {
  const a = Math.min(1, Math.abs(v) / GRID_HALF_W);
  return CREST_BOW * a * a;
}

/**
 * Signed outline distance of the flood at (x, z), > 0 inside (see WaveField.edge). `hit(tx, tz)` says whether the sim
 * floods a tile; `box` is the plain box distance (> 0 inside the hit tiles, < 0 outside, +-2 when nothing is near),
 * `gNear` the ground at the nearest hit tile's centre, `g` the ground here.
 */
export function outlineEdge(x: number, z: number, box: number, g: number, gNear: number): number {
  const nz = (valueNoise(x * 0.55, z * 0.55, 41) - 0.5) * 1.3 + (valueNoise(x * 1.45, z * 1.45, 43) - 0.5) * 0.55;
  const spill = Math.min(0.5, Math.max(-0.7, (gNear - g) * 0.9));
  const e = box + 0.2 + nz + spill;
  // Inward the edge may bite at most 0.35 tiles into a hit tile's border cells; a hit tile's centre stays wet.
  return Math.max(box - OUTLINE_SHRINK, Math.min(0.3, box - 0.35), Math.min(box + OUTLINE_SPILL - 0.15, e));
}

/** Smooth 2D value noise in [0, 1) on a unit lattice (hash2 corners, smoothstep blend). */
export function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const ax = x - x0, az = z - z0;
  const sx = ax * ax * (3 - 2 * ax), sz = az * az * (3 - 2 * az);
  const h = (a: number, b: number) => hash2(seed + (x0 + a) * 73856093, z0 + b);
  return (h(0, 0) * (1 - sx) + h(1, 0) * sx) * (1 - sz) + (h(0, 1) * (1 - sx) + h(1, 1) * sx) * sz;
}

/** Falls per tile along a cascade lip in {@link fallNoise}: one fall and one gap every ~2.8 tiles (about 3 per 8-tile step). */
export const FALL_FREQ = 0.36;

/** Lattice hash for {@link fallNoise}: small-integer arithmetic only, so float32 on the GPU gives the same value. */
export function fallHash(i: number, j: number): number {
  const v = i * 37 + j * 101 + i * j * 7;
  return (((v % 61) + 61) % 61) / 61;
}

/**
 * The lip axis {@link fallNoise} runs along for a wave heading (dx, dz): across the flow, with a fixed sign (the sheet
 * flips its flow vector while it drains), so the falls stay put for the whole wave. Writes into `out` and returns it.
 */
export function fallAxis(dx: number, dz: number, out: { x: number; z: number }): { x: number; z: number } {
  let ax = -dz, az = dx;
  if (ax * 0.3827 + az * 0.9239 < 0) { ax = -ax; az = -az; }
  out.x = ax; out.z = az;
  return out;
}

/**
 * Noise in [0, 1] that picks the separate falls along a cascade lip (world x, z in tiles; (ax, az) = {@link fallAxis}).
 * A value-noise 2D field let whole 8-tile lips fall white; this is a wave along the lip with a warped phase, so every
 * step gets 2-3 falls with clear gaps of varying width. The sheet shader evaluates the same formula (tsunamiFx
 * `fallNoiseNode`), so the white falls and their mist line up.
 */
export function fallNoise(x: number, z: number, ax = 1, az = 0): number {
  const s = x * ax + z * az;
  const f = s * 0.35, i0 = Math.floor(f), a = f - i0, sm = a * a * (3 - 2 * a);
  const w = fallHash(i0, 3) * (1 - sm) + fallHash(i0 + 1, 3) * sm;
  return 0.5 + 0.5 * Math.sin(6.2832 * FALL_FREQ * s + 4.0 * w);
}

/** How strongly a cascade falls at a point along the lip: 0 in the gaps between falls, 1 in a fall. */
export function fallStrength(n: number): number {
  return smooth(0.4, 0.62, n);
}

export function createWaveField(): WaveField {
  const n = GRID_NU_MAX * GRID_NV;
  return {
    frame: { ox: 0, oz: 0, dx: 1, dz: 0, px: 0, pz: 1, uCoast: 1, nu: 8, dMax: 1 },
    ground: new Float32Array(n), arrival: new Float32Array(n), d: new Float32Array(n), cover: new Float32Array(n),
    sea: new Uint8Array(n), taper: new Float32Array(n),
    shore: new Float32Array(n), burst: new Float32Array(n), flat: new Float32Array(n),
    jit: new Float32Array(n), edge: new Float32Array(n), low: new Float32Array(n), seaArr: new Float32Array(n),
    falls: new Float32Array(MAX_FALLS * 4), nFalls: 0,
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
  const start = waveStartTick(w);
  const travel = Math.max(1, w.landfallTick - start);
  const uc = Math.max(0.5, f.uCoast);
  // Arrival and d of tile (tx, tz), or NaN when the wave never reaches it (dry land outside the plan).
  let outD = 0;
  // Set per vertex: ground above the sea (beach, cliff face or top) takes water only from the sim's hit tiles, so sea
  // tiles along a coast the wave never floods don't drape a curtain or sawtooth up the shore.
  let onLand = false;
  const seaTimeline = (u: number): number =>
    u <= uc ? start + travel * u / uc : w.landfallTick + (u - uc) * 3 - ARRIVAL_LEAD;
  const tileArrival = (tx: number, tz: number): number => {
    const cx = tx + 0.5, cz = tz + 0.5;
    const u = (cx - f.ox) * f.dx + (cz - f.oz) * f.dz; // u from the grid origin
    const inMap = tx >= 0 && tz >= 0 && tx < n && tz < n;
    // Sea vertices take the sea timeline from every tile around them (a clean, straight crest; the shore mask breaks
    // it against dry coast). Land vertices take water only from the sim's hit tiles.
    if (onLand) {
      if (!inMap) return NaN;
      const k = tz * n + tx;
      const tt = tileTick[k]!;
      if (tt === tt) { outD = tileD[k]!; return tt; }
      return NaN;
    }
    // Sea (or off the map, which is sea): the crest runs from the origin (castTick) to the coast (landfallTick).
    outD = u - uc;
    return seaTimeline(u); // before the origin: passed before the cast (back slope)
  };
  for (let i = 0; i < f.nu; i++) {
    for (let j = 0; j < GRID_NV; j++) {
      const k = i * GRID_NV + j;
      const x = gridX(f, i, j), z = gridZ(f, i, j);
      const g = ground(x, z);
      field.ground[k] = g;
      field.sea[k] = g < SEA_Y - 0.03 ? 1 : 0;
      onLand = field.sea[k] === 0;
      const v = j * GRID_DV - GRID_HALF_W;
      field.taper[k] = crestTaper(v) * smooth(0, GRID_BACK, i * GRID_DU)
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
      field.seaArr[k] = seaTimeline((x - f.ox) * f.dx + (z - f.oz) * f.dz) + crestLag(v);
      field.cover[k] = cw;
      field.arrival[k] = cw > 1e-4 ? aw / cw : Infinity;
      field.d[k] = cw > 1e-4 ? dw / cw : 0;
      // Sea: the crest line bows toward the coast (its ends lag the centre).
      if (!onLand && cw > 1e-4) field.arrival[k] = field.arrival[k]! + crestLag(v);
      field.jit[k] = onLand ? 0.65 * valueNoise(x * 1.3, z * 1.3, 11) + 0.35 * valueNoise(x * 3.1, z * 3.1, 23) : 0;
      field.edge[k] = -2;
      if (onLand) {
        // Outline: box distance to the hit tiles within 2 tiles (inside: to the nearest tile that is not hit).
        const tx0 = Math.floor(x), tz0 = Math.floor(z);
        let dHit = Infinity, dDry = Infinity, nTick = 0, nD = 0, nx = 0, nz = 0;
        for (let bz = tz0 - 2; bz <= tz0 + 2; bz++) {
          for (let bx = tx0 - 2; bx <= tx0 + 2; bx++) {
            const ex = Math.max(bx - x, 0, x - bx - 1), ez = Math.max(bz - z, 0, z - bz - 1);
            const dist = Math.sqrt(ex * ex + ez * ez);
            const inMap = bx >= 0 && bz >= 0 && bx < n && bz < n;
            const tt = inMap ? tileTick[bz * n + bx]! : NaN;
            if (tt === tt) {
              if (dist < dHit) { dHit = dist; nTick = tt; nD = tileD[bz * n + bx]!; nx = bx + 0.5; nz = bz + 0.5; }
            } else if (inMap && dist < dDry && maxCorner(terrain, bx, bz) > WATER_LEVEL) {
              dDry = dist; // dry land next to the flood (sea tiles don't count: the land water meets the sea there)
            }
          }
        }
        if (dHit < Infinity) {
          const box = dHit > 0 ? -dHit : Math.min(2, dDry);
          const e = outlineEdge(x, z, box, g, ground(nx, nz));
          field.edge[k] = e;
          const oc = smooth(-0.3, 0.3, e);
          if (cw <= 1e-4 && oc > 0) {
            // Spill past the hit tiles: the water reaches it a little after the nearest hit tile.
            field.arrival[k] = nTick + 0.6 + dHit * 1.5;
            field.d[k] = nD + dHit;
          }
          field.cover[k] = oc;
        } else field.cover[k] = 0;
      }
    }
  }
  // Low ground (puddles after the drain): below the mean of the ground 0.75 tiles around, broken up by noise.
  const R = Math.round(0.75 / GRID_DU), RJ = Math.round(0.75 / GRID_DV);
  for (let i = 0; i < f.nu; i++) {
    for (let j = 0; j < GRID_NV; j++) {
      const k = i * GRID_NV + j;
      if (field.sea[k]) { field.low[k] = 0; continue; }
      const ia = Math.max(0, i - R), ib = Math.min(f.nu - 1, i + R), ja = Math.max(0, j - RJ), jb = Math.min(GRID_NV - 1, j + RJ);
      const mean = 0.25 * (field.ground[ia * GRID_NV + j]! + field.ground[ib * GRID_NV + j]! + field.ground[i * GRID_NV + ja]! + field.ground[i * GRID_NV + jb]!);
      const x = gridX(f, i, j), z = gridZ(f, i, j);
      const lo = (mean - field.ground[k]!) * 3 + (valueNoise(x * 0.8, z * 0.8, 57) - 0.6) * 1.6 + (valueNoise(x * 2.1, z * 2.1, 59) - 0.5) * 0.5;
      field.low[k] = Math.min(1, Math.max(0, lo * 1.6));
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
  // 2D distance (tiles) from each sea vertex to the nearest dry land vertex (chamfer, two passes). The column scan
  // below only sees the shore straight ahead; along a tile-stepped diagonal coast that leaves tall swell right next to
  // dry rock, and the triangles from it down to the tucked dry vertices show as a sawtooth along the wave's foot.
  const nv = f.nu * GRID_NV;
  const dDry = distDry;
  const DD = Math.sqrt(GRID_DU * GRID_DU + GRID_DV * GRID_DV);
  for (let k = 0; k < nv; k++) dDry[k] = !field.sea[k] && field.cover[k]! < 0.3 ? 0 : 1e9;
  for (let i = 0; i < f.nu; i++) {
    for (let j = 0; j < GRID_NV; j++) {
      const k = i * GRID_NV + j;
      let m = dDry[k]!;
      if (j > 0) m = Math.min(m, dDry[k - 1]! + GRID_DV);
      if (i > 0) {
        m = Math.min(m, dDry[k - GRID_NV]! + GRID_DU);
        if (j > 0) m = Math.min(m, dDry[k - GRID_NV - 1]! + DD);
        if (j < GRID_NV - 1) m = Math.min(m, dDry[k - GRID_NV + 1]! + DD);
      }
      dDry[k] = m;
    }
  }
  for (let i = f.nu - 1; i >= 0; i--) {
    for (let j = GRID_NV - 1; j >= 0; j--) {
      const k = i * GRID_NV + j;
      let m = dDry[k]!;
      if (j < GRID_NV - 1) m = Math.min(m, dDry[k + 1]! + GRID_DV);
      if (i < f.nu - 1) {
        m = Math.min(m, dDry[k + GRID_NV]! + GRID_DU);
        if (j > 0) m = Math.min(m, dDry[k + GRID_NV - 1]! + DD);
        if (j < GRID_NV - 1) m = Math.min(m, dDry[k + GRID_NV + 1]! + DD);
      }
      dDry[k] = m;
    }
  }
  // Shoaling / breaking: scan each column from the far end back toward the origin, tracking the nearest shore ahead.
  for (let j = 0; j < GRID_NV; j++) {
    let landI = -1, landWet = false;
    for (let i = f.nu - 1; i >= 0; i--) {
      const k = i * GRID_NV + j;
      if (!field.sea[k]) {
        landI = i; landWet = field.cover[k]! >= 0.3;
        // Blur input for the pass below: dry land pulls the swell down and the surf up beside it (land vertices only
        // use these when wet, and then they are 1 / 0 again after the blur).
        field.shore[k] = landWet ? 1 : 0; field.burst[k] = landWet ? 0 : 1;
        continue;
      }
      if (landI < 0) { field.shore[k] = 1; field.burst[k] = 0; continue; }
      const dist = (landI - i) * GRID_DU;
      // Wet shore: the swell keeps most of its height and rides on into the land bore. Dry shore: it breaks.
      field.shore[k] = landWet ? 0.6 + 0.4 * smooth(0, 2.5, dist) : smooth(0.3, 3.2, dist);
      field.burst[k] = landWet ? 0 : 1 - smooth(0, 1.6, dist);
    }
  }
  // Soften shore and burst across the wave (box blur, 2 passes of +-2.5 tiles): where the band's wet shore meets a dry
  // one the swell tapers and breaks over about five tiles instead of ending in a vertical wall at the land corner.
  const B = Math.round(2.5 / GRID_DV);
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < f.nu; i++) {
      const row = i * GRID_NV;
      for (let c = 0; c < 2; c++) {
        const arr = c === 0 ? field.shore : field.burst;
        for (let j = 0; j < GRID_NV; j++) blurRow[j] = arr[row + j]!;
        let acc = 0;
        for (let j = -B; j <= B; j++) acc += blurRow[Math.min(GRID_NV - 1, Math.max(0, j))]!;
        for (let j = 0; j < GRID_NV; j++) {
          const k = row + j;
          if (field.sea[k]) arr[k] = acc / (2 * B + 1);
          acc += blurRow[Math.min(GRID_NV - 1, j + B + 1)]! - blurRow[Math.max(0, j - B)]!;
        }
      }
    }
  }
  for (let k = 0; k < nv; k++) {
    if (!field.sea[k]) { field.shore[k] = 1; field.burst[k] = 0; continue; }
    // Dry rock close by in any direction: the swell drops against it and breaks as surf.
    const dd = dDry[k]!;
    field.shore[k] = Math.min(field.shore[k]!, smooth(0.2, 3.2, dd));
    field.burst[k] = Math.max(field.burst[k]!, 1 - smooth(0.2, 2.6, dd));
  }
}

const blurRow = new Float32Array(GRID_NV);
const distDry = new Float32Array(GRID_NU_MAX * GRID_NV);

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
  const start = waveStartTick(w);
  const travel = Math.max(1, w.landfallTick - start);
  const prog = Math.min(1, Math.max(0, (now - start) / travel));
  // Rises out of the sea quickly once the approach begins, then keeps growing as it shoals toward the coast.
  const rise = now < start ? 0 : start > w.castTick ? smooth(start, start + 3, now) : 1;
  const grow = rise * (0.28 + 0.72 * Math.pow(smooth(0, 1, prog * 1.15), 0.8));
  // The crest collapses into the land bore over the first ticks after landfall.
  const collapse = 1 - smooth(w.landfallTick + COLLAPSE_HOLD, w.landfallTick + COLLAPSE_TICKS, now);
  out.speed = Math.max(0.5, uCoast) / travel;
  out.curl = 0.45 + 0.55 * smooth(0.3, 0.95, prog);
  out.breaking = smooth(w.landfallTick - 2.5, w.landfallTick + 0.5, now);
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
  const start = waveStartTick(w);
  const travel = Math.max(1, w.landfallTick - start);
  const prog = Math.min(1, Math.max(0, (t - start) / travel));
  const rise = t < start ? 0 : start > w.castTick ? smooth(start, start + 3, t) : 1;
  const grow = rise * (0.28 + 0.72 * Math.pow(smooth(0, 1, prog * 1.15), 0.8));
  return CREST_HEIGHT * grow * (1 - smooth(w.landfallTick + COLLAPSE_HOLD, w.landfallTick + COLLAPSE_TICKS, t));
}

/** Across taper of the crest at `v` tiles from the centre line (1 inside CREST_HALF_W, 0 near GRID_HALF_W). */
export function crestTaper(v: number): number {
  const e = smooth(GRID_HALF_W - 0.75, CREST_HALF_W, Math.abs(v));
  // Rounded shoulders that thin to a point (no blunt end), and a crest line that rises and dips along its length.
  // Two octaves (~2.2 and ~0.8 tiles) so the crest line undulates in lumps and peaks instead of one smooth arc.
  return Math.pow(e, 0.75) * (0.72 + 0.18 * valueNoise(v * 0.45 + 3.7, 0.5, 5) + 0.1 * valueNoise(v * 1.25 + 1.3, 0.5, 7));
}

/** Land sheet lift above the ground (against z-fighting); the water base is max(ground + LAND_LIFT, SEA_Y). */
export const LAND_LIFT = 0.025;

/** Base height of the water at a vertex: the sea surface at sea, just above the ground on land. */
export function waterBase(ground: number, sea: boolean): number {
  return sea ? SEA_Y : Math.max(ground + LAND_LIFT, SEA_Y);
}

/** Entries `sampleWater` writes. */
export const SAMPLE_N = 9;

/**
 * Water at one grid vertex. Writes `out` (SAMPLE_N entries) = [height above `waterBase`, forward curl (tiles along
 * dir), foam 0..1, wet 0..1, crest translucency 0..1, flow sign (+1 inland, -1 draining), face 0..1 (height up the
 * swell's front face: 0 at the foot, 1 at the crest; 0 on the land sheet), lip shade 0..1 (under the curling lip),
 * swell 0|1 (1 where the surface is the sea swell, also where it rides up onto land; 0 for the land sheet)].
 * `edge` (land: WaveField.edge) tapers the swell riding up onto land over the outline's first tiles. On land the rolling swell still shows where
 * its surface stands above the ground (it rides up beaches and continues into the land bore instead of ending in a
 * wall at the coastline).
 */
export function sampleWater(
  c: WaveClock, arrival: number, d: number, cover: number, sea: boolean, taper: number, ground: number, out: Float32Array,
  shore = 1, burst = 0, edge = 2, seaArr = arrival,
): void {
  out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0; out[4] = 0; out[5] = 1; out[6] = 0; out[7] = 0; out[8] = 0;
  if (cover < 0.05 || !(arrival < Infinity)) return;
  const s = c.now - arrival;
  // Water needs cover >= 0.3; the thin fringe outside that only gets wet (the tideline of the drained ground).
  const cv = smooth(0.3, 0.75, cover);
  const cw = smooth(0.05, 0.3, cover);
  const flowSign = c.now < c.drainStart ? 1 : -1;
  // ---- Rolling swell: concave front face, a broad crest, a long back slope; dies after landfall.
  let hs = 0, fs = 0, foamS = 0, transS = 0, faceS = 0, lipS = 0;
  const H = c.crest * taper * shore;
  if ((H > 1e-3 || sea) && cv > 0) {
    // Shape in tiles: x > 0 ahead of the crest. A steep concave face, a lip that curls forward over its top third,
    // a long back slope.
    const x = -(c.now - seaArr) * (c.speed > 0 ? c.speed : 0.3);
    const Lf = 0.42 * H + 0.35, Lb = 1.6 * H + 2.5;
    const xf = 0.36 * Lf; // the top of the face, under the lip
    const lipW = 0.32 * H + 0.4; // back-side run that rolls forward into the lip
    if (x >= 0 && x < Lf) { const t = 1 - x / Lf; hs = H * t * t * (1.6 - 0.6 * t); faceS = hs / Math.max(H, 1e-3); }
    else if (x < 0 && x > -Lb) { const b = -x / Lb; hs = H * (1 - b) * (1 - b) * (1 + b * 0.6); }
    // Curl: the back side rolls forward past the crest point, the lip tip droops, and the top of the face is pulled
    // forward less than the tip, so the lip overhangs the face (a barrel seen from the front).
    const cu = c.curl * (1 - 0.35 * c.breaking);
    const T = cu * (0.3 * H + 0.15);
    if (x > -lipW && x <= 0) {
      const q = 1 + x / lipW;
      fs = T * q * q;
      hs += cu * H * (0.08 * Math.sin(Math.PI * q) - 0.14 * q * q * q * q);
    } else if (x > 0 && x < Math.max(xf, 1.75 * T)) {
      // The face under the lip is pulled forward with it, but never past the grid row ahead (slope > -1 along u):
      // a true overhang folds the grid over itself and the rows that win the depth test change along the bowed
      // crest, a sawtooth across the face. This keeps the face near vertical and concave under the lip instead.
      const r = x / Math.max(xf, 1.75 * T);
      fs = T * Math.pow(1 - r, 1.5);
      if (x < xf) hs -= cu * H * 0.14 * (1 - x / xf) * (1 - x / xf);
    }
    // Under the lip: the lip's underside and the face just below it are in its shadow.
    // Both ramp in over the lip's back side (x < 0) too: the grid folds over at the lip, so a step at x = 0 would show
    // as a sawtooth along the row where it changes sign.
    lipS = cu * (x > 0 ? 1 - smooth(xf, 1.9 * xf, x) : smooth(-0.6 * lipW, 0, x)) * Math.min(1, H / 1.5);
    if (x <= 0) faceS = smooth(-lipW, 0, x);
    hs *= cv;
    fs *= cv;
    // White water: on the lip's top and tip (not its underside), churn at the foot of the face, a fading wake
    // behind. Breaking (the last ticks before landfall) whitens the upper face only.
    const cap = smooth(-0.5 * lipW, -0.2 * lipW, x) * (1 - smooth(-0.05 * lipW, 0.12 * xf, x));
    const foot = 0.45 * smooth(Lf * 1.2, Lf * 0.92, x) * (1 - smooth(Lf * 0.85, Lf * 0.55, x));
    const backFoam = x < -lipW ? 0.3 * Math.exp((x + lipW) / 3) : 0;
    const brk = c.breaking * smooth(Lf * 0.8, Lf * 0.3, x) * smooth(0.35, 0.75, faceS + (x < xf ? 1 : 0));
    // Surf burst where the breaking swell meets a dry shore: a churned white band at the rock foot.
    const surf = burst * c.crestBase * smooth(-1.2, 0, s) * (1 - smooth(1.5, 7, s)) * c.drain0;
    // The swell's ends, where the across taper lowers it, dissolve into tumbling white water instead of showing a
    // clean glass shoulder.
    // Both the grid-side taper and the shore mask (the swell sinking against a dry headland) make an end.
    const te = taper * shore;
    const endFoam = 0.8 * (1 - smooth(0.45, 0.9, te)) * smooth(0.04, 0.2, te) * smooth(0.15, 0.6, hs);
    foamS = Math.min(1, Math.max((Math.max(cap * (0.8 + 0.2 * c.prog), foot, brk) + backFoam * c.drain0) * taper + surf * taper, endFoam));
    if (sea && surf > 0) hs += 0.18 * surf * taper;
    // Sun through the thin upper face, below the lip.
    transS = smooth(0.8 * Lf, xf, x) * (1 - 0.6 * lipS) * Math.min(1, H / 1.2);
  }
  if (sea) {
    out[0] = hs; out[1] = fs; out[2] = foamS; out[4] = transS; out[5] = flowSign; out[6] = faceS; out[7] = lipS; out[8] = 1;
    return;
  }
  // ---- Land bore and sheet.
  // The swell rides up onto land only from about the tick the front reaches this vertex: its face foot running ahead
  // over dry ground showed as pale, hard-edged fins standing in the grass in front of the face.
  // Over the first ~3 ticks (about a tile) behind the land front the swell ramps up from the bore, so where the
  // breaking face meets the running water it slopes onto the land as a tumbling front instead of standing as a white
  // wall with a ruled base on the grass.
  // Inland the swell sinks into the bore (a tile in it is about half height), and it tapers over the band's side
  // tiles, so it spills over the land as a low tumbling surge instead of a glass ramp with a cut end.
  const swellAbove = (SEA_Y + hs - waterBase(ground, false)) * smooth(0.2, 2.6, edge) * smooth(-1.4, 1.8, s)
    * (1 - 0.6 * smooth(0, 2.2, Math.max(0, d)));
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
    wet = s > 0 ? smooth(0, 2, s) * c.wetFade * cw : 0;
    transL = smooth(-0.5, 0, s) * (1 - smooth(0.2, 1.4, s)) * 0.6;
  }
  if (swellAbove > h && cv > 0) {
    out[0] = swellAbove; out[1] = fs; out[2] = Math.max(foamS, foamL); out[4] = transS; out[6] = faceS; out[7] = lipS; out[8] = 1;
  } else {
    out[0] = h; out[1] = fl; out[2] = foamL; out[4] = transL;
  }
  out[3] = wet;
  out[5] = draining ? -1 : 1;
}

/** Crest position along the wave (tiles from the grid origin) at `now` while incoming; -Infinity otherwise. */
export function crestU(w: TsunamiFxSource, f: WaveFrame, now: number): number {
  const start = waveStartTick(w);
  if (now < start || now >= w.landfallTick + 3.5) return -Infinity;
  const travel = Math.max(1, w.landfallTick - start);
  return Math.max(0.5, f.uCoast) * Math.min(1.05, (now - start) / travel);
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

/** Share of a house's wreckage that rides the front to the flood's reach and strands on the tideline. */
export const WRECK_STRAND = 0.4;

/** Wreckage pieces a destroyed house of `level` (1..5) sheds: 13 for a tent up to 25 for a castle. */
export function wreckPieces(level: number): number {
  return 10 + 3 * Math.max(1, Math.min(5, level | 0));
}

/**
 * Pieces one destroyed house sheds when a wave tracks `nHouses` houses and `maxWreck` pieces are shared: the full
 * {@link wreckPieces} while they fit, else an even share (at least 6), so a wave over a dense village thins every
 * house's wreckage instead of leaving the last houses with none. Fixed per wave (from the snapshot), so no piece pops.
 */
export function wreckBudget(level: number, nHouses: number, maxWreck: number): number {
  const full = wreckPieces(level);
  if (nHouses <= 0) return full;
  return Math.min(full, Math.max(6, Math.floor(maxWreck / nHouses)));
}
