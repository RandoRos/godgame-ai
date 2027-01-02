// People simulation (Populous-style): walkers wander and settle on free flat land as tents; houses grow
// population up to a level-based capacity and release a walker only when full; houses upgrade one level at
// a time while the flat land around them supports a higher level, and downgrade when that land is disturbed.
// Pure TS, deterministic given the rng passed in. Tile (tx,tz) = (floor(x), floor(z)); walkers sit at tile centres.
import { type AiMemory, activeAlarms, aiMemory, isProvoked, noteProvocation, raiseAlarm } from './aiState';
import { isRoadTile, recordRoadStep, timberMultiplier } from './ecology';
import { emitEvent } from './events';
import {
  bridgeAxisAt, buildBridgeSpan, fertilityMultiplier, findBridgeSpan, isBridgeTile, isRiverTile, isWaterBlocked,
} from './hydrology';
import { MAX_HOUSE_LEVEL, PACING } from './pacing';
import {
  type SimIndex, addHouseTile, addTribeHouseTile, beginFlatPass, compactMarked, flatHeight, foughtMarks, hasHouse, hasSwamp,
  houseWithin, indexPeople, moveWalkerTile, nearestPeopleTile, peekIndex, removeHouseTile, removeMarks,
  removeSwampTile, setYards, syncIndex, tileIndex, walkerAdjacent,
} from './spatial';
import { isWaterTile } from './terrain';
import type { Fire, House, Swamp, TribeId, TribeStance, Walker, WorldState } from './types';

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
  /** Ticks the house has stood intact for its current tribe (builds veteran settler strength). */
  age: number;
}

function state(h: House): HouseState {
  const s = h as HouseState;
  if (typeof s.pop !== 'number') s.pop = 1;
  if (typeof s.build !== 'number') s.build = 0;
  if (typeof s.decay !== 'number') s.decay = 0;
  if (typeof s.age !== 'number') s.age = 0;
  return s;
}

/** Veteran strength bonus earned by a house standing intact over time (capped per house tier). */
export function houseStrengthBonus(h: House): number {
  const lv = clampLevel(h.level);
  const cap = PACING.houseMaxBonus[lv] ?? 0;
  return Math.min(cap, Math.floor(state(h).age / PACING.houseVeteranTicks));
}

/** People living in a house (whole persons). */
export function housePopulation(h: House): number {
  return Math.floor(state(h).pop);
}

/**
 * Disaster damage (#99): up to `lost` people die, keeping at least one, and the house drops `levels` levels (not below
 * tent; build progress and decay reset). Returns the people killed. The caller emits the events.
 */
