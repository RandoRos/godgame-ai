// Rival AI: simple, deterministic. Queues actions only; they apply at the start of the next tick.
import { editTouchesEnemyTerritory, isEnemyTerritory, queueAction, SCULPT_COST } from './actions';
import { aiMemory, isProvoked } from './aiState';
import { wouldFloodTiles } from './hydrology';
import { PACING } from './pacing';
import { isRaider, tribePopulation } from './people';
import { POWER_COST } from './powers';
import { hasHouse, syncIndex } from './spatial';
import { isWaterTile, tileEditFootprint } from './terrain';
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
 * 2. Stance: launch and end attack waves (see `stanceStep`): no wave during the grace period unless provoked,
 *    only when clearly stronger, sized by `PACING.musterShare`, with a cooldown between waves.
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

/** True when `tribe` may launch a wave at the current tick: grace over (or provoked) and cooldown over. */
export function aiMayAttack(world: WorldState, tribe: TribeId): boolean {
  if (world.tick < PACING.aiAttackGraceTicks && !isProvoked(world, tribe)) return false;
  return world.tick >= aiMemory(world).cooldownUntil[tribe];
}

/**
 * How clearly `tribe` outnumbers its opponent, in units of `aiAttackStrengthRatio`: population ratio / that
 * ratio, clamped to [0, aiMaxDominance]. >= 1 means strong enough to attack. Waves last up to
 * aiWaveMaxTicks x dominance and the cooldown after them is aiWaveCooldownTicks / dominance, so a much
 * stronger rival presses harder and a weakened player is eventually overrun.
 */
export function aiDominance(world: WorldState, tribe: TribeId): number {
  const mine = tribePopulation(world, tribe);
  const theirs = tribePopulation(world, tribe === 0 ? 1 : 0);
  if (theirs <= 0) return mine > 0 ? PACING.aiMaxDominance : 0;
  return Math.min(PACING.aiMaxDominance, mine / theirs / PACING.aiAttackStrengthRatio);
}

/**
 * Attack waves: settle -> attack when `aiMayAttack`, at least `aiAttackMinWalkers` walkers are out and the
 * tribe's population is at least `aiAttackStrengthRatio` x the opponent's. The banner and the stance are
 * queued back to back (an atomic order) on a land tile from `attackTarget`. Houses then muster only up to
 * `PACING.musterShare` of the tribe's people. The wave ends (clear banner, settle, start the cooldown) when
 * its raiders drop to `aiRetreatWalkers` or it has lasted `aiWaveMaxTicks` x `aiDominance`; the cooldown is
 * `aiWaveCooldownTicks` / `aiDominance`.
 */
function stanceStep(world: WorldState, tribe: TribeId): void {
  const mem = aiMemory(world);
  let myWalkers = 0;
  for (const w of world.walkers) if (w.tribe === tribe) myWalkers++;
  const cur = world.stances[tribe];
  if (cur !== 'attack') {
    mem.waveStart[tribe] = -1;
    mem.waveDominance[tribe] = -1;
    if (!aiMayAttack(world, tribe) || myWalkers < PACING.aiAttackMinWalkers) return;
    if (aiDominance(world, tribe) < 1) return;
    const target = attackTarget(world, tribe);
    if (!target) return;
    queueAction(world, { kind: 'placeBanner', tribe, x: target[0], z: target[1] });
    queueAction(world, { kind: 'setStance', tribe, stance: 'attack' });
    mem.waveStart[tribe] = world.tick;
    mem.waveDominance[tribe] = aiDominance(world, tribe);
    return;
  }
  if (mem.waveStart[tribe] < 0) { // attack set from outside (tests, cloned world)
    mem.waveStart[tribe] = world.tick;
    mem.waveDominance[tribe] = aiDominance(world, tribe);
  }
  // Fighters of the wave: raiders when only part of the tribe goes to war, otherwise every walker.
  let fighters = 0;
  const partial = PACING.musterShare[tribe]! < 1;
  for (const w of world.walkers) if (w.tribe === tribe && (!partial || isRaider(w))) fighters++;
  const age = world.tick - mem.waveStart[tribe];
  // Houses need a moment to muster the first raiders, so the fighter count is checked from the second step on.
  const beaten = fighters <= PACING.aiRetreatWalkers && (!partial || age >= 2 * PACING.aiPeriod);
  // The wave's length is fixed by the dominance at launch: a player bleeding during the wave doesn't prolong it.
  if (beaten || age >= PACING.aiWaveMaxTicks * Math.max(1, mem.waveDominance[tribe])) {
    const d = aiDominance(world, tribe);
    queueAction(world, { kind: 'clearBanner', tribe });
    queueAction(world, { kind: 'setStance', tribe, stance: 'settle' });
    mem.waveStart[tribe] = -1;
    mem.waveDominance[tribe] = -1;
    mem.cooldownUntil[tribe] = world.tick + Math.round(PACING.aiWaveCooldownTicks / Math.max(1, d));
  } else if (world.banners[tribe] === null) {
    const target = attackTarget(world, tribe);
    if (target) queueAction(world, { kind: 'placeBanner', tribe, x: target[0], z: target[1] });
  }
}

