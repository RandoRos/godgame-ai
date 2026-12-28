// People simulation (Populous-style): walkers wander and settle on free flat land as tents; houses grow
// population up to a level-based capacity and release a walker only when full; houses upgrade one level at
// a time while the flat land around them supports a higher level, and downgrade when that land is disturbed.
// Pure TS, deterministic given the rng passed in. Tile (tx,tz) = (floor(x), floor(z)); walkers sit at tile centres.
import { MAX_HOUSE_LEVEL, PACING } from './pacing';
import { isWaterTile } from './terrain';
import type { House, Swamp, TribeId, Walker, WorldState } from './types';

export { MAX_HOUSE_LEVEL } from './pacing';
export const MAX_STRENGTH = PACING.maxStrength;
export const MIN_HOUSE_SPACING = PACING.minHouseSpacing;
/** Chebyshev radius of the yard a cottage or better keeps free of new houses (its 5x5 block). */
export const HOUSE_YARD_RADIUS = 2;

/**
 * Sim-private house state. Stored as extra fields on the House objects in world.houses (types.ts has no
 * field for it), so it is part of the world snapshot. Houses created without them (tests, older saves)
 * are initialised lazily with one person.
 */
interface HouseState extends House {
  /** People living in the house (fractional while growing). */
  pop: number;
  /** Ticks of build progress toward the next level. */
  build: number;
  /** Ticks spent on land that no longer supports the current level. */
  decay: number;
}

function state(h: House): HouseState {
  const s = h as HouseState;
  if (typeof s.pop !== 'number') s.pop = 1;
  if (typeof s.build !== 'number') s.build = 0;
  if (typeof s.decay !== 'number') s.decay = 0;
  return s;
}

/** People living in a house (whole persons). */
export function housePopulation(h: House): number {
  return Math.floor(state(h).pop);
}

/** Population capacity of a house level (levels are clamped to 1..MAX_HOUSE_LEVEL). */
export function houseCapacity(level: number): number {
  return PACING.capacity[clampLevel(level)];
}

/** Build progress toward the next level in [0, 1); 0 when the house is not upgrading. */
export function houseBuildProgress(h: House): number {
  const lv = clampLevel(h.level);
  if (lv >= MAX_HOUSE_LEVEL) return 0;
  return Math.min(1, state(h).build / PACING.upgradeTicks[lv + 1]);
}

/** Total people of a tribe: house population plus walker strength. */
export function tribePopulation(world: WorldState, tribe: TribeId): number {
  let n = 0;
  for (const h of world.houses) if (h.tribe === tribe) n += housePopulation(h);
  for (const w of world.walkers) if (w.tribe === tribe) n += w.strength;
  return n;
}

const clampLevel = (l: number) => Math.min(MAX_HOUSE_LEVEL, Math.max(1, Math.round(l) || 1));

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

/** Search radius (Chebyshev) for a land tile to release the occupants of a destroyed house. */
export const HOUSE_EVICT_RADIUS = 2;

/**
 * Destroy houses whose tile is no longer flat (tilted, or at/below water). The occupants are released as one
 * walker (strength = population, 1..MAX_STRENGTH) on the nearest land tile (scan rings 0..HOUSE_EVICT_RADIUS,
 * row-major within a ring); if there is none they die. Also drops swamps whose tile has become water.
 * Returns destroyed house ids.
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
      const strength = Math.min(MAX_STRENGTH, Math.max(1, housePopulation(h)));
      if (spot) addWalker(world, h.tribe, spot[0], spot[1], strength);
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

const tileKey = (tx: number, tz: number) => tz * 65536 + tx;

function houseTiles(world: WorldState): Set<number> {
  const s = new Set<number>();
  for (const h of world.houses) s.add(tileKey(Math.floor(h.x), Math.floor(h.z)));
  return s;
}

/**
 * Highest level the land around tile (tx,tz) supports, 0 if the tile itself is not flat.
 * A neighbouring tile is "free" when it is flat at the same height as (tx,tz), has no swamp and no other house.
 *   tent    (1): the tile itself is flat
 *   hut     (2): >= hutFree3x3 free tiles in the 3x3 (the tile itself included)
 *   cottage (3): the whole 3x3 free
 *   manor   (4): cottage, and >= manorFree5x5 free tiles in the 5x5
 *   castle  (5): the whole 5x5 free (so no other house inside it)
 */