export function damageHouse(h: House, lost: number, levels: number): number {
  const s = state(h);
  const pop = Math.floor(s.pop);
  const dead = Math.max(0, Math.min(Math.floor(lost), pop - 1));
  s.pop -= dead;
  if (levels > 0) {
    const to = Math.max(1, clampLevel(h.level) - levels);
    if (to !== h.level) { h.level = to; s.build = 0; s.decay = 0; }
  }
  return dead;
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

/**
 * Sim-private walker state, stored as an extra field on Walker objects like HouseState. `raider` marks a
 * fighter mustered under an Attack order by a tribe whose `PACING.musterShare` is below 1 (the rival).
 * For such a tribe only raiders follow the Attack order; its other walkers keep settling.
 */
interface WalkerState extends Walker {
  raider?: boolean;
  /** True for armed soldiers spawned from a Level 5 Castle (distinct from knights). */
  soldier?: boolean;
  /** True for pioneers dispatched toward a tribe's Expand banner (`settle` + banner). */
  pioneer?: boolean;
  /**
   * Banner key (`bannerKey`) of an Expand banner this walker gave up on because it can't reach it (#63); it settles
   * normally and isn't drafted as a pioneer again until the banner moves.
   */
  gaveUpOn?: number;
  /**
   * Veteran combat bonus from the house that released the walker (#58). Combat-only: it adds to fighting power,
   * absorbs lost exchanges before people do, and is not people (tribePopulation ignores it). Dropped when the
   * walker settles; on a merge the survivor keeps the larger bonus. strength + veteran <= MAX_STRENGTH.
   */
  veteran?: number;
}

/** True when `w` is a raider of the current attack wave (see WalkerState). */
export function isRaider(w: Walker): boolean {
  return (w as WalkerState).raider === true;
}

/** True when `w` is a soldier spawned from a Level 5 Castle (renders with armour, shield & spear). */
export function isSoldier(w: Walker): boolean {
  return (w as WalkerState).soldier === true;
}

/** Veteran combat bonus of walker `w` (0 when none); see WalkerState.veteran. */
export function walkerVeteranBonus(w: Walker): number {
  return (w as WalkerState).veteran ?? 0;
}

/** Fighting strength of walker `w`: its people plus its veteran bonus (#58). */
export function walkerCombatStrength(w: Walker): number {
  return w.strength + walkerVeteranBonus(w);
}

/** Give `w` a veteran combat bonus of up to `bonus`, capped so its fighting strength stays <= MAX_STRENGTH. */
function setVeteran(w: Walker, bonus: number): void {
  const v = Math.max(0, Math.min(bonus, MAX_STRENGTH - w.strength));
  if (v > 0) (w as WalkerState).veteran = v;
  else delete (w as WalkerState).veteran;
}

/**
 * One lost combat exchange: the veteran bonus absorbs it first, then a person falls (#58).
 * Returns true when the walker has no people left.
 */
function takeHit(w: Walker): boolean {
  const v = walkerVeteranBonus(w);
  if (v > 0) { setVeteran(w, v - 1); return false; }
  w.strength -= 1;
  return w.strength <= 0;
}

/** True when `w` is a pioneer dispatched to found a new village at the Expand banner. */
export function isPioneer(w: Walker): boolean {
  return (w as WalkerState).pioneer === true;
}

/** True when `tribe` sends only part of its people to war (PACING.musterShare < 1). */
const partialWaves = (tribe: TribeId) => PACING.musterShare[tribe]! < 1;

/** The stance walker `w` acts on: its tribe's stance, except non-raiders of a partial-wave tribe settle. */
function stanceOf(world: WorldState, w: Walker): TribeStance {
  const s = world.stances[w.tribe];
  return s === 'attack' && partialWaves(w.tribe) && !isRaider(w) ? 'settle' : s;
}

/**
 * True when tile (tx, tz) lies in the heartland of `aggressor`'s enemy: the enemy has a house within
 * PACING.territoryRadius (Chebyshev) and `aggressor` has none. Fights and raids by `aggressor` there count as an
 * invasion and provoke the enemy; own land, contested borders (both tribes within the radius) and neutral land don't.
 */
export function invadesTerritory(world: WorldState, aggressor: TribeId, tx: number, tz: number): boolean {
  const r = PACING.territoryRadius;
  let victimNear = false;
  for (const h of world.houses) {
    if (Math.max(Math.abs(Math.floor(h.x) - tx), Math.abs(Math.floor(h.z) - tz)) > r) continue;
    if (h.tribe === aggressor) return false;
    victimNear = true;
  }
  return victimNear;
}

/** Provoke the enemy of `aggressor` when it fights or raids at tile (tx, tz) inside the enemy's heartland. */
function noteInvasion(world: WorldState, aggressor: TribeId, tx: number, tz: number): void {
  const victim: TribeId = aggressor === 0 ? 1 : 0;
  if (!isProvoked(world, victim) && invadesTerritory(world, aggressor, tx, tz)) noteProvocation(world, victim);
}

/**
 * Under an Attack order, a partial-wave tribe drafts a fixed budget per wave: musterShare of its people (taken
 * when the first raiders are drafted) and at most aiWaveMaxRaiders walkers, counted over the whole wave.
 * Walkers already out are called up first (array order); houses muster the rest. Fallen raiders are not
 * replaced, so a wave that loses its raiders ends instead of draining the tribe. The draft resets when the
 * tribe leaves 'attack'.
 */
function recruitRaiders(world: WorldState): void {
  const mem = aiMemory(world);
  for (const tribe of [0, 1] as const) {
    if (world.stances[tribe] !== 'attack' || !partialWaves(tribe)) {
      mem.draftBudget[tribe] = -1; mem.draftStrength[tribe] = 0; mem.draftCount[tribe] = 0;
      continue;
    }
    if (mem.draftBudget[tribe] < 0) {
      mem.draftBudget[tribe] = PACING.musterShare[tribe]! * tribePopulation(world, tribe);
      mem.draftStrength[tribe] = 0; mem.draftCount[tribe] = 0;
      for (const w of world.walkers) if (w.tribe === tribe && isRaider(w)) { mem.draftCount[tribe]++; mem.draftStrength[tribe] += w.strength; }
    }
    for (const w of world.walkers) {
      if (!mayDraft(mem, tribe)) break;
      if (w.tribe !== tribe || isRaider(w)) continue;
      (w as WalkerState).raider = true;
      mem.draftCount[tribe]++; mem.draftStrength[tribe] += w.strength;
    }
  }
}

/** True while the current wave of `tribe` may draft another walker (see recruitRaiders). */
const mayDraft = (mem: AiMemory, tribe: TribeId) =>
  mem.draftCount[tribe] < PACING.aiWaveMaxRaiders && mem.draftStrength[tribe] < mem.draftBudget[tribe];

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

/** See `isWaterTile`: water = all four corners at or below WATER_LEVEL. */
const isWater = (world: WorldState, tx: number, tz: number) => isWaterTile(world.terrain, tx, tz);

/** First swamp on tile (tx,tz), if any. Linear in swamps; the sim's hot paths use the spatial index. */
export const swampAt = (world: WorldState, tx: number, tz: number): Swamp | undefined =>
  world.swamps.find((s) => s.x === tx && s.z === tz);

/** swampAt behind an index check: the linear search runs only on tiles that hold a swamp. */
const swampAtIx = (world: WorldState, ix: SimIndex, tx: number, tz: number): Swamp | undefined =>
  hasSwamp(ix, tx, tz) ? swampAt(world, tx, tz) : undefined;

/** If (tx,tz) holds a swamp owned by another tribe, consume it and return true (the walker dies). */
function triggerSwamp(world: WorldState, ix: SimIndex, w: Walker, tx: number, tz: number): boolean {
  const s = swampAtIx(world, ix, tx, tz);
  if (!s || s.tribe === w.tribe) return false;
  world.swamps.splice(world.swamps.indexOf(s), 1);
  removeSwampTile(ix, tx, tz);
  emitEvent(world, { kind: 'swampConsumed', tick: world.tick, tribe: s.tribe, x: tx, z: tz, reason: 'triggered' });
  emitEvent(world, { kind: 'walkerDied', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, cause: 'swamp' });
  return true;
}

/** Search radius (Chebyshev) for a land tile to release the occupants of a destroyed house. */
export const HOUSE_EVICT_RADIUS = 2;

/**
 * Destroy houses whose tile is no longer flat (tilted, or at/below water). The occupants (at least one) are released as
 * walkers of up to MAX_STRENGTH people each (plus the house's veteran bonus as combat-only strength) on the nearest land tile (scan rings 0..HOUSE_EVICT_RADIUS,
 * row-major within a ring); if there is none they die. Also drops swamps whose tile has become water.
 * Returns destroyed house ids.
 */
export function removeInvalidHouses(world: WorldState): number[] {
  const t = world.terrain;
  const removed: number[] = [];
  const houses = world.houses;
  // In-place compaction (keeps order); the evict list is only allocated when a house is lost.
  let evict: House[] | null = null;
  let j = 0;
  for (let i = 0; i < houses.length; i++) {
    const h = houses[i]!;
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    // Flowing rivers and lakes wash away houses on impact (#38); tilted/submerged tiles destroy them too.
    if (t.isFlat(hx, hz) && !isRiverTile(world, hx, hz)) houses[j++] = h;
    else { (evict ??= []).push(h); removed.push(h.id); }
  }
  houses.length = j;
  let swampsGone = false;
  for (const s of world.swamps) if (isWater(world, s.x, s.z)) { swampsGone = true; break; }
  if (swampsGone) {
    let k = 0;
    for (const s of world.swamps) {
      if (!isWater(world, s.x, s.z)) world.swamps[k++] = s;
      else emitEvent(world, { kind: 'swampConsumed', tick: world.tick, tribe: s.tribe, x: s.x, z: s.z, reason: 'flooded' });
    }
    world.swamps.length = k;
  }
  for (const tribe of [0, 1] as const) {
    const b = world.banners[tribe];
    if (b && isWater(world, b.x, b.z)) {
      world.banners[tribe] = null;
      emitEvent(world, { kind: 'bannerCleared', tick: world.tick, tribe });
    }
  }
  const ix = syncIndex(world);
  if (evict) for (const h of evict) evictHouse(world, ix, h);
  return removed;
}

/**
 * Destroy house `h` at once (Tsunami, #44): remove it from world.houses and release its people like
 * `removeInvalidHouses` does (`houseDestroyed`, then walkers on the nearest land tile, or none if there is no land).
 * Returns the released walkers. No-op (empty list) when `h` is not in world.houses.
 */
export function destroyHouse(world: WorldState, h: House): Walker[] {
  const i = world.houses.indexOf(h);
  if (i < 0) return [];
  world.houses.splice(i, 1);
  return evictHouse(world, syncIndex(world), h);
}

/** Emit `houseDestroyed` for a house already removed from world.houses and release its people as walkers. */
function evictHouse(world: WorldState, ix: SimIndex, h: House): Walker[] {
  const out: Walker[] = [];
  emitEvent(world, { kind: 'houseDestroyed', tick: world.tick, id: h.id, tribe: h.tribe, x: h.x, z: h.z, level: h.level });
  const spot = nearestLand(world, ix, Math.floor(h.x), Math.floor(h.z), HOUSE_EVICT_RADIUS);
  // Everyone gets out (#99): one walker per MAX_STRENGTH people, so nobody above the cap is lost.
  for (let left = Math.max(1, housePopulation(h)); spot && left > 0;) {
    const strength = Math.min(MAX_STRENGTH, left);
    left -= strength;
    const w = addWalker(world, h.tribe, spot[0], spot[1], strength);
    setVeteran(w, houseStrengthBonus(h)); // combat-only (#58): evicted people don't multiply
    if (h.level >= MAX_HOUSE_LEVEL) (w as WalkerState).soldier = true;
    emitEvent(world, { kind: 'walkerSpawned', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, strength: w.strength, reason: 'evict' });
    out.push(w);
  }
  return out;
}

/** Nearest dry tile (no sea, river, lake or house) within Chebyshev `radius` of (tx, tz): rings outward, row-major. */
function nearestLand(world: WorldState, ix: SimIndex, tx: number, tz: number, radius: number): [number, number] | null {
  for (let r = 0; r <= radius; r++)
    for (let dz = -r; dz <= r; dz++)
      for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const x = tx + dx, z = tz + dz;
        if (!isWater(world, x, z) && !isRiverTile(world, x, z) && !hasHouse(ix, x, z)) return [x, z];
      }
  return null;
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
export function houseLevelFor(world: WorldState, tx: number, tz: number): number {
  const ix = syncIndex(world);
  beginFlatPass(ix);
  return levelFor(world, ix, tx, tz);
}

/** Read-only building inspection snapshot for UI tooltips (derived directly from sim state). */
export interface HouseUpgradeInfo {
  level: number;
  maxLevel: number;
  supportedLevel: number;
  population: number;
  capacity: number;
  /** Build progress in [0, 1] toward the next level. */
  progress: number;
  /** Estimated ticks remaining until the next upgrade at the current timber rate, or null if not upgrading. */
  remainingTicks: number | null;
  free3x3: number;
  free5x5: number;
  nextNeedGrid: 3 | 5 | null;
  nextNeedTiles: number;
  timberBonus: number;
  fertilityBonus: number;
  downgrading: boolean;
  /** Veteran strength bonus currently granted to settlers/soldiers from this house. */
  veteranBonus: number;
  /** Maximum veteran strength bonus for this house level. */
  maxVeteranBonus: number;
  /** Ticks until the next +1 veteran strength tier, or null if at this level's cap. */
  nextVeteranTicks: number | null;
}

/** Count free flat tiles around (tx, tz) at the same height and compute the supported level. */
function landSupport(world: WorldState, ix: SimIndex, tx: number, tz: number): { level: number; free3x3: number; free5x5: number } {
  if (isRiverTile(world, tx, tz)) return { level: 0, free3x3: 0, free5x5: 0 };
  const h = flatHeight(world, ix, tx, tz);
  if (Number.isNaN(h)) return { level: 0, free3x3: 0, free5x5: 0 };
  const s = ix.size, gen = ix.flatGeneration;
  const { flatGen, flatH, houseCount, swampCount } = ix;
  const self = tz * s + tx;
  let in3 = 0, in5 = 0;
  for (let z = Math.max(0, tz - 2), z1 = Math.min(s - 1, tz + 2); z <= z1; z++) {
    const near3z = z >= tz - 1 && z <= tz + 1;
    for (let x = Math.max(0, tx - 2), x1 = Math.min(s - 1, tx + 2); x <= x1; x++) {
      const t = z * s + x;
      const fh = flatGen[t] === gen ? flatH[t]! : flatHeight(world, ix, x, z);
      if (fh !== h) continue;
      if (t !== self && (houseCount[t]! > 0 || swampCount[t]! > 0 || isRiverTile(world, x, z))) continue;
      in5++;
      if (near3z && x >= tx - 1 && x <= tx + 1) in3++;
    }
  }
  let level = 1;
  if (in5 >= PACING.castleFree5x5) level = Math.min(5, MAX_HOUSE_LEVEL);
  else if (in3 >= PACING.cottageFree3x3 && in5 >= PACING.manorFree5x5) level = Math.min(4, MAX_HOUSE_LEVEL);
  else if (in3 >= PACING.cottageFree3x3) level = 3;
  else if (in3 >= PACING.hutFree3x3) level = 2;
  return { level, free3x3: in3, free5x5: in5 };
}

/**
 * Inspect a house's level, occupants, upgrade countdown, and flat-land requirements without mutating state.
 */
export function houseUpgradeInfo(world: WorldState, house: House): HouseUpgradeInfo {
  const s = state(house);
  const lv = clampLevel(house.level);
  const tx = Math.floor(house.x), tz = Math.floor(house.z);
  const ix = syncIndex(world);
  beginFlatPass(ix);
  const sup = landSupport(world, ix, tx, tz);
  const timberBonus = timberMultiplier(world, tx, tz);
  const fertilityBonus = fertilityMultiplier(world, tx, tz);
  const upgrading = lv < MAX_HOUSE_LEVEL && sup.level > lv;
  const needTicks = lv < MAX_HOUSE_LEVEL ? PACING.upgradeTicks[lv + 1]! : 0;
  const progress = lv < MAX_HOUSE_LEVEL && needTicks > 0 ? Math.min(1, s.build / needTicks) : 0;
  const remainingTicks = upgrading
    ? Math.max(0, Math.ceil((needTicks - s.build) / Math.max(0.01, timberBonus)))
    : null;
  let nextNeedGrid: 3 | 5 | null = null;
  let nextNeedTiles = 0;
  if (lv === 1) { nextNeedGrid = 3; nextNeedTiles = PACING.hutFree3x3; }
  else if (lv === 2) { nextNeedGrid = 3; nextNeedTiles = PACING.cottageFree3x3; }
  else if (lv === 3) { nextNeedGrid = 5; nextNeedTiles = PACING.manorFree5x5; }
  else if (lv === 4) { nextNeedGrid = 5; nextNeedTiles = PACING.castleFree5x5; }
  const maxVeteranBonus = PACING.houseMaxBonus[lv] ?? 0;
  const veteranBonus = Math.min(maxVeteranBonus, Math.floor(s.age / PACING.houseVeteranTicks));
  const nextVeteranTicks = veteranBonus < maxVeteranBonus
    ? (veteranBonus + 1) * PACING.houseVeteranTicks - s.age
    : null;
  return {
    level: lv,
    maxLevel: MAX_HOUSE_LEVEL,
    supportedLevel: sup.level,
    population: Math.floor(s.pop),
    capacity: houseCapacity(lv),
    progress,
    remainingTicks,
    free3x3: sup.free3x3,
    free5x5: sup.free5x5,
    nextNeedGrid,
    nextNeedTiles,
    timberBonus,
    fertilityBonus,
    downgrading: sup.level < lv,
    veteranBonus,
    maxVeteranBonus,
    nextVeteranTicks,
  };
}

/** houseLevelFor against an index the caller has already synced. */
function levelFor(world: WorldState, ix: SimIndex, tx: number, tz: number): number {
  return landSupport(world, ix, tx, tz).level;
}

/**
 * Memo of levelFor for the walker pass of stepPeople (#114): siteStamp[t] === siteGen means siteLvl[t] is valid.
 * A new generation starts with each pass and whenever a walker founds a house or triggers a swamp in it.
 */
let siteGen = 0;
let siteStamp = new Int32Array(0);
let siteLvl = new Uint8Array(0);

/** Start a new site-level memo generation sized for `ix`. */
function newSitePass(ix: SimIndex): void {
  const n = ix.size * ix.size;
  if (siteStamp.length < n) { siteStamp = new Int32Array(n); siteLvl = new Uint8Array(n); siteGen = 0; }
  siteGen++;
}

/** levelFor, memoised for the current site pass (only call inside stepPeople's walker loop). */
function siteLevel(world: WorldState, ix: SimIndex, tx: number, tz: number): number {
  const t = tz * ix.size + tx;
  if (siteStamp[t] === siteGen) return siteLvl[t]!;
  const l = levelFor(world, ix, tx, tz);
  siteStamp[t] = siteGen; siteLvl[t] = l;
  return l;
}

const yardScratch: number[] = [];

/**
 * Houses that keep their 5x5 yard free of new houses: cottages and better, and any house whose land already
 * supports a manor or castle (so land the player flattened for a castle is not filled with tents).
 * Writes the yard coverage grid of the index; it stays fixed for the rest of the tick.
 */
function claimYards(world: WorldState, ix: SimIndex): void {
  yardScratch.length = 0;
  for (const h of world.houses) {
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    if (h.level >= PACING.yardFromLevel || levelFor(world, ix, tx, tz) >= 4) yardScratch.push(tz * ix.size + tx);
  }
  setYards(ix, yardScratch, HOUSE_YARD_RADIUS);
}

/** True when tile (tx, tz) is a direct approach tile at either end of an existing bridge. */
function isBridgeApproach(world: WorldState, tx: number, tz: number): boolean {
  return (
    bridgeAxisAt(world, tx - 1, tz) === 1 ||
    bridgeAxisAt(world, tx + 1, tz) === 1 ||
    bridgeAxisAt(world, tx, tz - 1) === 2 ||
    bridgeAxisAt(world, tx, tz + 1) === 2
  );
}

/**
 * A walker may found a house on (tx,tz): flat, no swamp, no river, no bridge approach, spaced from houses, outside
 * cottage yards, and no fire or ruin on the tile (#77).
 */
function canSettle(world: WorldState, ix: SimIndex, tx: number, tz: number): boolean {
  if (!inBounds(world, tx, tz) || Number.isNaN(flatHeight(world, ix, tx, tz)) || hasSwamp(ix, tx, tz) || isRiverTile(world, tx, tz)) return false;
  if (isBridgeApproach(world, tx, tz)) return false;
  if (ix.yardCover[tz * ix.size + tx]! > 0) return false;
  if (houseWithin(ix, tx, tz, MIN_HOUSE_SPACING - 1)) return false;
  return fireAt(world, tx, tz) === undefined;
}

/**
 * Cheap subset of canSettle for chooseStep's neighbour bonus (#114): flat, outside yards, spaced from houses.
 * Skips the swamp, river, bridge-approach and fire checks, which are rare and cost more per call.
 */
function siteFree(world: WorldState, ix: SimIndex, tx: number, tz: number): boolean {
  if (Number.isNaN(flatHeight(world, ix, tx, tz))) return false; // also false out of bounds
  return ix.yardCover[tz * ix.size + tx]! === 0 && !houseWithin(ix, tx, tz, MIN_HOUSE_SPACING - 1);
}

/** The fire or ruin on tile (tx, tz), if any (#77). Linear in fires, which are few. */
export function fireAt(world: WorldState, tx: number, tz: number): Fire | undefined {
  const fires = world.fires;
  if (!fires || fires.length === 0) return undefined;
  for (const f of fires) if (Math.floor(f.x) === tx && Math.floor(f.z) === tz) return f;
  return undefined;
}

/**
 * Set house `h` on fire (#77). It leaves `world.houses` at once (no people, mana, territory or growth from then on)
 * and becomes a stage-1 fire on its tile (`world.fires`). Its people split: floor(people x PACING.fireFleeShare)
 * flee as one walker (`walkerSpawned`, reason 'evict') on the nearest free land within HOUSE_EVICT_RADIUS, and the
 * rest die; with no land nearby all die. `byTribe` is the tribe whose siege burnt it, or null when fire spread to it.
 * Emits `houseIgnited`. Returns the fire, or null when `h` is not in `world.houses`.
 */
export function igniteHouse(world: WorldState, h: House, byTribe: TribeId | null): Fire | null {
  const i = world.houses.indexOf(h);
  if (i < 0) return null;
  const people = housePopulation(h);
  world.houses.splice(i, 1);
  const ix = syncIndex(world); // the house tile is free again; keep the people grid in step too
  const t = tileIndex(ix, h.x, h.z);
  if (t >= 0 && ix.tribeHouseCount[h.tribe * ix.size * ix.size + t]! > 0) ix.tribeHouseCount[h.tribe * ix.size * ix.size + t]!--;
  const stageTicks = PACING.fireStageTicks[1];
  const fire: Fire = { id: h.id, tribe: h.tribe, x: h.x, z: h.z, level: h.level, stage: 1, ticksLeft: stageTicks, stageTicks };
  (world.fires ??= []).push(fire);
  let fled = Math.min(MAX_STRENGTH, Math.floor(people * PACING.fireFleeShare));
  const spot = fled > 0 ? nearestLand(world, ix, Math.floor(h.x), Math.floor(h.z), HOUSE_EVICT_RADIUS) : null;
  if (!spot) fled = 0;
  emitEvent(world, {
    kind: 'houseIgnited', tick: world.tick, id: h.id, tribe: h.tribe, byTribe, x: h.x, z: h.z, level: h.level,
    died: people - fled, fled,
  });
  if (spot) {
    const w = addWalker(world, h.tribe, spot[0], spot[1], fled);
    moveWalkerTile(ix, w.tribe, -1, tileIndex(ix, w.x, w.z));
    emitEvent(world, { kind: 'walkerSpawned', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, strength: w.strength, reason: 'evict' });
  }
  return fire;
}

const DIRS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const targetScratch = new Int32Array(2);

/**
 * Per-ecology bank construction progress toward settler-built bridges. When hydrology is recomputed, progress is
 * kept on sites whose surroundings (river flow, flow direction, bridges and terrain within BRIDGE_SITE_RADIUS) are
 * unchanged and reset elsewhere (#62), so an edit far away doesn't wipe every bridge in progress.
 */
interface BridgeWorkStore {
  hydroVersion: number;
  work: Uint8Array;
  /** Snapshots taken at the last check, compared per site on the next hydroVersion change. */
  flow: Float32Array;
  flowDir: Int8Array;
  bridges: Uint8Array;
  heights: Float32Array;
}
const bridgeWorkMap = new WeakMap<NonNullable<WorldState['ecology']>, BridgeWorkStore>();
/** Chebyshev radius around a bank tile that covers every span findBridgeSpan can choose from it, plus its far bank. */
const BRIDGE_SITE_RADIUS = PACING.bridgeMaxSpan + 1;

function snapshotBridgeSites(world: WorldState, store: BridgeWorkStore): void {
  const eco = world.ecology!;
  store.flow.set(eco.flow);
  store.flowDir.set(eco.flowDir);
  if (eco.bridges && eco.bridges.length === store.bridges.length) store.bridges.set(eco.bridges);
  else store.bridges.fill(0);
  store.heights.set(world.terrain.heights);
}

/** True when the river, bridges or terrain around bank tile (bx, bz) differ from the store's snapshot. */
function bridgeSiteChanged(world: WorldState, store: BridgeWorkStore, bx: number, bz: number): boolean {
  const eco = world.ecology!;
  const size = eco.size, n = size + 1, r = BRIDGE_SITE_RADIUS;
  const bridges = eco.bridges && eco.bridges.length === store.bridges.length ? eco.bridges : null;
  const heights = world.terrain.heights;
  for (let z = Math.max(0, bz - r); z <= Math.min(size - 1, bz + r); z++)
    for (let x = Math.max(0, bx - r); x <= Math.min(size - 1, bx + r); x++) {
      const t = z * size + x;
      if (eco.flow[t] !== store.flow[t] || eco.flowDir[t] !== store.flowDir[t]) return true;
      if ((bridges ? bridges[t]! : 0) !== store.bridges[t]) return true;
    }
  for (let z = Math.max(0, bz - r); z <= Math.min(size, bz + r + 1); z++)
    for (let x = Math.max(0, bx - r); x <= Math.min(size, bx + r + 1); x++)
      if (heights[z * n + x] !== store.heights[z * n + x]) return true;
  return false;
}

function getBridgeWork(world: WorldState): Uint8Array | null {
  const eco = world.ecology;
  if (!eco) return null;
  let store = bridgeWorkMap.get(eco);
  const tiles = eco.size * eco.size;
  if (!store || store.work.length !== tiles || store.heights.length !== world.terrain.heights.length) {
    store = {
      hydroVersion: eco.hydroVersion, work: new Uint8Array(tiles), flow: new Float32Array(tiles),
      flowDir: new Int8Array(tiles), bridges: new Uint8Array(tiles), heights: new Float32Array(world.terrain.heights.length),
    };
    snapshotBridgeSites(world, store);
    bridgeWorkMap.set(eco, store);
  } else if (store.hydroVersion !== eco.hydroVersion) {
    store.hydroVersion = eco.hydroVersion;
    const work = store.work;
    for (let t = 0; t < tiles; t++) {
      if (work[t] === 0) continue;
      const x = t % eco.size;
      if (bridgeSiteChanged(world, store, x, (t - x) / eco.size)) work[t] = 0;
    }
    snapshotBridgeSites(world, store);
  }
  return store.work;
}

/** Bridge construction progress in [0, 1] worked from bank tile (tx, tz); 0 without ecology or work. */
export function bridgeProgress(world: WorldState, tx: number, tz: number): number {
  const work = getBridgeWork(world);
  if (!work || !inBounds(world, tx, tz)) return 0;
  return Math.min(1, work[tz * world.terrain.size + tx]! / PACING.bridgeBuildEffort);
}

/**
 * When a walker stands on a dry riverbank next to an impassable river span, contribute construction
 * work toward building a wooden bridge (#12). Marching squads push across blocked direct directions;
 * idle settlers occasionally build bridges so villages can naturally expand onto the opposite shore.
 * Returns true if the walker spent this move turn working on an unfinished bridge.
 */
function tryBuildBridge(world: WorldState, ix: SimIndex, w: Walker, tx: number, tz: number, rng: () => number): boolean {
  const eco = world.ecology;
  if (!eco) return false;
  const size = eco.size;
  if (isWater(world, tx, tz) || eco.flow[tz * size + tx]! > 0) return false;

  const pull = stanceGoal(world, ix, w, tx, tz);
  if (pull < 0) return false;
  const gx = targetScratch[0]!, gz = targetScratch[1]!;
  const curDist = pull > 0 ? Math.abs(gx - tx) + Math.abs(gz - tz) : 0;
  // If a marching walker already has a reasonably direct walkable route (via land or an existing bridge),
  // keep marching instead of stopping to build a redundant crossing.
  if (pull > 0 && curDist > PACING.attackAggroRadius) {
    const fd = tribeFlowDist(world, ix, w.tribe, stanceOf(world, w), gx, gz);
    const curFlow = fd[tz * size + tx]!;
    if (curFlow > 0 && curFlow <= curDist + 10) return false;
  }

  let chosenDir = -1;
  let chosenSpan: number[] | null = null;
  for (let d = 0; d < DIRS.length; d++) {
    const [dx, dz] = DIRS[d]!;
    const nx = tx + dx, nz = tz + dz;
    if (!isWaterBlocked(world, nx, nz)) continue;
    if (pull > 0) {
      const nd = Math.abs(targetScratch[0]! - nx) + Math.abs(targetScratch[1]! - nz);
      if (nd >= curDist) continue;
    }
    const span = findBridgeSpan(world, tx, tz, dx, dz);
    if (span) {
      const fx = tx + dx * (span.length + 1);
      const fz = tz + dz * (span.length + 1);
      if (hasHouse(ix, fx, fz)) continue; // don't build a bridge straight into a house wall
      chosenDir = d;
      chosenSpan = span;
      break;
    }
  }
  if (chosenDir < 0 || !chosenSpan) return false;

  // Marching walkers always work to cross; wandering settlers pitch in organically so bridges feel earned.
  if (pull === 0 && rng() >= 0.35) return false;

  const work = getBridgeWork(world);
  if (!work) return false;
  const bi = tz * size + tx;
  const contrib = Math.max(1, Math.min(4, w.strength));
  const next = Math.min(255, work[bi]! + contrib);
  work[bi] = next;

  if (next >= PACING.bridgeBuildEffort) {
    const [dx, dz] = DIRS[chosenDir]!;
    const axis: 1 | 2 = dx !== 0 ? 1 : 2;
    buildBridgeSpan(world, chosenSpan, axis);
    // Wear light road approaches on both banks so the crossing integrates with settlement paths.
    recordRoadStep(world, tx, tz);
    const fx = tx + dx * (chosenSpan.length + 1);
    const fz = tz + dz * (chosenSpan.length + 1);
    if (inBounds(world, fx, fz)) recordRoadStep(world, fx, fz);
    return false; // bridge is ready: allow the walker to step onto it immediately
  }
  return true; // stay on the bank while constructing
}

/**
 * Cached BFS distance fields for marching around rivers, lakes, houses, and across bridges (#12).
 * Each tribe keeps up to FLOW_FIELDS_PER_TRIBE fields keyed by goal (#60), so walkers with their own goals (Defend
 * hubs, Recall homes, intercept targets) share fields instead of rebuilding one full-map BFS per move. A field is
 * rebuilt when it is 20 ticks old or hydrology (bridges/rivers) changed; the least recently built one is replaced.
 */
interface TribeFlowField {
  tick: number;
  hydroVersion: number;
  stance: TribeStance;
  gx: number;
  gz: number;
  dist: Int16Array;
}
interface FlowFieldStore {
  size: number;
  queue: Int32Array;
  tribes: [TribeFlowField[], TribeFlowField[]];
}
const FLOW_FIELDS_PER_TRIBE = 8;
const FLOW_FIELD_MAX_AGE = 20;
const flowFieldMap = new WeakMap<WorldState, FlowFieldStore>();

function getFlowFieldStore(world: WorldState): FlowFieldStore {
  const size = world.terrain.size;
  let store = flowFieldMap.get(world);
  if (!store || store.size !== size) {
    store = { size, queue: new Int32Array(size * size), tribes: [[], []] };
    flowFieldMap.set(world, store);
  }
  return store;
}

/**
 * Return a BFS distance grid (Int16Array, -1 = unreachable) toward a marching goal of `tribe`:
 * - the goal tile (gx, gz): banner, rally/home hub, intercept target
 * - multi-source all enemy houses & walkers (attack without banner)
 */
function tribeFlowDist(world: WorldState, ix: SimIndex, tribe: TribeId, stance: TribeStance, gx: number, gz: number): Int16Array {
  const store = getFlowFieldStore(world);
  const fields = store.tribes[tribe]!;
  const hydroVer = world.ecology?.hydroVersion ?? 0;
  const banner = world.banners[tribe];
  const multiEnemy = stance === 'attack' && !banner;
  const keyX = multiEnemy ? -2 : gx;
  const keyZ = multiEnemy ? -2 : gz;
  let ff: TribeFlowField | undefined;
  for (const f of fields) if (f.stance === stance && f.gx === keyX && f.gz === keyZ) { ff = f; break; }
  if (ff && ff.hydroVersion === hydroVer && world.tick - ff.tick < FLOW_FIELD_MAX_AGE) return ff.dist;
  if (!ff) {
    if (fields.length < FLOW_FIELDS_PER_TRIBE) {
      ff = { tick: 0, hydroVersion: -1, stance, gx: keyX, gz: keyZ, dist: new Int16Array(store.size * store.size) };
      fields.push(ff);
    } else {
      ff = fields[0]!;
      for (const f of fields) if (f.tick < ff.tick) ff = f; // oldest build (first on ties): deterministic
    }
  }

  ff.tick = world.tick;
  ff.hydroVersion = hydroVer;
  ff.stance = stance;
  ff.gx = keyX;
  ff.gz = keyZ;

  const size = store.size;
  const dist = ff.dist;
  const queue = store.queue;
  dist.fill(-1);
  let head = 0, tail = 0;

  const seed = (sx: number, sz: number): void => {
    if (sx < 0 || sz < 0 || sx >= size || sz >= size) return;
    const si = sz * size + sx;
    if (dist[si] === 0) return;
    dist[si] = 0;
    queue[tail++] = si;
  };

  if (multiEnemy) {
    for (const h of world.houses) if (h.tribe !== tribe) seed(Math.floor(h.x), Math.floor(h.z));
    for (const o of world.walkers) if (o.tribe !== tribe) seed(Math.floor(o.x), Math.floor(o.z));
  } else {
    seed(gx, gz);
  }

  while (head < tail) {
    const ci = queue[head++]!;
    const cx = ci % size, cz = (ci - cx) / size;
    const nextD = dist[ci]! + 1;
    for (let d = 0; d < DIRS.length; d++) {
      const nx = cx + DIRS[d]![0], nz = cz + DIRS[d]![1];
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      const ni = nz * size + nx;
      if (dist[ni]! >= 0) continue;
      if (isWater(world, nx, nz) || isWaterBlocked(world, nx, nz) || hasHouse(ix, nx, nz)) continue;
      if (swampAtIx(world, ix, nx, nz)?.tribe === tribe) continue;
      dist[ni] = nextD;
      queue[tail++] = ni;
    }
  }
  return dist;
}

/** Effective combat power including high-ground modifier (dh = myHeight - enemyHeight). */
export function combatPower(strength: number, dh: number): number {
  const bonus = Math.max(-0.25, Math.min(0.5, dh * PACING.highGroundBonus));
  return strength * (1 + bonus);
}

/**
 * Nearest enemy walker or house to (tx, tz) within `maxDist` Manhattan tiles, optionally constrained
 * to lie within `leashDist` of anchor `(anchorX, anchorZ)`. Writes coordinates to `targetScratch` and
 * returns the Manhattan distance, or Infinity when none is in range. Walkers take priority over houses
 * at equal distance so defenders intercept raiders first. Uses the people grids (#60), so it is only valid
 * inside the stepPeople walker pass.
 */
function findNearbyEnemy(
  ix: SimIndex,
  tribe: TribeId,
  tx: number,
  tz: number,
  maxDist: number,
  anchorX = -1,
  anchorZ = -1,
  leashDist = Infinity,
): number {
  const enemy: TribeId = tribe === 0 ? 1 : 0;
  return nearestPeopleTile(ix, enemy, tx, tz, maxDist, anchorX, anchorZ, leashDist, targetScratch);
}

/** Nearest enemy walker or house anywhere (walkers first on ties), written to `targetScratch`; false when none. */
function nearestEnemyAnywhere(world: WorldState, tribe: TribeId, tx: number, tz: number): boolean {
  let bestDist = Infinity, ex = -1, ez = -1;
  for (const o of world.walkers) {
    if (o.tribe === tribe) continue;
    const ox = Math.floor(o.x), oz = Math.floor(o.z);
    const d = Math.abs(ox - tx) + Math.abs(oz - tz);
    if (d < bestDist) { bestDist = d; ex = ox; ez = oz; }
  }
  for (const h of world.houses) {
    if (h.tribe === tribe) continue;
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    const d = Math.abs(hx - tx) + Math.abs(hz - tz);
    if (d < bestDist) { bestDist = d; ex = hx; ez = hz; }
  }
  if (ex < 0) return false;
  targetScratch[0] = ex; targetScratch[1] = ez;
  return true;
}

/** Highest-level friendly house (tie-broken by nearest to tx, tz), or null if the tribe has no houses. */
function homeHub(world: WorldState, tribe: TribeId, tx: number, tz: number): [number, number] | null {
  let bestLevel = -1, bestDist = Infinity, hxBest = -1, hzBest = -1;
  for (const h of world.houses) {
    if (h.tribe !== tribe) continue;
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    const d = Math.abs(hx - tx) + Math.abs(hz - tz);
    if (h.level > bestLevel || (h.level === bestLevel && d < bestDist)) {
      bestLevel = h.level; bestDist = d; hxBest = hx; hzBest = hz;
    }
  }
  return hxBest >= 0 ? [hxBest, hzBest] : null;
}

/** Rally point of a Defend ('gather') order: the tribe's banner, else its home hub nearest (tx, tz); null if none. */
function defendAnchor(world: WorldState, tribe: TribeId, tx: number, tz: number): [number, number] | null {
  const banner = world.banners[tribe];
  return banner ? [banner.x, banner.z] : homeHub(world, tribe, tx, tz);
}

/**
 * True when an enemy walker stands on or orthogonally next to (tx, tz): the walker stands and fights instead of
 * wandering off or settling mid-fight. People grids (#60).
 */
function enemyWalkerAdjacent(ix: SimIndex, tribe: TribeId, tx: number, tz: number): boolean {
  return walkerAdjacent(ix, tribe === 0 ? 1 : 0, tx, tz);
}

/**
 * Nearest active village alarm of `tribe` within PACING.alarmRadius (Manhattan) of (tx, tz) that the walker can reach
 * and hasn't arrived at yet (more than 1 tile away). Writes the alarm tile to `targetScratch`; false when none.
 */
function alarmTarget(world: WorldState, ix: SimIndex, tribe: TribeId, tx: number, tz: number): boolean {
  const alarms = activeAlarms(world, tribe);
  let best = Infinity, bx = -1, bz = -1;
  for (const a of alarms) {
    const d = Math.abs(a.x - tx) + Math.abs(a.z - tz);
    if (d <= 1 || d > PACING.alarmRadius || d >= best) continue;
    if (!canReach(world, ix, tribe, tx, tz, a.x, a.z)) continue;
    best = d; bx = a.x; bz = a.z;
  }
  if (bx < 0) return false;
  targetScratch[0] = bx; targetScratch[1] = bz;
  return true;
}

/** True when tile (tx, tz) is within `radius` Manhattan tiles of any house belonging to `tribe`. */
function nearOwnHouse(world: WorldState, tribe: TribeId, tx: number, tz: number, radius: number): boolean {
  for (const h of world.houses) {
    if (h.tribe !== tribe) continue;
    if (Math.abs(Math.floor(h.x) - tx) + Math.abs(Math.floor(h.z) - tz) <= radius) return true;
  }
  return false;
}

/** True when `w` is actively recalling back to its home settlement after a Recall Home order. */
function isRecallingHome(world: WorldState, w: Walker, tx: number, tz: number): boolean {
  if (world.stances[w.tribe] !== 'settle' || world.banners[w.tribe] !== null) return false;
  if (world.tick >= aiMemory(world).recallUntil[w.tribe]!) return false;
  if (!world.houses.some((h) => h.tribe === w.tribe)) return false;
  return !nearOwnHouse(world, w.tribe, tx, tz, PACING.recallHomeRadius);
}

/** Identity of a banner position, so walkers remember which Expand banner they gave up on (#63). */
const bannerKey = (b: { x: number; z: number }) => b.z * 65536 + b.x;

/**
 * True when `w` should head toward its tribe's Expand banner (`settle` + banner) to found a new village: a pioneer
 * (released by a house, or a walker drafted by `recruitPioneers`), or any walker while the tribe has at most
 * expandMinPioneers walkers out. Walkers that gave up on this banner (unreachable, #63) are never pioneers.
 */
function isExpandPioneer(world: WorldState, w: Walker): boolean {
  const banner = world.banners[w.tribe];
  if (world.stances[w.tribe] !== 'settle' || banner === null) return false;
  if ((w as WalkerState).gaveUpOn === bannerKey(banner)) return false;
  if (isPioneer(w)) return true;
  return tribeWalkersOut(world, w.tribe) <= PACING.expandMinPioneers;
}

/** Walkers of `tribe` out of houses (memoised per tick: called once per walker). */
function tribeWalkersOut(world: WorldState, tribe: TribeId): number {
  if (walkersOutMemo.world !== world || walkersOutMemo.tick !== world.tick || walkersOutMemo.len !== world.walkers.length) {
    walkersOutMemo.world = world; walkersOutMemo.tick = world.tick; walkersOutMemo.len = world.walkers.length;
    walkersOutMemo.n[0] = 0; walkersOutMemo.n[1] = 0;
    for (const k of world.walkers) walkersOutMemo.n[k.tribe]++;
  }
  return walkersOutMemo.n[tribe]!;
}
const walkersOutMemo = { world: null as WorldState | null, tick: -1, len: -1, n: [0, 0] as [number, number] };

/**
 * Expand order (#63): flag walkers already out as pioneers (array order) until the tribe has expandMaxPioneers of
 * them; houses release more pioneers only while it has fewer. Pioneer flags are dropped when the order ends.
 */
function recruitPioneers(world: WorldState): void {
  for (const tribe of [0, 1] as const) {
    const banner = world.banners[tribe];
    if (world.stances[tribe] !== 'settle' || banner === null) continue;
    const key = bannerKey(banner);
    let count = 0;
    for (const w of world.walkers) if (w.tribe === tribe && isPioneer(w)) count++;
    for (const w of world.walkers) {
      if (count >= PACING.expandMaxPioneers) break;
      if (w.tribe !== tribe || isPioneer(w) || (w as WalkerState).gaveUpOn === key) continue;
      (w as WalkerState).pioneer = true;
      count++;
    }
  }
}

/**
 * Per-tribe walkable regions (#63): tiles connected by walker steps (same passability as the flow fields) share a
 * label, so "can this walker reach that goal" is a label comparison instead of a BFS per goal. Rebuilt when
 * hydrology changes or every FLOW_FIELD_MAX_AGE ticks (houses block tiles).
 */
interface RegionStore {
  size: number;
  tick: [number, number];
  hydroVersion: [number, number];
  labels: [Int32Array, Int32Array];
  queue: Int32Array;
}
const regionMap = new WeakMap<WorldState, RegionStore>();

function tribeRegions(world: WorldState, ix: SimIndex, tribe: TribeId): Int32Array {
  const size = world.terrain.size;
  let store = regionMap.get(world);
  if (!store || store.size !== size) {
    const tiles = size * size;
    store = { size, tick: [-9999, -9999], hydroVersion: [-1, -1], labels: [new Int32Array(tiles), new Int32Array(tiles)], queue: new Int32Array(tiles) };
    regionMap.set(world, store);
  }
  const hydroVer = world.ecology?.hydroVersion ?? 0;
  const labels = store.labels[tribe];
  if (store.hydroVersion[tribe] === hydroVer && world.tick - store.tick[tribe] < FLOW_FIELD_MAX_AGE) return labels;
  store.hydroVersion[tribe] = hydroVer;
  store.tick[tribe] = world.tick;
  const passable = (x: number, z: number) =>
    !isWater(world, x, z) && !isWaterBlocked(world, x, z) && !hasHouse(ix, x, z) && swampAtIx(world, ix, x, z)?.tribe !== tribe;
  labels.fill(-1);
  const queue = store.queue;
  let next = 0;
  for (let start = 0; start < size * size; start++) {
    if (labels[start] !== -1) continue;
    const sx = start % size, sz = (start - sx) / size;
    if (!passable(sx, sz)) { labels[start] = -2; continue; }
    const id = next++;
    labels[start] = id;
    let head = 0, tail = 0;
    queue[tail++] = start;
    while (head < tail) {
      const ci = queue[head++]!;
      const cx = ci % size, cz = (ci - cx) / size;
      for (let d = 0; d < DIRS.length; d++) {
        const nx = cx + DIRS[d]![0], nz = cz + DIRS[d]![1];
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
        const ni = nz * size + nx;
        if (labels[ni] !== -1) continue;
        if (!passable(nx, nz)) { labels[ni] = -2; continue; }
        labels[ni] = id;
        queue[tail++] = ni;
      }
    }
  }
  return labels;
}

/**
 * True when a walker of `tribe` on (ax, az) can walk to (or next to) tile (bx, bz). Blocked tiles (the walker's own
 * house tile, the goal house) count through their orthogonal neighbours.
 */
function canReach(world: WorldState, ix: SimIndex, tribe: TribeId, ax: number, az: number, bx: number, bz: number): boolean {
  const labels = tribeRegions(world, ix, tribe);
  const size = world.terrain.size;
  const at = (x: number, z: number) => (x < 0 || z < 0 || x >= size || z >= size ? -2 : labels[z * size + x]!);
  for (let i = 0; i < 5; i++) {
    const la = i === 0 ? at(ax, az) : at(ax + DIRS[i - 1]![0], az + DIRS[i - 1]![1]);
    if (la < 0) continue;
    for (let j = 0; j < 5; j++) {
      const lb = j === 0 ? at(bx, bz) : at(bx + DIRS[j - 1]![0], bz + DIRS[j - 1]![1]);
      if (lb === la) return true;
    }
  }
  return false;
}

/** True when a bridge could be built from bank (tx, tz) in a direction that brings the walker closer to (gx, gz). */
function canBridgeToward(world: WorldState, tx: number, tz: number, gx: number, gz: number): boolean {
  const cur = Math.abs(gx - tx) + Math.abs(gz - tz);
  for (const [dx, dz] of DIRS) {
    if (Math.abs(gx - tx - dx) + Math.abs(gz - tz - dz) >= cur) continue;
    if (isWaterBlocked(world, tx + dx, tz + dz) && findBridgeSpan(world, tx, tz, dx, dz)) return true;
  }
  return false;
}

/**
 * #63: a pioneer that can't reach its Expand banner (another landmass, a lake, or a river it can't bridge from where
 * it stands) gives up: it drops the pioneer flag, remembers the banner, and settles normally. Returns true if so.
 */
function abandonUnreachableExpand(world: WorldState, ix: SimIndex, w: Walker, tx: number, tz: number): boolean {
  const banner = world.banners[w.tribe];
  if (!banner || !isExpandPioneer(world, w)) return false;
  if (canReach(world, ix, w.tribe, tx, tz, banner.x, banner.z)) return false;
  if (canBridgeToward(world, tx, tz, banner.x, banner.z)) return false; // it can build its way across from here
  // Not yet at the water's edge: keep walking toward the banner until it is.
  const cur = Math.abs(banner.x - tx) + Math.abs(banner.z - tz);
  for (const [dx, dz] of DIRS) {
    const nx = tx + dx, nz = tz + dz;
    if (Math.abs(banner.x - nx) + Math.abs(banner.z - nz) >= cur) continue;
    if (inBounds(world, nx, nz) && !isWater(world, nx, nz) && !isWaterBlocked(world, nx, nz) && !hasHouse(ix, nx, nz)) return false;
  }
  (w as WalkerState).pioneer = false;
  (w as WalkerState).gaveUpOn = bannerKey(banner);
  return true;
}

/**
 * Find the directional goal tile for walker `w` under its tribe's current stance.
 * Writes [x, z] into `targetScratch` and returns a pull weight (> 0), 0 for no goal,
 * or -1 when the walker should hold position (engaged in combat/raid or rallied at banner).
 */
function stanceGoal(world: WorldState, ix: SimIndex, w: Walker, tx: number, tz: number): number {
  // The settle check, tryBuildBridge and chooseStep all ask on the same tick; nothing this walker sees moves in
  // between, so reuse the answer. hydroVersion is part of the key: a bridge finished mid-tick changes reachability.
  const hydro = world.ecology?.hydroVersion ?? 0;
  if (goalMemo.world === world && goalMemo.id === w.id && goalMemo.tick === world.tick && goalMemo.tx === tx && goalMemo.tz === tz &&
    goalMemo.hydro === hydro) {
    targetScratch[0] = goalMemo.gx; targetScratch[1] = goalMemo.gz;
    goalFighting = goalMemo.fighting;
    return goalMemo.pull;
  }
  goalFighting = false;
  const pull = computeStanceGoal(world, ix, w, tx, tz);
  goalMemo.world = world; goalMemo.id = w.id; goalMemo.tick = world.tick; goalMemo.tx = tx; goalMemo.tz = tz; goalMemo.hydro = hydro;
  goalMemo.pull = pull; goalMemo.gx = targetScratch[0]!; goalMemo.gz = targetScratch[1]!; goalMemo.fighting = goalFighting;
  return pull;
}

const goalMemo = {
  world: null as WorldState | null, id: -1, tick: -1, tx: -1, tz: -1, hydro: -1, pull: 0, gx: 0, gz: 0, fighting: false,
};
/**
 * Set by the last `stanceGoal` call: true when a settler's goal is a fight (an adjacent enemy, an enemy within
 * settleAggroRadius, or a village alarm). Fighting settlers march at the faster cadence and don't settle.
 */
let goalFighting = false;

function computeStanceGoal(world: WorldState, ix: SimIndex, w: Walker, tx: number, tz: number): number {
  const stance = stanceOf(world, w);
  const banner = world.banners[w.tribe];
  if (stance === 'settle') {
    // Every walker stands and fights an enemy walker next to it, recalling walkers included.
    if (enemyWalkerAdjacent(ix, w.tribe, tx, tz)) { goalFighting = true; return -1; }
    // Recall Home: call distant settlers/troops back to their home village without settling mid-map.
    if (isRecallingHome(world, w, tx, tz)) {
      const home = homeHub(world, w.tribe, tx, tz);
      if (home) {
        targetScratch[0] = home[0];
        targetScratch[1] = home[1];
        return 3.2;
      }
    }
    // Settlers (Expand pioneers too) engage enemy walkers and raid enemy houses within settleAggroRadius, anywhere.
    const ed = findNearbyEnemy(ix, w.tribe, tx, tz, PACING.settleAggroRadius);
    if (ed <= 1) { goalFighting = true; return -1; } // next to an enemy house: hold and raid it
    if (ed <= PACING.settleAggroRadius && canReach(world, ix, w.tribe, tx, tz, targetScratch[0]!, targetScratch[1]!)) {
      goalFighting = true;
      return 2.8;
    }
    // Village alarm: answer an enemy attack on a nearby house or settler of this tribe.
    if (alarmTarget(world, ix, w.tribe, tx, tz)) { goalFighting = true; return 3.0; }
    // Expand Village (`settle` + banner): pioneer subset marches to the clicked location to found a new village.
    if (!banner || world.stances[w.tribe] !== 'settle') return 0;
    if (!isExpandPioneer(world, w)) return 0;
    targetScratch[0] = banner.x;
    targetScratch[1] = banner.z;
    const bd = Math.abs(banner.x - tx) + Math.abs(banner.z - tz);
    return bd > PACING.expandSettleRadius ? 2.8 : 1.1;
  }
  if (stance === 'gather') {
    // Defend stance (#48): rally & merge at the banner (or strongest house), and sally out to intercept
    // enemies threatening the defended area within defendAggroRadius / defendLeashRadius.
    const anchor = defendAnchor(world, w.tribe, tx, tz);
    const gx = anchor ? anchor[0] : -1, gz = anchor ? anchor[1] : -1;
    const ed = findNearbyEnemy(
      ix, w.tribe, tx, tz, PACING.defendAggroRadius,
      gx, gz, gx >= 0 ? PACING.defendLeashRadius : Infinity,
    );
    if (ed <= 1) return -1; // adjacent to attacker: hold and fight
    // Intercept an attacker only when it can be reached (#63); otherwise regroup at the rally point.
    if (ed <= PACING.defendAggroRadius && canReach(world, ix, w.tribe, tx, tz, targetScratch[0]!, targetScratch[1]!)) return 3.4;
    if (gx < 0) return 0;
    if (Math.abs(gx - tx) + Math.abs(gz - tz) <= 1) return -1; // arrived at defend rally point
    targetScratch[0] = gx; targetScratch[1] = gz;
    return 3.2;
  }
  // stance === 'attack': mass assault — engage nearby enemies within aggro radius; otherwise march decisively
  // to the tribe's Attack Banner (if placed), or seek the nearest enemy on the map once near the banner.
  const near = findNearbyEnemy(ix, w.tribe, tx, tz, PACING.attackAggroRadius);
  if (near <= 1) return -1; // already adjacent/on top of enemy: hold and fight
  if (near <= PACING.attackAggroRadius) return 3.4;
  if (banner) {
    const bd = Math.abs(banner.x - tx) + Math.abs(banner.z - tz);
    if (bd > 2) {
      targetScratch[0] = banner.x; targetScratch[1] = banner.z;
      return 3.4;
    }
    if (nearestEnemyAnywhere(world, w.tribe, tx, tz)) return 3.2;
    if (bd <= 1) return -1;
    targetScratch[0] = banner.x; targetScratch[1] = banner.z;
    return 2.4;
  }
  if (nearestEnemyAnywhere(world, w.tribe, tx, tz)) return 3.2;
  return 0;
}

/**
 * Pick the neighbouring tile with the best score (free building site, then flat land, plus stance/banner pull)
 * plus rng noise. Never steps onto water, houses, or the walker's own tribe's swamps. Enemy swamps are not seen.
 * Returns the chosen direction index into DIRS, or -1 if no step is possible.
 */
function chooseStep(world: WorldState, ix: SimIndex, w: Walker, tx: number, tz: number, rng: () => number): number {
  const pull = stanceGoal(world, ix, w, tx, tz);
  if (pull < 0) return -1;
  const stance = stanceOf(world, w);
  const noiseScale = stance === 'settle' && pull < 2.0 ? 1.5 : 0.45;
  const gx = targetScratch[0]!, gz = targetScratch[1]!;
  const curMan = pull > 0 ? Math.abs(gx - tx) + Math.abs(gz - tz) : 0;
  // Use cached BFS flow field when marching toward a distant goal so walkers smoothly navigate
  // around lakes, river bends, and houses, and funnel across bridges without oscillating (#12).
  let flowDist: Int16Array | null = null;
  let curFlow = -1;
  if (pull > 0 && curMan > PACING.attackAggroRadius) {
    const fd = tribeFlowDist(world, ix, w.tribe, stance, gx, gz);
    const d0 = fd[tz * ix.size + tx]!;
    if (d0 > 0) { flowDist = fd; curFlow = d0; }
  }
  const curH = stance === 'attack' ? world.terrain.heightAt(tx, tz) : 0;
  let best = -1;
  let bestScore = -Infinity;
  for (let d = 0; d < DIRS.length; d++) {
    const [dx, dz] = DIRS[d]!;
    const nx = tx + dx, nz = tz + dz;
    let score = rng() * noiseScale; // always consume rng once per candidate => deterministic
    if (!inBounds(world, nx, nz) || hasHouse(ix, nx, nz) || isWater(world, nx, nz)) continue;
    if (isWaterBlocked(world, nx, nz)) continue;
    if (swampAtIx(world, ix, nx, nz)?.tribe === w.tribe) continue;
    if (stance === 'settle') {
      // Flat land only attracts where a house could go (#114): a flat area with no free site left (yards, spacing,
      // fires) scores like any other ground, so settlers drift off it toward free land instead of pacing on it.
      // A building site scores by the level its land supports, so walkers prefer land with room to grow.
      if (canSettle(world, ix, nx, nz)) score += PACING.settleSiteScore[siteLevel(world, ix, nx, nz)]!;
      // Bonus for free flat sites next to the target: drifts toward larger free areas.
      for (const [ex, ez] of DIRS) if (siteFree(world, ix, nx + ex, nz + ez)) score += 0.4;
      // Gentle attraction to fertile/moist soil near rivers.
      if (world.ecology) score += world.ecology.moisture[nz * ix.size + nx]! * 0.45;
    } else if (stance === 'attack') {
      // Slight tactical preference for higher ground while advancing.
      if (world.terrain.heightAt(nx, nz) > curH) score += 0.25;
    }
    if (isRoadTile(world, nx, nz)) score += 0.35;
    if (pull > 0) {
      if (flowDist) {
        const nf = flowDist[nz * ix.size + nx]!;
        if (nf >= 0 && nf < curFlow) score += pull;
        else if (nf < 0 || nf > curFlow) score -= pull * 0.55;
      } else {
        const nd = Math.abs(gx - nx) + Math.abs(gz - nz);
        if (nd < curMan) score += pull;
        else if (nd > curMan) score -= pull * 0.55;
      }
    } else if (isBridgeTile(world, nx, nz)) {
      score += 0.45;
    }
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

/**
 * Release `popOut` people from a house as one walker on its tile (they step off on their next move).
 * Veteran training adds a combat-only bonus (#58: fighting strength capped at MAX_STRENGTH, no extra people), and
 * Level 5 Castles spawn armed soldiers. Returns the walker's people (strength).
 */
function release(world: WorldState, h: HouseState, popOut: number, raider = false, pioneer = false): number {
  h.pop -= popOut;
  const strength = popOut;
  const w = addWalker(world, h.tribe, Math.floor(h.x), Math.floor(h.z), strength);
  setVeteran(w, houseStrengthBonus(h));
  if (raider) (w as WalkerState).raider = true;
  if (pioneer) (w as WalkerState).pioneer = true;
  if (h.level >= MAX_HOUSE_LEVEL) (w as WalkerState).soldier = true;
  emitEvent(world, { kind: 'walkerSpawned', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, strength: w.strength, reason: 'release' });
  return strength;
}

const tribeHouseScratch: [number, number] = [0, 0];

/** Advance all people by one tick. */
export function stepPeople(world: WorldState, rng: () => number): void {
  removeInvalidHouses(world); // also syncs the spatial index
  recruitRaiders(world);
  recruitPioneers(world);
  const ix = peekIndex(world);
  beginFlatPass(ix); // terrain is fixed for the rest of this call
  claimYards(world, ix);
  // People grids for the enemy lookups of this walker pass (#60), kept current as walkers move, die or settle.
  indexPeople(ix, world);
  const leaveGrid = (k: Walker) => moveWalkerTile(ix, k.tribe, tileIndex(ix, k.x, k.z), -1);

  const tribeHouses = tribeHouseScratch;
  tribeHouses[0] = 0; tribeHouses[1] = 0;
  for (const h of world.houses) tribeHouses[h.tribe]!++;
  newSitePass(ix);
  // 1. Walkers: drown, settle, or wander. Dead walkers are flagged by array index and compacted after.
  const walkers = world.walkers;
  const n = walkers.length;
  const dead = removeMarks(ix, n);
  let anyDead = false;
  for (let i = 0; i < n; i++) {
    const w = walkers[i]!;
    let tx = Math.floor(w.x), tz = Math.floor(w.z);
    if (!inBounds(world, tx, tz) || isWater(world, tx, tz)) {
      leaveGrid(w);
      dead[i] = 1; anyDead = true;
      emitEvent(world, { kind: 'walkerDied', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, cause: 'drown' });
      continue;
    } // drown
    if (isWaterBlocked(world, tx, tz)) {
      // Stranded (#59): a lake or deep river formed under the walker (or its bridge washed away). It wades to the
      // nearest dry tile within strandedRescueRadius, or drowns when there is none.
      const spot = nearestLand(world, ix, tx, tz, PACING.strandedRescueRadius);
      if (!spot) {
        leaveGrid(w);
        dead[i] = 1; anyDead = true;
        emitEvent(world, { kind: 'walkerDied', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, cause: 'drown' });
        continue;
      }
      const from = tileIndex(ix, w.x, w.z);
      tx = spot[0]; tz = spot[1]; w.x = tx + 0.5; w.z = tz + 0.5;
      moveWalkerTile(ix, w.tribe, from, tileIndex(ix, w.x, w.z));
    }
    if (triggerSwamp(world, ix, w, tx, tz)) { leaveGrid(w); dead[i] = 1; anyDead = true; siteGen++; continue; }
    const stance = stanceOf(world, w);
    if (stance !== 'attack' && (w as WalkerState).raider) (w as WalkerState).raider = false; // the wave is over
    if (stance !== 'settle' || world.banners[w.tribe] === null) {
      if ((w as WalkerState).pioneer) (w as WalkerState).pioneer = false;
      if ((w as WalkerState).gaveUpOn !== undefined) delete (w as WalkerState).gaveUpOn;
    } else if ((world.tick + w.id) % PACING.walkerMoveTicks === 0) {
      abandonUnreachableExpand(world, ix, w, tx, tz);
    }
    // A settler whose goal is a fight (enemy next to it or in settleAggroRadius, or a village alarm) doesn't settle.
    const fighting = stance === 'settle' && (stanceGoal(world, ix, w, tx, tz), goalFighting);
    const recalling = stance === 'settle' && isRecallingHome(world, w, tx, tz);
    const expBanner = stance === 'settle' && world.stances[w.tribe] === 'settle' ? world.banners[w.tribe] : null;
    const expandingAway = expBanner !== null && isExpandPioneer(world, w) &&
      Math.abs(expBanner.x - tx) + Math.abs(expBanner.z - tz) > PACING.expandSettleRadius;
    const seeking = stance === 'settle' && !fighting && !recalling && !expandingAway;
    if (seeking && canSettle(world, ix, tx, tz)) {
      // On a building site: settle with settleChance scaled by the level the land supports (#114), less so while the
      // tribe is young. A walker waits on a site with the full chance and walks on from a cramped one when the roll fails.
      // Expand pioneers at their banner (seeking implies within expandSettleRadius) aren't choosy: the player asked
      // for a village there.
      const owned = tribeHouses[w.tribe]!;
      const young = owned < PACING.settleChoosyHouses ? 1 - owned / PACING.settleChoosyHouses : 0;
      const base = PACING.settleSiteChance[siteLevel(world, ix, tx, tz)]!;
      const siteChance = expBanner !== null && isExpandPioneer(world, w) ? 1 : base + (1 - base) * young;
      if (rng() < PACING.settleChance * siteChance) {
        tribeHouses[w.tribe]!++;
        siteGen++; // the new house changes the land support around it
        const pop = Math.min(w.strength, houseCapacity(1));
        const h: HouseState = { id: allocId(world), tribe: w.tribe, x: tx + 0.5, z: tz + 0.5, level: 1, pop, build: 0, decay: 0, age: 0 };
        world.houses.push(h);
        addHouseTile(ix, h.x, h.z);
        addTribeHouseTile(ix, h.tribe, tileIndex(ix, h.x, h.z));
        emitEvent(world, { kind: 'houseBuilt', tick: world.tick, id: h.id, tribe: h.tribe, x: h.x, z: h.z, level: h.level });
        w.strength -= pop; // people beyond the tent's capacity keep walking
        setVeteran(w, 0); // the veteran bonus is combat-only and ends when the walker settles (#58)
        if (w.strength <= 0) { leaveGrid(w); dead[i] = 1; anyDead = true; }
        continue;
      }
      if (siteChance >= 1) continue; // wait on a roomy site
    }
    const baseMovePeriod = seeking ? PACING.walkerMoveTicks : PACING.marchMoveTicks;
    const movePeriod = isRoadTile(world, tx, tz) ? Math.max(4, Math.round(baseMovePeriod * 0.75)) : baseMovePeriod;
    if ((world.tick + w.id) % movePeriod !== 0) continue;
    if (tryBuildBridge(world, ix, w, tx, tz, rng)) continue;
    const d = chooseStep(world, ix, w, tx, tz, rng);
    if (d >= 0) {
      const from = tileIndex(ix, w.x, w.z);
      tx += DIRS[d]![0]; tz += DIRS[d]![1]; w.x = tx + 0.5; w.z = tz + 0.5;
      moveWalkerTile(ix, w.tribe, from, tileIndex(ix, w.x, w.z));
      recordRoadStep(world, tx, tz);
      if (triggerSwamp(world, ix, w, tx, tz)) { leaveGrid(w); dead[i] = 1; anyDead = true; siteGen++; }
    }
  }
  if (anyDead) compactMarked(walkers, dead);

  // 2. Merge: same-tribe walkers sharing a tile combine strength (probabilistic, capped).
  // Per tribe and tile, mergeSlot holds the first unmerged walker; generation stamps avoid clearing the grid.
  const gen = ++ix.mergeGeneration;
  const tiles = ix.size * ix.size;
  const merged = removeMarks(ix, walkers.length);
  let anyMerged = false;
  for (let i = 0; i < walkers.length; i++) {
    const w = walkers[i]!;
    if (w.strength >= MAX_STRENGTH) continue; // full-strength walkers don't block smaller ones from merging
    const t = tileIndexOf(ix, w);
    if (t < 0) continue; // unreachable: off-grid walkers drowned in step 1
    const slot = w.tribe * tiles + t;
    const other = ix.mergeGen[slot] === gen ? walkers[ix.mergeSlot[slot]!]! : undefined;
    const chance = stanceOf(world, w) === 'gather' ? PACING.gatherMergeChance : PACING.mergeChance;
    if (other && other.strength + w.strength <= MAX_STRENGTH && rng() < chance) {
      other.strength += w.strength;
      setVeteran(other, Math.max(walkerVeteranBonus(other), walkerVeteranBonus(w))); // bonuses don't stack (#58)
      if (isSoldier(w)) (other as WalkerState).soldier = true;
      merged[i] = 1; anyMerged = true;
      emitEvent(world, { kind: 'walkerMerged', tick: world.tick, survivorId: other.id, absorbedId: w.id, tribe: w.tribe, x: other.x, z: other.z, strength: other.strength });
    } else if (!other) { ix.mergeGen[slot] = gen; ix.mergeSlot[slot] = i; }
  }
  if (anyMerged) compactMarked(walkers, merged);

  // 2b. Walker vs. Walker melee combat (with high-ground bonus).
  if (world.tick % PACING.combatPeriodTicks === 0 && walkers.length >= 2) {
    stepWalkerCombat(world, ix, rng);
  }

  // 2c. Walker vs. Enemy House raiding & burning (#77).
  if (world.tick % PACING.raidPeriodTicks === 0 && walkers.length > 0 && world.houses.length > 0) {
    stepHouseRaids(world, ix, rng);
  }

  // 2d. Populous-style friendly house consolidation (#54): on a flat 5x5 plateau, a Cottage/Manor hub
  // absorbs crowding friendly houses inside its 5x5 yard so settlements naturally grow into Castles.
  if (world.tick > 0 && world.tick % PACING.houseMergePeriodTicks === 0 && world.houses.length >= 2) {
    stepHouseConsolidation(world, ix);
  }

  // 3. Houses: upgrade/downgrade toward what the land supports, grow, release walkers when full.
  // Muster accounting. Under an Attack order a partial-wave tribe drafts against its wave budget (see
  // recruitRaiders); otherwise every walker out counts against musterMaxWalkers and musterShare.
  let out0 = 0, out1 = 0;
  const fighters: [number, number] = [0, 0];
  const fighterStrength: [number, number] = [0, 0];
  const people: [number, number] = [0, 0];
  const pioneersOut: [number, number] = [0, 0];
  for (const w of walkers) {
    if (w.tribe === 0) out0++; else out1++;
    people[w.tribe] += w.strength;
    fighters[w.tribe]++; fighterStrength[w.tribe] += w.strength;
    if (isExpandPioneer(world, w)) pioneersOut[w.tribe]++;
  }
  for (const house of world.houses) people[house.tribe] += housePopulation(house);
  const mem = aiMemory(world);
  const drafting = (tribe: TribeId) => partialWaves(tribe) && world.stances[tribe] === 'attack';
  const mayMuster = (tribe: TribeId) => drafting(tribe)
    ? mayDraft(mem, tribe)
    : fighters[tribe] < PACING.musterMaxWalkers && fighterStrength[tribe] < PACING.musterShare[tribe]! * people[tribe];
  const walkersOut: [number, number] = [out0, out1];
  for (const house of world.houses) {
    const h = state(house);
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    h.level = clampLevel(h.level);
    const supported = levelFor(world, ix, tx, tz);
    // Build progress grows while the land supports more, pauses while it supports exactly the current level,
    // and is lost when the house downgrades.
    if (supported >= h.level) {
      h.age++;
    }
    if (supported > h.level) {
      h.decay = 0;
      h.build += timberMultiplier(world, tx, tz);
      if (h.build >= PACING.upgradeTicks[h.level + 1]!) {
        const from = h.level;
        h.level++; h.build = 0;
        emitEvent(world, { kind: 'houseUpgraded', tick: world.tick, id: h.id, tribe: h.tribe, x: h.x, z: h.z, from, to: h.level });
      }
    } else if (supported < h.level) {
      if (++h.decay >= PACING.downgradeTicks) {
        const from = h.level;
        h.level--; h.decay = 0; h.build = Math.floor(h.build * 0.5);
        emitEvent(world, { kind: 'houseDowngraded', tick: world.tick, id: h.id, tribe: h.tribe, x: h.x, z: h.z, from, to: h.level });
      }
    } else h.decay = 0;

    const cap = houseCapacity(h.level);
    // People who no longer fit after a downgrade move out.
    while (h.pop >= cap + 1) {
      const s = Math.min(MAX_STRENGTH, Math.floor(h.pop - cap));
      release(world, h, s);
      walkersOut[h.tribe]++;
    }
    if (h.pop < cap) h.pop = Math.min(cap, h.pop + fertilityMultiplier(world, tx, tz) / PACING.growthTicks[h.level]!);
    // Populous rule: a full house sends out a walker carrying half its people.
    if (h.pop >= cap && walkersOut[h.tribe] < PACING.maxWalkersPerTribe) {
      release(world, h, Math.min(MAX_STRENGTH, Math.max(1, Math.floor(cap / 2))));
      walkersOut[h.tribe]++;
    } else if (
      world.stances[h.tribe] !== 'settle' &&
      Math.floor(h.pop) >= 2 &&
      walkersOut[h.tribe] < PACING.maxWalkersPerTribe &&
      (world.tick + h.id) % PACING.musterPeriodTicks === 0 &&
      mayMuster(h.tribe)
    ) {
      // Under Gather/Attack orders, populated houses muster fighters while keeping >= 1 caretaker at home,
      // until the tribe's walkers carry musterShare of its people, or (partial waves) the wave budget is drafted.
      const send = Math.min(MAX_STRENGTH, Math.max(1, Math.floor((Math.floor(h.pop) - 1) / 2)));
      const raider = drafting(h.tribe);
      const releasedStr = release(world, h, send, raider);
      walkersOut[h.tribe]++;
      fighters[h.tribe]++;
      fighterStrength[h.tribe] += releasedStr;
      if (raider) { mem.draftCount[h.tribe]++; mem.draftStrength[h.tribe] += releasedStr; }
    } else if (
      world.stances[h.tribe] === 'settle' &&
      world.banners[h.tribe] !== null &&
      Math.floor(h.pop) >= 3 &&
      walkersOut[h.tribe] < PACING.maxWalkersPerTribe &&
      pioneersOut[h.tribe] < PACING.expandMaxPioneers &&
      (world.tick + h.id) % PACING.musterPeriodTicks === 0 &&
      canReach(world, ix, h.tribe, tx, tz, world.banners[h.tribe]!.x, world.banners[h.tribe]!.z) // #63
    ) {
      // Under an Expand banner, populated houses send out a small pioneer party while keeping >= 2 at home.
      const send = Math.min(2, Math.floor(h.pop) - 2);
      release(world, h, send, false, true);
      walkersOut[h.tribe]++;
      pioneersOut[h.tribe]++;
    }
  }
}

const tileIndexOf = (ix: SimIndex, w: Walker) => {
  const tx = Math.floor(w.x), tz = Math.floor(w.z);
  return tx < 0 || tz < 0 || tx >= ix.size || tz >= ix.size ? -1 : tz * ix.size + tx;
};

/**
 * Resolve melee clashes between opposing walkers within Manhattan distance 1 (same or adjacent tile). There is no
 * diplomacy: any two opposing walkers that meet fight, settlers included. A fight provokes a tribe when the enemy
 * walker stands in its heartland (`noteInvasion`); a hit on a settler sounds its tribe's village alarm.
 */
function stepWalkerCombat(world: WorldState, ix: SimIndex, rng: () => number): void {
  const walkers = world.walkers;
  const n = walkers.length;
  let has0 = false, has1 = false;
  for (let i = 0; i < n; i++) {
    if (walkers[i]!.tribe === 0) has0 = true; else has1 = true;
    if (has0 && has1) break;
  }
  if (!has0 || !has1) return;

  const dead = removeMarks(ix, n);
  const fought = foughtMarks(ix, n);
  let anyDead = false;
  for (let i = 0; i < n; i++) {
    if (dead[i] || fought[i]) continue;
    const a = walkers[i]!;
    if (a.tribe !== 0) continue;
    const ax = Math.floor(a.x), az = Math.floor(a.z);
    for (let j = 0; j < n; j++) {
      if (dead[j] || fought[j]) continue;
      const b = walkers[j]!;
      if (b.tribe !== 1) continue;
      const bx = Math.floor(b.x), bz = Math.floor(b.z);
      if (Math.abs(ax - bx) + Math.abs(az - bz) > 1) continue;
      fought[i] = 1;
      fought[j] = 1;
      const hA = world.terrain.heightAt(ax, az);
      const hB = world.terrain.heightAt(bx, bz);
      const powA = combatPower(walkerCombatStrength(a), hA - hB);
      const powB = combatPower(walkerCombatStrength(b), hB - hA);
      const aWins = rng() * (powA + powB) < powA;
      const winner = aWins ? a : b;
      const loser = aWins ? b : a;
      const loserIdx = aWins ? j : i;
      const highGround = aWins ? hA > hB : hB > hA;
      noteInvasion(world, a.tribe, ax, az);
      noteInvasion(world, b.tribe, bx, bz);
      if (stanceOf(world, loser) === 'settle') raiseAlarm(world, loser.tribe, Math.floor(loser.x), Math.floor(loser.z));
      const fell = takeHit(loser);
      emitEvent(world, {
        kind: 'combatHit', tick: world.tick,
        attackerId: winner.id, defenderId: loser.id, attackerTribe: winner.tribe,
        x: loser.x, z: loser.z, damage: 1, highGround,
      });
      if (fell) {
        dead[loserIdx] = 1;
        anyDead = true;
        emitEvent(world, { kind: 'walkerDied', tick: world.tick, id: loser.id, tribe: loser.tribe, x: loser.x, z: loser.z, cause: 'combat' });
      }
      break;
    }
  }
  if (anyDead) compactMarked(walkers, dead);
}

/** Total strength of `tribe`'s walkers that may raid house tile (hx, hz) standing orthogonally next to it. */
function siegeStrength(world: WorldState, tribe: TribeId, hx: number, hz: number): number {
  let s = 0;
  for (const w of world.walkers) {
    if (w.tribe !== tribe || w.strength <= 0) continue;
    const dx = Math.abs(Math.floor(w.x) - hx), dz = Math.abs(Math.floor(w.z) - hz);
    if (dx + dz === 1 && mayRaid(world, w, hx, hz)) s += walkerCombatStrength(w);
  }
  return s;
}

/**
 * True when walker `w` may raid the enemy house on tile (hx, hz): walkers under an Attack order always, settlers
 * (Expand pioneers too) unless they are recalling home, and Defend squads only within defendLeashRadius of their
 * rally point (the houses they are sent to intercept).
 */
function mayRaid(world: WorldState, w: Walker, hx: number, hz: number): boolean {
  const stance = stanceOf(world, w);
  if (stance === 'attack') return true;
  if (stance === 'settle') return !isRecallingHome(world, w, Math.floor(w.x), Math.floor(w.z));
  const anchor = defendAnchor(world, w.tribe, Math.floor(w.x), Math.floor(w.z));
  return !anchor || Math.abs(hx - anchor[0]) + Math.abs(hz - anchor[1]) <= PACING.defendLeashRadius;
}

/**
 * True when a raid by `w` on the enemy house at tile (hx, hz) may make its last defender fall and burn it (#77): the
 * raiders next to it are a siege (`siegeStrength` >= `PACING.burnMinStrength`), and `w` acts under an Attack or Defend
 * order, or is a settler invading the house tribe's heartland (`invadesTerritory`). At a contested border or on
 * neutral land settler raids leave the house holding with one defender.
 */
function siegeBurns(world: WorldState, w: Walker, hx: number, hz: number): boolean {
  if (stanceOf(world, w) === 'settle' && !invadesTerritory(world, w.tribe, hx, hz)) return false;
  return siegeStrength(world, w.tribe, hx, hz) >= PACING.burnMinStrength;
}

/**
 * Resolve raids by walkers allowed to raid (`mayRaid`) standing orthogonally adjacent to an enemy house. A won
 * exchange kills one defender; the last one only falls when `siegeBurns`, and then the house burns (`igniteHouse`):
 * no house changes owner. A raid provokes the house's tribe when the house lies in its heartland (`noteInvasion`),
 * and any burn under an Attack order does. A hit on a house sounds its tribe's village alarm.
 */
function stepHouseRaids(world: WorldState, ix: SimIndex, rng: () => number): void {
  const walkers = world.walkers;
  const n = walkers.length;
  const dead = removeMarks(ix, n);
  let anyDead = false;
  for (let i = 0; i < n; i++) {
    const w = walkers[i]!;
    const wx = Math.floor(w.x), wz = Math.floor(w.z);
    for (let d = 0; d < DIRS.length; d++) {
      const nx = wx + DIRS[d]![0], nz = wz + DIRS[d]![1];
      if (!hasHouse(ix, nx, nz)) continue;
      let target: House | undefined;
      for (const h of world.houses) {
        if (h.tribe !== w.tribe && Math.floor(h.x) === nx && Math.floor(h.z) === nz) { target = h; break; }
      }
      if (!target || !mayRaid(world, w, nx, nz)) continue;
      const hs = state(target);
      noteInvasion(world, w.tribe, nx, nz);
      const dh = world.terrain.heightAt(wx, wz) - world.terrain.heightAt(nx, nz);
      const attPow = combatPower(walkerCombatStrength(w), dh);
      const garBase = (Math.max(PACING.raidMinGarrison, housePopulation(target)) + houseStrengthBonus(target)) * (1 + PACING.raidLevelDefence * (target.level - 1));
      const garPow = combatPower(garBase, -dh);
      if (rng() * (attPow + garPow) < attPow) {
        // The last defender only falls to a siege (siegeBurns); the house then burns with whoever is left inside.
        raiseAlarm(world, target.tribe, nx, nz);
        const lastDefender = hs.pop - 1 < 1;
        if (lastDefender && siegeBurns(world, w, nx, nz)) {
          if (stanceOf(world, w) === 'attack') noteProvocation(world, target.tribe);
          igniteHouse(world, target, w.tribe);
        } else {
          hs.pop = lastDefender ? 1 : hs.pop - 1;
          emitEvent(world, {
            kind: 'houseDamaged', tick: world.tick, id: target.id,
            tribe: target.tribe, x: target.x, z: target.z, remainingPop: housePopulation(target),
          });
        }
      } else {
        const fell = takeHit(w);
        emitEvent(world, {
          kind: 'combatHit', tick: world.tick,
          attackerId: target.id, defenderId: w.id, attackerTribe: target.tribe,
          x: w.x, z: w.z, damage: 1, highGround: dh < 0,
        });
        if (fell) {
          dead[i] = 1;
          anyDead = true;
          emitEvent(world, { kind: 'walkerDied', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, cause: 'combat' });
        }
      }
      break;
    }
  }
  if (anyDead) {
    for (let k = n; k < walkers.length; k++) dead[k] = 0; // walkers who fled a burning house this pass stay
    compactMarked(walkers, dead);
  }
}

/**
 * Populous-style friendly house consolidation (#54):
 * When a Cottage (L3) or Manor (L4) sits on a flat 5x5 plateau where the only barrier to reaching Manor/Castle
 * is one or more crowding friendly houses inside its 5x5 yard, the dominant hub absorbs one crowding house,
 * transfers its people into the hub (releasing overflow as a walker so zero people are lost), and frees the
 * yard tile so the settlement naturally grows into a Castle.
 */
function stepHouseConsolidation(world: WorldState, ix: SimIndex): void {
  const houses = world.houses;
  const s = ix.size, gen = ix.flatGeneration;
  const { flatGen, flatH, houseCount, swampCount } = ix;

  // Count how many 5x5 tiles are flat at the hub's height when friendly houses inside the 5x5 are allowed to merge.
  const potentialLevel = (hub: House, tx: number, tz: number): { level: number; blockers: House[] } => {
    const h = flatHeight(world, ix, tx, tz);
    if (Number.isNaN(h) || isRiverTile(world, tx, tz)) return { level: 0, blockers: [] };
    const self = tz * s + tx;
    let in3 = 0, in5 = 0;
    const blockers: House[] = [];
    for (let z = Math.max(0, tz - 2), z1 = Math.min(s - 1, tz + 2); z <= z1; z++) {
      const near3z = z >= tz - 1 && z <= tz + 1;
      for (let x = Math.max(0, tx - 2), x1 = Math.min(s - 1, tx + 2); x <= x1; x++) {
        const t = z * s + x;
        const fh = flatGen[t] === gen ? flatH[t]! : flatHeight(world, ix, x, z);
        if (fh !== h) continue;
        if (t !== self && (swampCount[t]! > 0 || isRiverTile(world, x, z))) continue;
        if (t !== self && houseCount[t]! > 0) {
          let friendlyOnly = true;
          for (const o of houses) {
            if (Math.floor(o.x) !== x || Math.floor(o.z) !== z) continue;
            if (o.tribe !== hub.tribe) { friendlyOnly = false; break; }
            blockers.push(o);
          }
          if (!friendlyOnly) continue;
        }
        in5++;
        if (near3z && x >= tx - 1 && x <= tx + 1) in3++;
      }
    }
    let level = 1;
    if (in5 >= PACING.castleFree5x5) level = Math.min(5, MAX_HOUSE_LEVEL);
    else if (in3 >= PACING.cottageFree3x3 && in5 >= PACING.manorFree5x5) level = Math.min(4, MAX_HOUSE_LEVEL);
    else if (in3 >= PACING.cottageFree3x3) level = 3;
    else if (in3 >= PACING.hutFree3x3) level = 2;
    return { level, blockers };
  };

  const outranks = (a: House, b: House): boolean => {
    if (a.level !== b.level) return a.level > b.level;
    const pa = housePopulation(a), pb = housePopulation(b);
    if (pa !== pb) return pa > pb;
    const aa = state(a).age, ab = state(b).age;
    if (aa !== ab) return aa > ab;
    return a.id < b.id;
  };

  // Process hubs highest-level first (deterministic tie-break) so Manors/Cottages absorb smaller neighbours cleanly.
  const order = houses.slice().sort((a, b) => (outranks(a, b) ? -1 : outranks(b, a) ? 1 : 0));
  const absorbed = new Set<House>();

  for (const hub of order) {
    if (absorbed.has(hub)) continue;
    if (hub.level < 3 || hub.level >= MAX_HOUSE_LEVEL) continue;
    const hs = state(hub);
    if (hs.age < PACING.houseMergePeriodTicks) continue;
    const tx = Math.floor(hub.x), tz = Math.floor(hub.z);
    const curSupported = levelFor(world, ix, tx, tz);
    const pot = potentialLevel(hub, tx, tz);
    if (pot.level <= curSupported || pot.level <= hub.level || pot.blockers.length === 0) continue;

    // Pick the smallest (or lowest-ranked) absorbable friendly neighbour inside the 5x5 yard.
    let victim: House | null = null;
    for (const o of pot.blockers) {
      if (absorbed.has(o) || !outranks(hub, o)) continue;
      if (!victim || outranks(victim, o)) victim = o;
    }
    if (!victim) continue;

    absorbed.add(victim);
    const vs = state(victim);
    const cap = houseCapacity(hub.level);
    const transfer = Math.max(1, housePopulation(victim));
    const room = Math.max(0, cap - hs.pop);
    const intoHub = Math.min(room, transfer);
    hs.pop += intoHub;
    hs.age = Math.max(hs.age, vs.age);
    hs.build += PACING.houseMergeBuildBonus;
    const overflow = Math.floor(transfer - intoHub);
    if (overflow > 0) {
      const w = addWalker(world, hub.tribe, Math.floor(victim.x), Math.floor(victim.z), Math.min(MAX_STRENGTH, overflow));
      emitEvent(world, { kind: 'walkerSpawned', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, strength: w.strength, reason: 'evict' });
    }
    removeHouseTile(ix, victim.x, victim.z);
    emitEvent(world, { kind: 'houseDestroyed', tick: world.tick, id: victim.id, tribe: victim.tribe, x: victim.x, z: victim.z, level: victim.level });
  }

  if (absorbed.size > 0) {
    let j = 0;
    for (let i = 0; i < houses.length; i++) {
      if (!absorbed.has(houses[i]!)) houses[j++] = houses[i]!;
    }
    houses.length = j;
  }
}

export type { House };
