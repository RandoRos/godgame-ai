import { FLOW_DIRS, RIVER_BANK_FLOW_SHARE, riverWidth } from '../sim/hydrology';
import { WATER_LEVEL } from '../sim/types';
import type { WorldEcology } from '../sim/types';

/**
 * Render-side freshwater field: one water surface height per tile (rivers, lakes, ponds), whether
 * it is a still pool, and the bank dressing masks the terrain splat reads. Pure (no three), so it
 * is unit-tested. Inputs follow the sim contract (`WorldEcology.waterSurface`); when the sim does
 * not publish a surface yet, the field falls back to "tile ground + FALLBACK_LIFT" on flowing tiles.
 */
export interface FreshField {
  size: number;
  /** Absolute surface height per tile; NaN where dry. */
  surf: Float32Array;
  /** 1 on still water (lake / pond / closed basin): wet, flowDir < 0, and flow > 0 or not beside a flowing tile. */
  pool: Uint8Array;
  /** True when `surf` comes from `ecology.waterSurface` (carved channels, real depth). */
  measured: boolean;
  /**
   * 1 on wetted bank tiles of a wide river (the sim gives them RIVER_BANK_FLOW_SHARE of their channel's
   * flow and a flowDir pointing sideways into it): part of the channel's water, never a stream of their own.
   */
  bank: Uint8Array;
  /** Render lift added to the sim surface on flowing tiles (see `riverLift`), 0 elsewhere. */
  lift: Float32Array;
}

/** Fallback surface lift above the tile's mean ground when the sim publishes no waterSurface. */
export const FALLBACK_LIFT = 0.07;
/** Sea surface height in render units (worldView's WATER_Y). */
export const SEA_Y = WATER_LEVEL + 0.2;

type Heights = { heights: Float32Array; size: number };

/** Mean of a tile's four corner heights. */
export function tileGround(t: Heights, tx: number, tz: number): number {
  const n = t.size + 1, h = t.heights, k = tz * n + tx;
  return (h[k]! + h[k + 1]! + h[k + n]! + h[k + n + 1]!) * 0.25;
}

function tileMin(t: Heights, tx: number, tz: number): number {
  const n = t.size + 1, h = t.heights, k = tz * n + tx;
  return Math.min(h[k]!, h[k + 1]!, h[k + n]!, h[k + n + 1]!);
}

/**
 * Apparent channel depth (world units) a flowing reach should show. The sim fills channel tiles to their
 * own mean ground height (depth 0 at the centre of a flat-floored valley), which reads as a milky film of
 * shore foam; the renderer lifts flowing water to this depth inside the carved banks.
 */
export function riverLift(flow: number): number {
  return Math.min(0.28, 0.1 + 0.03 * Math.max(0, flow - 1));
}

/**
 * Wetted bank tiles (see `FreshField.bank`): flowing, nothing flows into them, not a spring, same surface
 * as the tile they point at, and RIVER_BANK_FLOW_SHARE of its flow.
 */
export function bankTiles(eco: Pick<WorldEcology, 'size' | 'flow' | 'flowDir' | 'waterSurface' | 'springs'>): Uint8Array {
  const size = eco.size;
  const { flow, flowDir } = eco;
  const ws = eco.waterSurface;
  const out = new Uint8Array(size * size);
  const hasUp = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const d = flowDir[i]!;
    if (d < 0 || !(flow[i]! > 0)) continue;
    const x = i % size, z = (i - x) / size;
    const nx = x + FLOW_DIRS[d]![0], nz = z + FLOW_DIRS[d]![1];
    if (nx >= 0 && nz >= 0 && nx < size && nz < size) hasUp[nz * size + nx] = 1;
  }
  const spring = new Set<number>();
  for (const s of eco.springs ?? []) spring.add(s.z * size + s.x);
  for (let i = 0; i < size * size; i++) {
    const d = flowDir[i]!;
    if (d < 0 || !(flow[i]! > 0) || hasUp[i] || spring.has(i)) continue;
    const x = i % size, z = (i - x) / size;
    const nx = x + FLOW_DIRS[d]![0], nz = z + FLOW_DIRS[d]![1];
    if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
    const j = nz * size + nx;
    if (Math.abs(flow[i]! - flow[j]! * RIVER_BANK_FLOW_SHARE) > 1e-4 * (1 + flow[j]!)) continue;
    if (ws && ws.length === size * size && !(Math.abs(ws[i]! - ws[j]!) < 1e-4)) continue;
    out[i] = 1;
  }
  return out;
}

