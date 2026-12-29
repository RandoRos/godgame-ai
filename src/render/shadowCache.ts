/**
 * Shadow-map cache policy for the cascaded sun shadows (pure logic, no three.js).
 *
 * Each cascade's ortho frustum is fitted with a margin of `margin[i]` world units on every side.
 * While the cascade's fitted (texel-snapped) centre stays within that margin of the centre it was
 * last rendered at, the cached map still covers the whole cascade slice and is reused. Static
 * caster or sun changes only mark cascades stale; stale cascades are refreshed at `budget` per
 * frame (oldest first) so a burst of changes never costs more than one or two cascade renders.
 */

export interface CascadePlanInput {
  /** Light-space distance between the cascade's current fitted centre and its last rendered centre. */
  moved: readonly number[];
  /** Extra coverage (world units) each cascade map has around the fitted frustum. */
  margin: readonly number[];
  /** Cascades whose content is out of date (casters/sun changed). Not mutated. */
  stale: readonly boolean[];
  /** Cascades with no valid map at all (never rendered, resized): always refreshed. */
  invalid: readonly boolean[];
  /** Frames since each cascade was last rendered; the oldest stale cascade goes first. */
  age?: readonly number[];
  /** Max stale cascades refreshed this frame (forced ones don't count against it). */
  budget: number;
}

/** Fraction of the margin after which a cascade is refreshed early (as a stale, budgeted update). */
export const SOFT_MOVE = 0.5;

/**
 * Which cascades to re-render this frame. A cascade is forced when its map is invalid or the
 * view moved past its margin (the map no longer covers the slice). Otherwise stale cascades and
 * those past `SOFT_MOVE` of their margin share `budget` updates, longest-unrendered first (ties: nearest cascade), so a cascade
 * that keeps going stale (e.g. a moving sun) can't starve the others.
 */
export function planCascadeUpdates(p: CascadePlanInput): boolean[] {
  const n = p.moved.length;
  const out = new Array<boolean>(n).fill(false);
  for (let i = 0; i < n; i++) {
    if (p.invalid[i] || !(p.moved[i]! <= p.margin[i]!)) out[i] = true;
  }
  const cand: number[] = [];
  for (let i = 0; i < n; i++) {
    if (!out[i] && (p.stale[i] || p.moved[i]! > p.margin[i]! * SOFT_MOVE)) cand.push(i);
  }
  const age = p.age;
  if (age) cand.sort((a, b) => age[b]! - age[a]! || a - b);
  const take = Math.min(cand.length, Math.max(0, Math.floor(p.budget)));
  for (let k = 0; k < take; k++) out[cand[k]!] = true;
  return out;
}

/** True when the sun turned more than `eps` radians between the two unit directions. */
export function sunTurned(ax: number, ay: number, az: number, bx: number, by: number, bz: number, eps: number): boolean {
  const d = ax * bx + ay * by + az * bz;
  return d < Math.cos(eps);
}
