// Rival AI: simple, deterministic. Queues actions only; they apply at the start of the next tick.
import { editTouchesEnemyTerritory, isEnemyTerritory, queueAction, SCULPT_COST } from './actions';
import { aiMemory, isProvoked } from './aiState';
import { wouldFloodTiles } from './hydrology';
import { PACING } from './pacing';
import { isRaider, tribePopulation } from './people';
import { POWER_COST } from './powers';
import { repairJobsOf } from './repair';
import { hasHouse, syncIndex } from './spatial';
import { isWaterTile, tileEditFootprint } from './terrain';
import { openSeaMask, predictTsunami } from './tsunami';
import { WATER_LEVEL, type House, type PowerId, type RepairTile, type TribeId, type WorldState } from './types';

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

/** Powers the AI considers, best first. Tsunami needs a coastal player village (`tsunamiTarget`). */
const AI_POWERS: readonly PowerId[] = ['tsunami', 'earthquake', 'swamp'];

/**
 * One AI decision step for `tribe`:
 * 1. Flatten: repair terrain-power damage first (#98, `repairEdits`), else pick one of its houses/walkers (rng) and
 *    queue up to AI_EDITS_PER_STEP tile raise/lower edits.
 * 2. Stance: launch and end attack waves (see `stanceStep`): no wave during the grace period unless provoked,
 *    only when clearly stronger, sized by `PACING.musterShare`, with a cooldown between waves.
 * 3. Power (only when `allowPower`): with AI_POWER_CHANCE, if mana >= AI_MANA_SPARE_FACTOR * cost, queue the
 *    first affordable power in AI_POWERS (skipping earthquake when `allowEarthquake` is false). Tsunami goes to
 *    `tsunamiTarget` and is skipped when there is none; the other powers go to the opponent's densest spot.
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
  const mem = aiMemory(world);
  const quakeReady = allowEarthquake &&
    (mem.lastQuakeAt[tribe] < 0 || world.tick - mem.lastQuakeAt[tribe] >= PACING.aiEarthquakeCooldownTicks);
  for (const power of AI_POWERS) {
    if ((!quakeReady && power === 'earthquake') || world.mana[tribe] < POWER_COST[power] * AI_MANA_SPARE_FACTOR) continue;
    const target = power === 'tsunami' ? tsunamiTarget(world, tribe) : densestSpot(world, tribe === 0 ? 1 : 0);
    if (!target) {
      if (power === 'tsunami') continue;
      return;
    }
    queueAction(world, { kind: 'power', tribe, power, x: target[0], z: target[1] });
    if (power === 'earthquake') mem.lastQuakeAt[tribe] = world.tick;
    return;
  }
}

/**
 * Tsunami target for `tribe` (#44): the opponent house whose tile centre, used as the target, gives the predicted wave
 * (`predictTsunami`) that reaches the most opponent houses, and none of `tribe`'s own. Needs at least
 * `PACING.aiTsunamiMinHouses`; ties go to the first house in world.houses. Null when no coastal village qualifies.
 */
