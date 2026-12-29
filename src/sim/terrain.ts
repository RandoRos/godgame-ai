import { GRID_SIZE, WATER_LEVEL, type Terrain } from './types';

export const MIN_HEIGHT = -4;
export const MAX_HEIGHT = 12;

/** mulberry32 seeded PRNG, returns floats in [0,1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 2147483647);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise in [0,1). */
function valueNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x);
  const z0 = Math.floor(z);
  const fx = x - x0;
  const fz = z - z0;
  const sx = fx * fx * (3 - 2 * fx);
  const sz = fz * fz * (3 - 2 * fz);
  const a = hash2(x0, z0, seed);
  const b = hash2(x0 + 1, z0, seed);
  const c = hash2(x0, z0 + 1, seed);
  const d = hash2(x0 + 1, z0 + 1, seed);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

function fbm(x: number, z: number, seed: number): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let freq = 1;
  for (let o = 0; o < 4; o++) {
    sum += amp * valueNoise(x * freq, z * freq, seed + o * 101);
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

/** Corner heights of tile (x,z): [x,z], [x+1,z], [x,z+1], [x+1,z+1]. */
export function tileCornerHeights(
  t: Terrain,
  x: number,
  z: number,
): [number, number, number, number] {
  return [t.heightAt(x, z), t.heightAt(x + 1, z), t.heightAt(x, z + 1), t.heightAt(x + 1, z + 1)];
}

/**
 * Water-tile rule used by the people sim: a tile is water when ALL four corners are at or below
 * WATER_LEVEL (fully submerged). Shore tiles with at least one corner above water are land and walkable.
 * Every buildable tile (`isFlat`) is land under this rule. Off-grid tiles count as water.
 */
export function isWaterTile(t: Terrain, x: number, z: number): boolean {
  if (x < 0 || z < 0 || x >= t.size || z >= t.size) return true;
  // Four reads, no temporary array: this runs several times per walker per tick.
  return t.heightAt(x, z) <= WATER_LEVEL && t.heightAt(x + 1, z) <= WATER_LEVEL &&
    t.heightAt(x, z + 1) <= WATER_LEVEL && t.heightAt(x + 1, z + 1) <= WATER_LEVEL;
}

/**
 * Raise tile (tx, tz) by one step: every corner at the tile's lowest corner height goes up one level through
 * `t.raise`, so a flat tile rises as a block and a sloped tile levels upward. The step rule is kept by
 * terrain.raise's propagation. Returns false (and changes nothing) for non-integer or off-grid tiles;
 * returns true otherwise, even if MAX_HEIGHT stopped the edit.
 */
export function raiseTile(t: Terrain, tx: number, tz: number): boolean {
  return editTile(t, tx, tz, 1);
}

/** Mirror of `raiseTile`: every corner at the tile's highest corner height goes down one level via `t.lower`. */
export function lowerTile(t: Terrain, tx: number, tz: number): boolean {
  return editTile(t, tx, tz, -1);
}

function editTile(t: Terrain, tx: number, tz: number, dir: 1 | -1): boolean {
  if (!Number.isInteger(tx) || !Number.isInteger(tz) || tx < 0 || tz < 0 || tx >= t.size || tz >= t.size) return false;
  const n = t.size + 1;
  const i = tz * n + tx;
  // Corner order: (x,z), (x+1,z), (x,z+1), (x+1,z+1). Pick the corners first, then edit, so an edit
  // that propagates into another corner cannot change which corners are moved.
  const c0 = t.heights[i]!, c1 = t.heights[i + 1]!, c2 = t.heights[i + n]!, c3 = t.heights[i + n + 1]!;
  const pick = dir > 0 ? Math.min(c0, c1, c2, c3) : Math.max(c0, c1, c2, c3);
  const edit = dir > 0 ? t.raise.bind(t) : t.lower.bind(t);
  if (c0 === pick) edit(tx, tz);
  if (c1 === pick && t.heights[i + 1] === c1) edit(tx + 1, tz);
  if (c2 === pick && t.heights[i + n] === c2) edit(tx, tz + 1);
  if (c3 === pick && t.heights[i + n + 1] === c3) edit(tx + 1, tz + 1);
  return true;
}

export function createTerrain(size: number = GRID_SIZE, seed = 1): Terrain {
  const n = size + 1;
  const heights = new Float32Array(n * n);

  const clampi = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
  const idx = (x: number, z: number) => z * n + x;

  /** Re-establish |h(a)-h(b)| <= 1 for 8-neighbors, starting from one changed vertex. */
  function propagate(sx: number, sz: number): void {
    const stack: number[] = [idx(sx, sz)];
    while (stack.length > 0) {
      const i = stack.pop()!;
      const h = heights[i];
      const x = i % n;
      const z = (i - x) / n;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const nx = x + dx;
          const nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
          const j = idx(nx, nz);
          const hj = heights[j];
          if (hj > h + 1) heights[j] = h + 1;
          else if (hj < h - 1) heights[j] = h - 1;
          else continue;
          stack.push(j);
        }
      }
    }
  }

  // Initial island: noise shaped by a radial falloff, quantized to levels.
  const rng = mulberry32(seed);
  const noiseSeed = Math.floor(rng() * 0x7fffffff);
  const cx = size / 2;
  const cz = size / 2;
  const scale = 4 / Math.max(size, 1);
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const dx = (x - cx) / cx;
      const dz = (z - cz) / cz;
      const d = Math.min(1, Math.sqrt(dx * dx + dz * dz));
      const falloff = 1 - d * d * (3 - 2 * d); // 1 center, 0 at edge
      const e = fbm(x * scale, z * scale, noiseSeed);
      // Plateau-ish shaping: quantize coarsely so flat areas appear.
      const v = (e - 0.5) * 1.2 + falloff * 1.1 - 0.35;
      const level = Math.round(v * 8);
      heights[idx(x, z)] = clampi(level, MIN_HEIGHT, MAX_HEIGHT);
    }
  }
  // Force sea on the border ring, then smooth to satisfy the step rule.
  for (let i = 0; i < n; i++) {
    for (const [x, z] of [[i, 0], [i, n - 1], [0, i], [n - 1, i]] as const) {
      heights[idx(x, z)] = Math.min(heights[idx(x, z)], WATER_LEVEL - 2);
    }
  }
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) propagate(x, z);

  const terrain: Terrain = {
    size,
    heights,
    heightAt(x, z) {
      const cx_ = clampi(Math.round(x), 0, size);
      const cz_ = clampi(Math.round(z), 0, size);
      return heights[idx(cx_, cz_)];
    },
    raise(x, z) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      const vx = Math.round(x);
      const vz = Math.round(z);
      if (vx < 0 || vz < 0 || vx > size || vz > size) return;
      const i = idx(vx, vz);
      if (heights[i] >= MAX_HEIGHT) return;
      heights[i] += 1;
      propagate(vx, vz);
    },
    lower(x, z) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      const vx = Math.round(x);
      const vz = Math.round(z);
      if (vx < 0 || vz < 0 || vx > size || vz > size) return;
      const i = idx(vx, vz);
      if (heights[i] <= MIN_HEIGHT) return;
      heights[i] -= 1;
      propagate(vx, vz);
    },
    isFlat(x, z) {
      if (x < 0 || z < 0 || x >= size || z >= size) return false;
      if (Number.isInteger(x) && Number.isInteger(z)) { // hot path: direct reads, no temporary array
        const i = z * n + x;
        const a = heights[i];
        return a > WATER_LEVEL && heights[i + 1] === a && heights[i + n] === a && heights[i + n + 1] === a;
      }
      const [a, b, c, d] = tileCornerHeights(terrain, x, z);
      return a === b && b === c && c === d && a > WATER_LEVEL;
    },
  };
  return terrain;
}