/**
 * Banner tile for an attack wave: the opponent's house nearest to the centroid of `tribe`'s houses (its
 * frontier, so waves erode the border instead of striking the heart), falling back to `densestSpot` when
 * `tribe` has no houses or the opponent none. The tile is always on the grid and not water, so the atomic
 * banner + stance order is never dropped; null when no such tile exists within 3 tiles of the pick.
 */
export function attackTarget(world: WorldState, tribe: TribeId): [number, number] | null {
  const opponent: TribeId = tribe === 0 ? 1 : 0;
  let sx = 0, sz = 0, n = 0;
  for (const h of world.houses) if (h.tribe === tribe) { sx += h.x; sz += h.z; n++; }
  let pick: [number, number] | null = null;
  if (n > 0) {
    const cx = sx / n, cz = sz / n;
    let best = Infinity;
    for (const h of world.houses) {
      if (h.tribe !== opponent) continue;
      const d = (h.x - cx) ** 2 + (h.z - cz) ** 2;
      if (d < best) { best = d; pick = [h.x, h.z]; }
    }
  }
  pick ??= densestSpot(world, opponent);
  if (!pick) return null;
  return nearestLandTile(world, Math.floor(pick[0]), Math.floor(pick[1]), 3);
}

/** The on-grid non-water tile nearest (rings of growing Chebyshev radius, row-major within a ring) to (tx, tz). */
function nearestLandTile(world: WorldState, tx: number, tz: number, maxR: number): [number, number] | null {
  const size = world.terrain.size;
  for (let r = 0; r <= maxR; r++)
    for (let z = tz - r; z <= tz + r; z++)
      for (let x = tx - r; x <= tx + r; x++) {
        if (Math.max(Math.abs(x - tx), Math.abs(z - tz)) !== r) continue;
        if (x < 0 || z < 0 || x >= size || z >= size) continue;
        if (!isWaterTile(world.terrain, x, z)) return [x, z];
      }
  return null;
}

