// Pure helpers for the power bar and tribe panel. No DOM, so they run in Vitest.

/**
 * Bar fill for a two-tribe comparison: the leader fills its bar, the other is proportional.
 * Both 0 gives [0, 0]. Negative / non-finite values count as 0.
 */
export function barFractions(a: number, b: number): [number, number] {
  const x = Number.isFinite(a) && a > 0 ? a : 0;
  const y = Number.isFinite(b) && b > 0 ? b : 0;
  const m = Math.max(x, y);
  return m === 0 ? [0, 0] : [x / m, y / m];
}

export interface ManaRing {
  /** 0..1 progress toward `nextCost` (1 once every power is affordable). */
  fraction: number;
  /** Cheapest cost the mana has not reached yet, or null if all are affordable / no costs. */
  nextCost: number | null;
}

/** Progress of `mana` toward the cheapest power it can't afford yet. */
export function manaRing(mana: number, costs: readonly number[]): ManaRing {
  const m = Number.isFinite(mana) ? Math.max(0, mana) : 0;
  let next: number | null = null;
  for (const c of costs) if (c > m && (next === null || c < next)) next = c;
  if (next === null) return { fraction: costs.length ? 1 : 0, nextCost: null };
  return { fraction: Math.min(1, m / next), nextCost: next };
}

/**
 * Power cooldown display: `fraction` of the cooldown still to go (0..1, drives the dark sweep) and a label in game
 * seconds ("42" under a minute, "1:05" above). 10 ticks per game second.
 */
export function cooldownView(ticksLeft: number, totalTicks: number): { fraction: number; label: string } {
  const left = Math.max(0, ticksLeft);
  const fraction = totalTicks > 0 ? Math.min(1, left / totalTicks) : 0;
  const secs = Math.ceil(left / 10);
  const label = secs >= 60 ? `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}` : String(secs);
  return { fraction, label };
}
