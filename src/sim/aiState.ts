// Rival AI memory: provocation and attack-wave timing. Pure TS, deterministic.
// WorldState (types.ts) has no field for this yet, so it lives in a per-world WeakMap, like the spatial index.
// Unlike the index it cannot be rebuilt from WorldState: a cloned or deserialized world starts with a fresh
// memory (not provoked, no wave, no cooldown).
import { PACING } from './pacing';
import type { PowerId, TribeId, WorldState } from './types';

export interface AiMemory {
  /** Per tribe: tick at which the OTHER tribe first provoked it, or -1 while never provoked. */
  provokedAt: [number, number];
  /** Per tribe: tick at which its current attack wave started, or -1 when not attacking. */
  waveStart: [number, number];
  /** Per tribe: no new wave before this tick (set when a wave ends). */
  cooldownUntil: [number, number];
}

const memories = new WeakMap<WorldState, AiMemory>();

/** The AI memory for `world`, created on first use. */
export function aiMemory(world: WorldState): AiMemory {
  let m = memories.get(world);
  if (!m) {
    m = { provokedAt: [-1, -1], waveStart: [-1, -1], cooldownUntil: [0, 0] };
    memories.set(world, m);
  }
  return m;
}

/** Record that `victim` was provoked by the other tribe at the current tick (the first time counts). */
export function noteProvocation(world: WorldState, victim: TribeId): void {
  const m = aiMemory(world);
  if (m.provokedAt[victim] < 0) m.provokedAt[victim] = world.tick;
}

/** True once the other tribe has provoked `tribe` (see `noteProvocation`). */
export function isProvoked(world: WorldState, tribe: TribeId): boolean {
  return aiMemory(world).provokedAt[tribe] >= 0;
}

/**
 * True when a power cast by `caster` at (x, z) counts as an attack on the other tribe: Flood always does
 * (it is global); Earthquake and Swamp do when an enemy house lies within `aiProvokeRadius` tiles (Chebyshev).
 */
export function powerProvokes(world: WorldState, caster: TribeId, power: PowerId, x: number, z: number): boolean {
  if (power === 'flood') return true;
  const r = PACING.aiProvokeRadius;
  for (const h of world.houses)
    if (h.tribe !== caster && Math.max(Math.abs(h.x - x), Math.abs(h.z - z)) <= r) return true;
  return false;
}