export function buildFreshField(t: Heights, eco: Pick<WorldEcology, 'size' | 'flow' | 'flowDir' | 'waterSurface'> & Partial<Pick<WorldEcology, 'springs'>>): FreshField {
  const size = eco.size;
  const surf = new Float32Array(size * size).fill(NaN);
  const pool = new Uint8Array(size * size);
  const lift = new Float32Array(size * size);
  const ws = eco.waterSurface;
  const measured = !!ws && ws.length === size * size;
  const bank = bankTiles({ ...eco, springs: eco.springs ?? [] });
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      let s = NaN;
      if (measured) s = ws![i]!;
      else if (eco.flow[i]! > 0) s = tileGround(t, x, z) + FALLBACK_LIFT;
      if (!Number.isFinite(s)) continue;
      surf[i] = s;
    }
  }
  if (measured) liftChannels(t, eco, surf, bank, lift);
  // Still water: wet, no outflow, and either carrying flow or not beside a flowing tile (wet tiles
  // beside a river channel with flow 0 are channel width, drawn by the river ribbon).
  const flowing = (x: number, z: number): boolean =>
    x >= 0 && z >= 0 && x < size && z < size && eco.flow[z * size + x]! > 0 && eco.flowDir[z * size + x]! >= 0;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      if (!Number.isFinite(surf[i]!) || eco.flowDir[i]! >= 0) continue;
      let side = false;
      if (!(eco.flow[i]! > 0)) {
        for (let dz = -1; dz <= 1 && !side; dz++) for (let dx = -1; dx <= 1; dx++) if ((dx || dz) && flowing(x + dx, z + dz)) { side = true; break; }
      }
      if (!side) pool[i] = 1;
    }
  }
  if (measured) liftPools(t, surf, pool);
  return { size, surf, pool, measured, bank, lift };
}

/**
 * Raises still lake surfaces closer to their surrounding dry rim so lakes sit near the grassy/sandy bank
 * rather than sunken down a cliff pit. Never exceeds the lowest dry neighbour rim minus a small margin,
 * and never exceeds any touching flowing tile's surface + 0.05 (so spill outlets remain smooth).
 */
function liftPools(t: Heights, surf: Float32Array, pool: Uint8Array): void {
  const size = t.size;
  const seen = new Uint8Array(size * size);
  const comp: number[] = [];
  for (let i = 0; i < size * size; i++) {
    if (!pool[i] || seen[i] || !Number.isFinite(surf[i]!)) continue;
    comp.length = 0;
    comp.push(i);
    seen[i] = 1;
    for (let h = 0; h < comp.length; h++) {
      const c = comp[h]!;
      const cx = c % size, cz = (c - cx) / size;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
          const j = nz * size + nx;
          if (pool[j] && !seen[j] && Number.isFinite(surf[j]!)) { seen[j] = 1; comp.push(j); }
        }
      }
    }
    const base = surf[i]!;
    let rimCap = base + 0.28;
    for (let h = 0; h < comp.length; h++) {
      const c = comp[h]!;
      const cx = c % size, cz = (c - cx) / size;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = cx + dx, nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
          const j = nz * size + nx;
          if (pool[j]) continue;
          if (Number.isFinite(surf[j]!)) {
            // Flowing outlet/inlet beside the lake: never rise far above an outlet's surface.
            if (surf[j]! <= base + 0.15) rimCap = Math.min(rimCap, surf[j]! + 0.06);
          } else {
            rimCap = Math.min(rimCap, tileGround(t, nx, nz) - 0.14);
          }
        }
      }
    }
    if (rimCap > base + 1e-3) {
      for (let h = 0; h < comp.length; h++) surf[comp[h]!] = rimCap;
    }
  }
}

/**
 * Lifts flowing measured water to `riverLift` depth above its tile's mean ground, without ever rising
 * downstream (lake levels, outlets, the sea): each tile is capped by every upstream tile's lifted level and
 * by the level of a lake it touches, and the lift fades out within ~0.6 of sea level so mouths meet the sea.
 * Bank tiles take their channel tile's level.
 */
