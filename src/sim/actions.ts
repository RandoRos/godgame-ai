// Player/AI action queue. Actions are queued by UI or AI and applied only inside tickWorld.
import { clearRecall, noteProvocation, powerProvokes, triggerRecall } from './aiState';
import { bumpEcoVersion, clearForestAround } from './ecology';
import { emitEvent } from './events';
import { recomputeHydrology } from './hydrology';
import { PACING } from './pacing';
import {
  canCast, castPower, EARTHQUAKE_RADIUS, POWER_COST, powerCooldownLeft, powerCooldownTicks,
  SWAMP_RADIUS, SWAMP_TILES,
} from './powers';
import { isWaterTile, lowerTile, raiseTile, terrainOverHeights, tileEditFootprint } from './terrain';
import { predictTsunami } from './tsunami';
import type { PlayerAction, PowerId, Terrain, TribeId, TribeStance, WorldState } from './types';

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

/** True when `actions` holds at least one raise or lower. */
function hasQueuedTerrainEdit(actions: readonly PlayerAction[]): boolean {
  for (const a of actions) if (a.kind === 'raise' || a.kind === 'lower') return true;
  return false;
}

/** True when `actions` holds at least one action that can spend mana or start a power cooldown. */
function hasQueuedSpend(actions: readonly PlayerAction[]): boolean {
  for (const a of actions) if (a.kind === 'raise' || a.kind === 'lower' || a.kind === 'power') return true;
  return false;
}

/**
 * Heights the terrain will have once the queued `raise`/`lower` actions in `world.actions` apply, without
 * changing `world` (#117 review). Edits are replayed FIFO on a scratch terrain with the real `raiseTile`/`lowerTile`
 * (step-rule propagation, MIN/MAX_HEIGHT). Each edit is first checked with `canEditTile` against the scratch state
 * (bounds, territory including propagated corners, and a running mana count per tribe that drops by SCULPT_COST
 * for each edit that changes a corner, and by `POWER_COST` for valid queued powers), so edits the sim will refuse
 * are not projected.
 * Not mirrored: random terrain changes from queued powers (earthquake/swamp) and anything `tickWorld` does after
 * the queue.
 * With no queued terrain edit it returns `world.terrain.heights` itself (no copy). Otherwise it fills and returns
 * `out` (allocated when missing or the wrong length). Treat the result as read-only.
 */
export function projectQueuedHeights(world: WorldState, out?: Float32Array): Float32Array {
  const live = world.terrain.heights;
  if (!hasQueuedTerrainEdit(world.actions)) return live;
  const buf = out && out.length === live.length ? out : new Float32Array(live.length);
  replayQueuedState(world, terrainOverHeights(world.terrain.size, buf), [world.mana[0], world.mana[1]]);
  return buf;
}

/**
 * Copies the live heights into `scratch` and replays queued terrain edits and power costs/cooldowns FIFO without
 * mutating `world` (#117, #135). Updates `outMana` in place and returns the projected `powerReadyAt` (if any).
 */
