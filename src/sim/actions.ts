// Player/AI action queue. Actions are queued by UI or AI and applied only inside tickWorld.
import { clearRecall, noteProvocation, powerProvokes, triggerRecall } from './aiState';
import { bumpEcoVersion, clearForestAround } from './ecology';
import { emitEvent } from './events';
import { recomputeHydrology } from './hydrology';
import { PACING } from './pacing';
import { castPower } from './powers';
import { isWaterTile, lowerTile, raiseTile, tileEditFootprint } from './terrain';
import type { PlayerAction, TribeId, TribeStance, WorldState } from './types';

const VALID_STANCES: ReadonlySet<TribeStance> = new Set(['settle', 'gather', 'attack']);

/** Mana cost of a single terrain raise or lower edit that modifies height. */
export const SCULPT_COST = PACING.sculptCost;
/** Hard-protected Chebyshev radius around every enemy house (its 5x5 yard). */
export const ENEMY_HOUSE_PROTECT_RADIUS = PACING.enemyHouseProtectRadius;
/** Territory Chebyshev radius around enemy houses (blocked unless a friendly house is strictly closer). */
export const TERRITORY_RADIUS = PACING.territoryRadius;

export type EditBlockReason = 'bounds' | 'mana' | 'territory';
export type TileEditCheck = { ok: true } | { ok: false; reason: EditBlockReason };

/**
 * True when tile (tx, tz) belongs to the opposing tribe's settled area:
 * - Always true within ENEMY_HOUSE_PROTECT_RADIUS (2 tiles = enemy house's 5x5 yard).
 * - True within TERRITORY_RADIUS (4 tiles) of an enemy house unless `tribe` owns a strictly closer house.
 */
export function isEnemyTerritory(world: WorldState, tribe: TribeId, tx: number, tz: number): boolean {
  const enemy: TribeId = tribe === 0 ? 1 : 0;
  let nearestEnemy = Infinity;
  let nearestOwn = Infinity;
  for (const h of world.houses) {
    const d = Math.max(Math.abs(Math.floor(h.x) - tx), Math.abs(Math.floor(h.z) - tz));
    if (h.tribe === enemy) {
      if (d < nearestEnemy) nearestEnemy = d;
    } else if (h.tribe === tribe) {
      if (d < nearestOwn) nearestOwn = d;
    }
  }
  if (nearestEnemy <= ENEMY_HOUSE_PROTECT_RADIUS) return true;
  return nearestEnemy <= TERRITORY_RADIUS && nearestEnemy <= nearestOwn;
}

export type TileEditOp = 'raise' | 'lower';

const footprintScratch: number[] = [];
const territoryMemo = new Map<number, boolean>();

/**
 * True when raising or lowering tile (x, z) would move a vertex inside `tribe`'s enemy territory, counting the
 * corners moved by the step-rule propagation (#57), not just the clicked tile's own corners. A vertex is inside
 * when every on-grid tile sharing it is enemy territory; vertices on the territory edge may move (so tiles just
 * outside stay editable), which keeps every corner of an enemy house and its yard fixed.
 */
export function editTouchesEnemyTerritory(world: WorldState, tribe: TribeId, x: number, z: number, op: TileEditOp): boolean {
  const t = world.terrain;
  const n = t.size + 1;
  const moved = tileEditFootprint(t, x, z, op === 'raise' ? 1 : -1, footprintScratch);
  territoryMemo.clear();
  const enemyTile = (tx: number, tz: number): boolean => {
    const ti = tz * t.size + tx;
    let v = territoryMemo.get(ti);
    if (v === undefined) { v = isEnemyTerritory(world, tribe, tx, tz); territoryMemo.set(ti, v); }
    return v;
  };
  for (const v of moved) {
    const vx = v % n, vz = (v - vx) / n;
    let inside = true, any = false;
    // The (up to) four tiles sharing vertex (vx, vz).
    for (let tz = vz - 1; tz <= vz && inside; tz++)
      for (let tx = vx - 1; tx <= vx; tx++) {
        if (tx < 0 || tz < 0 || tx >= t.size || tz >= t.size) continue;
        any = true;
        if (!enemyTile(tx, tz)) { inside = false; break; }
      }
    if (inside && any) return true;
  }
  return false;
}

