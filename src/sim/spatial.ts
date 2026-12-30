// Spatial index for the people sim: per-tile occupancy grids derived from WorldState.
// It is a cache, not state: WorldState (types.ts) stays the source of truth, and `syncIndex` rebuilds the
// grids from world.houses / world.swamps in O(houses + swamps). Every public entry point that queries the
// index calls syncIndex first, so code outside the sim (UI, render preview, tests) may keep pushing into
// the arrays directly. Inside stepPeople the grids are updated incrementally as houses and swamps change.
import type { TribeId, Walker, WorldState } from './types';

export interface SimIndex {
  /** Tiles per side; the index is rebuilt from scratch if world.terrain.size changes. */
  readonly size: number;
  /** Houses per tile, row-major `tz * size + tx`. Off-grid houses are not indexed. */
  readonly houseCount: Int32Array;
  /** Swamps per tile, same layout. */
  readonly swampCount: Int32Array;
  /**
   * Yard coverage per tile: how many claimed 5x5 yards (see people.ts claimedYards) cover the tile.
   * Recomputed once per stepPeople; not touched by syncIndex.
   */
  readonly yardCover: Int32Array;
  /** Tiles stamped into houseCount / swampCount since the last sync, so a sync clears only those. */
  readonly stamped: number[];
  /** Yard centres (tile indices) stamped into yardCover, so the next yard pass can clear them. */
  readonly yards: number[];
  /** Merge pass scratch: per tribe and tile, the generation in which `mergeSlot` was written. */
  readonly mergeGen: Int32Array;
  /** Merge pass scratch: index into world.walkers of the first unmerged walker on the tile. */
  readonly mergeSlot: Int32Array;
  mergeGeneration: number;
  /**
   * Per-pass memo of terrain flatness: flatGen[t] === flatGeneration means flatH[t] is valid, holding the
   * tile's height when `terrain.isFlat` and NaN otherwise. Terrain never changes inside stepPeople, so a pass
   * (`beginFlatPass`) is one stepPeople call or one houseLevelFor call.
   */
  readonly flatGen: Int32Array;
  readonly flatH: Float32Array;
  flatGeneration: number;
  /**
   * People grids (#60), per tribe and tile at `tribe * size * size + tz * size + tx`: walkers, walkers that may start
   * fights, and houses. Written by `indexPeople` at the start of the people walker pass and kept current through it
   * (moves, deaths, new tents); stale outside that pass.
   */
  readonly walkerCount: Int32Array;
  readonly hostileCount: Int32Array;
  readonly tribeHouseCount: Int32Array;
  /** Per-walker scratch flags (index into world.walkers) for in-place removal. Grown on demand. */
  removeMark: Uint8Array;
  /** Per-walker scratch flags for combat pairing within a tick. Grown on demand. */
  foughtMark: Uint8Array;
}

const indices = new WeakMap<WorldState, SimIndex>();

function createIndex(size: number): SimIndex {
  const n = size * size;
  return {
    size,
    houseCount: new Int32Array(n),
    swampCount: new Int32Array(n),
    yardCover: new Int32Array(n),
    stamped: [],
    yards: [],
    mergeGen: new Int32Array(2 * n),
    mergeSlot: new Int32Array(2 * n),
    mergeGeneration: 0,
    flatGen: new Int32Array(n),
    flatH: new Float32Array(n),
    flatGeneration: 0,
    walkerCount: new Int32Array(2 * n),
    hostileCount: new Int32Array(2 * n),
    tribeHouseCount: new Int32Array(2 * n),
    removeMark: new Uint8Array(64),
    foughtMark: new Uint8Array(64),
  };
}

/** Tile index of a world position, or -1 when off-grid. */
export function tileIndex(ix: SimIndex, x: number, z: number): number {
  const tx = Math.floor(x), tz = Math.floor(z);
  if (tx < 0 || tz < 0 || tx >= ix.size || tz >= ix.size) return -1;
  return tz * ix.size + tx;
}

/** Index for `world` without re-validating it. Only for code that has already synced this tick. */
export function peekIndex(world: WorldState): SimIndex {
  let ix = indices.get(world);
  if (!ix || ix.size !== world.terrain.size) {
    ix = createIndex(world.terrain.size);
    indices.set(world, ix);
  }
  return ix;
}

/** Rebuild the house and swamp grids from the world's arrays. Deterministic, O(houses + swamps). */
export function syncIndex(world: WorldState): SimIndex {
  const ix = peekIndex(world);
  const { houseCount, swampCount, stamped } = ix;
  for (let i = 0; i < stamped.length; i++) { const t = stamped[i]!; houseCount[t] = 0; swampCount[t] = 0; }
  stamped.length = 0;
  for (const h of world.houses) addHouseTile(ix, h.x, h.z);
  for (const s of world.swamps) addSwampTile(ix, s.x, s.z);
  return ix;
}

