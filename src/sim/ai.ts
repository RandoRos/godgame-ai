// Rival AI: simple, deterministic. Queues actions only; they apply at the start of the next tick.
import { queueAction } from './actions';
import { PACING } from './pacing';
import { POWER_COST } from './powers';
import { WATER_LEVEL, type PowerId, type TribeId, type WorldState } from './types';

/** tickWorld runs the AI for AI_TRIBE every AI_PERIOD ticks. */
export const AI_PERIOD = PACING.aiPeriod;
export const AI_TRIBE: TribeId = 1;
/** Max raise/lower actions queued per AI step. */
export const AI_EDITS_PER_STEP = PACING.aiEditsPerStep;
/** Chance per AI step to cast a power when mana is spare. */
export const AI_POWER_CHANCE = PACING.aiPowerChance;
/** Spare mana means at least this multiple of the power's cost. */
export const AI_MANA_SPARE_FACTOR = PACING.aiManaSpareFactor;
/** Chebyshev radius (tiles) used to measure the opponent's density. */
export const AI_DENSITY_RADIUS = 4;

/** Powers the AI considers, best first. Flood is global and hurts the AI too, so it is never used. */
const AI_POWERS: readonly PowerId[] = ['earthquake', 'swamp'];

/**
 * One AI decision step for `tribe`:
 * 1. Flatten: pick one of its houses/walkers (rng). Around that tile (3x3 tiles = 4x4 vertices; from
 *    PACING.aiBigYardAfterTick on, 5x5 tiles = 6x6 vertices around houses of level 3+) queue up to
 *    AI_EDITS_PER_STEP raise/lower actions on the vertices farthest from the target height: the house's
 *    height for a house site, otherwise the rounded local mean (kept above water). Corners of any house
 *    tile are never edited directly.
 * 2. Power (only when `allowPower`): with AI_POWER_CHANCE, if mana >= AI_MANA_SPARE_FACTOR * cost, queue the
 *    first affordable power in AI_POWERS at the opponent's densest spot. tickWorld allows powers only via
 *    `aiMayCastPower` (after a grace period, once per PACING.aiPowerPeriodTicks).
 */
export function stepAI(world: WorldState, tribe: TribeId, rng: () => number, allowPower = true): void {
  flattenStep(world, tribe, rng);
  if (!allowPower || rng() >= AI_POWER_CHANCE) return;
  const power = AI_POWERS.find((p) => world.mana[tribe] >= POWER_COST[p] * AI_MANA_SPARE_FACTOR);
  if (!power) return;
  const target = densestSpot(world, tribe === 0 ? 1 : 0);
  if (target) queueAction(world, { kind: 'power', tribe, power, x: target[0], z: target[1] });
}

/** True on the ticks where tickWorld lets the AI consider a power: after the grace period, once per period. */
export function aiMayCastPower(tick: number): boolean {
  return tick >= PACING.aiPowerGraceTicks && tick % PACING.aiPowerPeriodTicks === 0;
}

function flattenStep(world: WorldState, tribe: TribeId, rng: () => number): void {
  const t = world.terrain;
  const houses = world.houses.filter((h) => h.tribe === tribe);
  const walkers = world.walkers.filter((w) => w.tribe === tribe);
  const total = houses.length + walkers.length;
  if (total === 0) return;
  const i = Math.floor(rng() * total);
  const isHouse = i < houses.length;
  const site = isHouse ? houses[i]! : walkers[i - houses.length]!;
  const tx = Math.floor(site.x), tz = Math.floor(site.z);

  const houseCorner = new Set<number>();
  for (const h of world.houses) {
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    for (let dz = 0; dz <= 1; dz++) for (let dx = 0; dx <= 1; dx++) houseCorner.add((hz + dz) * (t.size + 1) + hx + dx);
  }

  const r = isHouse && houses[i]!.level >= 3 && world.tick >= PACING.aiBigYardAfterTick ? 2 : 1;
  const verts: Array<[number, number, number]> = [];
  let sum = 0;
  for (let vz = tz - r; vz <= tz + r + 1; vz++)
    for (let vx = tx - r; vx <= tx + r + 1; vx++) {
      if (vx < 0 || vz < 0 || vx > t.size || vz > t.size) continue;
      const h = t.heights[vz * (t.size + 1) + vx]!;
      sum += h;
      verts.push([vx, vz, h]);
    }
  if (verts.length === 0) return;
  const target = isHouse
    ? t.heights[tz * (t.size + 1) + tx]!
    : Math.max(WATER_LEVEL + 1, Math.round(sum / verts.length));

  const edits = verts
    .filter(([vx, vz, h]) => h !== target && !houseCorner.has(vz * (t.size + 1) + vx))
    .sort((a, b) => Math.abs(b[2] - target) - Math.abs(a[2] - target)) // stable: row-major on ties
    .slice(0, AI_EDITS_PER_STEP);
  for (const [vx, vz, h] of edits) queueAction(world, { kind: h < target ? 'raise' : 'lower', tribe, x: vx, z: vz });
}

/** Position of the opponent entity with the most opponent weight (house 2+level, walker strength) nearby. */
export function densestSpot(world: WorldState, opponent: TribeId): [number, number] | null {
  const ents: Array<[number, number, number]> = [];
  for (const h of world.houses) if (h.tribe === opponent) ents.push([h.x, h.z, 2 + h.level]);
  for (const w of world.walkers) if (w.tribe === opponent) ents.push([w.x, w.z, w.strength]);
  let best: [number, number] | null = null;
  let bestScore = -Infinity;
  for (const [cx, cz] of ents) {
    let score = 0;
    for (const [x, z, wt] of ents)
      if (Math.max(Math.abs(x - cx), Math.abs(z - cz)) <= AI_DENSITY_RADIUS) score += wt;
    if (score > bestScore) { bestScore = score; best = [cx, cz]; }
  }
  return best;
}