/**
 * Check whether `tribe` is allowed to raise or lower tile (x, z). Shared by sim action execution and
 * UI brush feedback so both enforce the exact same bounds, territory, and mana rules.
 * Territory (#57): the edit is refused when it would move a vertex inside enemy territory, including vertices
 * moved by propagation (see `editTouchesEnemyTerritory`). Pass `op` for an exact answer; without it the check is conservative and
 * reports 'territory' when either a raise or a lower would reach enemy territory.
 */
export function canEditTile(world: WorldState, tribe: TribeId, x: number, z: number, op?: TileEditOp): TileEditCheck {
  if (tribe !== 0 && tribe !== 1) return { ok: false, reason: 'bounds' };
  const size = world.terrain.size;
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= size || z >= size) {
    return { ok: false, reason: 'bounds' };
  }
  if (isEnemyTerritory(world, tribe, x, z)) return { ok: false, reason: 'territory' };
  if (op !== 'lower' && editTouchesEnemyTerritory(world, tribe, x, z, 'raise')) return { ok: false, reason: 'territory' };
  if (op !== 'raise' && editTouchesEnemyTerritory(world, tribe, x, z, 'lower')) return { ok: false, reason: 'territory' };
  if (world.mana[tribe] < SCULPT_COST) return { ok: false, reason: 'mana' };
  return { ok: true };
}

/** Append an action to the world's FIFO queue. It takes effect at the start of the next tickWorld. */
export function queueAction(world: WorldState, action: PlayerAction): void {
  world.actions.push(action);
}

type BannerAction = Extract<PlayerAction, { kind: 'placeBanner' }>;

/** True when a banner may be placed: valid tribe, integer on-grid tile, not water. */
function bannerTargetValid(world: WorldState, a: BannerAction): boolean {
  const { tribe, x, z } = a;
  if (tribe !== 0 && tribe !== 1) return false;
  if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= world.terrain.size || z >= world.terrain.size) {
    return false;
  }
  return !isWaterTile(world.terrain, x, z);
}

/**
 * An RTS order is a placeBanner and a setStance for the same tribe queued back to back (either order).
 * Returns the banner half when `a` and `b` form such a pair.
 */
function orderBanner(a: PlayerAction, b: PlayerAction | undefined): BannerAction | null {
  if (!b) return null;
  if (a.kind === 'placeBanner' && b.kind === 'setStance' && a.tribe === b.tribe) return a;
  if (a.kind === 'setStance' && b.kind === 'placeBanner' && a.tribe === b.tribe) return b;
  return null;
}

