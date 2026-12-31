// Divine powers. Pure TS, deterministic given the rng passed in.
// Powers are applied only from tickWorld (via the action queue), never directly by UI code.
import { applyDisasterCasualties, type CasualtyParams } from './disasters';
import { emitEvent } from './events';
import { PACING } from './pacing';
import { flatTilesIn, recordRepairJobs } from './repair';
import { addSwampTile, hasHouse, hasSwamp, syncIndex } from './spatial';
import { WATER_LEVEL, type PowerId, type RepairTile, type Swamp, type TribeId, type WorldState } from './types';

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
/** Ticks until `tribe` can cast `power` again (0 = ready). */
export function powerCooldownLeft(world: WorldState, tribe: TribeId, power: PowerId): number {
  const at = world.powerReadyAt?.[tribe]?.[power];
  return at === undefined ? 0 : Math.max(0, at - world.tick);
}

/** Cooldown length for `power` in ticks (`PACING.powerCooldownTicks`). */
export function powerCooldownTicks(power: PowerId): number {
  return (PACING.powerCooldownTicks as Partial<Record<PowerId, number>>)[power] ?? 0;
}

export function canCast(world: WorldState, tribe: TribeId, power: PowerId, x: number, z: number): boolean {
  const size = world.terrain.size;
  if (tribe !== 0 && tribe !== 1) return false;
  const cost = POWER_COST[power];
  if (cost === undefined) return false;
  if (!Number.isFinite(x) || !Number.isFinite(z) || x < 0 || z < 0 || x > size || z > size) return false;
  if (powerCooldownLeft(world, tribe, power) > 0) return false;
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
    const cd = powerCooldownTicks(power);
    if (cd > 0) {
      const ready = (world.powerReadyAt ??= [{}, {}]);
      ready[tribe][power] = world.tick + cd;
    }
    emitEvent(world, { kind: 'powerCast', tick: world.tick, tribe, power, x, z });
  }
  return ok;
}

/** The `count` map vertices nearest (x, z), nearest first (ties in row-major order), with their current heights. */
function nearestVertices(t: WorldState['terrain'], x: number, z: number, count: number): Array<[number, number, number]> {
  const cands: Array<[number, number, number, number]> = [];
  for (let vz = Math.max(0, Math.floor(z) - 1); vz <= Math.min(t.size, Math.ceil(z) + 1); vz++)
    for (let vx = Math.max(0, Math.floor(x) - 1); vx <= Math.min(t.size, Math.ceil(x) + 1); vx++)
      cands.push([vx, vz, t.heights[vz * (t.size + 1) + vx]!, (vx - x) ** 2 + (vz - z) ** 2]);
  cands.sort((a, b) => a[3] - b[3]);
  return cands.slice(0, count).map(([vx, vz, h]) => [vx, vz, h]);
}

/** Earthquake casualties (#99), from PACING. Tsunami (#44) can pass its own. */
export const QUAKE_CASUALTIES: CasualtyParams = {
  cause: 'quake',
  walkerHitChance: PACING.quakeWalkerHitChance,
  walkerLoss: PACING.quakeWalkerLoss,
  houseLossShare: PACING.quakeHouseLossShare,
  houseLevelDrop: PACING.quakeHouseLevelDrop,
  maxKillShare: PACING.quakeMaxKillShare,
};

/**
 * Shake the ground and its people (#99):
 * 0. The epicentre lands at a random point up to `PACING.quakeEpicentreJitter` tiles from the target, in a random
 *    direction, and always inside the EARTHQUAKE_RADIUS ring around the target.
 * 1. Every vertex within EARTHQUAKE_RADIUS of the target, in row-major order, rolls the rng once: raise 1 with
 *    EARTHQUAKE_CHANCE, else lower 1 with the same chance, else nothing. Then the 1-2 vertices nearest the epicentre
 *    (`quakeCoreVertices`) are lowered `quakeCoreSteps` levels in total (a crack). Edits go through
 *    terrain.raise/lower, so the step rule (and its propagation) holds.
 * 2. Tiles that were flat and no longer are become repair jobs for the tribes whose land was hit (`recordRepairJobs`).
 * 3. People in the radius die (`applyDisasterCasualties` with QUAKE_CASUALTIES; intensity 1 at the epicentre, 0 at
 *    the edge). Houses on tilted tiles are destroyed on the next `stepPeople` and release their survivors.
 */
