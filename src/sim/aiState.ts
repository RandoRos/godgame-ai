// Tribe memory: provocation, attack-wave timing, the wave's draft budget, recalls and village alarms. Pure TS,
// deterministic.
// WorldState (types.ts) has no field for this yet, so it lives in a per-world WeakMap, like the spatial index.
// Unlike the index it cannot be rebuilt from WorldState: a cloned or deserialized world starts with a fresh
// memory (not provoked, no wave, no cooldown; a wave in progress drafts a fresh budget).
import { PACING } from './pacing';
import { predictTsunami } from './tsunami';
import type { PowerId, TribeId, WorldState } from './types';

export interface AiMemory {
  /** Per tribe: tick at which the OTHER tribe first provoked it, or -1 while never provoked. */
  provokedAt: [number, number];
  /** Per tribe: tick at which its current attack wave started, or -1 when not attacking. */
  waveStart: [number, number];
  /** Per tribe: no new wave before this tick (set when a wave ends). */
  cooldownUntil: [number, number];
  /** Per tribe: `aiDominance` when the current wave was launched (sets its length), or -1 when not attacking. */
  waveDominance: [number, number];
  /**
   * Per tribe: people the current partial wave may draft in total (musterShare x population when its first
   * raiders are drafted), or -1 when no wave is drafting. Fallen raiders are not replaced beyond this.
   */
  draftBudget: [number, number];
  /** Per tribe: strength drafted into the current wave so far (walkers called up plus mustered fighters). */
  draftStrength: [number, number];
  /** Per tribe: walkers drafted into the current wave so far (capped at aiWaveMaxRaiders). */
  draftCount: [number, number];
  /** Per tribe: tick until which distant walkers in 'settle' (no banner) march back to their home village. */
  recallUntil: [number, number];
  /** Per tribe: tick of its last queued AI Earthquake, or -1 when none (spaces quakes, `aiEarthquakeCooldownTicks`). */
  lastQuakeAt: [number, number];
  /** Per tribe: active village alarms (see `raiseAlarm`), at most MAX_ALARMS each, oldest first. */
  alarms: [Alarm[], Alarm[]];
}

/** A village alarm: settlers of the tribe within PACING.alarmRadius of (x, z) go there to fight until `until`. */
export interface Alarm {
  /** Tile of the latest enemy hit. */
  x: number;
  z: number;
  /** The alarm ends at this tick. */
  until: number;
}

/** Most active alarms per tribe; a new alarm beyond this replaces the one closest to expiry. */
export const MAX_ALARMS = 4;
/** An enemy hit within this Chebyshev distance of an active alarm refreshes and moves it instead of adding one. */
const ALARM_MERGE_RADIUS = 2;

const memories = new WeakMap<WorldState, AiMemory>();

/** The AI memory for `world`, created on first use. */
export function aiMemory(world: WorldState): AiMemory {
  let m = memories.get(world);
  if (!m) {
    m = {
      provokedAt: [-1, -1], waveStart: [-1, -1], cooldownUntil: [0, 0], waveDominance: [-1, -1],
      draftBudget: [-1, -1], draftStrength: [0, 0], draftCount: [0, 0], recallUntil: [0, 0], lastQuakeAt: [-1, -1], alarms: [[], []],
    };
    memories.set(world, m);
  }
  return m;
}

/** Pull distant walkers of `tribe` back to their home settlement for `PACING.recallDurationTicks`. */
export function triggerRecall(world: WorldState, tribe: TribeId): void {
  aiMemory(world).recallUntil[tribe] = world.tick + PACING.recallDurationTicks;
}

/** Cancel any active home-recall window for `tribe` (e.g. when issuing Expand/Defend/Attack). */
export function clearRecall(world: WorldState, tribe: TribeId): void {
  aiMemory(world).recallUntil[tribe] = 0;
}

/**
 * Sound the alarm for `tribe` at tile (x, z): an enemy damaged one of its houses or hit one of its settlers there.
 * The alarm lasts PACING.alarmTicks from now; a hit near an active alarm refreshes it.
 */
export function raiseAlarm(world: WorldState, tribe: TribeId, x: number, z: number): void {
  const list = aiMemory(world).alarms[tribe];
  const until = world.tick + PACING.alarmTicks;
  for (const a of list) {
    if (Math.max(Math.abs(a.x - x), Math.abs(a.z - z)) <= ALARM_MERGE_RADIUS) { a.x = x; a.z = z; a.until = until; return; }
  }
  if (list.length >= MAX_ALARMS) {
    let k = 0;
    for (let i = 1; i < list.length; i++) if (list[i]!.until < list[k]!.until) k = i;
    list.splice(k, 1);
  }
  list.push({ x, z, until });
}

/** Active alarms of `tribe` (expired ones are dropped). */
export function activeAlarms(world: WorldState, tribe: TribeId): readonly Alarm[] {
  const list = aiMemory(world).alarms[tribe];
  if (list.length > 0 && list.some((a) => a.until <= world.tick)) {
    let j = 0;
    for (const a of list) if (a.until > world.tick) list[j++] = a;
    list.length = j;
  }
  return list;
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
 * True when a power cast by `caster` at (x, z) counts as an attack on the other tribe: when an enemy house lies within
 * `aiProvokeRadius` tiles (Chebyshev) of the target, and for a Tsunami also when its predicted path
 * (`predictTsunami`) reaches an enemy house.
 */
export function powerProvokes(world: WorldState, caster: TribeId, power: PowerId, x: number, z: number): boolean {
  const r = PACING.aiProvokeRadius;
  for (const h of world.houses)
    if (h.tribe !== caster && Math.max(Math.abs(h.x - x), Math.abs(h.z - z)) <= r) return true;
  if (power !== 'tsunami') return false;
  const plan = predictTsunami(world, x, z);
  if (!plan) return false;
  const n = world.terrain.size;
  const hit = new Set(plan.tiles.map((c) => c.z * n + c.x));
  return world.houses.some((h) => h.tribe !== caster && hit.has(Math.floor(h.z) * n + Math.floor(h.x)));
}
