// Spatial index for the people sim: per-tile occupancy grids derived from WorldState.
// It is a cache, not state: WorldState (types.ts) stays the source of truth, and `syncIndex` rebuilds the
// grids from world.houses / world.swamps in O(houses + swamps). Every public entry point that queries the
// index calls syncIndex first, so code outside the sim (UI, render preview, tests) may keep pushing into
// the arrays directly. Inside stepPeople the grids are updated incrementally as houses and swamps change.
import type { WorldState } from './types';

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