function liftChannels(
  t: Heights, eco: Pick<WorldEcology, 'size' | 'flow' | 'flowDir'>, surf: Float32Array, bank: Uint8Array, lift: Float32Array,
): void {
  const size = eco.size;
  const { flow, flowDir } = eco;
  const S = surf.slice();
  const down = new Int32Array(size * size).fill(-1);
  for (let i = 0; i < size * size; i++) {
    const d = flowDir[i]!;
    if (d < 0 || !(flow[i]! > 0) || !Number.isFinite(surf[i]!) || bank[i]) continue;
    const x = i % size, z = (i - x) / size;
    const nx = x + FLOW_DIRS[d]![0], nz = z + FLOW_DIRS[d]![1];
    if (nx >= 0 && nz >= 0 && nx < size && nz < size) down[i] = nz * size + nx;
    const want = riverLift(flow[i]!) - Math.max(0, surf[i]! - tileGround(t, x, z));
    if (want <= 0) continue;
    const seaFade = Math.max(0, Math.min(1, (surf[i]! - SEA_Y) / 0.6));
    let s = surf[i]! + want * seaFade;
    // A lake (or still pool) beside a flowing tile is its source or its outlet: never stand above it.
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= size || zz >= size || (!dx && !dz)) continue;
        const j = zz * size + xx;
        if (flowDir[j]! < 0 && Number.isFinite(surf[j]!)) s = Math.min(s, Math.max(surf[i]!, surf[j]!));
      }
    }
    S[i] = s;
  }
  // Downstream never rises: relax along flowDir (chains are short; a few passes converge).
  for (let pass = 0; pass < 64; pass++) {
    let changed = false;
    for (let i = 0; i < size * size; i++) {
      const j = down[i]!;
      if (j < 0 || flowDir[j]! < 0) continue;
      const cap = Math.max(surf[j]!, S[i]!);
      if (S[j]! > cap + 1e-6) { S[j] = cap; changed = true; }
    }
    if (!changed) break;
  }
  for (let i = 0; i < size * size; i++) {
    if (!bank[i]) continue;
    const d = flowDir[i]!;
    const x = i % size, z = (i - x) / size;
    const nx = x + FLOW_DIRS[d]![0], nz = z + FLOW_DIRS[d]![1];
    S[i] = S[nz * size + nx]!;
  }
  for (let i = 0; i < size * size; i++) {
    if (!Number.isFinite(surf[i]!)) continue;
    lift[i] = S[i]! - surf[i]!;
    surf[i] = S[i]!;
  }
}

/**
 * Half channel width (world units) from river discharge `flow`: half the sim's `riverWidth` (0.3 for a
 * mountain stream at flow 1, 1.55 for a great river at flow 6, 2 at the 4-tile cap). Dry (flow 0) reads
 * as a stream so ribbon math never collapses.
 */
function smooth01(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t * t * (3 - 2 * t);
}

export function riverHalfWidth(flow: number): number {
  return riverWidth(Math.max(1, flow)) / 2;
}

/**
 * Surface height along a river between two chain points A (upstream) and B (downstream) at a
 * sample whose ground height is `g`. On a level reach it interpolates linearly by `t`. Across a
 * drop (surface falls > 0.2 and ground falls with it) the water follows the ground profile, so the
 * upper pool holds its level up to the cliff lip, pours down the face and meets the lower pool.
 */
export function fallSurface(sA: number, sB: number, gA: number, gB: number, g: number, t: number): number {
  const ds = sA - sB;
  const dg = gA - gB;
  if (ds < 0.2 || dg < 0.1) return sA + (sB - sA) * t;
  const f = Math.max(0, Math.min(1, (g - gB) / dg));
  return sB + ds * f;
}

/**
 * Open sea tiles: not freshwater, all four corners at or below sea level, and connected (8-way) to the
 * map edge through such tiles. Valley floors carved down to sea level inland are not sea, even where
 * the sea plane would stand above them.
 */
export function openSeaTiles(t: Heights, field: Pick<FreshField, 'size' | 'surf'>): Uint8Array {
  const size = field.size;
  const out = new Uint8Array(size * size);
  const cand = (i: number): boolean => {
    const x = i % size, z = (i - x) / size;
    return !Number.isFinite(field.surf[i]!) && tileMin(t, x, z) <= WATER_LEVEL && tileGround(t, x, z) <= WATER_LEVEL + 0.01;
  };
  const queue = new Int32Array(size * size);
  let qh = 0, qt = 0;
  for (let i = 0; i < size * size; i++) {
    const x = i % size, z = (i - x) / size;
    if ((x === 0 || z === 0 || x === size - 1 || z === size - 1) && cand(i)) { out[i] = 1; queue[qt++] = i; }
  }
  while (qh < qt) {
    const i = queue[qh++]!;
    const x = i % size, z = (i - x) / size;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= size || zz >= size) continue;
        const j = zz * size + xx;
        if (out[j] || !cand(j)) continue;
        out[j] = 1;
        queue[qt++] = j;
      }
    }
  }
  return out;
}

/** Tiles over which a river mouth cross-fades from fresh water into the sea. */
export const ESTUARY_TILES = 2.5;

/**
 * Estuary mask (size*size*2 floats, RG per tile) shared by the ocean and freshwater shaders:
 * R = fresh share, how much the ocean steps aside (1 on fresh water more than ESTUARY_TILES from the
 * open sea, ramping to 0 at the mouth, dilated one tile onto dry banks so sea-level channel floors never
 * show the sea plane's shore foam); G = sea share, how much freshwater fades (1 on open sea, 1 - R on
 * fresh tiles, 0 on dry land so the shore ring keeps its banks).
 */
