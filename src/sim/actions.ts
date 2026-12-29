// Player/AI action queue. Actions are queued by UI or AI and applied only inside tickWorld.
import { emitEvent } from './events';
import { castPower } from './powers';
import { isWaterTile, lowerTile, raiseTile } from './terrain';
import type { PlayerAction, TribeStance, WorldState } from './types';

const VALID_STANCES: ReadonlySet<TribeStance> = new Set(['settle', 'gather', 'attack']);

/** Append an action to the world's FIFO queue. It takes effect at the start of the next tickWorld. */
export function queueAction(world: WorldState, action: PlayerAction): void {
  world.actions.push(action);
}

/**
 * Apply one action now. raise/lower target a tile (integer tile coords 0..size-1) and go through
 * raiseTile/lowerTile; non-integer or off-grid tiles are rejected (false). Power actions go through castPower.
 * Returns true if the action was accepted.
 */
export function applyAction(world: WorldState, action: PlayerAction, rng: () => number): boolean {
  switch (action.kind) {
    case 'raise':
    case 'lower': {
      const { x, z } = action;
      const t = world.terrain;
      if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= t.size || z >= t.size) return false;
      const n = t.size + 1;
      const i = z * n + x;
      const c0 = t.heights[i]!, c1 = t.heights[i + 1]!, c2 = t.heights[i + n]!, c3 = t.heights[i + n + 1]!;
      const ok = action.kind === 'raise' ? raiseTile(t, x, z) : lowerTile(t, x, z);
      if (ok && (t.heights[i] !== c0 || t.heights[i + 1] !== c1 || t.heights[i + n] !== c2 || t.heights[i + n + 1] !== c3)) {
        emitEvent(world, { kind: 'tileEdited', tick: world.tick, tribe: action.tribe, op: action.kind, x, z });
      }
      return ok;
    }
    case 'power':
      return castPower(world, action.tribe, action.power, action.x, action.z, rng);
    case 'setStance': {
      if ((action.tribe !== 0 && action.tribe !== 1) || !VALID_STANCES.has(action.stance)) return false;
      if (world.stances[action.tribe] !== action.stance) {
        world.stances[action.tribe] = action.stance;
        emitEvent(world, { kind: 'stanceChanged', tick: world.tick, tribe: action.tribe, stance: action.stance });
      }
      return true;
    }
    case 'placeBanner': {
      const { tribe, x, z } = action;
      if (tribe !== 0 && tribe !== 1) return false;
      if (!Number.isInteger(x) || !Number.isInteger(z) || x < 0 || z < 0 || x >= world.terrain.size || z >= world.terrain.size) return false;
      if (isWaterTile(world.terrain, x, z)) return false;
      world.banners[tribe] = { x, z };
      emitEvent(world, { kind: 'bannerPlaced', tick: world.tick, tribe, x, z });
      return true;
    }
    case 'clearBanner': {
      const { tribe } = action;
      if (tribe !== 0 && tribe !== 1) return false;
      if (world.banners[tribe] !== null) {
        world.banners[tribe] = null;
        emitEvent(world, { kind: 'bannerCleared', tick: world.tick, tribe });
      }
      return true;
    }
    default:
      return false;
  }
}

/** Drain the queue FIFO, applying each action. Actions queued while draining wait for the next tick. */
export function applyQueuedActions(world: WorldState, rng: () => number): void {
  if (world.actions.length === 0) return;
  const pending = world.actions;
  world.actions = [];
  for (const a of pending) applyAction(world, a, rng);
}
