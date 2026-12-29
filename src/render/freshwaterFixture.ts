import { FLOW_DIRS } from '../sim/hydrology';
import { WATER_LEVEL } from '../sim/types';
import type { Terrain, WorldEcology } from '../sim/types';

/**
 * Hand-authored freshwater test world for `preview.html?view=river` (render-only, no sim): a great
 * river from a highland spring stepping down terraces in waterfalls, through a lake, meandering
 * across a wide plain past a lily pond, over a last cascade and out through a braided delta to the
 * sea. Channels are carved one level deep and `waterSurface` is filled the way the sim contract
 * describes (rivers slope downstream, pools share one flat level).
 */
export const FIXTURE_SIZE = 64;
const N = FIXTURE_SIZE + 1;

/** River centre line (tile coordinates), spring first. */
const PATH: [number, number][] = [
  [6.5, 30.5], [9, 31], [12, 30], [15, 28.5], [18, 29.5], [21, 31.5], [24, 32.5],
  [26.5, 32.5], [29.5, 33], [32, 34.5], [34, 38], [36.5, 41], [39.5, 41.5], [41.5, 38.5], [42, 34],
  [43.5, 30], [46, 28.5], [48.5, 30], [51, 32.5], [54, 33.5], [57.5, 34], [60, 34],
];
const LAKE: [number, number, number] = [25, 32.5, 3.6];
const POND: [number, number, number] = [35.5, 26.5, 1.9];
/** Delta branches across the low terrace (carved to sea level). */
const DELTA: [number, number][][] = [
  [[52, 32.5], [55, 29.5], [58.5, 27.5]],
  [[52, 32.5], [55.5, 37], [58.5, 39.5]],
];
/** Surface sits this far below the uncarved terrace level. */
const BANK = 0.18;

function terraceLevel(x: number, z: number): number {
  const b = x + 1.4 * Math.sin(z * 0.21) + 0.8 * Math.sin(z * 0.47 + 1);
  let v = b < 10 ? 7 : b < 15 ? 6 : b < 20 ? 5 : b < 31 ? 4 : b < 46 ? 3 : b < 51 ? 2 : b < 56 ? 1 : b < 57 ? 0 : b < 59 ? -1 : -2;
  // Hills framing the valley north and south.
  const edgeZ = Math.min(z, FIXTURE_SIZE - z);
  if (b < 46 && edgeZ < 12) v += edgeZ < 6 ? 2 : 1;
  // Island falloff on the west, north and south edges.
  const edge = Math.min(x, z, FIXTURE_SIZE - z);
  if (edge < 4) v = Math.min(v, Math.round(edge * 1.5) - 2);
  return v;
}

function distToPolyline(px: number, pz: number, pts: [number, number][]): { d: number; t: number } {
  let best = Infinity, bt = 0, acc = 0, total = 0;
  for (let i = 0; i < pts.length - 1; i++) total += Math.hypot(pts[i + 1]![0] - pts[i]![0], pts[i + 1]![1] - pts[i]![1]);
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i]!, [bx, bz] = pts[i + 1]!;
    const ex = bx - ax, ez = bz - az, l = Math.hypot(ex, ez);
    const t = Math.max(0, Math.min(1, ((px - ax) * ex + (pz - az) * ez) / (l * l)));
    const d = Math.hypot(ax + ex * t - px, az + ez * t - pz);
    if (d < best) { best = d; bt = (acc + t * l) / total; }
    acc += l;
  }
  return { d: best, t: bt };
}

/** Flow along the river: a stream at the spring growing into a great river below the lake. */
const flowAt = (t: number): number => (t < 0.25 ? 2 + t * 16 : 6 + (t - 0.25) * 8);
const halfWidthAt = (t: number): number => Math.min(2.2, 0.3 + 0.38 * Math.sqrt(Math.max(0, flowAt(t) - 1)));

