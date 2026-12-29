// Player/AI action queue. Actions are queued by UI or AI and applied only inside tickWorld.
import { castPower } from './powers';
import { lowerTile, raiseTile } from './terrain';
import type { PlayerAction, WorldState } from './types';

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
  const { x, z } = action;
  switch (action.kind) {
    case 'raise':
      return raiseTile(world.terrain, x, z);
    case 'lower':
      return lowerTile(world.terrain, x, z);
    case 'power':
      return castPower(world, action.tribe, action.power, x, z, rng);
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
