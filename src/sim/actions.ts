// Player/AI action queue. Actions are queued by UI or AI and applied only inside tickWorld.
import { castPower } from './powers';
import type { PlayerAction, WorldState } from './types';

/** Append an action to the world's FIFO queue. It takes effect at the start of the next tickWorld. */
export function queueAction(world: WorldState, action: PlayerAction): void {
  world.actions.push(action);
}

/**
 * Apply one action now. raise/lower go through terrain (off-grid vertices are ignored by terrain and
 * return false here); power actions go through castPower. Returns true if the action took effect.
 */
export function applyAction(world: WorldState, action: PlayerAction, rng: () => number): boolean {
  const { x, z } = action;
  switch (action.kind) {
    case 'raise':
    case 'lower': {
      const s = world.terrain.size;
      if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
      const vx = Math.round(x), vz = Math.round(z);
      if (vx < 0 || vz < 0 || vx > s || vz > s) return false;
      world.terrain[action.kind](vx, vz);
      return true;
    }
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