export function addHouseTile(ix: SimIndex, x: number, z: number): void {
  const t = tileIndex(ix, x, z);
  if (t < 0) return;
  ix.houseCount[t]!++;
  ix.stamped.push(t);
}

export function removeHouseTile(ix: SimIndex, x: number, z: number): void {
  const t = tileIndex(ix, x, z);
  if (t >= 0 && ix.houseCount[t]! > 0) ix.houseCount[t]!--;
}

/** Swamps are matched by exact tile coords (see people.ts swampAt), so non-integer ones are not indexed. */
export function addSwampTile(ix: SimIndex, x: number, z: number): void {
  if (!Number.isInteger(x) || !Number.isInteger(z)) return;
  const t = tileIndex(ix, x, z);
  if (t < 0) return;
  ix.swampCount[t]!++;
  ix.stamped.push(t);
}

export function removeSwampTile(ix: SimIndex, x: number, z: number): void {
  if (!Number.isInteger(x) || !Number.isInteger(z)) return;
  const t = tileIndex(ix, x, z);
  if (t >= 0 && ix.swampCount[t]! > 0) ix.swampCount[t]!--;
}

/** True if a house stands on tile (tx, tz). Off-grid tiles have none. */
export function hasHouse(ix: SimIndex, tx: number, tz: number): boolean {
  return tx >= 0 && tz >= 0 && tx < ix.size && tz < ix.size && ix.houseCount[tz * ix.size + tx]! > 0;
}

/** True if a swamp lies on tile (tx, tz). */
export function hasSwamp(ix: SimIndex, tx: number, tz: number): boolean {
  return tx >= 0 && tz >= 0 && tx < ix.size && tz < ix.size && ix.swampCount[tz * ix.size + tx]! > 0;
}

/** True if any house lies within Chebyshev distance `r` of tile (tx, tz). */
export function houseWithin(ix: SimIndex, tx: number, tz: number, r: number): boolean {
  const s = ix.size;
  const z0 = Math.max(0, tz - r), z1 = Math.min(s - 1, tz + r);
  const x0 = Math.max(0, tx - r), x1 = Math.min(s - 1, tx + r);
  for (let z = z0; z <= z1; z++) {
    const row = z * s;
    for (let x = x0; x <= x1; x++) if (ix.houseCount[row + x]! > 0) return true;
  }
  return false;
}

/** Replace the yard coverage with Chebyshev-radius-`r` squares around `centres` (tile coords, pairs). */
export function setYards(ix: SimIndex, centres: readonly number[], r: number): void {
  stampYards(ix, ix.yards, r, -1);
  ix.yards.length = 0;
  for (const c of centres) ix.yards.push(c);
  stampYards(ix, ix.yards, r, 1);
}

function stampYards(ix: SimIndex, yards: readonly number[], r: number, delta: number): void {
  const s = ix.size;
  for (const c of yards) {
    const cx = c % s, cz = (c - cx) / s;
    const z0 = Math.max(0, cz - r), z1 = Math.min(s - 1, cz + r);
    const x0 = Math.max(0, cx - r), x1 = Math.min(s - 1, cx + r);
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) ix.yardCover[z * s + x]! += delta;
  }
}

/** Start a new flatness memo pass. Call whenever the terrain may have changed since the last pass. */
export function beginFlatPass(ix: SimIndex): void {
  ix.flatGeneration++;
}

/** Height of tile (tx, tz) if `world.terrain.isFlat(tx, tz)`, else NaN. Memoised for the current pass. */
export function flatHeight(world: WorldState, ix: SimIndex, tx: number, tz: number): number {
  if (tx < 0 || tz < 0 || tx >= ix.size || tz >= ix.size) return NaN;
  const t = tz * ix.size + tx;
  if (ix.flatGen[t] === ix.flatGeneration) return ix.flatH[t]!;
  const tr = world.terrain;
  const h = tr.isFlat(tx, tz) ? tr.heightAt(tx, tz) : NaN;
  ix.flatGen[t] = ix.flatGeneration;
  ix.flatH[t] = h;
  return h;
}

/** Scratch flags for `n` walkers, all cleared. */
export function removeMarks(ix: SimIndex, n: number): Uint8Array {
  if (ix.removeMark.length < n) ix.removeMark = new Uint8Array(Math.max(n, ix.removeMark.length * 2));
  else ix.removeMark.fill(0, 0, n);
  return ix.removeMark;
}