function replayQueuedState(
  world: WorldState, scratch: Terrain, outMana: [number, number],
): WorldState['powerReadyAt'] {
  scratch.heights.set(world.terrain.heights);
  outMana[0] = world.mana[0];
  outMana[1] = world.mana[1];
  let ready: WorldState['powerReadyAt'] = world.powerReadyAt
    ? [{ ...world.powerReadyAt[0] }, { ...world.powerReadyAt[1] }]
    : undefined;
  // canEditTile / canCast read only terrain, houses, mana, tick and powerReadyAt.
  const view: WorldState = { ...world, terrain: scratch, mana: outMana, powerReadyAt: ready };
  const h = scratch.heights;
  const size = scratch.size;
  const n = size + 1;
  let quakes: Array<[number, number]> | null = null;
  let occupiedSwamp: Set<number> | null = null;

  const ensureOccupiedSwamp = (): Set<number> => {
    if (occupiedSwamp) return occupiedSwamp;
    occupiedSwamp = new Set<number>();
    for (const hs of world.houses) {
      const hx = Math.floor(hs.x), hz = Math.floor(hs.z);
      if (hx >= 0 && hz >= 0 && hx < size && hz < size) occupiedSwamp.add(hz * size + hx);
    }
    for (const sw of world.swamps) {
      if (sw.x >= 0 && sw.z >= 0 && sw.x < size && sw.z < size) occupiedSwamp.add(sw.z * size + sw.x);
    }
    return occupiedSwamp;
  };

  for (const a of world.actions) {
    if (a.kind === 'raise' || a.kind === 'lower') {
      if (!canEditTile(view, a.tribe, a.x, a.z, a.kind).ok) continue;
      const i = a.z * n + a.x;
      const c0 = h[i]!, c1 = h[i + 1]!, c2 = h[i + n]!, c3 = h[i + n + 1]!;
      if (a.kind === 'raise') raiseTile(scratch, a.x, a.z);
      else lowerTile(scratch, a.x, a.z);
      const changed = h[i] !== c0 || h[i + 1] !== c1 || h[i + n] !== c2 || h[i + n + 1] !== c3;
      // An earlier queued earthquake can lower/raise a MAX/MIN_HEIGHT tile before this edit runs (#135 review),
      // so conservatively charge edits within EARTHQUAKE_RADIUS + 1 of any queued quake even if scratch didn't move.
      const nearQuake = !changed && quakes !== null && quakes.some(
        ([qx, qz]) => Math.hypot(a.x + 0.5 - qx, a.z + 0.5 - qz) <= EARTHQUAKE_RADIUS + 1.5,
      );
      if (changed || nearQuake) {
        outMana[a.tribe] = Math.max(0, outMana[a.tribe] - SCULPT_COST);
      }
    } else if (a.kind === 'power') {
      if (!canCast(view, a.tribe, a.power, a.x, a.z)) continue;
      if (a.power === 'tsunami' && predictTsunami(view, a.x, a.z) === null) continue;
      if (a.power === 'swamp') {
        // Match powers.ts swamp(): refuse (0 mana) when no flat, house-free, swamp-free tile lies within SWAMP_RADIUS.
        // Reserve candidates only when cands.length <= SWAMP_TILES (the sim must take all of them); with more candidates
        // swamp() picks randomly, so reserving none ensures projected mana never exceeds real drained mana (#135 review).
        const occ = ensureOccupiedSwamp();
        const r = SWAMP_RADIUS;
        const cands: number[] = [];
        for (let tz = Math.floor(a.z - r - 1); tz <= Math.floor(a.z + r); tz++) {
          for (let tx = Math.floor(a.x - r - 1); tx <= Math.floor(a.x + r); tx++) {
            if (tx < 0 || tz < 0 || tx >= size || tz >= size) continue;
            if ((tx + 0.5 - a.x) ** 2 + (tz + 0.5 - a.z) ** 2 > r * r) continue;
            const ti = tz * size + tx;
            if (occ.has(ti) || !scratch.isFlat(tx, tz)) continue;
            cands.push(ti);
          }
        }
        if (cands.length === 0) continue;
        if (cands.length <= SWAMP_TILES) for (const ti of cands) occ.add(ti);
      } else if (a.power === 'earthquake') {
        (quakes ??= []).push([a.x, a.z]);
      }
      outMana[a.tribe] = Math.max(0, outMana[a.tribe] - POWER_COST[a.power]);
      const cd = powerCooldownTicks(a.power);
      if (cd > 0) {
        ready ??= [{}, {}];
        view.powerReadyAt = ready;
        ready[a.tribe][a.power] = world.tick + cd;
      }
    }
  }
  return ready;
}