export function estuaryMask(t: Heights, field: Pick<FreshField, 'size' | 'surf'>, sea = openSeaTiles(t, field)): Float32Array {
  const size = field.size;
  const N = size * size;
  const dist = new Float32Array(N).fill(Infinity);
  const queue = new Int32Array(N);
  let qh = 0, qt = 0;
  for (let i = 0; i < N; i++) if (sea[i]) { dist[i] = 0; queue[qt++] = i; }
  // BFS through fresh tiles only (unit steps, 8-way: an estuary ramp in tiles from the coast).
  while (qh < qt) {
    const i = queue[qh++]!;
    const x = i % size, z = (i - x) / size;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, zz = z + dz;
        if (xx < 0 || zz < 0 || xx >= size || zz >= size) continue;
        const j = zz * size + xx;
        if (dist[j] !== Infinity || !Number.isFinite(field.surf[j]!)) continue;
        dist[j] = dist[i]! + 1;
        queue[qt++] = j;
      }
    }
  }
  const out = new Float32Array(N * 2);
  for (let i = 0; i < N; i++) {
    if (sea[i]) { out[i * 2 + 1] = 1; continue; }
    if (!Number.isFinite(field.surf[i]!)) continue;
    const r = Math.max(0, Math.min(1, (dist[i]! - 0.5) / ESTUARY_TILES));
    out[i * 2] = r;
    out[i * 2 + 1] = 1 - r;
  }
  // Dilate R onto dry non-sea neighbours (bank tiles beside a sea-level channel).
  const R = new Float32Array(N);
  for (let i = 0; i < N; i++) R[i] = out[i * 2]!;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      if (sea[i] || Number.isFinite(field.surf[i]!)) continue;
      let m = 0;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx >= 0 && zz >= 0 && xx < size && zz < size) m = Math.max(m, R[zz * size + xx]!);
        }
      }
      out[i * 2] = m;
    }
  }
  return out;
}

/**
 * Bank dressing masks per tile (0..1): `sandbar` on the inside of river bends, along slow pool
 * shores and on low land around river mouths (delta bars). Only dry or very shallow tiles are marked.
 */
export function computeSandbars(t: Heights, field: FreshField, flowDir: Int8Array, flow: Float32Array): Float32Array {
  const size = field.size;
  const out = new Float32Array(size * size);
  const { surf } = field;
  const sea = openSeaTiles(t, field);
  const mark = (x: number, z: number, v: number, level: number): void => {
    if (x < 0 || z < 0 || x >= size || z >= size) return;
    const i = z * size + x;
    const g = tileGround(t, x, z);
    // Dry bank no more than ~0.7 above the water, or a wet tile that is very shallow.
    const wet = Number.isFinite(surf[i]!);
    if (!wet && g > level + 0.75) return;
    if (wet && field.measured && surf[i]! - tileMin(t, x, z) > 0.45) return;
    if (g < WATER_LEVEL - 0.2) return;
    out[i] = Math.max(out[i]!, v);
  };
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      const d = flowDir[i]!;
      if (d < 0 || !(flow[i]! > 0)) continue;
      const [ox, oz] = FLOW_DIRS[d]!;
      const nx = x + ox, nz = z + oz;
      const level = Number.isFinite(surf[i]!) ? surf[i]! : tileGround(t, x, z);
      // River mouth: next tile is sea. Bars fan out on both sides.
      if (nx < 0 || nz < 0 || nx >= size || nz >= size || sea[nz * size + nx]) {
        for (let dz = -3; dz <= 3; dz++) {
          for (let dx = -3; dx <= 3; dx++) {
            const r = Math.hypot(dx, dz);
            if (r > 3.2) continue;
            mark(x + dx, z + dz, 1 - r / 4.2, Math.max(level, SEA_Y + 0.6));
          }
        }
        continue;
      }
      // Bend: compare with the downstream tile's direction.
      const j = nz * size + nx;
      const d2 = flowDir[j]!;
      if (d2 < 0) continue;
      const [ax, az] = FLOW_DIRS[d2]!;
      if (ox * az - oz * ax === 0) continue;
      // The inside of the bend lies from the bend tile toward (out - in).
      const px = Math.sign(ax - ox), pz = Math.sign(az - oz);
      const w = Math.max(1, Math.round(riverHalfWidth(flow[i]!)));
      for (let k = 1; k <= w; k++) mark(nx + px * k, nz + pz * k, k === w ? 1 : 0.6, level);
    }
  }
  // Lake & pool shores: gentle sandy/pebbly margins around still water basins.
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      if (!field.pool[i] || !Number.isFinite(surf[i]!)) continue;
      const level = surf[i]!;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
          if (field.pool[nz * size + nx]) continue;
          mark(nx, nz, dx === 0 || dz === 0 ? 0.8 : 0.55, level);
        }
      }
    }
  }
  // Braided mouths: low dry tiles within 3 tiles of the open sea with fresh water on both sides
  // (across x or z, up to 2 tiles away) become full bars between the channels.
  const wetAt = (x: number, z: number): boolean =>
    x >= 0 && z >= 0 && x < size && z < size && Number.isFinite(surf[z * size + x]!) && !sea[z * size + x];
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      if (sea[i] || Number.isFinite(surf[i]!)) continue;
      if (tileGround(t, x, z) > SEA_Y + 0.75) continue;
      let nearSea = false;
      for (let dz = -3; dz <= 3 && !nearSea; dz++) {
        for (let dx = -3; dx <= 3; dx++) {
          const xx = x + dx, zz = z + dz;
          if (xx >= 0 && zz >= 0 && xx < size && zz < size && sea[zz * size + xx]) { nearSea = true; break; }
        }
      }
      if (!nearSea) continue;
      const between = ((wetAt(x - 1, z) || wetAt(x - 2, z)) && (wetAt(x + 1, z) || wetAt(x + 2, z)))
        || ((wetAt(x, z - 1) || wetAt(x, z - 2)) && (wetAt(x, z + 1) || wetAt(x, z + 2)));
      if (between) out[i] = 1;
    }
  }
  return out;
}

