/**
 * When to re-bake the PMREM environment map (`envSky.ts`). Pure, so the throttle is unit-tested.
 *
 * - The first call always bakes.
 * - A sun move bakes once it has turned more than `REBAKE_ANGLE` and `REBAKE_MIN_INTERVAL` has passed
 *   since the last bake (unchanged from before #84).
 * - A sky Look change (#84) sets `lookDirty`; it bakes once `LOOK_REBAKE_INTERVAL` has passed since the
 *   last bake. Changes inside that window coalesce into one bake, and the flag stays set until it runs,
 *   so the final slider value always reaches the IBL (trailing edge).
 */
export const REBAKE_ANGLE = 2 * (Math.PI / 180);
export const REBAKE_MIN_INTERVAL = 0.5;
export const LOOK_REBAKE_INTERVAL = 0.2;

export interface RebakeState {
  /** No bake has run yet. */
  first: boolean;
  /** Seconds (same clock as `now`) of the last bake. */
  bakedAt: number;
  /** Angle in radians between the baked sun direction and the current one. */
  sunAngle: number;
  /** A sky Look value changed since the last bake. */
  lookDirty: boolean;
}

export function shouldRebake(s: RebakeState, now: number): boolean {
  if (s.first) return true;
  const since = now - s.bakedAt;
  if (s.sunAngle > REBAKE_ANGLE && since > REBAKE_MIN_INTERVAL) return true;
  return s.lookDirty && since >= LOOK_REBAKE_INTERVAL;
}