class FixtureTerrain implements Terrain {
  readonly size = FIXTURE_SIZE;
  readonly heights = new Float32Array(N * N);
  readonly base = new Float32Array(N * N);
  constructor() {
    const h = this.heights;
    for (let z = 0; z <= FIXTURE_SIZE; z++) for (let x = 0; x <= FIXTURE_SIZE; x++) h[z * N + x] = terraceLevel(x, z);
    for (let i = 0; i < h.length; i++) this.propagate(i);
    this.base.set(h);
    // Carve: river channel one level deep, lake and pond basins, delta channels down to sea level.
    for (let z = 0; z <= FIXTURE_SIZE; z++) {
      for (let x = 0; x <= FIXTURE_SIZE; x++) {
        const i = z * N + x;
        const b = this.base[i]!;
        const r = distToPolyline(x, z, PATH);
        let v = b;
        if (r.d < halfWidthAt(r.t) * 0.95 && b > WATER_LEVEL) v = b - 1;
        const dl = Math.hypot(x - LAKE[0], z - LAKE[1]);
        if (dl < LAKE[2]) v = Math.min(v, dl < LAKE[2] * 0.45 ? 2 : 3);
        const dp = Math.hypot(x - POND[0], z - POND[1]);
        if (dp < POND[2]) v = Math.min(v, 2);
        for (const br of DELTA) if (distToPolyline(x, z, br).d < 1.1 && b <= 2) v = Math.min(v, WATER_LEVEL);
        h[i] = v;
      }
    }
    for (let i = 0; i < h.length; i++) this.propagateDown(i);
  }
  private propagate(start: number): void {
    const h = this.heights;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % N, z = (i - x) / N;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if ((!dx && !dz) || nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const j = nz * N + nx;
          if (h[j]! > h[i]! + 1) h[j] = h[i]! + 1;
          else if (h[j]! < h[i]! - 1) h[j] = h[i]! - 1;
          else continue;
          stack.push(j);
        }
      }
    }
  }
  /** Only lowers neighbours, so carved channels keep their depth. */
  private propagateDown(start: number): void {
    const h = this.heights;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % N, z = (i - x) / N;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if ((!dx && !dz) || nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const j = nz * N + nx;
          if (h[j]! > h[i]! + 1) { h[j] = h[i]! + 1; stack.push(j); }
        }
      }
    }
  }
  heightAt(x: number, z: number): number {
    const cx = Math.min(FIXTURE_SIZE, Math.max(0, Math.round(x)));
    const cz = Math.min(FIXTURE_SIZE, Math.max(0, Math.round(z)));
    return this.heights[cz * N + cx]!;
  }
  raise(): void {}
  lower(): void {}
  isFlat(x: number, z: number): boolean {
    if (x < 0 || z < 0 || x >= FIXTURE_SIZE || z >= FIXTURE_SIZE) return false;
    const h = this.heights, k = z * N + x;
    const a = h[k]!;
    return a > WATER_LEVEL && h[k + 1] === a && h[k + N] === a && h[k + N + 1] === a;
  }
}

export interface RiverFixture {
  terrain: Terrain;
  ecology: WorldEcology;
}

