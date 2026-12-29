// Simulation event buffer helpers. Pure TS, deterministic.
// The sim appends events to `world.events`; external consumers (main/render/audio/UI) drain them.
import type { SimEvent, WorldState } from './types';

/**
 * Cap on undrained events so long headless runs that never call `drainEvents` stay bounded in memory.
 * When reached, the oldest half is dropped deterministically.
 */
export const MAX_PENDING_EVENTS = 4096;

/** Append a discrete simulation event to `world.events`. */
export function emitEvent(world: WorldState, event: SimEvent): void {
  const q = world.events;
  if (q.length >= MAX_PENDING_EVENTS) q.splice(0, MAX_PENDING_EVENTS >> 1);
  q.push(event);
}

/** Drain all pending events FIFO, leaving `world.events` empty. */
export function drainEvents(world: WorldState): SimEvent[] {
  if (world.events.length === 0) return [];
  const out = world.events;
  world.events = [];
  return out;
}
