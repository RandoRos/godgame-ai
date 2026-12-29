// Player/AI action queue. Actions are queued by UI or AI and applied only inside tickWorld.
import { noteProvocation, powerProvokes } from './aiState';
import { bumpEcoVersion, clearForestAround } from './ecology';
import { emitEvent } from './events';
import { recomputeHydrology } from './hydrology';
import { castPower } from './powers';
import { isWaterTile, lowerTile, raiseTile } from './terrain';
import type { PlayerAction, TribeStance, WorldState } from './types';

const VALID_STANCES: ReadonlySet<TribeStance> = new Set(['settle', 'gather', 'attack']);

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
      const { x, z } = action;
      const t = world.terrain;
      if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= t.size || z >= t.size) {
        return { ok: false, hydroDirty: false };
      }
      const n = t.size + 1;
      const i = z * n + x;
      const c0 = t.heights[i]!, c1 = t.heights[i + 1]!, c2 = t.heights[i + n]!, c3 = t.heights[i + n + 1]!;
      const ok = action.kind === 'raise' ? raiseTile(t, x, z) : lowerTile(t, x, z);
      const changed = ok && (t.heights[i] !== c0 || t.heights[i + 1] !== c1 || t.heights[i + n] !== c2 || t.heights[i + n + 1] !== c3);
      if (changed) {
        emitEvent(world, { kind: 'tileEdited', tick: world.tick, tribe: action.tribe, op: action.kind, x, z });
        if (world.ecology) {
          if (clearForestAround(world.ecology, x, z, 0)) bumpEcoVersion(world.ecology);
          if (!deferHydro) recomputeHydrology(world, true);
        }
      }
      return { ok, hydroDirty: changed };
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
      return { ok: true, hydroDirty: false };
    }
    case 'placeBanner': {
      const { tribe, x, z } = action;
      if (!bannerTargetValid(world, action)) return { ok: false, hydroDirty: false };
      world.banners[tribe] = { x, z };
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
