// Pure math for the god-game camera. No three.js or DOM imports.
export interface CamState {
  x: number;
  z: number;
  yaw: number;
  dist: number;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Frame-rate independent exponential smoothing toward target. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return target + (current - target) * Math.exp(-lambda * Math.max(0, dt));
}

/** Shortest signed angular difference b - a in (-PI, PI]. */
export function angleDelta(a: number, b: number): number {
  const twoPi = Math.PI * 2;
  let d = (b - a) % twoPi;
  if (d > Math.PI) d -= twoPi;
  else if (d <= -Math.PI) d += twoPi;
  return d;
}

export function dampAngle(current: number, target: number, lambda: number, dt: number): number {
  return current + angleDelta(current, target) * (1 - Math.exp(-lambda * Math.max(0, dt)));
}

/**
 * World-space pan delta. right/forward are in [-1,1] (forward = away from camera).
 * Camera sits at target + (sin(yaw), ., cos(yaw)) * dist, so forward is -(sin,cos).
 */
export function panDelta(
  yaw: number, right: number, forward: number, speed: number, dt: number,
): { dx: number; dz: number } {
  const len = Math.hypot(right, forward);
  if (len === 0) return { dx: 0, dz: 0 };
  const r = right / Math.max(1, len);
  const f = forward / Math.max(1, len);
  const s = Math.sin(yaw);
  const c = Math.cos(yaw);
  const k = speed * dt;
  return { dx: (r * c - f * s) * k, dz: (-r * s - f * c) * k };
}

/** Multiplicative wheel zoom (deltaY > 0 zooms out), clamped. */
export function zoomDist(dist: number, wheelDelta: number, min: number, max: number, sensitivity = 0.0015): number {
  return clamp(dist * Math.exp(wheelDelta * sensitivity), min, max);
}

export function clampTarget(v: number, lo: number, hi: number): number {
  return clamp(v, lo, hi);
}

/** Camera position offset from target for a given yaw, pitch (radians above horizon) and distance. */
export function orbitOffset(yaw: number, pitch: number, dist: number): { x: number; y: number; z: number } {
  const h = Math.cos(pitch) * dist;
  return { x: Math.sin(yaw) * h, y: Math.sin(pitch) * dist, z: Math.cos(yaw) * h };
}
