// Divine powers. Pure TS, deterministic given the rng passed in.
// Powers are applied only from tickWorld (via the action queue), never directly by UI code.
import { emitEvent } from './events';
import { addSwampTile, hasHouse, hasSwamp, syncIndex } from './spatial';
import { WATER_LEVEL, type PowerId, type Swamp, type TribeId, type WorldState } from './types';

/** Mana cost per power. Income is ~0.02 mana per tick for a starting village, ~0.3 for 100 housed people (see PACING). */
export const POWER_COST: Readonly<Record<PowerId, number>> = {
  swamp: 25,
  earthquake: 60,
  flood: 300,
};

/** Vertices within this distance of the target are shaken. */
export const EARTHQUAKE_RADIUS = 4;
/** Per shaken vertex: raise with this probability, else lower with the same probability, else untouched. */
export const EARTHQUAKE_CHANCE = 0.35;
/** Tiles whose centre lies within this distance of the target can become swamp. */
export const SWAMP_RADIUS = 2;
/** Maximum swamp tiles created per cast. */
export const SWAMP_TILES = 4;

/**
 * True if `tribe` can afford `power` and (x, z) is a finite position on the grid (0..size inclusive,
 * i.e. vertex coordinates; tile centres are valid too).
 */
export function canCast(world: WorldState, tribe: TribeId, power: PowerId, x: number, z: number): boolean {
  const size = world.terrain.size;
  if (tribe !== 0 && tribe !== 1) return false;
  const cost = POWER_COST[power];
  if (cost === undefined) return false;
  if (!Number.isFinite(x) || !Number.isFinite(z) || x < 0 || z < 0 || x > size || z > size) return false;
  return world.mana[tribe] >= cost;
}

/**
 * Validate and apply a power. Returns false (and changes nothing) if the tribe lacks mana, the target is
 * off-grid, or the power would have no effect (swamp with no valid tile, flood with no land).
 * On success deducts POWER_COST[power] from the caster's mana.
 */
export function castPower(
  world: WorldState, tribe: TribeId, power: PowerId, x: number, z: number, rng: () => number,
): boolean {
  if (!canCast(world, tribe, power, x, z)) return false;
  let ok: boolean;
  switch (power) {
    case 'earthquake': ok = earthquake(world, x, z, rng); break;
    case 'swamp': ok = swamp(world, tribe, x, z, rng); break;
    case 'flood': ok = flood(world); break;
    default: return false;
  }
  if (ok) {
    world.mana[tribe] -= POWER_COST[power];
    emitEvent(world, { kind: 'powerCast', tick: world.tick, tribe, power, x, z });
  }
  return ok;
}

/** Randomly raise/lower every vertex within EARTHQUAKE_RADIUS (row-major order), through terrain.raise/lower. */
function earthquake(world: WorldState, x: number, z: number, rng: () => number): boolean {
  const t = world.terrain;
  const r = EARTHQUAKE_RADIUS;
  for (let vz = Math.ceil(z - r); vz <= Math.floor(z + r); vz++)
    for (let vx = Math.ceil(x - r); vx <= Math.floor(x + r); vx++) {
      if (vx < 0 || vz < 0 || vx > t.size || vz > t.size) continue;
      if ((vx - x) ** 2 + (vz - z) ** 2 > r * r) continue;
      const roll = rng();
      if (roll < EARTHQUAKE_CHANCE) t.raise(vx, vz);
      else if (roll < 2 * EARTHQUAKE_CHANCE) t.lower(vx, vz);
    }
  return true;
}

/**
 * Turn up to SWAMP_TILES flat, house-free, swamp-free tiles near the target into swamps owned by `tribe`.
 * Candidates are tiles whose centre is within SWAMP_RADIUS; picks are drawn with the rng.
 */
function swamp(world: WorldState, tribe: TribeId, x: number, z: number, rng: () => number): boolean {
  const t = world.terrain;
  const r = SWAMP_RADIUS;
  const ix = syncIndex(world);
  const cands: Array<[number, number]> = [];
  for (let tz = Math.floor(z - r - 1); tz <= Math.floor(z + r); tz++)
    for (let tx = Math.floor(x - r - 1); tx <= Math.floor(x + r); tx++) {
      if ((tx + 0.5 - x) ** 2 + (tz + 0.5 - z) ** 2 > r * r) continue;
      if (!t.isFlat(tx, tz) || hasSwamp(ix, tx, tz) || hasHouse(ix, tx, tz)) continue;
      cands.push([tx, tz]);
    }
  if (cands.length === 0) return false;
  for (let i = 0; i < SWAMP_TILES && cands.length > 0; i++) {
    const [sx, sz] = cands.splice(Math.floor(rng() * cands.length), 1)[0]!;
    const s: Swamp = { x: sx, z: sz, tribe };
    world.swamps.push(s);
    addSwampTile(ix, sx, sz);
    emitEvent(world, { kind: 'swampCreated', tick: world.tick, tribe, x: sx, z: sz });
  }
  return true;
}

/**
 * Flood: the sea rises by one level, implemented as every vertex with height > WATER_LEVEL dropping by
 * exactly 1 (WATER_LEVEL is a constant, so we move the land instead of the sea). Land vertices are
 * lowered through terrain.lower; a vertex already pulled down by step-rule propagation is skipped, so
 * the result is a uniform -1 on land and water vertices are untouched. Target coordinates are ignored
 * beyond validation (the flood is global). No-op (returns false) if there is no land.
 */
function flood(world: WorldState): boolean {
  const t = world.terrain;
  const n = t.size + 1;
  const before = Float32Array.from(t.heights);
  let any = false;
  for (let i = 0; i < before.length; i++) {
    const h = before[i]!;
    if (h <= WATER_LEVEL) continue;
    any = true;
    if (t.heights[i] !== h) continue; // already lowered by propagation from a neighbour
    t.lower(i % n, Math.floor(i / n));
  }
  return any;
}
