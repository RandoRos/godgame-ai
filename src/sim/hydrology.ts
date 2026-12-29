// Deterministic hydrology simulation: highland springs, steepest-descent flowing rivers,
// highland basins/pools, and diffused soil moisture/fertility. Pure TypeScript, no three.js.
import { emitEvent } from './events';
import { isWaterTile } from './terrain';
import type { Spring, Terrain, WorldEcology, WorldState } from './types';

/** 8-neighbour directions matching `flowDir` indices 0..7 (clockwise from +X). */
export const FLOW_DIRS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 1],
  [1, 1, Math.SQRT2],
  [0, 1, 1],
  [-1, 1, Math.SQRT2],
  [-1, 0, 1],
  [-1, -1, Math.SQRT2],
  [0, -1, 1],
  [1, -1, Math.SQRT2],
];

/** Average of a tile's four corner heights. */
export function tileAvgHeight(terrain: Terrain, tx: number, tz: number): number {
  const n = terrain.size + 1;
  const h = terrain.heights;
  const k = tz * n + tx;
  return (h[k]! + h[k + 1]! + h[k + n]! + h[k + n + 1]!) * 0.25;
}

/** Maximum corner height difference inside tile (tx, tz). */
export function tileSlope(terrain: Terrain, tx: number, tz: number): number {
  const n = terrain.size + 1;
  const h = terrain.heights;
  const k = tz * n + tx;
  const a = h[k]!, b = h[k + 1]!, c = h[k + n]!, d = h[k + n + 1]!;
  return Math.max(a, b, c, d) - Math.min(a, b, c, d);
}

/** Create an empty `WorldEcology` allocated for `size x size` tiles. */
export function createEmptyEcology(size: number): WorldEcology {
  const tiles = size * size;
  const flowDir = new Int8Array(tiles);
  flowDir.fill(-1);
  return {
    size,
    springs: [],
    flow: new Float32Array(tiles),
    flowDir,
    moisture: new Float32Array(tiles),
    roads: new Uint8Array(tiles),
    forest: new Uint8Array(tiles),
    hydroVersion: 0,
    ecoVersion: 0,
  };
}

/**
 * Pick 2..4 deterministic natural highland springs on elevated peaks spaced apart across the island.
 * Returns fewer springs if the terrain has no elevated land (e.g. flat test maps).
 */
export function seedSprings(terrain: Terrain, rng: () => number): Spring[] {
  const size = terrain.size;
  const margin = Math.min(5, Math.floor(size / 6));
  const candidates: Array<{ x: number; z: number; h: number; tie: number }> = [];
  for (let z = margin; z < size - margin; z++) {
    for (let x = margin; x < size - margin; x++) {
      if (isWaterTile(terrain, x, z)) continue;
      const h = tileAvgHeight(terrain, x, z);
      if (h < 3.0) continue;
      // Prefer local peaks or upper ridges (not strictly surrounded by much higher tiles).
      candidates.push({ x, z, h, tie: rng() });
    }
  }
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => (b.h - a.h) || (a.tie - b.tie));

  const target = Math.max(2, Math.min(4, Math.round(size / 20)));
  const minDist = Math.max(8, Math.floor(size / 5));
  const minDistSq = minDist * minDist;
  const springs: Spring[] = [];
  for (const c of candidates) {
    if (springs.length >= target) break;
    let farEnough = true;
    for (const s of springs) {
      const dx = c.x - s.x, dz = c.z - s.z;
      if (dx * dx + dz * dz < minDistSq) { farEnough = false; break; }
    }
    if (farEnough) springs.push({ x: c.x, z: c.z });
  }
  return springs;
}

/**
 * Find a spill direction out of a flat plateau or shallow basin (bounded BFS up to `maxRadius` tiles).
 * Returns the first direction index (0..7) toward the nearest strictly lower tile, existing river, or sea,
 * or -1 if trapped in a closed crater.
 */
function findSpillDir(
  terrain: Terrain,
  flow: Float32Array,
  startX: number,
  startZ: number,
  startH: number,
  visited: Uint32Array,
  stamp: number,
  maxRadius = 6,
): number {
  const size = terrain.size;
  const qx: number[] = [startX];
  const qz: number[] = [startZ];
  const qFirstDir: number[] = [-1];
  const seen = new Set<number>([startZ * size + startX]);
  let head = 0;

  while (head < qx.length) {
    const cx = qx[head]!;
    const cz = qz[head]!;
    const fdir = qFirstDir[head]!;
    head++;

    for (let d = 0; d < FLOW_DIRS.length; d++) {
      const nx = cx + FLOW_DIRS[d]![0];
      const nz = cz + FLOW_DIRS[d]![1];
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      if (Math.abs(nx - startX) > maxRadius || Math.abs(nz - startZ) > maxRadius) continue;
      const nIdx = nz * size + nx;
      if (seen.has(nIdx)) continue;
      if (visited[nIdx] === stamp) continue;

      const dir0 = fdir === -1 ? d : fdir;
      if (isWaterTile(terrain, nx, nz)) return dir0;
      const nh = tileAvgHeight(terrain, nx, nz);
      if (nh < startH - 1e-4) return dir0;
      if (nh <= startH + 1e-4 && flow[nIdx]! > 0 && fdir !== -1) return dir0;
      if (nh <= startH + 1e-4) {
        seen.add(nIdx);
        qx.push(nx);
        qz.push(nz);
        qFirstDir.push(dir0);
      }
    }
  }
  return -1;
}

/**
 * Recompute flowing rivers from `world.ecology.springs` and diffuse soil moisture/fertility across the map.
 * Pure & deterministic — called on world creation and whenever terrain heights change.
 */
