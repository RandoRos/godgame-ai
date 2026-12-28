// People simulation: walkers wander, settle on flat land, build houses, houses spawn walkers.
// Pure TS, deterministic given the rng passed in. Tile (tx,tz) = (floor(x), floor(z)); walkers sit at tile centres.
import { isWaterTile } from './terrain';
import type { House, Swamp, TribeId, Walker, WorldState } from './types';

export const WALKER_MOVE_PERIOD = 2; // a walker moves one tile every N ticks
export const HOUSE_BUILD_CHANCE = 0.15; // per tick, when standing on valid flat land
export const HOUSE_SPAWN_PERIOD = 30; // ticks between spawn attempts per house
export const HOUSE_LEVEL_PERIOD = 20; // ticks between level re-evaluation
export const SPAWN_PER_LEVEL = 3; // max tribe walkers within SPAWN_RADIUS = level * this
export const SPAWN_RADIUS = 5;
export const MERGE_CHANCE = 0.2;
export const MAX_STRENGTH = 5;
export const MAX_HOUSE_LEVEL = 3;
export const MIN_HOUSE_SPACING = 2; // Chebyshev distance between houses must be >= this

const nextIds = new WeakMap<WorldState, number>();
/** Id counter lives outside WorldState (contract has no field for it). Seeded from existing ids. */
export function allocId(world: WorldState): number {
  let n = nextIds.get(world);
  if (n === undefined) {
    n = 1;
    for (const w of world.walkers) n = Math.max(n, w.id + 1);
    for (const h of world.houses) n = Math.max(n, h.id + 1);
  }
  nextIds.set(world, n + 1);
  return n;
}

export function addWalker(world: WorldState, tribe: TribeId, tx: number, tz: number, strength = 1): Walker {
  const w: Walker = { id: allocId(world), tribe, x: tx + 0.5, z: tz + 0.5, strength };
  world.walkers.push(w);
  return w;
}

const inBounds = (world: WorldState, tx: number, tz: number) =>
  tx >= 0 && tz >= 0 && tx < world.terrain.size && tz < world.terrain.size;

const houseAt = (world: WorldState, tx: number, tz: number) =>
  world.houses.some((h) => Math.floor(h.x) === tx && Math.floor(h.z) === tz);

/** See `isWaterTile`: water = all four corners at or below WATER_LEVEL. */
const isWater = (world: WorldState, tx: number, tz: number) => isWaterTile(world.terrain, tx, tz);

export const swampAt = (world: WorldState, tx: number, tz: number): Swamp | undefined =>
  world.swamps.find((s) => s.x === tx && s.z === tz);

/** If (tx,tz) holds a swamp owned by another tribe, consume it and return true (the walker dies). */
function triggerSwamp(world: WorldState, w: Walker, tx: number, tz: number): boolean {
  const s = swampAt(world, tx, tz);
  if (!s || s.tribe === w.tribe) return false;
  world.swamps.splice(world.swamps.indexOf(s), 1);
  return true;
}

/** Search radius (Chebyshev) for a land tile to release the occupant of a destroyed house. */
export const HOUSE_EVICT_RADIUS = 2;

/**
 * Destroy houses whose tile is no longer flat (tilted, or at/below water). The occupant is released as a
 * strength-1 walker on the nearest land tile (scan rings 0..HOUSE_EVICT_RADIUS, row-major within a ring);
 * if there is none it dies. Also drops swamps whose tile has become water. Returns destroyed house ids.
 */
export function removeInvalidHouses(world: WorldState): number[] {
  const t = world.terrain;
  const removed: number[] = [];
  const keep: House[] = [];
  const evict: House[] = [];
  for (const h of world.houses) {
    if (t.isFlat(Math.floor(h.x), Math.floor(h.z))) keep.push(h);
    else { evict.push(h); removed.push(h.id); }
  }
  if (evict.length) {
    world.houses = keep;
    for (const h of evict) {
      const spot = nearestLand(world, Math.floor(h.x), Math.floor(h.z));
      if (spot) addWalker(world, h.tribe, spot[0], spot[1]);
    }
  }
  if (world.swamps.some((s) => isWater(world, s.x, s.z)))
    world.swamps = world.swamps.filter((s) => !isWater(world, s.x, s.z));
  return removed;
}

function nearestLand(world: WorldState, tx: number, tz: number): [number, number] | null {
  for (let r = 0; r <= HOUSE_EVICT_RADIUS; r++)
    for (let dz = -r; dz <= r; dz++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const x = tx + dx, z = tz + dz;
        if (!isWater(world, x, z) && !houseAt(world, x, z)) return [x, z];
      }
  return null;
}