function applyActionInternal(world: WorldState, action: PlayerAction, rng: () => number, deferHydro: boolean): { ok: boolean; hydroDirty: boolean } {
  switch (action.kind) {
    case 'raise':
    case 'lower': {
      const { x, z, tribe } = action;
      const check = canEditTile(world, tribe, x, z, action.kind);
      if (!check.ok) return { ok: false, hydroDirty: false };
      const t = world.terrain;
      const n = t.size + 1;
      const i = z * n + x;
      const c0 = t.heights[i]!, c1 = t.heights[i + 1]!, c2 = t.heights[i + n]!, c3 = t.heights[i + n + 1]!;
      const ok = action.kind === 'raise' ? raiseTile(t, x, z) : lowerTile(t, x, z);
      const changed = ok && (t.heights[i] !== c0 || t.heights[i + 1] !== c1 || t.heights[i + n] !== c2 || t.heights[i + n + 1] !== c3);
      if (changed) {
        world.mana[tribe] = Math.max(0, world.mana[tribe] - SCULPT_COST);
        emitEvent(world, { kind: 'tileEdited', tick: world.tick, tribe, op: action.kind, x, z });
        if (world.ecology) {
          if (clearForestAround(world.ecology, x, z, 0)) bumpEcoVersion(world.ecology);
          if (!deferHydro) recomputeHydrology(world, true);
        }
      }
      return { ok: changed, hydroDirty: changed };
    }
    case 'power': {
      const provokes = powerProvokes(world, action.tribe, action.power, action.x, action.z);
      const ok = castPower(world, action.tribe, action.power, action.x, action.z, rng);
      if (ok && provokes) noteProvocation(world, action.tribe === 0 ? 1 : 0);
      if (ok && world.ecology && !deferHydro) recomputeHydrology(world, true);
      return { ok, hydroDirty: ok };
    }
    case 'setStance': {
      if ((action.tribe !== 0 && action.tribe !== 1) || !VALID_STANCES.has(action.stance)) return { ok: false, hydroDirty: false };
      if (world.stances[action.tribe] !== action.stance) {
        world.stances[action.tribe] = action.stance;
        if (action.stance === 'attack') noteProvocation(world, action.tribe === 0 ? 1 : 0); // an attack order ends the rival's grace
        emitEvent(world, { kind: 'stanceChanged', tick: world.tick, tribe: action.tribe, stance: action.stance });
      }
      if (action.stance === 'settle' && world.banners[action.tribe] === null) {
        triggerRecall(world, action.tribe);
      } else {
        clearRecall(world, action.tribe);
      }
      return { ok: true, hydroDirty: false };
    }
    case 'placeBanner': {
      const { tribe, x, z } = action;
      if (!bannerTargetValid(world, action)) return { ok: false, hydroDirty: false };
      world.banners[tribe] = { x, z };
      clearRecall(world, tribe);
      emitEvent(world, { kind: 'bannerPlaced', tick: world.tick, tribe, x, z });
      return { ok: true, hydroDirty: false };
    }
    case 'clearBanner': {
      const { tribe } = action;
      if (tribe !== 0 && tribe !== 1) return { ok: false, hydroDirty: false };
      if (world.banners[tribe] !== null) {
        world.banners[tribe] = null;
        emitEvent(world, { kind: 'bannerCleared', tick: world.tick, tribe });
      }
      return { ok: true, hydroDirty: false };
    }
    default:
      return { ok: false, hydroDirty: false };
  }
}

/**
 * Apply one action now. raise/lower target a tile (integer tile coords 0..size-1) and go through
 * raiseTile/lowerTile; non-integer or off-grid tiles are rejected (false). Power actions go through castPower.
 * Returns true if the action was accepted.
 */
export function applyAction(world: WorldState, action: PlayerAction, rng: () => number): boolean {
  return applyActionInternal(world, action, rng, false).ok;
}

/**
 * Drain the queue FIFO, applying each action. Actions queued while draining wait for the next tick.
 * An order (adjacent placeBanner + setStance for one tribe, see `orderBanner`) is atomic: if the banner
 * target is invalid (e.g. water), neither the banner nor the stance changes.
 */
export function applyQueuedActions(world: WorldState, rng: () => number): void {
  if (world.actions.length === 0) return;
  const pending = world.actions;
  world.actions = [];
  let hydroDirty = false;
  for (let i = 0; i < pending.length; i++) {
    const a = pending[i]!;
    const banner = orderBanner(a, pending[i + 1]);
    if (banner) {
      const b = pending[++i]!;
      if (!bannerTargetValid(world, banner)) continue;
      applyActionInternal(world, a, rng, true); // keep FIFO order (and event order) within the pair
      applyActionInternal(world, b, rng, true);
      continue;
    }
    if (applyActionInternal(world, a, rng, true).hydroDirty) hydroDirty = true;
  }
  if (hydroDirty && world.ecology) recomputeHydrology(world, true);
}