export function createRiverFixture(): RiverFixture {
  const terrain = new FixtureTerrain();
  const size = FIXTURE_SIZE;
  const tiles = size * size;
  const flow = new Float32Array(tiles);
  const flowDir = new Int8Array(tiles).fill(-1);
  const waterSurface = new Float32Array(tiles).fill(NaN);
  const moisture = new Float32Array(tiles).fill(0.35);
  const baseMin = (x: number, z: number): number => {
    const b = terrain.base, k = z * N + x;
    return Math.min(b[k]!, b[k + 1]!, b[k + N]!, b[k + N + 1]!);
  };
  const tileMin = (x: number, z: number): number => {
    const h = terrain.heights, k = z * N + x;
    return Math.min(h[k]!, h[k + 1]!, h[k + N]!, h[k + N + 1]!);
  };
  const isSea = (x: number, z: number): boolean => tileMin(x, z) <= WATER_LEVEL && Math.max(...[0, 1, N, N + 1].map((o) => terrain.heights[z * N + x + o]!)) <= WATER_LEVEL;

  // Lake and pond tiles: flat shared level, no outflow.
  const lakeLevel = 4 - BANK, pondLevel = 3 - BANK;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      if (Math.hypot(x + 0.5 - LAKE[0], z + 0.5 - LAKE[1]) < LAKE[2] - 0.4) { waterSurface[i] = lakeLevel; flow[i] = 9; }
      if (Math.hypot(x + 0.5 - POND[0], z + 0.5 - POND[1]) < POND[2] - 0.3) { waterSurface[i] = pondLevel; flow[i] = 1.5; }
    }
  }
  // Fill each basin to its level: smoothing lowers the rim below the surface, and a dry tile whose
  // mean ground sits under the level would leave the water sheet floating over a sunken bank.
  for (let pass = 0; pass < 3; pass++) {
    const prev = waterSurface.slice();
    for (let z = 1; z < size - 1; z++) {
      for (let x = 1; x < size - 1; x++) {
        const i = z * size + x;
        if (Number.isFinite(prev[i]!)) continue;
        const near = Math.hypot(x + 0.5 - LAKE[0], z + 0.5 - LAKE[1]) < LAKE[2] + 0.8 || Math.hypot(x + 0.5 - POND[0], z + 0.5 - POND[1]) < POND[2] + 0.8;
        if (!near) continue;
        for (const j of [i - 1, i + 1, i - size, i + size]) {
          const L = prev[j]!;
          if (!(flow[j] === 9 || flow[j] === 1.5) || !Number.isFinite(L)) continue;
          const mean = (terrain.heights[z * N + x]! + terrain.heights[z * N + x + 1]! + terrain.heights[(z + 1) * N + x]! + terrain.heights[(z + 1) * N + x + 1]!) / 4;
          if (mean < L - 0.02) { waterSurface[i] = L; flow[i] = flow[j]!; break; }
        }
      }
    }
  }
  // Rasterise the river centre line into an 8-connected tile chain with flow directions.
  const chain: [number, number][] = [];
  const total = (() => { let a = 0; for (let i = 0; i < PATH.length - 1; i++) a += Math.hypot(PATH[i + 1]![0] - PATH[i]![0], PATH[i + 1]![1] - PATH[i]![1]); return a; })();
  for (let i = 0; i < PATH.length - 1; i++) {
    const [ax, az] = PATH[i]!, [bx, bz] = PATH[i + 1]!;
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) * 3);
    for (let s = 0; s <= steps; s++) {
      const tx = Math.floor(ax + (bx - ax) * (s / steps)), tz = Math.floor(az + (bz - az) * (s / steps));
      const last = chain[chain.length - 1];
      if (last && last[0] === tx && last[1] === tz) continue;
      if (last && Math.abs(last[0] - tx) + Math.abs(last[1] - tz) === 2 && chain.length > 1) {
        const prev = chain[chain.length - 2]!;
        if (Math.abs(prev[0] - tx) <= 1 && Math.abs(prev[1] - tz) <= 1) chain.pop();
      }
      chain.push([tx, tz]);
    }
  }
  let acc = 0;
  for (let c = 0; c < chain.length; c++) {
    const [x, z] = chain[c]!;
    const i = z * size + x;
    if (isSea(x, z)) break;
    if (c > 0) acc += Math.hypot(x - chain[c - 1]![0], z - chain[c - 1]![1]);
    const inLake = Number.isFinite(waterSurface[i]!) && flow[i] === 9;
    const next = chain[c + 1];
    if (!inLake) {
      flow[i] = flowAt(Math.min(1, acc / total));
      waterSurface[i] = baseMin(x, z) - BANK;
    }
    if (next) {
      const d = FLOW_DIRS.findIndex(([dx, dz]) => dx === next[0] - x && dz === next[1] - z);
      // Lakes keep flowDir -1 (still water); the river leaves from the lake's outlet tile.
      const nextLake = Number.isFinite(waterSurface[next[1] * size + next[0]]!) && flow[next[1] * size + next[0]] === 9;
      if (!inLake || !nextLake) flowDir[i] = inLake && nextLake ? -1 : d;
      if (inLake && nextLake) flowDir[i] = -1;
    }
  }
  // A lake tile with an outflow is the outlet: it keeps the lake level.
  for (let i = 0; i < tiles; i++) {
    if (flow[i] === 9 && flowDir[i]! >= 0) { waterSurface[i] = lakeLevel; flow[i] = 8; }
    if (Number.isFinite(waterSurface[i]!)) moisture[i] = 1;
  }
  const ecology: WorldEcology = {
    size,
    springs: [{ x: chain[0]![0], z: chain[0]![1], discharge: 6 }],
    flow, flowDir, moisture,
    roads: new Uint8Array(tiles),
    forest: new Uint8Array(tiles),
    hydroVersion: 1,
    ecoVersion: 1,
    waterSurface,
  };
  return { terrain, ecology };
}