export function houseLevelFor(world: WorldState, tx: number, tz: number, houses = houseTiles(world)): number {
  const t = world.terrain;
  if (!t.isFlat(tx, tz)) return 0;
  const h = t.heightAt(tx, tz);
  let in3 = 0, in5 = 0;
  for (let dz = -2; dz <= 2; dz++)
    for (let dx = -2; dx <= 2; dx++) {
      const x = tx + dx, z = tz + dz;
      const self = dx === 0 && dz === 0;
      if (!t.isFlat(x, z) || t.heightAt(x, z) !== h) continue;
      if (!self && (houses.has(tileKey(x, z)) || swampAt(world, x, z))) continue;
      in5++;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) in3++;
    }
  if (in5 >= PACING.castleFree5x5) return Math.min(5, MAX_HOUSE_LEVEL);
  if (in3 >= PACING.cottageFree3x3 && in5 >= PACING.manorFree5x5) return Math.min(4, MAX_HOUSE_LEVEL);
  if (in3 >= PACING.cottageFree3x3) return 3;
  if (in3 >= PACING.hutFree3x3) return 2;
  return 1;
}

/**
 * Houses that keep their 5x5 yard free of new houses: cottages and better, and any house whose land already
 * supports a manor or castle (so land the player flattened for a castle is not filled with tents).
 */
function claimedYards(world: WorldState, houses: Set<number>): Array<[number, number]> {
  const yards: Array<[number, number]> = [];
  for (const h of world.houses) {
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    if (h.level >= PACING.yardFromLevel || houseLevelFor(world, tx, tz, houses) >= 4) yards.push([tx, tz]);
  }
  return yards;
}

interface SettleCtx { yards: Array<[number, number]> }