function flattenStep(world: WorldState, tribe: TribeId, rng: () => number): void {
  if (world.mana[tribe] < SCULPT_COST) return;
  const t = world.terrain;
  const n = t.size + 1;
  let houseCount = 0, walkerCount = 0;
  for (const h of world.houses) if (h.tribe === tribe) houseCount++;
  for (const w of world.walkers) if (w.tribe === tribe) walkerCount++;
  // Once established (>= 4 houses), pace sculpting while saving mana so the AI reliably casts powers (#11).
  if (houseCount >= 4 && world.mana[tribe] < POWER_COST.swamp * AI_MANA_SPARE_FACTOR && world.tick % (AI_PERIOD * 2) !== 0) {
    return;
  }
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
      // #57: the same territory rule as player edits, including corners moved by propagation.
      if (touchesHouse || isEnemyTerritory(world, tribe, x, z) || editTouchesEnemyTerritory(world, tribe, x, z, kind)) continue;
      if (riskyEdit(world, tribe, x, z, kind, houseCorner)) continue;
      edits.push({ kind, x, z, dev: Math.abs(moved - target) });
    }
  edits.sort((a, b) => b.dev - a.dev); // stable
  const budget = Math.min(AI_EDITS_PER_STEP, edits.length, Math.floor(world.mana[tribe] / SCULPT_COST));
  if (budget <= 0) return;

  // Trial-hydrology guard (#86): test each selected edit (and edit #2 on top of edit #1) with `wouldFloodTiles`
  // so no AI terrain edit can reroute a river or lake onto any of its own houses, even far downstream.
  const ownHouseTiles: number[] = [];
  if (world.ecology && world.ecology.springs.length > 0) {
    for (const h of world.houses) {
      if (h.tribe === tribe) ownHouseTiles.push(Math.floor(h.z) * t.size + Math.floor(h.x));
    }
  }
  const appliedVerts: number[] = [];
  const appliedSaved: number[] = [];
  let queued = 0;
  try {
    for (let k = 0; k < edits.length && queued < budget; k++) {
      const e = edits[k]!;
      const dir = e.kind === 'raise' ? 1 : -1;
      tileEditFootprint(t, e.x, e.z, dir, fpScratch, fpNewHScratch);
      if (fpScratch.length === 0) continue;
      if (queued > 0) {
        // Re-check propagation safety on top of the already-queued edit.
        let hitsHouse = false;
        for (const v of fpScratch) {
          const vx = v % n, vz = (v - vx) / n;
          if (houseCorner(vx, vz)) { hitsHouse = true; break; }
        }
        if (hitsHouse || editTouchesEnemyTerritory(world, tribe, e.x, e.z, e.kind)) continue;
      }
      if (ownHouseTiles.length > 0 && wouldFloodTiles(world, fpScratch, fpNewHScratch, ownHouseTiles)) continue;
      queueAction(world, { kind: e.kind, tribe, x: e.x, z: e.z });
      queued++;
      if (queued < budget) {
        // Temporarily apply this edit so the next edit in the same step is verified on top of it.
        for (let j = 0; j < fpScratch.length; j++) {
          const v = fpScratch[j]!;
          appliedVerts.push(v);
          appliedSaved.push(t.heights[v]!);
          t.heights[v] = fpNewHScratch[j]!;
        }
      }
    }
  } finally {
    for (let j = appliedVerts.length - 1; j >= 0; j--) t.heights[appliedVerts[j]!] = appliedSaved[j]!;
  }
}

const fpScratch: number[] = [];
const fpNewHScratch: number[] = [];

/**
 * Fast local footprint check (#61): true when step-rule propagation moves any corner of any house tile, or when
 * the edit reshapes a river or its banks while an own house lies within `PACING.aiRiverGuardRadius`.
 * Far-away river reroutes (beyond the local radius) are caught by `wouldFloodTiles` before queueing (#86).
 */
function riskyEdit(
  world: WorldState, tribe: TribeId, x: number, z: number, kind: 'raise' | 'lower',
  houseCorner: (vx: number, vz: number) => boolean,
): boolean {
  const t = world.terrain;
  const n = t.size + 1;
  const fp = tileEditFootprint(t, x, z, kind === 'raise' ? 1 : -1, fpScratch);
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const v of fp) {
    const vx = v % n, vz = (v - vx) / n;
    if (houseCorner(vx, vz)) return true;
    if (vx < x0) x0 = vx;
    if (vx > x1) x1 = vx;
    if (vz < z0) z0 = vz;
    if (vz > z1) z1 = vz;
  }
  const eco = world.ecology;
  if (!eco || fp.length === 0) return false;
  // Tiles touching a moved vertex span x0-1..x1, z0-1..z1; one more tile out covers their river banks.
  let river = false;
  for (let tz = Math.max(0, z0 - 2); tz <= Math.min(t.size - 1, z1 + 1) && !river; tz++)
    for (let tx = Math.max(0, x0 - 2); tx <= Math.min(t.size - 1, x1 + 1); tx++)
      if (eco.flow[tz * t.size + tx]! > 0) { river = true; break; }
  if (!river) return false;
  const r = PACING.aiRiverGuardRadius;
  for (const h of world.houses) {
    if (h.tribe !== tribe) continue;
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    if (hx >= x0 - 1 - r && hx <= x1 + r && hz >= z0 - 1 - r && hz <= z1 + r) return true;
  }
  return false;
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
