import type { FireStage, Terrain, TribeId } from '../sim/types';

/**
 * Pure layout helpers for the preview fixtures (no three.js), used by `preview.ts` for the end-goal stress
 * preset (`preview.html?perf=1&scale=endgoal`, #109). Deterministic: the same terrain and inputs give the same
 * layout, so perf numbers are repeatable.
 */

/** One packed house: tile (x, z), tribe, tier and the index of the village it belongs to. */
export interface PackedHouse { x: number; z: number; tribe: TribeId; level: number; village: number }

/** A village to pack: centre tile, tribe, and how many houses of each tier (index level - 1). */
export interface PackVillage { cx: number; cz: number; tribe: TribeId; tiers: readonly number[] }

/** Chebyshev radius of the yard a cottage or better keeps free (sim: HOUSE_YARD_RADIUS). */
const YARD = 2;
/** Houses of this level and above keep a yard (sim: PACING.yardFromLevel). */
const YARD_FROM = 3;
/** Manors and castles keep their yards apart from each other (visual spacing, stricter than the sim). */
const BIG_FROM = 4;

/**
 * Packs houses onto flat, unblocked tiles around each village centre with the sim's spacing rules:
 * houses at least 2 tiles apart (Chebyshev), cottages and better need a flat 3x3 and keep their 5x5 yard
 * free of other houses, and manors and castles stay more than 4 tiles from each other. Every tile belongs to its nearest village (ties to the lower index), so villages
 * don't mix. Tiers are placed from the castle down, each on the free tile nearest its village centre, and
 * villages take turns so they grow evenly. Returns fewer houses than asked when the land runs out.
 */
export function packVillages(t: Terrain, blocked: (x: number, z: number) => boolean, villages: readonly PackVillage[]): PackedHouse[] {
  const size = t.size;
  const owner = new Int16Array(size * size).fill(-1);
  const cands: number[][] = villages.map(() => []);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      if (!t.isFlat(x, z) || blocked(x, z)) continue;
      let best = -1, bd = Infinity;
      villages.forEach((v, i) => {
        const d = (x + 0.5 - v.cx) ** 2 + (z + 0.5 - v.cz) ** 2;
        if (d < bd) { bd = d; best = i; }
      });
      owner[z * size + x] = best;
      cands[best]!.push(z * size + x);
    }
  }
  villages.forEach((v, i) => {
    const d = (k: number): number => ((k % size) + 0.5 - v.cx) ** 2 + (Math.floor(k / size) + 0.5 - v.cz) ** 2;
    cands[i]!.sort((a, b) => d(a) - d(b) || a - b);
  });
  // 0 free, otherwise the level of the house on the tile.
  const occ = new Uint8Array(size * size);
  const out: PackedHouse[] = [];
  const ownedFlat = (x: number, z: number, vi: number): boolean =>
    x >= 0 && z >= 0 && x < size && z < size && owner[z * size + x] === vi;
  const fits = (x: number, z: number, level: number, vi: number): boolean => {
    if (occ[z * size + x]) return false;
    const r = level >= YARD_FROM ? YARD : 1;
    for (let dz = -YARD; dz <= YARD; dz++) {
      for (let dx = -YARD; dx <= YARD; dx++) {
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
        const o = occ[nz * size + nx]!;
        if (!o) continue;
        const cheb = Math.max(Math.abs(dx), Math.abs(dz));
        // Too close for this house's spacing or yard, or inside the other house's yard.
        if (cheb <= r || (o >= YARD_FROM && cheb <= YARD)) return false;
      }
    }
    // Manors and castles are wider than a tile: keep them out of each other's yards so the models don't overlap.
    if (level >= BIG_FROM) for (const h of out) if (h.level >= BIG_FROM && Math.max(Math.abs(h.x - x), Math.abs(h.z - z)) <= 2 * YARD) return false;
    if (level >= YARD_FROM) {
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!ownedFlat(x + dx, z + dz, vi)) return false;
    }
    return true;
  };
  const cursor = villages.map(() => 0);
  for (let level = 5; level >= 1; level--) {
    const left = villages.map((v) => v.tiers[level - 1] ?? 0);
    const done = villages.map(() => false);
    while (done.some((d) => !d)) {
      villages.forEach((v, vi) => {
        if (done[vi]) return;
        if (left[vi]! <= 0) { done[vi] = true; return; }
        const list = cands[vi]!;
        // Big tiers start their search from the centre; small tiers continue where the last one stopped.
        let k = level >= YARD_FROM ? 0 : cursor[vi]!;
        while (k < list.length) {
          const ti = list[k]!;
          if (fits(ti % size, Math.floor(ti / size), level, vi)) break;
          k++;
        }
        if (k >= list.length) { done[vi] = true; return; }
        if (level < YARD_FROM) cursor[vi] = k + 1;
        const ti = list[k]!;
        occ[ti] = level;
        out.push({ x: ti % size, z: Math.floor(ti / size), tribe: v.tribe, level, village: vi });
        left[vi]!--;
      });
    }
    cursor.fill(0);
  }
  return out;
}

/** Deterministic integer hash in [0, 1) (no Math.random, no state). */
export function hash01(x: number, z: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(z | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/**
 * Forest canopy bytes (0..255, `WorldEcology.forest`) for a dense woodland: every tile that is not blocked
 * and at least `clear` tiles (Chebyshev) from any house gets full canopy where a low-frequency mask says
 * forest, which covers roughly `cover` of the free land.
 */
export function forestCanopy(size: number, houses: readonly { x: number; z: number }[], blocked: (x: number, z: number) => boolean, clear = 3, cover = 0.7, seed = 109): Uint8Array {
  const out = new Uint8Array(size * size);
  const near = new Uint8Array(size * size);
  for (const h of houses) {
    for (let dz = -clear + 1; dz < clear; dz++) {
      for (let dx = -clear + 1; dx < clear; dx++) {
        const x = h.x + dx, z = h.z + dz;
        if (x >= 0 && z >= 0 && x < size && z < size) near[z * size + x] = 1;
      }
    }
  }
  // Value noise on a 6-tile lattice, so the forest comes in clumps and clearings rather than salt and pepper.
  const cell = 6;
  const lat = (i: number, j: number): number => hash01(i, j, seed);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      if (near[z * size + x] || blocked(x, z)) continue;
      const fx = x / cell, fz = z / cell, i = Math.floor(fx), j = Math.floor(fz), u = fx - i, v = fz - j;
      const n = (lat(i, j) * (1 - u) + lat(i + 1, j) * u) * (1 - v) + (lat(i, j + 1) * (1 - u) + lat(i + 1, j + 1) * u) * v;
      if (n < cover) out[z * size + x] = 255;
    }
  }
  return out;
}

/** Picks `n` houses to burn, spread over the list, with stages cycling 1, 2, 3. Returns house indices and stages. */
export function pickFires(count: number, n: number): { index: number; stage: FireStage }[] {
  const out: { index: number; stage: FireStage }[] = [];
  const k = Math.min(n, count);
  for (let i = 0; i < k; i++) out.push({ index: Math.floor(((i + 0.5) * count) / k), stage: (1 + (i % 3)) as FireStage });
  return out;
}