export function tsunamiTarget(world: WorldState, tribe: TribeId): [number, number] | null {
  const n = world.terrain.size;
  let sea: Uint8Array | null = null;
  const tried = new Set<number>();
  let best: [number, number] | null = null;
  let bestScore = PACING.aiTsunamiMinHouses - 1;
  for (const h of world.houses) {
    if (h.tribe === tribe) continue;
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    if (tried.has(tz * n + tx)) continue;
    tried.add(tz * n + tx);
    const plan = predictTsunami(world, tx + 0.5, tz + 0.5, (sea ??= openSeaMask(world.terrain)));
    if (!plan) continue;
    const hit = new Set(plan.tiles.map((c) => c.z * n + c.x));
    let theirs = 0, mine = 0;
    for (const o of world.houses) {
      if (!hit.has(Math.floor(o.z) * n + Math.floor(o.x))) continue;
      if (o.tribe === tribe) mine++; else theirs++;
    }
    if (mine === 0 && theirs > bestScore) { bestScore = theirs; best = [tx + 0.5, tz + 0.5]; }
  }
  return best;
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

/** A candidate tile edit; `tile` is set for repair edits (#98). */
type Edit = { kind: 'raise' | 'lower'; x: number; z: number; dev: number; tile?: RepairTile };
type HouseCornerFn = (vx: number, vz: number) => boolean;

/**
 * Terrain step of the AI. Repair first (#98): while one of the tribe's repair jobs has a safe edit, queue up to
 * `PACING.aiRepairEditsPerStep` of them (see `repairEdits`) and skip the mana-saving gate. Otherwise the normal
 * flattening: pick one of its houses or walkers (rng) and move the tiles around it toward a target height.
 */
function flattenStep(world: WorldState, tribe: TribeId, rng: () => number): void {
  if (world.mana[tribe] < SCULPT_COST) return;
  const t = world.terrain;
  const n = t.size + 1;
  const ix = syncIndex(world);
  /** A vertex is a house corner when any of the four tiles sharing it holds a house. */
  const houseCorner = (vx: number, vz: number) =>
    hasHouse(ix, vx - 1, vz - 1) || hasHouse(ix, vx, vz - 1) || hasHouse(ix, vx - 1, vz) || hasHouse(ix, vx, vz);
  if (world.repairs && world.repairs.length > 0) {
    const fixes = repairEdits(world, tribe, houseCorner);
    if (fixes.length > 0) { queueEdits(world, tribe, fixes, PACING.aiRepairEditsPerStep); return; }
  }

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

  const r = isHouse && (site as House).level >= 3 && world.tick >= PACING.aiBigYardAfterTick ? 2 : 1;
  let sum = 0, count = 0;
  for (let vz = Math.max(0, tz - r); vz <= Math.min(t.size, tz + r + 1); vz++)
    for (let vx = Math.max(0, tx - r); vx <= Math.min(t.size, tx + r + 1); vx++) { sum += t.heights[vz * n + vx]!; count++; }
  if (count === 0) return;
  const target = isHouse
    ? t.heights[tz * n + tx]!
    : Math.max(WATER_LEVEL + 1, Math.round(sum / count));

  const edits: Edit[] = [];
  for (let z = Math.max(0, tz - r); z <= Math.min(t.size - 1, tz + r); z++)
    for (let x = Math.max(0, tx - r); x <= Math.min(t.size - 1, tx + r); x++) {
      const e = safeEditToward(world, tribe, x, z, target, houseCorner);
      if (e) edits.push(e);
    }
  edits.sort((a, b) => b.dev - a.dev); // stable
  queueEdits(world, tribe, edits, AI_EDITS_PER_STEP);
}

/**
 * The tile edit that moves tile (x, z) toward `target`: lower when its highest corners are above target (and at
 * least as far off as the lowest), else raise when its lowest corners are below; null when there is none or it is
 * unsafe. `dev` = how far the moved corners are from target. Unsafe: a moved corner of the tile is a house corner,
 * the tile or a corner moved by propagation is enemy territory (#57), or `riskyEdit` (its river part only when
 * `riverGuard`).
 */
function safeEditToward(
  world: WorldState, tribe: TribeId, x: number, z: number, target: number, houseCorner: HouseCornerFn,
  riverGuard = true,
): Edit | null {
  const t = world.terrain;
  const n = t.size + 1;
  const c = [t.heights[z * n + x]!, t.heights[z * n + x + 1]!, t.heights[(z + 1) * n + x]!, t.heights[(z + 1) * n + x + 1]!];
  const hi = Math.max(...c), lo = Math.min(...c);
  const kind = hi > target && hi - target >= target - lo ? 'lower' : lo < target ? 'raise' : null;
  if (!kind) return null;
  const moved = kind === 'lower' ? hi : lo;
  for (let k = 0; k < 4; k++)
    if (c[k] === moved && houseCorner(x + (k & 1), z + (k >> 1))) return null;
  // #57: the same territory rule as player edits, including corners moved by propagation.
  if (isEnemyTerritory(world, tribe, x, z) || editTouchesEnemyTerritory(world, tribe, x, z, kind)) return null;
  if (riskyEdit(world, tribe, x, z, kind, houseCorner, riverGuard)) return null;
  return { kind, x, z, dev: Math.abs(moved - target) };
}

/**
 * Safe edits for the tribe's open repair jobs (#98), best first. Each damaged tile that is not flat moves toward
 * `repairTarget`: the height of a neighbouring house it touches, else `plateauLevel` (the ground around it now, so a
 * raised spike is lowered back, a crack filled, and a town that already resettled on sunken ground is not fought),
 * and at least WATER_LEVEL + 1 (land sunk into the sea is raised back). Order: the tribe's old house plots, then tiles
 * next to a plot (the yard), then the rest; by deviation within each group. A tile listed in several jobs is
 * considered once. Tiles waiting for a retry (`retryAt`) or with AI_REPAIR_MAX_TRIES edits are skipped.
 * Repair edits keep every guard of `safeEditToward` except the local river guard of `riskyEdit` (#61): a quake often
 * reroutes water through the town, and the trial in `queueEdits` (`wouldFloodTiles`) still rejects any edit that
 * would send water onto one of the tribe's houses.
 */
function repairEdits(world: WorldState, tribe: TribeId, houseCorner: HouseCornerFn): Edit[] {
  const jobs = repairJobsOf(world, tribe);
  if (jobs.length === 0) return [];
  const size = world.terrain.size;
  const seen = new Set<number>();
  const plots: Array<[number, number]> = [];
  for (const j of jobs) for (const c of j.tiles) if (c.plot) plots.push([c.x, c.z]);
  const out: Array<Edit & { rank: number }> = [];
  for (const j of jobs)
    for (const c of j.tiles) {
      const key = c.z * size + c.x;
      if (seen.has(key)) continue;
      seen.add(key);
      if ((c.retryAt ?? 0) > world.tick || (c.tries ?? 0) >= AI_REPAIR_MAX_TRIES || world.terrain.isFlat(c.x, c.z)) continue;
      const target = repairTarget(world, c.x, c.z, c.h, houseCorner);
      if (target === null) continue;
      // Land the quake sank into the sea is raised back to the shore level.
      const e = safeEditToward(world, tribe, c.x, c.z, Math.max(WATER_LEVEL + 1, target), houseCorner, false);
      if (!e) continue;
      const rank = c.plot ? 0 : plots.some(([px, pz]) => Math.max(Math.abs(px - c.x), Math.abs(pz - c.z)) <= 1) ? 1 : 2;
      out.push({ ...e, tile: c, rank });
    }
  out.sort((a, b) => a.rank - b.rank || b.dev - a.dev); // stable
  return out;
}

/**
 * Height a damaged tile is repaired to: the height of its corners that are house corners (a neighbouring house
 * can't move, so the tile is flattened to it; null when those corners differ), else `plateauLevel`.
 */
function repairTarget(world: WorldState, tx: number, tz: number, prefer: number, houseCorner: HouseCornerFn): number | null {
  const t = world.terrain;
  const n = t.size + 1;
  let fixed: number | null = null;
  for (let k = 0; k < 4; k++) {
    const vx = tx + (k & 1), vz = tz + (k >> 1);
    if (!houseCorner(vx, vz)) continue;
    const h = t.heights[vz * n + vx]!;
    if (fixed !== null && fixed !== h) return null;
    fixed = h;
  }
  return fixed ?? plateauLevel(world, tx, tz, prefer);
}

/**
 * The level of the ground around tile (tx, tz): the median of the 12 vertices in the ring just outside its corners
 * (fewer at the map edge). Of the two middle values, the one closer to `prefer` (the tile's height before the damage)
 * wins, then the lower one.
 */
function plateauLevel(world: WorldState, tx: number, tz: number, prefer: number): number {
  const t = world.terrain;
  const n = t.size + 1;
  const ring: number[] = [];
  for (let vz = tz - 1; vz <= tz + 2; vz++)
    for (let vx = tx - 1; vx <= tx + 2; vx++) {
      if (vx < 0 || vz < 0 || vx > t.size || vz > t.size) continue;
      if (vx >= tx && vx <= tx + 1 && vz >= tz && vz <= tz + 1) continue; // the tile's own corners
      ring.push(t.heights[vz * n + vx]!);
    }
  if (ring.length === 0) return prefer;
  ring.sort((a, b) => a - b);
  const lo = ring[(ring.length - 1) >> 1]!, hi = ring[ring.length >> 1]!;
  return Math.abs(hi - prefer) < Math.abs(lo - prefer) ? hi : lo;
}

/**
 * Queue up to `maxEdits` of `edits` (in order), within the tribe's mana. Several edits in one step must be at least 2
 * vertices apart (Chebyshev, between their `tileEditFootprint`s), so each footprint and safety check stays exact when
 * they apply one after another. Trial-hydrology guard (#86): when the tribe has houses and the map has springs, each
 * edit is tested with `wouldFloodTiles` so no AI edit reroutes a river or lake onto any of its houses, even far
 * downstream; at most AI_MAX_HYDRO_TRIALS trials per step bound the tick cost.
 */
function queueEdits(world: WorldState, tribe: TribeId, edits: readonly Edit[], maxEdits: number): void {
  const t = world.terrain;
  const n = t.size + 1;
  const budget = Math.min(maxEdits, edits.length, Math.floor(world.mana[tribe] / SCULPT_COST));
  if (budget <= 0) return;
  const ownHouseTiles: number[] = [];
  if (world.ecology && world.ecology.springs.length > 0) {
    for (const h of world.houses) {
      if (h.tribe === tribe) ownHouseTiles.push(Math.floor(h.z) * t.size + Math.floor(h.x));
    }
  }
  const taken: number[] = []; // vertices moved by the edits queued so far
  let queued = 0;
  let trials = 0;
  for (let k = 0; k < edits.length && queued < budget; k++) {
    const e = edits[k]!;
    tileEditFootprint(t, e.x, e.z, e.kind === 'raise' ? 1 : -1, fpScratch, fpNewHScratch);
    if (fpScratch.length === 0) continue;
    if (taken.length > 0 && fpScratch.some((v) => taken.some((u) =>
      Math.abs((v % n) - (u % n)) <= 1 && Math.abs(Math.floor(v / n) - Math.floor(u / n)) <= 1))) continue;
    if (ownHouseTiles.length > 0) {
      if (trials >= AI_MAX_HYDRO_TRIALS) break;
      trials++;
      if (wouldFloodTiles(world, fpScratch, fpNewHScratch, ownHouseTiles)) {
        if (e.tile) e.tile.retryAt = world.tick + AI_REPAIR_RETRY_TICKS; // let the next candidates have the trials
        continue;
      }
    }
    if (budget > 1) taken.push(...fpScratch);
    queueAction(world, { kind: e.kind, tribe, x: e.x, z: e.z });
    if (e.tile) e.tile.tries = (e.tile.tries ?? 0) + 1;
    queued++;
  }
}

/** Maximum trial hydrology checks per `flattenStep` (caps worst-case tick spike when every candidate floods). */
const AI_MAX_HYDRO_TRIALS = 3;
/** A repair tile whose edit failed the river trial is skipped for this many ticks (10 AI steps), see `RepairTile.retryAt`. */
const AI_REPAIR_RETRY_TICKS = 10 * AI_PERIOD;
/**
 * Most repair edits per damaged tile and job. A tile between two plateaus that must stay a slope would otherwise be
 * flipped back and forth with its neighbour until the job expires.
 */
const AI_REPAIR_MAX_TRIES = 4;
const fpScratch: number[] = [];
const fpNewHScratch: number[] = [];

/**
 * Fast local footprint check (#61): true when step-rule propagation moves any corner of any house tile, or (when
 * `riverGuard`) when the edit reshapes a river or its banks while an own house lies within `PACING.aiRiverGuardRadius`.
 * Far-away river reroutes (beyond the local radius) are caught by `wouldFloodTiles` before queueing (#86).
 */
function riskyEdit(
  world: WorldState, tribe: TribeId, x: number, z: number, kind: 'raise' | 'lower',
  houseCorner: (vx: number, vz: number) => boolean, riverGuard = true,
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
  if (!riverGuard || !eco || fp.length === 0) return false;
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