function earthquake(world: WorldState, x: number, z: number, rng: () => number): boolean {
  const t = world.terrain;
  const r = EARTHQUAKE_RADIUS;
  // Epicentre: random direction and distance, clamped inside the ring (and the map).
  const ang = rng() * Math.PI * 2;
  const dist = Math.min(PACING.quakeEpicentreJitter, r - 0.5) * Math.sqrt(rng());
  const ex = Math.min(t.size, Math.max(0, x + Math.cos(ang) * dist));
  const ez = Math.min(t.size, Math.max(0, z + Math.sin(ang) * dist));
  const [cMin, cMax] = PACING.quakeCoreVertices;
  const core = nearestVertices(t, ex, ez, cMin + Math.floor(rng() * (cMax - cMin + 1)));
  // Tiles touching a shaken vertex, plus one ring for propagation at the edge.
  const before = flatTilesIn(world, Math.ceil(x - r) - 2, Math.ceil(z - r) - 2, Math.floor(x + r) + 1, Math.floor(z + r) + 1);
  for (let vz = Math.ceil(z - r); vz <= Math.floor(z + r); vz++)
    for (let vx = Math.ceil(x - r); vx <= Math.floor(x + r); vx++) {
      if (vx < 0 || vz < 0 || vx > t.size || vz > t.size) continue;
      const d2 = (vx - x) ** 2 + (vz - z) ** 2;
      if (d2 > r * r) continue;
      const roll = rng();
      if (roll < EARTHQUAKE_CHANCE) t.raise(vx, vz);
      else if (roll < 2 * EARTHQUAKE_CHANCE) t.lower(vx, vz);
    }
  // The crack: the nearest vertices to the epicentre end up quakeCoreSteps below where they started (lower() stops
  // at the map floor, so the loop is bounded by quakeCoreSteps + 1, covering a ring roll that raised the vertex).
  for (const [vx, vz, h0] of core) {
    const i = vz * (t.size + 1) + vx;
    for (let s = 0; s <= PACING.quakeCoreSteps && t.heights[i]! > h0 - PACING.quakeCoreSteps; s++) t.lower(vx, vz);
  }
  recordRepairJobs(world, before);
  applyDisasterCasualties(world, ex, ez, (px, pz) => {
    if (Math.hypot(px - x, pz - z) > r) return -1; // only inside the aimed ring
    return Math.max(0, 1 - Math.hypot(px - ex, pz - ez) / r);
  }, QUAKE_CASUALTIES, rng);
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
 * beyond validation (the flood is global). No-op (returns false) if there is no land. House plots and yards that
 * flood or tilt become repair jobs (`recordRepairJobs`).
 */
function flood(world: WorldState): boolean {
  const t = world.terrain;
  const n = t.size + 1;
  const before = Float32Array.from(t.heights);
  // Repair jobs (#98) for house plots and yards that go under or tilt: the flat tiles in each house's 3x3.
  const seen = new Set<number>();
  const yards: RepairTile[] = [];
  for (const h of world.houses) {
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    for (const c of flatTilesIn(world, hx - 1, hz - 1, hx + 1, hz + 1)) {
      if (!seen.has(c.z * t.size + c.x)) { seen.add(c.z * t.size + c.x); yards.push(c); }
    }
  }
  let any = false;
  for (let i = 0; i < before.length; i++) {
    const h = before[i]!;
    if (h <= WATER_LEVEL) continue;
    any = true;
    if (t.heights[i] !== h) continue; // already lowered by propagation from a neighbour
    t.lower(i % n, Math.floor(i / n));
  }
  if (any) recordRepairJobs(world, yards);
  return any;
}