/** Level from flat tiles in the 5x5 block around the house (1..MAX_HOUSE_LEVEL). */
export function houseLevelFor(world: WorldState, tx: number, tz: number): number {
  let flat = 0;
  for (let dz = -2; dz <= 2; dz++)
    for (let dx = -2; dx <= 2; dx++) if (world.terrain.isFlat(tx + dx, tz + dz)) flat++;
  return flat >= 20 ? 3 : flat >= 12 ? 2 : 1;
}

function canBuildAt(world: WorldState, tx: number, tz: number): boolean {
  if (!inBounds(world, tx, tz) || !world.terrain.isFlat(tx, tz) || swampAt(world, tx, tz)) return false;
  for (const h of world.houses)
    if (Math.max(Math.abs(Math.floor(h.x) - tx), Math.abs(Math.floor(h.z) - tz)) < MIN_HOUSE_SPACING) return false;
  return true;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Pick the neighbouring tile with the best score (flat, free land preferred) plus rng noise.
 * Never steps onto water, houses, or the walker's own tribe's swamps. Enemy swamps are not seen.
 */
function chooseStep(world: WorldState, w: Walker, tx: number, tz: number, rng: () => number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestScore = -Infinity;
  for (const [dx, dz] of DIRS) {
    const nx = tx + dx, nz = tz + dz;
    let score = rng() * 1.5; // always consume rng once per candidate => deterministic
    if (!inBounds(world, nx, nz) || houseAt(world, nx, nz) || isWater(world, nx, nz)) continue;
    if (swampAt(world, nx, nz)?.tribe === w.tribe) continue;
    if (world.terrain.isFlat(nx, nz)) score += 2;
    // Bonus for flat neighbours of the target: drifts toward larger flat areas.
    for (const [ex, ez] of DIRS) if (world.terrain.isFlat(nx + ex, nz + ez)) score += 0.4;
    if (score > bestScore) { bestScore = score; best = [nx, nz]; }
  }
  return best;
}

/** Advance all people by one tick. */
export function stepPeople(world: WorldState, rng: () => number): void {
  removeInvalidHouses(world);
  const dead = new Set<number>();
  const built: number[] = [];

  // 1. Walkers: drown, build, or wander.
  for (const w of world.walkers) {
    let tx = Math.floor(w.x), tz = Math.floor(w.z);
    if (!inBounds(world, tx, tz) || isWater(world, tx, tz)) { dead.add(w.id); continue; } // drown
    if (triggerSwamp(world, w, tx, tz)) { dead.add(w.id); continue; }
    if (canBuildAt(world, tx, tz) && rng() < HOUSE_BUILD_CHANCE) {
      // The walker settles: it is consumed and becomes a house.
      world.houses.push({ id: allocId(world), tribe: w.tribe, x: tx + 0.5, z: tz + 0.5, level: houseLevelFor(world, tx, tz) });
      dead.add(w.id);
      built.push(w.id);
      continue;
    }
    if ((world.tick + w.id) % WALKER_MOVE_PERIOD !== 0) continue;
    // Walkers standing on good building land mostly stay put (they are waiting to build).
    if (canBuildAt(world, tx, tz) && rng() < 0.7) continue;
    const step = chooseStep(world, w, tx, tz, rng);
    if (step) {
      [tx, tz] = step; w.x = tx + 0.5; w.z = tz + 0.5;
      if (triggerSwamp(world, w, tx, tz)) dead.add(w.id);
    }
  }
  if (dead.size) world.walkers = world.walkers.filter((w) => !dead.has(w.id));

  // 2. Merge: same-tribe walkers sharing a tile combine strength (probabilistic, capped).
  const byTile = new Map<string, Walker>();
  const merged = new Set<number>();
  for (const w of world.walkers) {
    const key = `${w.tribe}:${Math.floor(w.x)}:${Math.floor(w.z)}`;
    const other = byTile.get(key);
    if (other && other.strength + w.strength <= MAX_STRENGTH && rng() < MERGE_CHANCE) {
      other.strength += w.strength;
      merged.add(w.id);
    } else if (!other) byTile.set(key, w);
  }
  if (merged.size) world.walkers = world.walkers.filter((w) => !merged.has(w.id));

  // 3. Houses: level up/down with surrounding flat land; periodically spawn walkers up to a level-based cap.
  for (const h of world.houses) {
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    if ((world.tick + h.id) % HOUSE_LEVEL_PERIOD === 0) h.level = houseLevelFor(world, tx, tz);
    if ((world.tick + h.id) % HOUSE_SPAWN_PERIOD !== 0) continue;
    let nearby = 0;
    for (const w of world.walkers)
      if (w.tribe === h.tribe && Math.abs(w.x - h.x) <= SPAWN_RADIUS && Math.abs(w.z - h.z) <= SPAWN_RADIUS) nearby++;
    if (nearby >= h.level * SPAWN_PER_LEVEL) continue;
    addWalker(world, h.tribe, tx, tz);
  }
}

export type { House };
