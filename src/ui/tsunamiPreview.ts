// Tsunami brush preview (#44): the sim's own predictor, cached per hovered tile and tick, plus pure boundary-contour
// and seaward reticle geometry for brushFeedback.ts. No DOM, no three.js.
import { predictTsunami, type TsunamiPlan } from '../sim/tsunami';
import type { WorldState } from '../sim/types';
import type { Tile } from './picking';

export interface TsunamiPreviewCache {
  /**
   * The wave a Tsunami cast on `tile` would send, or null when the tile is not a valid coastal target. Aims at the
   * tile centre, like the power click in main.ts, so the preview is exactly what `castPower` will do this tick.
   */
  evaluate(world: WorldState, tile: Tile | null): TsunamiPlan | null;
  /** How many times the predictor has run (tests and perf checks). */
  runs(): number;
}

/** Reruns `predictTsunami` only when the hovered tile or the world tick changes (terrain and rivers change only in ticks). */
export function createTsunamiPreviewCache(predict = predictTsunami): TsunamiPreviewCache {
  let key = '';
  let plan: TsunamiPlan | null = null;
  let count = 0;
  return {
    evaluate(world, tile) {
      if (!tile) return null;
      const k = `${tile.x},${tile.z},${world.tick},${world.terrain.size}`;
      if (k !== key) {
        key = k;
        count++;
        plan = predict(world, tile.x + 0.5, tile.z + 0.5);
      }
      return plan;
    },
    runs: () => count,
  };
}

/** Seaward anchor for the Tsunami targeting reticle: ~2.6 tiles offshore of the first flooded land tiles. */
export interface TsunamiReticleAnchor {
  /** World X of the reticle centre (over the coastal surf / shallows). */
  cx: number;
  /** World Z of the reticle centre. */
  cz: number;
  /** Signed projection of the shoreline along `(dirX, dirZ)` relative to `(plan.x, plan.z)`. */
  uCoast: number;
}

/**
 * Compute where the concentric Tsunami direction reticle sits at sea: just offshore of the coastal entry tiles (`d < 0.5`)
 * along the wave's travel axis, aligned laterally with the target and coast opening. Pure, no allocation.
 */
export function tsunamiReticleAnchor(plan: TsunamiPlan): TsunamiReticleAnchor {
  const { x, z, dirX, dirZ, tiles } = plan;
  const px = -dirZ, pz = dirX;
  let uSum = 0, vSum = 0, nc = 0;
  let uMin = Infinity;
  for (let i = 0; i < tiles.length; i++) {
    const c = tiles[i]!;
    const dx = c.x + 0.5 - x, dz = c.z + 0.5 - z;
    const u = dx * dirX + dz * dirZ;
    if (u < uMin) uMin = u;
    if (c.d < 0.5) {
      uSum += u;
      vSum += dx * px + dz * pz;
      nc++;
    }
  }
  const uCoast = (nc > 0 ? uSum / nc : Number.isFinite(uMin) ? uMin : 0) - 0.5;
  const vOff = nc > 0 ? (vSum / nc) * 0.5 : 0;
  const uReticle = uCoast - 3.5;
  return {
    cx: x + dirX * uReticle + px * vOff,
    cz: z + dirZ * uReticle + pz * vOff,
    uCoast,
  };
}

/**
 * Extract closed, corner-smoothed world-space perimeter loops wrapping the integer tiles of a Tsunami plan.
 * Captures both outer boundaries and interior plateau holes; collinear grid segments are merged and rounded with
 * `smoothPasses` Chaikin passes (default 2) so the contour hugs terrain organically instead of stair-stepping.
 */