/**
 * Writes the freshwater ground splat (`out`, size*size*4 floats) the terrain shader samples with
 * linear filtering: R = water surface height (spread two tiles onto dry banks so the waterline
 * interpolates cleanly; far tiles get ground - 3, always "above water"), G = wet mask (1 on water),
 * B = sandbar, A = flow speed 0..1 (fast water gets a pebblier bed).
 */
export function writeFreshSplat(out: Float32Array, t: Heights, field: FreshField, sandbar: Float32Array, flow: Float32Array): void {
  const size = field.size;
  const { surf } = field;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      const o = i * 4;
      let s = surf[i]!;
      let wet = 1;
      if (!Number.isFinite(s)) {
        wet = 0;
        // Nearest wet tile within two rings (max surface on ties, so banks read as "above").
        let best = NaN, bestD = 9;
        for (let dz = -2; dz <= 2; dz++) {
          for (let dx = -2; dx <= 2; dx++) {
            const xx = x + dx, zz = z + dz;
            if (xx < 0 || zz < 0 || xx >= size || zz >= size) continue;
            const v = surf[zz * size + xx]!;
            if (!Number.isFinite(v)) continue;
            const d = Math.max(Math.abs(dx), Math.abs(dz));
            if (d < bestD || (d === bestD && v > best)) { best = v; bestD = d; }
          }
        }
        s = Number.isFinite(best) ? best : tileMin(t, x, z) - 3;
      }
      // Fallback streams are draped FALLBACK_LIFT above the ground, which is optically too thin to
      // tint the bed; give wet tiles an apparent channel depth so beds read turquoise, not grey.
      if (wet && !field.measured) s += 0.22 * Math.min(1, 0.45 + flow[i]! * 0.08);
      out[o] = s;
      out[o + 1] = wet;
      out[o + 2] = sandbar[i]!;
      out[o + 3] = Math.min(1, flow[i]! / 12);
    }
  }
}

/** Vertex grid of the measured freshwater surface (see `buildSurfaceGrid`). */
export interface SurfaceGrid {
  /** Vertices per side: size * sub + 1. Vertex (a, b) sits at world (a / sub, b / sub). */
  n: number;
  sub: number;
  /** Surface height per vertex; NaN where the vertex is not near water. */
  y: Float32Array;
  /** Surface slope 0..1 (waterfall faces ~1). */
  steep: Float32Array;
  /** Lip and plunge churn 0..1. */
  foam: Float32Array;
  /** Downstream direction (unit, or 0 on still water) and speed (world units / s). */
  dirX: Float32Array;
  dirZ: Float32Array;
  speed: Float32Array;
  /** 0 on flowing water, 1 on still water (lakes and ponds). */
  still: Float32Array;
  /** Optical depth floor from the tile depth (narrow channels read too shallow in the smoothed height field). */
  bias: Float32Array;
  /** Edge alpha 0..1: 0 on ring vertices whose dry ground drops well below the level (spill side). */
  fade: Float32Array;
  /** 1 on cells (sub-quads) to draw: wet tiles and a one-tile shore ring. size*sub per side. */
  cells: Uint8Array;
}

