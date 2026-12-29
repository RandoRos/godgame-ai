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
