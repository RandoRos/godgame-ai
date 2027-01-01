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

// Overlay scratch for tileEditFootprint: ovGen[i] === ovStamp means ovH[i] holds the simulated height of vertex i.
let ovH = new Float32Array(0);
let ovGen = new Int32Array(0);
let ovStamp = 0;
const ovStack: number[] = [];

/**
 * Vertex indices (row-major, `z * (size + 1) + x`) that `raiseTile` (dir 1) or `lowerTile` (dir -1) on tile (tx, tz)
 * would change, including corners moved by the step-rule propagation. The terrain is not modified: the edit is
 * simulated on an overlay with the same corner choice and propagation as `createTerrain`'s raise/lower.
 * Each index appears once; `out` is cleared and returned. When `outHeights` is given, it is cleared and filled
 * with the simulated post-edit height for each corresponding vertex in `out`. Non-integer or off-grid tiles change nothing.
 */
export function tileEditFootprint(
  t: Terrain, tx: number, tz: number, dir: 1 | -1, out: number[] = [], outHeights?: number[],
): number[] {
  out.length = 0;
  if (outHeights) outHeights.length = 0;
  if (!Number.isInteger(tx) || !Number.isInteger(tz) || tx < 0 || tz < 0 || tx >= t.size || tz >= t.size) return out;
  const n = t.size + 1;
  const verts = n * n;
  if (ovGen.length < verts) { ovH = new Float32Array(verts); ovGen = new Int32Array(verts); ovStamp = 0; }
  const stamp = ++ovStamp;
  const src = t.heights;
  const get = (i: number) => (ovGen[i] === stamp ? ovH[i]! : src[i]!);
  const set = (i: number, v: number) => {
    if (ovGen[i] !== stamp) { ovGen[i] = stamp; out.push(i); }
    ovH[i] = v;
  };
  const editVertex = (vx: number, vz: number) => {
    const i = vz * n + vx;
    const h0 = get(i);
    if (dir > 0 ? h0 >= MAX_HEIGHT : h0 <= MIN_HEIGHT) return;
    set(i, h0 + dir);
    ovStack.length = 0;
    ovStack.push(i);
    while (ovStack.length > 0) {
      const ci = ovStack.pop()!;
      const h = get(ci);
      const cx = ci % n, cz = (ci - cx) / n;
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dz === 0) continue;
          const nx = cx + dx, nz = cz + dz;
          if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
          const j = nz * n + nx;
          const hj = get(j);
          if (hj > h + 1) set(j, h + 1);
          else if (hj < h - 1) set(j, h - 1);
          else continue;
          ovStack.push(j);
        }
    }
  };
  const i = tz * n + tx;
  const c0 = src[i]!, c1 = src[i + 1]!, c2 = src[i + n]!, c3 = src[i + n + 1]!;
  const pick = dir > 0 ? Math.min(c0, c1, c2, c3) : Math.max(c0, c1, c2, c3);
  if (c0 === pick) editVertex(tx, tz);
  if (c1 === pick && get(i + 1) === c1) editVertex(tx + 1, tz);
  if (c2 === pick && get(i + n) === c2) editVertex(tx, tz + 1);
  if (c3 === pick && get(i + n + 1) === c3) editVertex(tx + 1, tz + 1);
  // A vertex pushed away and back again ends unchanged; drop it so the footprint lists only real changes.
  let k = 0;
  for (const v of out) {
    const nh = ovH[v]!;
    if (nh !== src[v]) {
      out[k] = v;
      if (outHeights) outHeights[k] = nh;
      k++;
    }
  }
  out.length = k;
  if (outHeights) outHeights.length = k;
  return out;
}

/** Re-establish |h(a)-h(b)| <= 1 for 8-neighbours of a (size+1)² height grid, starting from one changed vertex. */
function propagateFrom(heights: Float32Array, n: number, sx: number, sz: number): void {
  const stack: number[] = [sz * n + sx];
  while (stack.length > 0) {
    const i = stack.pop()!;
    const h = heights[i]!;
    const x = i % n;
    const z = (i - x) / n;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        const nx = x + dx;
        const nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        const j = nz * n + nx;
        const hj = heights[j]!;
        if (hj > h + 1) heights[j] = h + 1;
        else if (hj < h - 1) heights[j] = h - 1;
        else continue;
        stack.push(j);
      }
    }
  }
}