/**
 * Builds a continuous water surface over every wet tile plus a one-tile shore ring, so wide rivers,
 * lakes and their junctions share one mesh with no folded ribbons on tight meanders. Heights
 * interpolate between tile centres; across a drop the water follows the ground profile (as in
 * `fallSurface`). The ring is hidden under the banks by the terrain itself (the shoreline is where the
 * flat surface meets the ground). `ground(x, z)` is the smooth render ground height.
 */
export function buildSurfaceGrid(
  field: FreshField,
  flow: ArrayLike<number>,
  flowDir: ArrayLike<number>,
  ground: (x: number, z: number) => number,
  tileG: (tx: number, tz: number) => number,
  sub = 2,
): SurfaceGrid {
  const size = field.size;
  const { surf, pool } = field;
  const wet = (x: number, z: number): boolean => x >= 0 && z >= 0 && x < size && z < size && Number.isFinite(surf[z * size + x]!);

  // Per-tile flow field: flowing tiles get their direction, blurred over wet neighbours (8-way
  // flowDir is jaggy) and dilated onto still channel-width tiles beside them.
  const tdx = new Float32Array(size * size), tdz = new Float32Array(size * size), tsp = new Float32Array(size * size);
  const has = new Uint8Array(size * size);
  for (let i = 0; i < size * size; i++) {
    const d = flowDir[i]!;
    // Bank tiles point sideways into their channel: they inherit its direction through the blur instead.
    if (d < 0 || !(flow[i]! > 0) || !Number.isFinite(surf[i]!) || field.bank[i]) continue;
    const [ox, oz] = FLOW_DIRS[d]!;
    const l = Math.hypot(ox, oz);
    const w = Math.sqrt(flow[i]!);
    tdx[i] = (ox / l) * w; tdz[i] = (oz / l) * w;
    tsp[i] = 0.35 + 0.45 / (riverHalfWidth(flow[i]!) + 0.35);
    has[i] = 1;
  }
  const bx = new Float32Array(size * size), bz = new Float32Array(size * size), bs = new Float32Array(size * size);
  for (let pass = 0; pass < 4; pass++) {
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const i = z * size + x;
        bx[i] = tdx[i]!; bz[i] = tdz[i]!; bs[i] = tsp[i]!;
        if (!Number.isFinite(surf[i]!) || pool[i]) continue;
        let sx = 0, sz = 0, ss = 0, c = 0;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, zz = z + dz;
            if (!wet(xx, zz)) continue;
            const j = zz * size + xx;
            if (!has[j]) continue;
            const k = dx === 0 && dz === 0 ? 2 : 1;
            sx += tdx[j]! * k; sz += tdz[j]! * k; ss += tsp[j]! * k; c += k;
          }
        }
        if (c > 0) { bx[i] = sx / c; bz[i] = sz / c; bs[i] = ss / c; }
      }
    }
    for (let i = 0; i < size * size; i++) {
      tdx[i] = bx[i]!; tdz[i] = bz[i]!; tsp[i] = bs[i]!;
      if (bs[i]! > 0) has[i] = 1;
    }
  }

  const n = size * sub + 1;
  const N = n * n;
  const y = new Float32Array(N).fill(NaN);
  const steep = new Float32Array(N), foam = new Float32Array(N);
  const dirX = new Float32Array(N), dirZ = new Float32Array(N), speed = new Float32Array(N), still = new Float32Array(N), bias = new Float32Array(N);
  const fade = new Float32Array(N).fill(1);
  const touch = new Uint8Array(N);
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const v = b * n + a;
      const wx = a / sub, wz = b / sub;
      // Wet tiles touching this vertex and the extremes of their levels.
      let touching = false, tMin = Infinity, tMax = -Infinity, tgMin = 0, tgMax = 0, tSum = 0, tN = 0, tDepth = Infinity, tLift = Infinity;
      for (const [ex, ez] of [[-1e-3, -1e-3], [1e-3, -1e-3], [-1e-3, 1e-3], [1e-3, 1e-3]] as const) {
        const ti = Math.floor(wx + ex), tj = Math.floor(wz + ez);
        if (!wet(ti, tj)) continue;
        touching = true;
        const s = surf[tj * size + ti]!;
        tSum += s; tN++;
        tDepth = Math.min(tDepth, s - tileG(ti, tj));
        tLift = Math.min(tLift, field.lift[tj * size + ti]!);
        if (s < tMin) { tMin = s; tgMin = tileG(ti, tj); }
        if (s > tMax) { tMax = s; tgMax = tileG(ti, tj); }
      }
      touch[v] = touching ? 1 : 0;
      // Bilinear over the four surrounding tile centres (wet ones only).
      const u = wx - 0.5, w = wz - 0.5;
      const i0 = Math.floor(u), j0 = Math.floor(w);
      const fu = u - i0, fw = w - j0;
      let sw = 0, ssum = 0, sMin = Infinity, sMax = -Infinity;
      let fx = 0, fz = 0, fs = 0, fst = 0;
      for (let q = 0; q < 4; q++) {
        const ti = i0 + (q & 1), tj = j0 + (q >> 1);
        if (!wet(ti, tj)) continue;
        const k = ((q & 1) ? fu : 1 - fu) * ((q >> 1) ? fw : 1 - fw) + 1e-4;
        const j = tj * size + ti;
        const s = surf[j]!;
        sw += k; ssum += s * k;
        if (s < sMin) sMin = s;
        if (s > sMax) sMax = s;
        fx += tdx[j]! * k; fz += tdz[j]! * k; fs += tsp[j]! * k; fst += (pool[j] ? 1 : 0) * k;
      }
      if (sw === 0) {
        // Shore-ring vertex beyond the tile centres: take the nearest wet tile.
        let bestD = Infinity;
        for (let dz = -2; dz <= 2; dz++) {
          for (let dx = -2; dx <= 2; dx++) {
            const ti = Math.floor(wx) + dx, tj = Math.floor(wz) + dz;
            if (!wet(ti, tj)) continue;
            const d = Math.hypot(ti + 0.5 - wx, tj + 0.5 - wz);
            const j = tj * size + ti;
            if (d < bestD) { bestD = d; ssum = surf[j]!; sw = 1; sMin = sMax = surf[j]!; fst = pool[j] ? 1 : 0; fx = fz = fs = 0; }
          }
        }
        if (sw === 0) continue;
      }
      const g = ground(wx, wz);
      let yy = ssum / sw;
      let ringBias = 0;
      if (touching && tMax - tMin > 0.2 && tgMax - tgMin > 0.1) {
        // Lip of a drop (the vertex touches an upper and a lower pool): follow the ground down the face.
        yy = tMin + (tMax - tMin) * Math.max(0, Math.min(1, (g - tgMin) / (tgMax - tgMin)));
        // Side of the fall (a dry tile touches the vertex): the face here is the cliff beside the
        // channel, so fade the sheet out instead of laying a glassy film over the strata.
        if (tN < 4) fade[v] = 0;
      } else if (touching && sMax - sMin > 0.2) {
        yy = tSum / tN; // beside a drop: keep the level of the touching tiles (no spill onto banks)
      } else if (!touching) {
        // Shore ring: never above the lowest nearby level, so a ring cell between an upper and a lower
        // reach cannot tent up out of the lower channel's wall.
        let lo = Infinity, loD = 0;
        for (let dz = -2; dz <= 1; dz++) {
          for (let dx = -2; dx <= 1; dx++) {
            const ti = Math.floor(wx) + dx, tj = Math.floor(wz) + dz;
            if (!wet(ti, tj) || Math.hypot(ti + 0.5 - wx, tj + 0.5 - wz) >= 1.6) continue;
            const s = surf[tj * size + ti]!;
            if (s < lo) { lo = s; loD = s - tileG(ti, tj); }
          }
        }
        if (Number.isFinite(lo)) yy = Math.min(yy, lo);
        // Dry corner: tuck the sheet under the ground so the shoreline is where terrain meets the level.
        // (Never raise it to the ground: at a cliff-top corner that would drape the sheet up the wall.)
        yy = Math.min(yy, g - 0.05);
        // Dry ground well below the level (outer side of a perched rim): fade the sheet out rather
        // than draping a glassy film down the slope. Outer ring corners beyond reach of wet tiles fade to 0.
        if (Number.isFinite(lo)) fade[v] = 1 - smooth01((lo - g - 0.06) / 0.18);
        else fade[v] = 0;
        // Against a bank wall that rises out of the water, the sheet in front of the submerged wall
        // keeps the pool's optical depth (else it reads as a milky shallow film over the strata).
        if (g > yy + 0.04) ringBias = Math.max(0, Math.min(0.7, loD * 0.8)) * Math.min(1, (g - yy - 0.04) / 0.08);
      }
      // Wet-edge vertex (a dry tile touches it) whose ground falls away below the level: the outer lip
      // of a perched reach above a lower terrace. Pull the alpha back so no film hangs off the rim.
      if (touching && tN < 4 && fade[v]! > 0) {
        const lvl = tSum / tN;
        fade[v] = Math.min(fade[v]!, 1 - 0.7 * smooth01((lvl - tDepth - g - 0.1) / 0.3));
      }
      y[v] = Math.max(SEA_Y + 0.02, yy);
      // Optical depth floor: the shallowest touching wet tile's depth below its surface. Narrow carved
      // channels read too shallow in the smoothed height field (their walls blur into the bed).
      // Lifted flowing reaches (flat valley floors) get extra optical depth so they read turquoise, not as a film.
      bias[v] = touching ? Math.max(0, Math.min(0.7, tDepth * 0.8 + tLift * 1.2)) : ringBias;
      const fl = Math.hypot(fx, fz);
      if (fl > 1e-4) { dirX[v] = fx / fl; dirZ[v] = fz / fl; }
      speed[v] = fs / sw;
      still[v] = Math.min(1, fst / sw);
    }
  }
  // Slope from central differences between water-touching vertices.
  const h = 1 / sub;
  const at = (a: number, b: number): number => {
    if (a < 0 || b < 0 || a >= n || b >= n) return NaN;
    const v = b * n + a;
    return touch[v] ? y[v]! : NaN;
  };
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const v = b * n + a;
      if (!touch[v] || !Number.isFinite(y[v]!)) continue;
      const c = y[v]!;
      const xl = at(a - 1, b), xr = at(a + 1, b), zl = at(a, b - 1), zr = at(a, b + 1);
      const gx = Number.isFinite(xl) && Number.isFinite(xr) ? (xr - xl) / (2 * h) : Number.isFinite(xr) ? (xr - c) / h : Number.isFinite(xl) ? (c - xl) / h : 0;
      const gz = Number.isFinite(zl) && Number.isFinite(zr) ? (zr - zl) / (2 * h) : Number.isFinite(zr) ? (zr - c) / h : Number.isFinite(zl) ? (c - zl) / h : 0;
      steep[v] = Math.min(1, Math.hypot(gx, gz) * 0.55);
    }
  }
  // Clear convex Hermite cliff faces on steep drops so terrain strata don't poke through waterfall ribbons (#132).
  // Fade dry-touching bank edges on steep faces so coastal/terrace falls don't spill foam onto adjacent dry cliffs.
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const v = b * n + a;
      if (!touch[v] || steep[v]! <= 0.16) continue;
      let wetN = 0;
      const wx = a / sub, wz = b / sub;
      for (const [ex, ez] of [[-1e-3, -1e-3], [1e-3, -1e-3], [-1e-3, 1e-3], [1e-3, 1e-3]] as const) {
        if (wet(Math.floor(wx + ex), Math.floor(wz + ez))) wetN++;
      }
      if (wetN < 4 && steep[v]! > 0.25) {
        fade[v] = Math.min(fade[v]!, Math.max(0, 1 - (steep[v]! - 0.25) / 0.25));
      }
      if (fade[v]! > 0.1) {
        const clearance = ground(wx, wz) + 0.08 + steep[v]! * 0.16;
        if (y[v]! < clearance) y[v] = clearance;
      }
    }
  }
  // Churn: plunge pools below each steep face, a short lip above it; fast water on faces.
  const R = Math.ceil(1.4 * sub);
  for (let b = 0; b < n; b++) {
    for (let a = 0; a < n; a++) {
      const v = b * n + a;
      const st = steep[v]!;
      if (st > 0.06) speed[v] = speed[v]! + st * 1.6 + Math.min(1.0, Math.max(0, (st - 0.08) * 3.5));
      if (st <= 0.34) continue;
      const yc = y[v]!;
      for (let db = -R; db <= R; db++) {
        for (let da = -R; da <= R; da++) {
          const aa = a + da, bb = b + db;
          if (aa < 0 || bb < 0 || aa >= n || bb >= n) continue;
          const u = bb * n + aa;
          if (!touch[u] || steep[u]! > 0.34) continue;
          const d = Math.hypot(da, db) * h;
          const below = y[u]! < yc;
          const f = below ? 0.55 * Math.exp(-d / 0.3) : d < 0.35 ? 0.45 * (1 - d / 0.35) : 0;
          if (f > foam[u]!) foam[u] = f;
        }
      }
    }
  }
  // Cells: wet tiles and their 8-neighbour ring, where all four corners have a surface.
  const cn = size * sub;
  const cells = new Uint8Array(cn * cn);
  for (let tz = 0; tz < size; tz++) {
    for (let tx = 0; tx < size; tx++) {
      let near = false;
      for (let dz = -1; dz <= 1 && !near; dz++) for (let dx = -1; dx <= 1; dx++) if (wet(tx + dx, tz + dz)) { near = true; break; }
      if (!near) continue;
      for (let cb = 0; cb < sub; cb++) {
        for (let ca = 0; ca < sub; ca++) {
          const a = tx * sub + ca, b = tz * sub + cb;
          const v = b * n + a;
          if (!(Number.isFinite(y[v]!) && Number.isFinite(y[v + 1]!) && Number.isFinite(y[v + n]!) && Number.isFinite(y[v + n + 1]!))) continue;
          cells[b * cn + a] = 1;
        }
      }
    }
  }
  return { n, sub, y, steep, foam, dirX, dirZ, speed, still, bias, fade, cells };
}