/** Secondary scratch flags for `n` walkers (combat pairing), all cleared. */
export function foughtMarks(ix: SimIndex, n: number): Uint8Array {
  if (ix.foughtMark.length < n) ix.foughtMark = new Uint8Array(Math.max(n, ix.foughtMark.length * 2));
  else ix.foughtMark.fill(0, 0, n);
  return ix.foughtMark;
}

/** Remove the elements whose flag is set, in place, keeping order. Returns the removed count. */
export function compactMarked<T>(arr: T[], marks: Uint8Array): number {
  let j = 0;
  for (let i = 0; i < arr.length; i++) if (!marks[i]) arr[j++] = arr[i]!;
  const removed = arr.length - j;
  arr.length = j;
  return removed;
}

/** Rebuild the people grids from `world.walkers` and `world.houses`; `hostile` marks walkers that may start fights. */
export function indexPeople(ix: SimIndex, world: WorldState, hostile: (w: Walker) => boolean): void {
  ix.walkerCount.fill(0);
  ix.hostileCount.fill(0);
  ix.tribeHouseCount.fill(0);
  const n = ix.size * ix.size;
  for (const w of world.walkers) {
    const t = tileIndex(ix, w.x, w.z);
    if (t < 0) continue;
    ix.walkerCount[w.tribe * n + t]!++;
    if (hostile(w)) ix.hostileCount[w.tribe * n + t]!++;
  }
  for (const h of world.houses) {
    const t = tileIndex(ix, h.x, h.z);
    if (t >= 0) ix.tribeHouseCount[h.tribe * n + t]!++;
  }
}

/** Move one walker of `tribe` between tiles in the people grids (-1 = off-grid / none: add or remove only). */
export function moveWalkerTile(ix: SimIndex, tribe: TribeId, hostile: boolean, from: number, to: number): void {
  const off = tribe * ix.size * ix.size;
  if (from >= 0 && ix.walkerCount[off + from]! > 0) {
    ix.walkerCount[off + from]!--;
    if (hostile && ix.hostileCount[off + from]! > 0) ix.hostileCount[off + from]!--;
  }
  if (to >= 0) {
    ix.walkerCount[off + to]!++;
    if (hostile) ix.hostileCount[off + to]!++;
  }
}

/** Record a new house of `tribe` on tile index `t` in the people grids. */
export function addTribeHouseTile(ix: SimIndex, tribe: TribeId, t: number): void {
  if (t >= 0) ix.tribeHouseCount[tribe * ix.size * ix.size + t]!++;
}

/** True when a hostile walker of `tribe` stands on tile (tx, tz) or orthogonally next to it. */
export function hostileWalkerAdjacent(ix: SimIndex, tribe: TribeId, tx: number, tz: number): boolean {
  const s = ix.size, off = tribe * s * s, c = ix.hostileCount;
  if (tx < 0 || tz < 0 || tx >= s || tz >= s) return false;
  const t = tz * s + tx;
  return c[off + t]! > 0 ||
    (tx > 0 && c[off + t - 1]! > 0) || (tx + 1 < s && c[off + t + 1]! > 0) ||
    (tz > 0 && c[off + t - s]! > 0) || (tz + 1 < s && c[off + t + s]! > 0);
}

/**
 * Nearest tile within Manhattan `maxDist` of (tx, tz) holding a walker or house of `tribe`, scanning diamond rings
 * outward (walkers before houses within a ring, then z, then x), optionally limited to tiles within Manhattan
 * `leash` of (anchorX, anchorZ) (anchorX < 0 = no leash). Writes the tile to out[0], out[1] and returns its
 * distance, or Infinity when none.
 */
export function nearestPeopleTile(
  ix: SimIndex, tribe: TribeId, tx: number, tz: number, maxDist: number,
  anchorX: number, anchorZ: number, leash: number, out: Int32Array,
): number {
  const s = ix.size, off = tribe * s * s;
  const r = Math.min(maxDist, 2 * s);
  for (let d = 0; d <= r; d++) {
    for (let pass = 0; pass < 2; pass++) {
      const grid = pass === 0 ? ix.walkerCount : ix.tribeHouseCount;
      for (let dz = -d; dz <= d; dz++) {
        const z = tz + dz;
        if (z < 0 || z >= s) continue;
        const dx = d - Math.abs(dz);
        for (let k = 0; k < (dx === 0 ? 1 : 2); k++) {
          const x = k === 0 ? tx - dx : tx + dx;
          if (x < 0 || x >= s || grid[off + z * s + x]! <= 0) continue;
          if (anchorX >= 0 && Math.abs(x - anchorX) + Math.abs(z - anchorZ) > leash) continue;
          out[0] = x; out[1] = z;
          return d;
        }
      }
    }
  }
  return Infinity;
}