/**
 * A `Terrain` backed by an existing height grid ((size+1)² vertices, row-major) with the same raise/lower
 * step-rule propagation and height limits as `createTerrain`. Edits write into `heights`. No generation and
 * no river/lake features: used for scratch copies such as `projectQueuedHeights`.
 */
export function terrainOverHeights(size: number, heights: Float32Array): Terrain {
  const n = size + 1;
  if (heights.length !== n * n) throw new Error(`terrainOverHeights: expected ${n * n} heights, got ${heights.length}`);
  const clampi = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
  const idx = (x: number, z: number) => z * n + x;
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
      propagateFrom(heights, n, vx, vz);
    },
    lower(x, z) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) return;
      const vx = Math.round(x);
      const vz = Math.round(z);
      if (vx < 0 || vz < 0 || vx > size || vz > size) return;
      const i = idx(vx, vz);
      if (heights[i] <= MIN_HEIGHT) return;
      heights[i] -= 1;
      propagateFrom(heights, n, vx, vz);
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

export function createTerrain(size: number = GRID_SIZE, seed = 1): Terrain {
  const n = size + 1;
  const heights = new Float32Array(n * n);

  const clampi = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
  const idx = (x: number, z: number) => z * n + x;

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
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) propagateFrom(heights, n, x, z);

  // Great river valleys, deltas and lakes. Only lowers vertices, and propagates after each lowered vertex, so the
  // step rule keeps holding (lowering one vertex of a valid grid can only push neighbours down).
  let features: TerrainFeatures = { rivers: [], lakes: [] };
  if (size >= GREAT_RIVER_MIN_SIZE) {
    features = carveFeatures(heights, size, rng, (vx, vz, target) => {
      const i = idx(vx, vz);
      const t = Math.max(MIN_HEIGHT, target);
      if (heights[i]! <= t) return;
      heights[i] = t;
      propagateFrom(heights, n, vx, vz);
    });
  }

  const terrain = terrainOverHeights(size, heights);
  featureMap.set(terrain, features);
  return terrain;
}

// ---------------------------------------------------------------------------------------------------------------
// Great rivers, deltas and lakes (generation only). All distances are in tiles, heights in levels.

/** Maps smaller than this (in tiles) get a plain island: no great rivers or lakes. Keeps small test maps simple. */
export const GREAT_RIVER_MIN_SIZE = 48;
/** Great river valleys carved per island (0..2). Each runs from the central highland to the sea. */
export const GREAT_RIVER_COUNT = 2;
/**
 * Minimum distance (tiles) from the island summit to each great river's springhead. The springhead moves further out
 * to the rim of the summit plateau (at most 40% of the way to the coast) so the flat summit is not cut by valleys.
 */
export const GREAT_RIVER_SOURCE_OFFSET = 4;
/** A river is only carved when its straight run from its springhead to the coast is at least this long (tiles). */
export const GREAT_RIVER_MIN_LENGTH = 12;
/**
 * Channel groove half-width: vertices this close to the centreline sit one level below the valley floor. Below 0.5 no
 * tile can get all four corners in the groove, so river tiles are slopes (never `isFlat`) and never turn into sea tiles.
 * Walkers are drawn to flat tiles but cannot settle on river tiles, so flat river beds would trap them.
 */
export const RIVER_CHANNEL_HALF_WIDTH = 0.45;
/** Valley floor half-width: vertices this close to the centreline sit at the floor level (a flat, buildable floodplain). */
export const RIVER_FLOOR_HALF_WIDTH = 2.2;
/** Bank run: tiles of horizontal distance per level the banks climb out of the valley (1.2 = short terraced cliffs). */
export const RIVER_BANK_RUN = 1.2;
/** How many levels the valley floor sits below the original ground along the river (running minimum downstream). */
export const RIVER_VALLEY_DEPTH = 1;
/** Peak sideways swing of the meander, in tiles (scaled by 0.8..1.2 per river). */
export const RIVER_MEANDER_AMPLITUDE = 2.6;
/** Distance along the river between two bends on the same side, in tiles. */
export const RIVER_MEANDER_WAVELENGTH = 13;
/** Length of the delta fan from its apex to the coast, in tiles. Rivers shorter than ~3x this get no delta. */
export const RIVER_DELTA_LENGTH = 6;
/** Half-angle (radians) between the outer delta mouths and the river direction. */
export const RIVER_DELTA_SPREAD = 0.55;
/** Natural lakes away from the rivers (0..2). Each sits in a carved bowl on a plateau and gets a small spring. */
export const LAKE_COUNT = 2;
/** Carve one lake as a widening of a great river (the first with a flat stretch of valley floor at level >= 2). */
export const RIVER_LAKE = true;
/** Lake bowl radius range, in tiles. */
export const LAKE_RADIUS_MIN = 2.5;
export const LAKE_RADIUS_MAX = 3.5;

