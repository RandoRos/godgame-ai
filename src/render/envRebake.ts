/**
 * When to re-bake the PMREM environment map (`envSky.ts`). Pure, so the throttle is unit-tested.
 *
 * - The first call always bakes.
 * - A sun move bakes once it has turned more than `REBAKE_ANGLE` and `REBAKE_MIN_INTERVAL` has passed
 *   since the last bake (unchanged from before #84).
 * - Sky Look changes (#84) are debounced: they bake once the value has rested for `LOOK_REBAKE_SETTLE`,
 *   or, during a continuous slider drag, once `LOOK_REBAKE_MAX_WAIT` has passed since the first
 *   un-baked change. All changes in between coalesce into one bake, and the trailing bake always runs,
 *   so the final value reaches the IBL. A bake costs about one extra frame of GPU time (~15-20 ms on an
 *   M3 Pro at q=high), so a drag costs at most two such frames per second.
 */
export const REBAKE_ANGLE = 2 * (Math.PI / 180);
export const REBAKE_MIN_INTERVAL = 0.5;
export const LOOK_REBAKE_SETTLE = 0.15;
export const LOOK_REBAKE_MAX_WAIT = 0.5;

export interface RebakeState {
  /** No bake has run yet. */
  first: boolean;
  /** Seconds (same clock as `now`) of the last bake. */
  bakedAt: number;
  /** Angle in radians between the baked sun direction and the current one. */
  sunAngle: number;
  /** A sky Look value changed since the last bake. */
  lookDirty: boolean;
  /** Time of the first un-baked Look change. */
  lookDirtySince: number;
  /** Time of the latest Look change. */
  lookChangedAt: number;
}

export function createRebakeState(): RebakeState {
  return { first: true, bakedAt: 0, sunAngle: 0, lookDirty: false, lookDirtySince: 0, lookChangedAt: 0 };
}

/** Record a sky Look change at `now`. */
export function markLookChanged(s: RebakeState, now: number): void {
  if (!s.lookDirty) s.lookDirtySince = now;
  s.lookDirty = true;
  s.lookChangedAt = now;
}

/** Record a bake at `now`; it covers any pending Look change. */
export function markBaked(s: RebakeState, now: number): void {
  s.first = false;
  s.bakedAt = now;
  s.lookDirty = false;
}

export function shouldRebake(s: RebakeState, now: number): boolean {
  if (s.first) return true;
  if (s.sunAngle > REBAKE_ANGLE && now - s.bakedAt > REBAKE_MIN_INTERVAL) return true;
  if (!s.lookDirty) return false;
  return now - s.lookChangedAt >= LOOK_REBAKE_SETTLE || now - s.lookDirtySince >= LOOK_REBAKE_MAX_WAIT;
}