export function tsunamiBoundaryLoops(
  tiles: readonly { x: number; z: number }[],
  smoothPasses = 2,
): [number, number][][] {
  if (tiles.length === 0) return [];
  const stride = 1024;
  const tileKey = (x: number, z: number): number => (z + 64) * stride + (x + 64);
  const occ = new Set<number>();
  for (let i = 0; i < tiles.length; i++) occ.add(tileKey(tiles[i]!.x, tiles[i]!.z));

  interface Edge { x0: number; z0: number; x1: number; z1: number; dir: number; used: boolean }
  const edges: Edge[] = [];
  const outByVert = new Map<number, number[]>();
  const addEdge = (x0: number, z0: number, x1: number, z1: number, dir: number): void => {
    const id = edges.length;
    edges.push({ x0, z0, x1, z1, dir, used: false });
    const k = tileKey(x0, z0);
    let list = outByVert.get(k);
    if (!list) { list = []; outByVert.set(k, list); }
    list.push(id);
  };

  // Directed clockwise edges around occupied tiles (interior on the right).
  // dir: 0 = +x, 1 = +z, 2 = -x, 3 = -z.
  for (let i = 0; i < tiles.length; i++) {
    const { x, z } = tiles[i]!;
    if (!occ.has(tileKey(x, z - 1))) addEdge(x, z, x + 1, z, 0);
    if (!occ.has(tileKey(x + 1, z))) addEdge(x + 1, z, x + 1, z + 1, 1);
    if (!occ.has(tileKey(x, z + 1))) addEdge(x + 1, z + 1, x, z + 1, 2);
    if (!occ.has(tileKey(x - 1, z))) addEdge(x, z + 1, x, z, 3);
  }

  const loops: [number, number][][] = [];
  for (let i = 0; i < edges.length; i++) {
    if (edges[i]!.used) continue;
    const raw: [number, number][] = [];
    let cur = edges[i]!;
    const startX = cur.x0, startZ = cur.z0;
    for (;;) {
      cur.used = true;
      raw.push([cur.x0, cur.z0]);
      if (cur.x1 === startX && cur.z1 === startZ) break;
      const cands = outByVert.get(tileKey(cur.x1, cur.z1));
      if (!cands) break;
      // On diagonal-touching figure-8 corners, pick the right-most turn so loops stay simple and non-crossing.
      let next: Edge | null = null;
      let bestTurn = -1;
      for (let c = 0; c < cands.length; c++) {
        const e = edges[cands[c]!]!;
        if (e.used) continue;
        const turn = (e.dir - cur.dir + 4) % 4; // 1 = right turn, 0 = straight, 3 = left turn
        const prio = turn === 1 ? 3 : turn === 0 ? 2 : turn === 3 ? 1 : 0;
        if (prio > bestTurn) { bestTurn = prio; next = e; }
      }
      if (!next) break;
      cur = next;
    }
    if (raw.length < 3) continue;

    // Merge collinear consecutive vertices so Chaikin rounds true corners without pinching straight edges.
    let pts: [number, number][] = [];
    const m = raw.length;
    for (let k = 0; k < m; k++) {
      const a = raw[(k - 1 + m) % m]!;
      const b = raw[k]!;
      const c = raw[(k + 1) % m]!;
      if ((b[0] - a[0]) * (c[1] - b[1]) !== (b[1] - a[1]) * (c[0] - b[0])) pts.push(b);
    }
    if (pts.length < 3) continue;

    // Subtle Chaikin corner rounding (clamped cut distance <= 0.28 tiles so long straight runs stay faithful).
    for (let pass = 0; pass < smoothPasses; pass++) {
      const next: [number, number][] = [];
      const n = pts.length;
      for (let k = 0; k < n; k++) {
        const p0 = pts[k]!, p1 = pts[(k + 1) % n]!;
        const dx = p1[0] - p0[0], dz = p1[1] - p0[1];
        const len = Math.hypot(dx, dz);
        const f = len > 1e-4 ? Math.min(0.25, 0.28 / len) : 0.25;
        next.push([p0[0] + dx * f, p0[1] + dz * f]);
        next.push([p1[0] - dx * f, p1[1] - dz * f]);
      }
      pts = next;
    }
    loops.push(pts);
  }
  return loops;
}