/** One carved great river. Points are continuous world (x, z) positions; tiles are integer tile coords. */
export interface GreatRiverFeature {
  /** Source tile: the great spring sits here, in a small springhead pool. */
  source: { x: number; z: number };
  /** Valley centreline from the source to the delta apex (or the sea when there is no delta), 0.5-tile spacing. */
  path: Array<[number, number]>;
  /** Delta apex tile where the river splits into its mouths, or null when the river has no delta. */
  apex: { x: number; z: number } | null;
  /** Each mouth as 8-connected tiles from the apex tile out into the sea. */
  mouths: Array<Array<[number, number]>>;
}

/** One carved lake basin. */
export interface LakeFeature {
  /** Centre tile. */
  x: number;
  z: number;
  radius: number;
  /** True when the lake is a widening of a great river (fed by it); false for an off-river lake with its own spring. */
  onRiver: boolean;
}

/** What map generation carved, for hydrology (spring placement, delta splits) and debugging. */
export interface TerrainFeatures {
  rivers: GreatRiverFeature[];
  lakes: LakeFeature[];
}

const featureMap = new WeakMap<Terrain, TerrainFeatures>();

/**
 * Rivers and lakes carved by `createTerrain` for this terrain object, or undefined for terrains built elsewhere
 * (test fakes, deserialised worlds). Lives outside the `Terrain` contract in a WeakMap.
 */
export function terrainFeatures(t: Terrain): TerrainFeatures | undefined {
  return featureMap.get(t);
}

const smooth01 = (e0: number, e1: number, v: number) => {
  const u = Math.min(1, Math.max(0, (v - e0) / (e1 - e0)));
  return u * u * (3 - 2 * u);
};

/** Distance from (px, pz) to the nearest point of polyline `pts[k0..k1]`; writes the nearest index into `out[0]`. */
function nearestOnPath(pts: Array<[number, number]>, k0: number, k1: number, px: number, pz: number, out: Int32Array): number {
  let best = Infinity;
  let bk = k0;
  for (let k = k0; k < k1; k++) {
    const [ax, az] = pts[k]!;
    const [bx, bz] = pts[k + 1]!;
    const ex = bx - ax, ez = bz - az;
    const len2 = ex * ex + ez * ez;
    const u = len2 > 0 ? Math.min(1, Math.max(0, ((px - ax) * ex + (pz - az) * ez) / len2)) : 0;
    const qx = ax + ex * u - px, qz = az + ez * u - pz;
    const d2 = qx * qx + qz * qz;
    if (d2 < best) { best = d2; bk = u < 0.5 ? k : k + 1; }
  }
  if (k1 === k0) {
    const [ax, az] = pts[k0]!;
    best = (ax - px) ** 2 + (az - pz) ** 2;
  }
  out[0] = bk;
  return Math.sqrt(best);
}

/**
 * Carve great river valleys (meandering, stepping down through the terraces, delta at the coast), a springhead pool
 * at each source, an optional river lake and off-river lake basins. Deterministic for a given rng state.
 * `lowerTo(vx, vz, h)` lowers one vertex to at most `h` and restores the step rule.
 */
