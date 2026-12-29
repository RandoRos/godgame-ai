// Rival AI: simple, deterministic. Queues actions only; they apply at the start of the next tick.
import { queueAction } from './actions';
import { PACING } from './pacing';
import { tribePopulation } from './people';
import { POWER_COST } from './powers';
import { hasHouse, syncIndex } from './spatial';
import { WATER_LEVEL, type House, type PowerId, type TribeId, type WorldState } from './types';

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
 * 1. Flatten: pick one of its houses/walkers (rng) and queue up to AI_EDITS_PER_STEP tile raise/lower edits.
 * 2. Stance: after `aiAttackGraceTicks`, toggle between 'attack' (when enough walkers are ready) and 'settle'.
 * 3. Power (only when `allowPower`): with AI_POWER_CHANCE, if mana >= AI_MANA_SPARE_FACTOR * cost, queue the
 *    first affordable power in AI_POWERS (skipping earthquake when `allowEarthquake` is false) at the
 *    opponent's densest spot.
 */
export function stepAI(
  world: WorldState,
  tribe: TribeId,
  rng: () => number,
  allowPower = true,
  allowEarthquake = true,
): void {
  flattenStep(world, tribe, rng);
  stanceStep(world, tribe);
  if (!allowPower || rng() >= AI_POWER_CHANCE) return;
  const power = AI_POWERS.find((p) =>
    (allowEarthquake || p !== 'earthquake') && world.mana[tribe] >= POWER_COST[p] * AI_MANA_SPARE_FACTOR,
  );
  if (!power) return;
  const target = densestSpot(world, tribe === 0 ? 1 : 0);
  if (target) queueAction(world, { kind: 'power', tribe, power, x: target[0], z: target[1] });
}

/** True on the ticks where tickWorld lets the AI consider a power: after the grace period, once per period. */
export function aiMayCastPower(tick: number): boolean {
  return tick >= PACING.aiPowerGraceTicks && (tick - PACING.aiPowerGraceTicks) % PACING.aiPowerPeriodTicks === 0;
}

/** True once the AI is allowed to use Earthquake (later than Swamp so early villages aren't wrecked). */
export function aiMayCastEarthquake(tick: number): boolean {
  return tick >= PACING.aiEarthquakeGraceTicks;
}

function stanceStep(world: WorldState, tribe: TribeId): void {
  if (world.tick < PACING.aiAttackGraceTicks) return;
  const opponent: TribeId = tribe === 0 ? 1 : 0;
  let myWalkers = 0;
  for (const w of world.walkers) if (w.tribe === tribe) myWalkers++;
  const cur = world.stances[tribe];
  if (cur !== 'attack' && myWalkers >= PACING.aiAttackMinWalkers && tribePopulation(world, tribe) >= tribePopulation(world, opponent) * 0.85) {
    const target = densestSpot(world, opponent);
    if (target) {
      queueAction(world, { kind: 'placeBanner', tribe, x: Math.floor(target[0]), z: Math.floor(target[1]) });
    }
    queueAction(world, { kind: 'setStance', tribe, stance: 'attack' });
  } else if (cur === 'attack' && myWalkers <= PACING.aiRetreatWalkers) {
    queueAction(world, { kind: 'clearBanner', tribe });
    queueAction(world, { kind: 'setStance', tribe, stance: 'settle' });
  } else if (cur === 'attack' && world.banners[tribe] === null) {
    const target = densestSpot(world, opponent);
    if (target) {
      queueAction(world, { kind: 'placeBanner', tribe, x: Math.floor(target[0]), z: Math.floor(target[1]) });
    }
  }
}

function flattenStep(world: WorldState, tribe: TribeId, rng: () => number): void {
  const t = world.terrain;
  const n = t.size + 1;
  let houseCount = 0, walkerCount = 0;
  for (const h of world.houses) if (h.tribe === tribe) houseCount++;
  for (const w of world.walkers) if (w.tribe === tribe) walkerCount++;
  const total = houseCount + walkerCount;
  if (total === 0) return;
  const i = Math.floor(rng() * total);
  const isHouse = i < houseCount;
  const site = isHouse ? nthOfTribe(world.houses, tribe, i)! : nthOfTribe(world.walkers, tribe, i - houseCount)!;
  const tx = Math.floor(site.x), tz = Math.floor(site.z);
  const ix = syncIndex(world);
  /** A vertex is a house corner when any of the four tiles sharing it holds a house. */
  const houseCorner = (vx: number, vz: number) =>
    hasHouse(ix, vx - 1, vz - 1) || hasHouse(ix, vx, vz - 1) || hasHouse(ix, vx - 1, vz) || hasHouse(ix, vx, vz);

  const r = isHouse && (site as House).level >= 3 && world.tick >= PACING.aiBigYardAfterTick ? 2 : 1;
  let sum = 0, count = 0;
  for (let vz = Math.max(0, tz - r); vz <= Math.min(t.size, tz + r + 1); vz++)
    for (let vx = Math.max(0, tx - r); vx <= Math.min(t.size, tx + r + 1); vx++) { sum += t.heights[vz * n + vx]!; count++; }
  if (count === 0) return;
  const target = isHouse
    ? t.heights[tz * n + tx]!
    : Math.max(WATER_LEVEL + 1, Math.round(sum / count));

  // Candidate tile edits: lower a tile whose highest corners are above target, else raise one whose lowest
  // corners are below. Ranked by how far the moved corners are from target; ties keep row-major order.
  const edits: Array<{ kind: 'raise' | 'lower'; x: number; z: number; dev: number }> = [];
  for (let z = Math.max(0, tz - r); z <= Math.min(t.size - 1, tz + r); z++)
    for (let x = Math.max(0, tx - r); x <= Math.min(t.size - 1, tx + r); x++) {
      const c = [t.heights[z * n + x]!, t.heights[z * n + x + 1]!, t.heights[(z + 1) * n + x]!, t.heights[(z + 1) * n + x + 1]!];
      const hi = Math.max(...c), lo = Math.min(...c);
      const kind = hi > target && hi - target >= target - lo ? 'lower' : lo < target ? 'raise' : null;
      if (!kind) continue;
      const moved = kind === 'lower' ? hi : lo;
      let touchesHouse = false;
      for (let k = 0; k < 4 && !touchesHouse; k++)
        if (c[k] === moved && houseCorner(x + (k & 1), z + (k >> 1))) touchesHouse = true;
      if (touchesHouse) continue;
      edits.push({ kind, x, z, dev: Math.abs(moved - target) });
    }
  edits.sort((a, b) => b.dev - a.dev); // stable
  for (let k = 0; k < Math.min(AI_EDITS_PER_STEP, edits.length); k++) {
    const e = edits[k]!;
    queueAction(world, { kind: e.kind, tribe, x: e.x, z: e.z });
  }
}

/** The k-th (0-based) element of `items` belonging to `tribe`, without building a filtered array. */
function nthOfTribe<T extends { tribe: TribeId }>(items: readonly T[], tribe: TribeId, k: number): T | undefined {
  for (const it of items) if (it.tribe === tribe && k-- === 0) return it;
  return undefined;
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
