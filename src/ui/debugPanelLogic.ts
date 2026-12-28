/** Pure helpers for the debug panel. No DOM, so they run headless in Vitest. */

export const SPEED_MIN = 0.1;
export const SPEED_MAX = 20;
export const SPEED_SNAPS: readonly number[] = [0.1, 0.25, 0.5, 1, 2, 5, 10, 20];
export const SPEED_QUICK: readonly number[] = [0.25, 1, 5, 20];
/** Slider positions run 0..SLIDER_STEPS (integer range input). */
export const SLIDER_STEPS = 1000;
/** Snap when within this fraction of the slider's travel from a snap point. */
export const SNAP_TOLERANCE = 0.03;
export const TICKS_PER_SECOND = 10;
export const HOUSE_LEVEL_NAMES: readonly string[] = ['Tent', 'Hut', 'Cottage', 'Manor', 'Castle'];

const LOG_MIN = Math.log(SPEED_MIN);
const LOG_SPAN = Math.log(SPEED_MAX) - LOG_MIN;

/** Clamp to [SPEED_MIN, SPEED_MAX]; non-finite input falls back to 1. */
export function clampSpeed(m: number): number {
  if (!Number.isFinite(m)) return 1;
  return Math.min(SPEED_MAX, Math.max(SPEED_MIN, m));
}

/** Multiplier -> slider position (0..SLIDER_STEPS, integer), logarithmic. */
export function speedToSlider(m: number): number {
  const t = (Math.log(clampSpeed(m)) - LOG_MIN) / LOG_SPAN;
  return Math.round(t * SLIDER_STEPS);
}

/**
 * Slider position -> multiplier. Positions within SNAP_TOLERANCE of a snap point
 * return that snap point exactly; others round to two significant digits.
 */
export function sliderToSpeed(pos: number): number {
  const p = Number.isFinite(pos) ? Math.min(SLIDER_STEPS, Math.max(0, pos)) : speedToSlider(1);
  const t = p / SLIDER_STEPS;
  let best: number | null = null;
  let bestD = Infinity;
  for (const s of SPEED_SNAPS) {
    const d = Math.abs((Math.log(s) - LOG_MIN) / LOG_SPAN - t);
    if (d < bestD) { bestD = d; best = s; }
  }
  if (best !== null && bestD <= SNAP_TOLERANCE) return best;
  // Two significant digits so free values read cleanly (1.37 -> 1.4, 13.6 -> 14).
  return clampSpeed(Number(Math.exp(LOG_MIN + t * LOG_SPAN).toPrecision(2)));
}

/** "0.25×", "1×", "20×", "1.4×". */
export function formatSpeed(m: number): string {
  return `${Number(clampSpeed(m).toPrecision(3))}×`;
}

/** Game time from ticks as mm:ss. Minutes keep counting past 59 (e.g. "75:03"). */
export function formatGameTime(tick: number, ticksPerSecond = TICKS_PER_SECOND): string {
  const secs = Number.isFinite(tick) && tick > 0 ? Math.floor(tick / ticksPerSecond) : 0;
  const mm = Math.floor(secs / 60);
  const ss = secs % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export interface DebugPanelSettings { open: boolean; speed: number }

/** Parse persisted settings, tolerating missing or corrupt JSON. */
export function parseSettings(raw: string | null, fallback: DebugPanelSettings): DebugPanelSettings {
  if (!raw) return { ...fallback };
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== 'object') return { ...fallback };
    const o = v as Record<string, unknown>;
    return {
      open: typeof o.open === 'boolean' ? o.open : fallback.open,
      speed: typeof o.speed === 'number' && Number.isFinite(o.speed) ? clampSpeed(o.speed) : fallback.speed,
    };
  } catch {
    return { ...fallback };
  }
}

export interface ClockState { acc: number }
export interface ClockStep { steps: number; dropped: boolean }

/**
 * Fixed-timestep accumulator with a speed multiplier. Adds `dtMs * speed` of sim time
 * and returns how many ticks to run now (at most `maxSteps`). When the cap is hit the
 * backlog is dropped (sim slows down instead of the frame stalling) and `dropped` is true.
 * Paused: accumulator is cleared and no steps run.
 */
export function advanceClock(
  clock: ClockState, dtMs: number, speed: number, paused: boolean, tickMs: number, maxSteps: number,
): ClockStep {
  if (paused) { clock.acc = 0; return { steps: 0, dropped: false }; }
  clock.acc += Math.max(0, dtMs) * clampSpeed(speed);
  let steps = Math.floor(clock.acc / tickMs);
  let dropped = false;
  if (steps > maxSteps) { steps = maxSteps; dropped = true; }
  clock.acc -= steps * tickMs;
  if (dropped) clock.acc %= tickMs;
  return { steps, dropped };
}

/** Next snap point above (dir > 0) or below (dir < 0) `m`; stays at the end of the range. */
export function stepSnap(m: number, dir: number): number {
  const cur = clampSpeed(m);
  const eps = 1e-9;
  if (dir > 0) return SPEED_SNAPS.find((s) => s > cur + eps) ?? SPEED_MAX;
  if (dir < 0) return [...SPEED_SNAPS].reverse().find((s) => s < cur - eps) ?? SPEED_MIN;
  return cur;
}
