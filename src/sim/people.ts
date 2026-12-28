// People simulation: walkers wander, settle on flat land, build houses, houses spawn walkers.
// Pure TS, deterministic given the rng passed in. Tile (tx,tz) = (floor(x), floor(z)); walkers sit at tile centres.
import { WATER_LEVEL, type House, type TribeId, type Walker, type WorldState } from './types';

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

const isWater = (world: WorldState, tx: number, tz: number) =>
  world.terrain.heightAt(tx, tz) <= WATER_LEVEL;

/** Level from flat tiles in the 5x5 block around the house (1..MAX_HOUSE_LEVEL). */
export function houseLevelFor(world: WorldState, tx: number, tz: number): number {
  let flat = 0;
  for (let dz = -2; dz <= 2; dz++)
    for (let dx = -2; dx <= 2; dx++) if (world.terrain.isFlat(tx + dx, tz + dz)) flat++;
  return flat >= 20 ? 3 : flat >= 12 ? 2 : 1;
}

function canBuildAt(world: WorldState, tx: number, tz: number): boolean {
  if (!inBounds(world, tx, tz) || !world.terrain.isFlat(tx, tz)) return false;
  for (const h of world.houses)
    if (Math.max(Math.abs(Math.floor(h.x) - tx), Math.abs(Math.floor(h.z) - tz)) < MIN_HOUSE_SPACING) return false;
  return true;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/** Pick the neighbouring tile with the best score (flat, free land preferred; water avoided) plus rng noise. */
function chooseStep(world: WorldState, tx: number, tz: number, rng: () => number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestScore = -Infinity;
  for (const [dx, dz] of DIRS) {
    const nx = tx + dx, nz = tz + dz;
    if (!inBounds(world, nx, nz) || houseAt(world, nx, nz)) continue;
    let score = rng() * 1.5; // always consume rng once per candidate => deterministic
    if (world.terrain.isFlat(nx, nz)) score += 2;
    if (isWater(world, nx, nz)) score -= 4;
    // Bonus for flat neighbours of the target: drifts toward larger flat areas.
    for (const [ex, ez] of DIRS) if (world.terrain.isFlat(nx + ex, nz + ez)) score += 0.4;
    if (score > bestScore) { bestScore = score; best = [nx, nz]; }
  }
  return best;
}

/** Advance all people by one tick. */
export function stepPeople(world: WorldState, rng: () => number): void {
  const dead = new Set<number>();
  const built: number[] = [];

  // 1. Walkers: drown, build, or wander.
  for (const w of world.walkers) {
    let tx = Math.floor(w.x), tz = Math.floor(w.z);
    if (!inBounds(world, tx, tz) || isWater(world, tx, tz)) { dead.add(w.id); continue; } // drown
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
    const step = chooseStep(world, tx, tz, rng);
    if (step) { [tx, tz] = step; w.x = tx + 0.5; w.z = tz + 0.5; }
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