/** A walker may found a house on (tx,tz): flat, no swamp, spaced from houses, outside cottage yards. */
function canSettle(world: WorldState, ctx: SettleCtx, tx: number, tz: number): boolean {
  if (!inBounds(world, tx, tz) || !world.terrain.isFlat(tx, tz) || swampAt(world, tx, tz)) return false;
  for (const h of world.houses)
    if (Math.max(Math.abs(Math.floor(h.x) - tx), Math.abs(Math.floor(h.z) - tz)) < MIN_HOUSE_SPACING) return false;
  for (const [yx, yz] of ctx.yards)
    if (Math.max(Math.abs(yx - tx), Math.abs(yz - tz)) <= HOUSE_YARD_RADIUS) return false;
  return true;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * Pick the neighbouring tile with the best score (free building site, then flat land) plus rng noise.
 * Never steps onto water, houses, or the walker's own tribe's swamps. Enemy swamps are not seen.
 */
function chooseStep(world: WorldState, ctx: SettleCtx, w: Walker, tx: number, tz: number, rng: () => number): [number, number] | null {
  let best: [number, number] | null = null;
  let bestScore = -Infinity;
  for (const [dx, dz] of DIRS) {
    const nx = tx + dx, nz = tz + dz;
    let score = rng() * 1.5; // always consume rng once per candidate => deterministic
    if (!inBounds(world, nx, nz) || houseAt(world, nx, nz) || isWater(world, nx, nz)) continue;
    if (swampAt(world, nx, nz)?.tribe === w.tribe) continue;
    if (world.terrain.isFlat(nx, nz)) score += 2;
    if (canSettle(world, ctx, nx, nz)) score += 1;
    // Bonus for flat neighbours of the target: drifts toward larger flat areas.
    for (const [ex, ez] of DIRS) if (world.terrain.isFlat(nx + ex, nz + ez)) score += 0.4;
    if (score > bestScore) { bestScore = score; best = [nx, nz]; }
  }
  return best;
}

/** Release `strength` people from a house as one walker on its tile (they step off on their next move). */
function release(world: WorldState, h: HouseState, strength: number): void {
  h.pop -= strength;
  addWalker(world, h.tribe, Math.floor(h.x), Math.floor(h.z), strength);
}

/** Advance all people by one tick. */
export function stepPeople(world: WorldState, rng: () => number): void {
  removeInvalidHouses(world);
  const houses = houseTiles(world);
  const ctx: SettleCtx = { yards: claimedYards(world, houses) };
  const dead = new Set<number>();
  const settlers: House[] = [];

  // 1. Walkers: drown, settle, or wander.
  for (const w of world.walkers) {
    let tx = Math.floor(w.x), tz = Math.floor(w.z);
    if (!inBounds(world, tx, tz) || isWater(world, tx, tz)) { dead.add(w.id); continue; } // drown
    if (triggerSwamp(world, w, tx, tz)) { dead.add(w.id); continue; }
    if (canSettle(world, ctx, tx, tz)) {
      // Waiting on a building site: settle with settleChance per tick, otherwise stay put.
      if (rng() >= PACING.settleChance) continue;
      const pop = Math.min(w.strength, houseCapacity(1));
      const h: HouseState = { id: allocId(world), tribe: w.tribe, x: tx + 0.5, z: tz + 0.5, level: 1, pop, build: 0, decay: 0 };
      world.houses.push(h);
      settlers.push(h);
      w.strength -= pop; // people beyond the tent's capacity keep walking
      if (w.strength <= 0) dead.add(w.id);
      continue;
    }
    if ((world.tick + w.id) % PACING.walkerMoveTicks !== 0) continue;
    const step = chooseStep(world, ctx, w, tx, tz, rng);
    if (step) {
      [tx, tz] = step; w.x = tx + 0.5; w.z = tz + 0.5;
      if (triggerSwamp(world, w, tx, tz)) dead.add(w.id);
    }
  }
  if (dead.size) world.walkers = world.walkers.filter((w) => !dead.has(w.id));
  for (const h of settlers) houses.add(tileKey(Math.floor(h.x), Math.floor(h.z)));

  // 2. Merge: same-tribe walkers sharing a tile combine strength (probabilistic, capped).
  const byTile = new Map<string, Walker>();
  const merged = new Set<number>();
  for (const w of world.walkers) {
    const key = `${w.tribe}:${Math.floor(w.x)}:${Math.floor(w.z)}`;
    const other = byTile.get(key);
    if (other && other.strength + w.strength <= MAX_STRENGTH && rng() < PACING.mergeChance) {
      other.strength += w.strength;
      merged.add(w.id);
    } else if (!other) byTile.set(key, w);
  }
  if (merged.size) world.walkers = world.walkers.filter((w) => !merged.has(w.id));

  // 3. Houses: upgrade/downgrade toward what the land supports, grow, release walkers when full.
  const walkersOut: [number, number] = [0, 0];
  for (const w of world.walkers) walkersOut[w.tribe]++;
  for (const house of world.houses) {
    const h = state(house);
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    h.level = clampLevel(h.level);
    const supported = houseLevelFor(world, tx, tz, houses);
    // Build progress grows while the land supports more, pauses while it supports exactly the current level,
    // and is lost when the house downgrades.
    if (supported > h.level) {
      h.decay = 0;
      if (++h.build >= PACING.upgradeTicks[h.level + 1]!) { h.level++; h.build = 0; }
    } else if (supported < h.level) {
      if (++h.decay >= PACING.downgradeTicks) { h.level--; h.decay = 0; h.build = 0; }
    } else h.decay = 0;

    const cap = houseCapacity(h.level);
    // People who no longer fit after a downgrade move out.
    while (h.pop >= cap + 1) {
      const s = Math.min(MAX_STRENGTH, Math.floor(h.pop - cap));
      release(world, h, s);
      walkersOut[h.tribe]++;
    }
    if (h.pop < cap) h.pop = Math.min(cap, h.pop + 1 / PACING.growthTicks[h.level]!);
    // Populous rule: only a full house sends out a walker, carrying half its people.
    if (h.pop >= cap && walkersOut[h.tribe] < PACING.maxWalkersPerTribe) {
      release(world, h, Math.min(MAX_STRENGTH, Math.max(1, Math.floor(cap / 2))));
      walkersOut[h.tribe]++;
    }
  }
}

export type { House };