function carveFeatures(
  heights: Float32Array,
  size: number,
  rng: () => number,
  lowerTo: (vx: number, vz: number, h: number) => void,
): TerrainFeatures {
  const n = size + 1;
  const hAt = (x: number, z: number) => {
    const vx = Math.min(size, Math.max(0, Math.round(x)));
    const vz = Math.min(size, Math.max(0, Math.round(z)));
    return heights[vz * n + vx]!;
  };
  const features: TerrainFeatures = { rivers: [], lakes: [] };
  const nk = new Int32Array(1);

  // Source: highest smoothed ground (5x5 vertex mean) away from the map edge; rng jitter breaks ties.
  const margin = Math.floor(size * 0.2);
  let best = -Infinity, sx = size / 2, sz = size / 2;
  for (let z = margin; z <= size - margin; z++) {
    for (let x = margin; x <= size - margin; x++) {
      let sum = 0;
      for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) sum += heights[(z + dz) * n + x + dx]!;
      const v = sum / 25 + rng() * 0.01;
      if (v > best) { best = v; sx = x; sz = z; }
    }
  }
  if (best < 2) return features; // no highland to start a river from

  // Candidate directions: length of the straight run over land from the source to the coast.
  const DIRS = 24;
  const landRun = (ox: number, oz: number, a: number): number => {
    const dx = Math.cos(a), dz = Math.sin(a);
    for (let s = 0; s < size; s += 0.5) {
      const x = ox + dx * s, z = oz + dz * s;
      if (x < 0 || z < 0 || x > size || z > size || hAt(x, z) <= WATER_LEVEL) return s;
    }
    return size;
  };
  const angles: number[] = [];
  const runs: number[] = [];
  const jitter: number[] = [];
  for (let i = 0; i < DIRS; i++) {
    angles.push((i / DIRS) * Math.PI * 2);
    runs.push(landRun(sx, sz, angles[i]!));
    jitter.push(rng());
  }
  const chosen: number[] = [];
  const angleGap = (a: number, b: number) => {
    const d = Math.abs(a - b) % (Math.PI * 2);
    return d > Math.PI ? Math.PI * 2 - d : d;
  };
  for (let r = 0; r < GREAT_RIVER_COUNT; r++) {
    let bi = -1, bs = -Infinity;
    for (let i = 0; i < DIRS; i++) {
      if (runs[i]! < GREAT_RIVER_MIN_LENGTH + GREAT_RIVER_SOURCE_OFFSET) continue;
      if (chosen.some((c) => angleGap(angles[c]!, angles[i]!) < (Math.PI * 2) / 3)) continue;
      const score = runs[i]! * (1 + 0.25 * jitter[i]!);
      if (score > bs) { bs = score; bi = i; }
    }
    if (bi < 0) break;
    chosen.push(bi);
  }

  const orig = Float32Array.from(heights);
  const origAt = (x: number, z: number) => {
    const vx = Math.min(size, Math.max(0, Math.round(x)));
    const vz = Math.min(size, Math.max(0, Math.round(z)));
    return orig[vz * n + vx]!;
  };

  /** Lower every vertex within `reach` of `pts[k0..k1]` to `target(d, k)`. */
  const carvePath = (pts: Array<[number, number]>, k0: number, k1: number, reach: number, target: (d: number, k: number) => number) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let k = k0; k <= k1; k++) {
      const [px, pz] = pts[k]!;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); z0 = Math.min(z0, pz); z1 = Math.max(z1, pz);
    }
    const vx0 = Math.max(0, Math.floor(x0 - reach)), vx1 = Math.min(size, Math.ceil(x1 + reach));
    const vz0 = Math.max(0, Math.floor(z0 - reach)), vz1 = Math.min(size, Math.ceil(z1 + reach));
    for (let vz = vz0; vz <= vz1; vz++) {
      for (let vx = vx0; vx <= vx1; vx++) {
        const d = nearestOnPath(pts, k0, k1, vx, vz, nk);
        if (d > reach) continue;
        lowerTo(vx, vz, target(d, nk[0]!));
      }
    }
  };
  const bank = (d: number, halfWidth: number, run: number) => (d <= halfWidth ? 0 : Math.ceil((d - halfWidth) / run));

  for (const ci of chosen) {
    const a = angles[ci]!;
    const dx = Math.cos(a), dz = Math.sin(a);
    const px = -dz, pz = dx;
    // Springhead at the rim of the summit plateau (where the ground first drops below the summit), at least
    // GREAT_RIVER_SOURCE_OFFSET out, so the flat summit stays buildable and two rivers get separate pools.
    const top = orig[sz * n + sx]!;
    const full = runs[ci]!;
    let rim = GREAT_RIVER_SOURCE_OFFSET;
    const rimMax = Math.min(full * 0.4, full - GREAT_RIVER_MIN_LENGTH);
    while (rim + 0.5 <= rimMax && origAt(sx + dx * (rim + 1), sz + dz * (rim + 1)) >= top) rim += 0.5;
    const stx = Math.floor(sx + dx * rim), stz = Math.floor(sz + dz * rim);
    const ox = stx + 0.5, oz = stz + 0.5;
    const land = landRun(ox, oz, a);
    const amp = RIVER_MEANDER_AMPLITUDE * (0.8 + 0.4 * rng());
    const phase = rng() * Math.PI * 2;
    const phase2 = rng() * Math.PI * 2;
    const hasDelta = land >= RIVER_DELTA_LENGTH * 3;
    const straightFrom = hasDelta ? land - RIVER_DELTA_LENGTH - 2 : land - 2;
    const pts: Array<[number, number]> = [];
    for (let s = 0; s <= land + 2; s += 0.5) {
      const taper = smooth01(0, 6, s) * (1 - smooth01(straightFrom - 4, straightFrom, s));
      const off = taper * amp * (Math.sin((2 * Math.PI * s) / RIVER_MEANDER_WAVELENGTH + phase) +
        0.35 * Math.sin((2 * Math.PI * s) / (RIVER_MEANDER_WAVELENGTH * 0.45) + phase2));
      pts.push([ox + dx * s + px * off, oz + dz * s + pz * off]);
    }
    // Coast along the meandering path (first sample over the original sea).
    let kCoast = pts.length - 1;
    for (let k = 0; k < pts.length; k++) if (origAt(pts[k]![0], pts[k]![1]) <= WATER_LEVEL) { kCoast = k; break; }
    const kApex = hasDelta ? Math.max(4, kCoast - RIVER_DELTA_LENGTH * 2) : pts.length - 1;
    // Floor: running minimum of (ground - depth) downstream, so it only steps down (cascades at terrace drops).
    // It stays on land (>= 1) until the estuary, where it drops to sea level.
    const floor: number[] = [];
    let f = Infinity;
    for (let k = 0; k < pts.length; k++) {
      f = Math.min(f, origAt(pts[k]![0], pts[k]![1]) - RIVER_VALLEY_DEPTH);
      let v = Math.max(WATER_LEVEL + 1, f);
      if (k >= kCoast - 3) v = Math.min(v, WATER_LEVEL);
      if (k >= kCoast + 1) v = Math.min(v, WATER_LEVEL - 1);
      floor.push(v);
    }
    const reach = RIVER_FLOOR_HALF_WIDTH + RIVER_BANK_RUN * (RIVER_VALLEY_DEPTH + 4);
    carvePath(pts, 0, kApex, reach, (d, k) => {
      if (d <= RIVER_CHANNEL_HALF_WIDTH) return floor[k]! - 1;
      const hw = RIVER_FLOOR_HALF_WIDTH * (0.5 + 0.5 * smooth01(0, 8, k));
      return floor[k]! + bank(d, hw, RIVER_BANK_RUN);
    });
    // Springhead pool: a small bowl below the valley head (deepest at the spring's corner vertex).
    const f0 = floor[0]!;
    for (let vz = stz - 1; vz <= stz + 2; vz++) for (let vx = stx - 1; vx <= stx + 2; vx++) {
      const d = Math.hypot(vx - (stx + 1), vz - (stz + 1));
      if (d < 1.5) lowerTo(vx, vz, Math.max(WATER_LEVEL + 1, d < 0.5 ? f0 - 2 : f0 - 1));
    }

    const river: GreatRiverFeature = { source: { x: stx, z: stz }, path: pts.slice(0, kApex + 1), apex: null, mouths: [] };
    if (hasDelta) {
      const [ax, az] = pts[kApex]!;
      const apexTile = { x: Math.floor(ax), z: Math.floor(az) };
      river.apex = apexTile;
      const count = 2 + (rng() < 0.6 ? 1 : 0);
      const offsets = count === 3 ? [-RIVER_DELTA_SPREAD, 0, RIVER_DELTA_SPREAD] : [-RIVER_DELTA_SPREAD * 0.7, RIVER_DELTA_SPREAD * 0.7];
      const fanLen = RIVER_DELTA_LENGTH + 3;
      // Flatten the fan to level 1 (sand bars between the channels).
      for (let vz = Math.max(0, Math.floor(az - fanLen)); vz <= Math.min(size, Math.ceil(az + fanLen)); vz++) {
        for (let vx = Math.max(0, Math.floor(ax - fanLen)); vx <= Math.min(size, Math.ceil(ax + fanLen)); vx++) {
          const rx = vx - ax, rz = vz - az;
          const dist = Math.hypot(rx, rz);
          if (dist > fanLen) continue;
          if (dist > 1 && angleGap(Math.atan2(rz, rx), a) > RIVER_DELTA_SPREAD + 0.3) continue;
          lowerTo(vx, vz, WATER_LEVEL + 1);
        }
      }
      for (const off of offsets) {
        const wiggle = (rng() - 0.5) * 0.5;
        const mpts: Array<[number, number]> = [[ax, az]];
        let mx = ax, mz = az;
        for (let s = 0.5; s <= fanLen + 2; s += 0.5) {
          const ang = a + off * smooth01(0, 2.5, s) + wiggle * Math.sin(s * 0.9);
          mx += Math.cos(ang) * 0.5; mz += Math.sin(ang) * 0.5;
          mpts.push([mx, mz]);
        }
        let mCoast = mpts.length - 1;
        for (let k = 0; k < mpts.length; k++) if (origAt(mpts[k]![0], mpts[k]![1]) <= WATER_LEVEL) { mCoast = k; break; }
        carvePath(mpts, 0, mpts.length - 1, 2.5, (d, k) => {
          const fl = k >= mCoast + 2 ? WATER_LEVEL - 1 : k >= mCoast - 3 ? WATER_LEVEL : WATER_LEVEL + 1;
          return d <= RIVER_CHANNEL_HALF_WIDTH ? fl - 1 : fl + bank(d, 0.8, 1.2);
        });
        // Tile path from the apex tile out to sea (8-connected: floor() moves at most one tile per 0.25 step).
        const tiles: Array<[number, number]> = [[apexTile.x, apexTile.z]];
        for (let k = 0; k + 1 < mpts.length; k++) {
          for (let u = 0.5; u <= 1; u += 0.5) {
            const tx = Math.floor(mpts[k]![0] + (mpts[k + 1]![0] - mpts[k]![0]) * u);
            const tz = Math.floor(mpts[k]![1] + (mpts[k + 1]![1] - mpts[k]![1]) * u);
            const last = tiles[tiles.length - 1]!;
            if (tx !== last[0] || tz !== last[1]) tiles.push([tx, tz]);
          }
        }
        river.mouths.push(tiles.filter(([x, z]) => x >= 0 && z >= 0 && x < size && z < size));
      }
    }
    features.rivers.push(river);

    // River lake: a widening on a flat stretch of a river's floor (floor >= 2 so the bowl stays above sea); the first
    // river with a suitable stretch gets it.
    if (RIVER_LAKE && !features.lakes.some((l) => l.onRiver)) {
      const radius = LAKE_RADIUS_MIN + (LAKE_RADIUS_MAX - LAKE_RADIUS_MIN) * rng();
      const span = Math.ceil(radius * 2);
      const cands: number[] = [];
      for (let k = Math.floor(kApex * 0.3); k <= Math.floor(kApex * 0.7); k++) {
        if (k - span < 0 || k + span > kApex) continue;
        const fk = floor[k]!;
        if (fk < WATER_LEVEL + 2) continue;
        let ok = true;
        for (let j = k - span; j <= k + span && ok; j++) if (floor[j] !== fk) ok = false;
        if (ok) cands.push(k);
      }
      if (cands.length > 0) {
        const k = cands[Math.floor(rng() * cands.length)]!;
        const cx = Math.round(pts[k]![0]), cz = Math.round(pts[k]![1]);
        const fk = floor[k]!;
        carveBowl(cx, cz, radius, fk);
        features.lakes.push({ x: Math.floor(cx), z: Math.floor(cz), radius, onRiver: true });
      }
    }
  }

  /**
   * Organic 1-level-deep lake basin around (cx, cz): angular harmonics elongate and wobble the shoreline
   * so lakes read as natural coves instead of square pits, while levelling the immediate 1-tile shore
   * shoulder to `level` so steep multi-level quarry cliffs don't loom right over the water's edge.
   */
  function carveBowl(cx: number, cz: number, radius: number, level: number): void {
    const icx = Math.round(cx), icz = Math.round(cz);
    const p1 = hash2(icx, icz, 701) * Math.PI * 2;
    const p2 = hash2(icx, icz, 709) * Math.PI * 2;
    const e1 = 0.2 + hash2(icx, icz, 719) * 0.14;
    const e2 = 0.12 + hash2(icx, icz, 727) * 0.1;
    const bed = Math.max(WATER_LEVEL + 1, level - 1);
    const maxR = radius * (1 + e1 + e2) + 1.3;
    const z0 = Math.max(0, Math.floor(cz - maxR));
    const z1 = Math.min(size, Math.ceil(cz + maxR));
    const x0 = Math.max(0, Math.floor(cx - maxR));
    const x1 = Math.min(size, Math.ceil(cx + maxR));
    for (let vz = z0; vz <= z1; vz++) {
      for (let vx = x0; vx <= x1; vx++) {
        const dx = vx - cx, dz = vz - cz;
        const d = Math.hypot(dx, dz);
        const ang = Math.atan2(dz, dx);
        const rEff = radius * (1 + e1 * Math.cos(2 * ang + p1) + e2 * Math.sin(3 * ang + p2));
        if (d <= rEff * 0.78 || (vx === icx && vz === icz)) {
          lowerTo(vx, vz, bed);
        } else if (d <= rEff + 1.1) {
          lowerTo(vx, vz, level);
        }
      }
    }
  }

  // Off-river lakes on plateaus: ground at least level 2 all around, far from rivers and other lakes.
  const offTarget = Math.min(LAKE_COUNT, 2);
  const lakeCands: Array<{ x: number; z: number; r: number; level: number; key: number }> = [];
  const radius = LAKE_RADIUS_MIN + (LAKE_RADIUS_MAX - LAKE_RADIUS_MIN) * rng();
  for (let z = 6; z < size - 6; z += 2) {
    for (let x = 6; x < size - 6; x += 2) {
      const cx = x + 0.5, cz = z + 0.5;
      let lo = Infinity, hi = -Infinity;
      for (let vz = Math.floor(cz - radius - 1.5); vz <= Math.ceil(cz + radius + 1.5); vz++) {
        for (let vx = Math.floor(cx - radius - 1.5); vx <= Math.ceil(cx + radius + 1.5); vx++) {
          if (Math.hypot(vx - cx, vz - cz) > radius + 1.5) continue;
          const h = heights[vz * n + vx]!;
          lo = Math.min(lo, h); hi = Math.max(hi, h);
        }
      }
      if (lo < WATER_LEVEL + 2 || hi - lo > 2) continue;
      // Prefer rolling ground over flat building land: count flat tiles under the bowl.
      let flatTiles = 0;
      for (let tz = Math.floor(cz - radius); tz < Math.ceil(cz + radius); tz++) {
        for (let tx = Math.floor(cx - radius); tx < Math.ceil(cx + radius); tx++) {
          const k = tz * n + tx;
          const a = heights[k]!;
          if (heights[k + 1] === a && heights[k + n] === a && heights[k + n + 1] === a) flatTiles++;
        }
      }
      let far = true;
      for (const r of features.rivers) {
        if (nearestOnPath(r.path, 0, r.path.length - 1, cx, cz, nk) < radius + 5) { far = false; break; }
        for (const m of r.mouths) for (const [tx, tz] of m) if (Math.hypot(tx + 0.5 - cx, tz + 0.5 - cz) < radius + 5) far = false;
      }
      if (far) lakeCands.push({ x, z, r: radius, level: lo, key: flatTiles + rng() * 4 });
    }
  }
  lakeCands.sort((p, q) => p.key - q.key);
  let placed = 0;
  for (const c of lakeCands) {
    if (placed >= offTarget) break;
    if (features.lakes.some((l) => Math.hypot(l.x - c.x, l.z - c.z) < l.radius + c.r + 6)) continue;
    carveBowl(c.x + 1, c.z + 1, c.r, c.level);
    features.lakes.push({ x: c.x, z: c.z, radius: c.r, onRiver: false });
    placed++;
  }
  return features;
}