export function recomputeHydrology(world: WorldState, emit = false): void {
  const eco = world.ecology;
  if (!eco) return;
  const terrain = world.terrain;
  const size = terrain.size;
  const tiles = size * size;
  const { flow, flowDir, moisture } = eco;

  flow.fill(0);
  flowDir.fill(-1);

  const visited = new Uint32Array(tiles);
  let stamp = 0;
  const maxSteps = size * 3;

  for (const sp of eco.springs) {
    if (sp.x < 0 || sp.z < 0 || sp.x >= size || sp.z >= size) continue;
    if (isWaterTile(terrain, sp.x, sp.z)) continue;
    stamp++;
    let cx = sp.x;
    let cz = sp.z;

    for (let step = 0; step < maxSteps; step++) {
      const idx = cz * size + cx;
      visited[idx] = stamp;
      flow[idx] = flow[idx]! + 1.0;

      const ch = tileAvgHeight(terrain, cx, cz);
      let bestDir = -1;
      let bestScore = 0;

      for (let d = 0; d < FLOW_DIRS.length; d++) {
        const [dx, dz, dist] = FLOW_DIRS[d]!;
        const nx = cx + dx;
        const nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
        const nIdx = nz * size + nx;
        if (visited[nIdx] === stamp) continue;

        const nh = tileAvgHeight(terrain, nx, nz);
        const dh = ch - nh;
        if (dh <= 1e-4) continue;
        // Prefer steepest descent; slight pull toward existing river channels so streams merge naturally.
        const mergeBonus = flow[nIdx]! > 0 ? 0.35 : 0;
        const score = dh / dist + mergeBonus;
        if (score > bestScore) {
          bestScore = score;
          bestDir = d;
        }
      }

      if (bestDir < 0) {
        bestDir = findSpillDir(terrain, flow, cx, cz, ch, visited, stamp, 6);
      }
      if (bestDir < 0) {
        // Closed basin: water pools into a small highland pond.
        flow[idx] = flow[idx]! + 1.2;
        break;
      }

      flowDir[idx] = bestDir;
      const nx = cx + FLOW_DIRS[bestDir]![0];
      const nz = cz + FLOW_DIRS[bestDir]![1];
      if (isWaterTile(terrain, nx, nz)) break;
      cx = nx;
      cz = nz;
    }
  }

  // Base soil moisture from rivers, swamps, coast proximity, and elevation.
  const scratch = new Float32Array(tiles);
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const idx = z * size + x;
      if (isWaterTile(terrain, x, z)) {
        moisture[idx] = 0.65;
        continue;
      }
      if (flow[idx]! > 0) {
        moisture[idx] = 1.0;
        continue;
      }
      const h = tileAvgHeight(terrain, x, z);
      // Natural baseline: gently moist lowlands (~0.36), drier highlands (~0.10).
      let m = Math.max(0.08, Math.min(0.42, 0.38 - h * 0.032));
      // Mild coastal dampness when directly adjacent to ocean.
      if (
        (x > 0 && isWaterTile(terrain, x - 1, z)) ||
        (x + 1 < size && isWaterTile(terrain, x + 1, z)) ||
        (z > 0 && isWaterTile(terrain, x, z - 1)) ||
        (z + 1 < size && isWaterTile(terrain, x, z + 1))
      ) {
        m = Math.max(m, 0.44);
      }
      moisture[idx] = m;
    }
  }
  for (const s of world.swamps) {
    if (s.x >= 0 && s.z >= 0 && s.x < size && s.z < size) {
      moisture[s.z * size + s.x] = Math.max(moisture[s.z * size + s.x]!, 0.92);
    }
  }

  // 5-pass lateral moisture diffusion so river valleys radiate fertility ~5-6 tiles out.
  for (let pass = 0; pass < 5; pass++) {
    for (let z = 0; z < size; z++) {
      const row = z * size;
      for (let x = 0; x < size; x++) {
        const idx = row + x;
        let maxN = moisture[idx]!;
        if (x > 0) maxN = Math.max(maxN, moisture[idx - 1]! * 0.8);
        if (x + 1 < size) maxN = Math.max(maxN, moisture[idx + 1]! * 0.8);
        if (z > 0) maxN = Math.max(maxN, moisture[idx - size]! * 0.8);
        if (z + 1 < size) maxN = Math.max(maxN, moisture[idx + size]! * 0.8);
        scratch[idx] = maxN;
      }
    }
    moisture.set(scratch);
  }

  eco.hydroVersion++;
  if (emit) emitEvent(world, { kind: 'riversUpdated', tick: world.tick });
}

/**
 * Fertility growth multiplier for a tile:
 * - Arid ridges (`moisture <= 0.15`): ~0.85x
 * - Typical grass (`moisture ~ 0.35`): ~1.0x
 * - Irrigated river valleys (`moisture -> 1.0`): up to 1.35x
 */
export function fertilityMultiplier(world: WorldState, tx: number, tz: number): number {
  const eco = world.ecology;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return 1;
  const m = eco.moisture[tz * eco.size + tx]!;
  if (m >= 0.35) {
    return 1 + Math.min(1, (m - 0.35) / 0.65) * 0.35;
  }
  return 0.85 + (m / 0.35) * 0.15;
}

/** True when a tile carries flowing or pooled freshwater from a spring. */
export function isRiverTile(world: WorldState, tx: number, tz: number): boolean {
  const eco = world.ecology;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return false;
  return eco.flow[tz * eco.size + tx]! > 0;
}