/** Cached reader over queued edits and power casts (`projectQueuedHeights` + projected mana/cooldowns, #135). */
export interface QueuedHeights {
  /** Projected heights of `world` (the live array when nothing terrain-related is queued). Read-only; valid until the next call. */
  heights(world: WorldState): Float32Array;
  /** Projected corner heights of tile (x, z) in `tileCornerHeights` order. Off-grid corners clamp to the edge, as in `heightAt`. */
  cornerHeights(world: WorldState, x: number, z: number): [number, number, number, number];
  /** Projected remaining mana for `tribe` after all queued terrain edits and valid powers apply. */
  mana(world: WorldState, tribe: TribeId): number;
  /** `canEditTile` evaluated against the projected terrain and projected remaining mana (#135). */
  canEdit(world: WorldState, tribe: TribeId, x: number, z: number, op?: TileEditOp): TileEditCheck;
  /** Projected cooldown ticks remaining for `power` after any queued casts of it apply. */
  powerCooldownLeft(world: WorldState, tribe: TribeId, power: PowerId): number;
  /** True when `tribe` will still have enough mana and no cooldown to cast `power` after queued actions apply. */
  canAffordPower(world: WorldState, tribe: TribeId, power: PowerId): boolean;
}

/**
 * A cached queued-action projector for the UI (drag-to-level #117 and paused mana/cooldown checks #135) that
 * reuses one scratch buffer and refreshes whenever the queue, tick, terrain, mana or cooldown table change.
 * Writing `terrain.heights` directly between ticks (which AGENTS.md forbids) is not detected.
 */
export function createQueuedHeights(): QueuedHeights {
  let scratch: Terrain | null = null;
  const pMana: [number, number] = [0, 0];
  let pReady: WorldState['powerReadyAt'];
  let kTerrain: Terrain | null = null;
  let kActions: PlayerAction[] | null = null;
  let kLen = -1, kTick = -1, kMana0 = NaN, kMana1 = NaN;
  let kReady: WorldState['powerReadyAt'];

  const sync = (world: WorldState): void => {
    const t = world.terrain;
    if (!scratch || scratch.size !== t.size) scratch = terrainOverHeights(t.size, new Float32Array(t.heights.length));
    if (kTerrain !== t || kActions !== world.actions || kLen !== world.actions.length || kTick !== world.tick ||
      kMana0 !== world.mana[0] || kMana1 !== world.mana[1] || kReady !== world.powerReadyAt) {
      pReady = replayQueuedState(world, scratch, pMana);
      kTerrain = t; kActions = world.actions; kLen = world.actions.length; kTick = world.tick;
      kMana0 = world.mana[0]; kMana1 = world.mana[1]; kReady = world.powerReadyAt;
    }
  };

  const heights = (world: WorldState): Float32Array => {
    if (!hasQueuedTerrainEdit(world.actions)) return world.terrain.heights;
    sync(world);
    return scratch!.heights;
  };

  const projectedView = (world: WorldState): WorldState => {
    sync(world);
    return { ...world, terrain: scratch!, mana: pMana, powerReadyAt: pReady };
  };

  const projectedCooldown = (world: WorldState, tribe: TribeId, power: PowerId): number => {
    if (!hasQueuedSpend(world.actions)) return powerCooldownLeft(world, tribe, power);
    sync(world);
    const at = pReady?.[tribe]?.[power];
    return at === undefined ? 0 : Math.max(0, at - world.tick);
  };

  return {
    heights,
    cornerHeights(world, x, z) {
      const h = heights(world);
      const size = world.terrain.size;
      const n = size + 1;
      const at = (vx: number, vz: number): number => {
        const cx = Math.min(size, Math.max(0, Math.round(vx)));
        const cz = Math.min(size, Math.max(0, Math.round(vz)));
        return h[cz * n + cx]!;
      };
      return [at(x, z), at(x + 1, z), at(x, z + 1), at(x + 1, z + 1)];
    },
    mana(world, tribe) {
      if (!hasQueuedSpend(world.actions)) return world.mana[tribe];
      sync(world);
      return pMana[tribe];
    },
    canEdit(world, tribe, x, z, op) {
      if (!hasQueuedSpend(world.actions)) return canEditTile(world, tribe, x, z, op);
      return canEditTile(projectedView(world), tribe, x, z, op);
    },
    powerCooldownLeft: projectedCooldown,
    canAffordPower(world, tribe, power) {
      const cost = POWER_COST[power];
      if (cost === undefined) return false;
      if (projectedCooldown(world, tribe, power) > 0) return false;
      const avail = hasQueuedSpend(world.actions) ? (sync(world), pMana[tribe]) : world.mana[tribe];
      return avail >= cost;
    },
  };
}
