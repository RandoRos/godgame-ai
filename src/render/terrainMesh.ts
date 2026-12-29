import * as THREE from 'three';
import type { House, Terrain, WorldEcology } from '../sim/types';
import { buildFreshField, computeSandbars, writeFreshSplat } from './freshwaterField';

/**
 * High-resolution terrain surface.
 *
 * The sim stores integer heights on a (size+1)^2 vertex grid. Each tile is rendered as a bicubic
 * Hermite patch through its four corner heights, using per-vertex gradients from central
 * differences, so slopes are smooth (C1 across tile edges). A vertex that is a corner of any tile
 * whose four corners are equal gets a zero gradient. That makes every such tile (and in particular
 * every `isFlat` tile, where houses stand) exactly flat at its height, and gives plateaus soft
 * shoulders where they meet a slope.
 *
 * Each tile is subdivided TERRAIN_SUB x TERRAIN_SUB in the mesh. `groundY` evaluates the same
 * triangles as the mesh, so entities placed with it sit exactly on the rendered surface.
 * World coordinates are 1:1 with the sim: vertex (x, z) is at world (x, h, z), no offset.
 */
export const TERRAIN_SUB = 10;

const clampi = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

function tileEqual(h: Float32Array, size: number, tx: number, tz: number): boolean {
  if (tx < 0 || tz < 0 || tx >= size || tz >= size) return false;
  const n = size + 1;
  const k = tz * n + tx;
  const a = h[k];
  return h[k + 1] === a && h[k + n] === a && h[k + n + 1] === a;
}

/** Writes [value, dh/dx, dh/dz] of vertex (x, z) into out[o..o+2]. */
function vertexInfo(h: Float32Array, size: number, x: number, z: number, out: Float64Array, o: number): void {
  const n = size + 1;
  const v = h[z * n + x];
  out[o] = v;
  if (
    tileEqual(h, size, x - 1, z - 1) ||
    tileEqual(h, size, x, z - 1) ||
    tileEqual(h, size, x - 1, z) ||
    tileEqual(h, size, x, z)
  ) {
    out[o + 1] = 0;
    out[o + 2] = 0;
    return;
  }
  const xl = x > 0 ? x - 1 : x, xr = x < size ? x + 1 : x;
  const zl = z > 0 ? z - 1 : z, zr = z < size ? z + 1 : z;
  // [landscape] Monotone tangents: zero along an axis if either edge on that axis is level, so
  // every tile edge stays inside its endpoints' range (needed for consistent terracing).
  const hxl = h[z * n + xl], hxr = h[z * n + xr], hzl = h[zl * n + x], hzr = h[zr * n + x];
  out[o + 1] = hxl === v || hxr === v ? 0 : (hxr - hxl) / (xr - xl);
  out[o + 2] = hzl === v || hzr === v ? 0 : (hzr - hzl) / (zr - zl);
}

/** Corner data of a tile: 4 corners x [v, gx, gz], order (0,0) (1,0) (0,1) (1,1). */
function tileInfo(h: Float32Array, size: number, tx: number, tz: number, out: Float64Array): void {
  vertexInfo(h, size, tx, tz, out, 0);
  vertexInfo(h, size, tx + 1, tz, out, 3);
  vertexInfo(h, size, tx, tz + 1, out, 6);
  vertexInfo(h, size, tx + 1, tz + 1, out, 9);
}

/**
 * Hermite patch height at local (u, v) in [0,1]^2. Written as v00 + sum of differences so that a
 * tile with equal corners and zero gradients returns v00 exactly (no rounding drift).
 * If `deriv` is given, writes [dh/du, dh/dv] into it.
 */
function patch(c: Float64Array, u: number, v: number, deriv?: Float64Array): number {
  const u2 = u * u, v2 = v * v;
  const omu = 1 - u, omv = 1 - v;
  // Hermite basis: H0 value at 0, G0 value at 1, H1 slope at 0, G1 slope at 1.
  const H0u = (1 + 2 * u) * omu * omu, G0u = u2 * (3 - 2 * u), H1u = u * omu * omu, G1u = u2 * (u - 1);
  const H0v = (1 + 2 * v) * omv * omv, G0v = v2 * (3 - 2 * v), H1v = v * omv * omv, G1v = v2 * (v - 1);
  const a = c[0];
  const d10 = c[3] - a, d01 = c[6] - a, d11 = c[9] - a;
  const h =
    a +
    d10 * G0u * H0v + d01 * H0u * G0v + d11 * G0u * G0v +
    c[1] * H1u * H0v + c[4] * G1u * H0v + c[7] * H1u * G0v + c[10] * G1u * G0v +
    c[2] * H0u * H1v + c[5] * G0u * H1v + c[8] * H0u * G1v + c[11] * G0u * G1v;
  if (deriv) {
    const dH0u = 6 * u2 - 6 * u, dG0u = 6 * u - 6 * u2, dH1u = 3 * u2 - 4 * u + 1, dG1u = 3 * u2 - 2 * u;
    const dH0v = 6 * v2 - 6 * v, dG0v = 6 * v - 6 * v2, dH1v = 3 * v2 - 4 * v + 1, dG1v = 3 * v2 - 2 * v;
    deriv[0] =
      d10 * dG0u * H0v + d01 * dH0u * G0v + d11 * dG0u * G0v +
      c[1] * dH1u * H0v + c[4] * dG1u * H0v + c[7] * dH1u * G0v + c[10] * dG1u * G0v +
      c[2] * dH0u * H1v + c[5] * dG0u * H1v + c[8] * dH0u * G1v + c[11] * dG0u * G1v;
    deriv[1] =
      d10 * G0u * dH0v + d01 * H0u * dG0v + d11 * G0u * dG0v +
      c[1] * H1u * dH0v + c[4] * G1u * dH0v + c[7] * H1u * dG0v + c[10] * G1u * dG0v +
      c[2] * H0u * dH1v + c[5] * G0u * dH1v + c[8] * H0u * dG1v + c[11] * G0u * dG1v;
  }
  return h;
}

const scratchTile = new Float64Array(12);

// ---------------------------------------------------------------------------------------------
// [landscape] Terraced cliffs.
//
// The Hermite patch gives a smooth "level coordinate" t through the four corners. Each tile's
// corners span at most one level (sim rule), so t - base is in [0, 1] and we remap it with a steep
// step profile: flat at `base` and `base + 1`, a near-vertical cliff where t crosses ~0.5.
// A little world-space noise wobbles the contour so cliff lines look eroded instead of drawn.
// The waterline step (WATER_LEVEL -> +1) blends to the soft Hermite ramp in places, which gives
// sandy beaches; underwater steps are half-soft. Flat tiles never get here, so they stay exact.
// ---------------------------------------------------------------------------------------------

/** Half-width of the cliff ramp in level-coordinate space (smaller = steeper cliffs). */
const CLIFF_HALF = 0.15;
const WATER_STEP = 0;

function ihash(ix: number, iz: number): number {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iz | 0, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function vnoise(x: number, z: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = ihash(x0, z0), b = ihash(x0 + 1, z0), c = ihash(x0, z0 + 1), d = ihash(x0 + 1, z0 + 1);
  return (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
}

/** 0 = soft beach ramp, 1 = cliff, for the step whose lower level is `base`. */
function cliffness(base: number, x: number, z: number): number {
  if (base > WATER_STEP) return 1;
  if (base < WATER_STEP) return 0.45;
  // Coast: long stretches of beach alternating with cliffs dropping straight into the surf.
  const n = vnoise(x * 0.09 + 3.1, z * 0.09 - 7.7) * 0.75 + vnoise(x * 0.31, z * 0.31) * 0.25;
  const k = (n - 0.42) / 0.16;
  return k <= 0 ? 0 : k >= 1 ? 1 : k * k * (3 - 2 * k);
}

/** Terraced height at local (u, v) of tile (tx, tz), given its Hermite corner data. */
function terraceAt(c: Float64Array, tx: number, tz: number, u: number, v: number): number {
  const lo = Math.min(c[0], c[3], c[6], c[9]);
  const hi = Math.max(c[0], c[3], c[6], c[9]);
  if (hi === lo) return lo;
  let f = (patch(c, u, v) - lo) / (hi - lo);
  f = f < 0 ? 0 : f > 1 ? 1 : f;
  const x = tx + u, z = tz + v;
  const k = cliffness(lo, x, z);
  if (k <= 0) return lo + f * (hi - lo);
  // Wobble the contour; amplitude stays below 0.5 - CLIFF_HALF so tile edges keep exact heights.
  const g = f + (vnoise(x * 2.1, z * 2.1) - 0.5) * 0.3 + (vnoise(x * 5.3 + 11, z * 5.3) - 0.5) * 0.1;
  let s = (g - (0.5 - CLIFF_HALF)) / (2 * CLIFF_HALF);
  s = s <= 0 ? 0 : s >= 1 ? 1 : s * s * (3 - 2 * s);
  if (f <= 0) s = 0;
  else if (f >= 1) s = 1;
  return lo + (f + (s - f) * k) * (hi - lo);
}

/** Height of render sub-vertex (i, j) of tile (tx, tz); `c` must hold that tile's tileInfo. */
function nodeHeight(c: Float64Array, tx: number, tz: number, i: number, j: number): number {
  return terraceAt(c, tx, tz, i / TERRAIN_SUB, j / TERRAIN_SUB);
}

/** Triangle interpolation inside sub-quad (i, j) of a non-flat tile; same split as the mesh. */
function subQuadHeight(c: Float64Array, tx: number, tz: number, fu: number, fv: number): number {
  const S = TERRAIN_SUB;
  const i = Math.min(S - 1, Math.floor(fu)), j = Math.min(S - 1, Math.floor(fv));
  const a = fu - i, b = fv - j;
  const h00 = nodeHeight(c, tx, tz, i, j);
  const h11 = nodeHeight(c, tx, tz, i + 1, j + 1);
  // Each sub-quad is split along its (0,0)-(1,1) diagonal, same as the mesh index buffer.
  if (a >= b) {
    const h10 = nodeHeight(c, tx, tz, i + 1, j);
    return h00 + (h10 - h00) * a + (h11 - h10) * b;
  }
  const h01 = nodeHeight(c, tx, tz, i, j + 1);
  return h00 + (h11 - h01) * a + (h01 - h00) * b;
}

/**
 * Height of the rendered (triangulated) terrain at continuous world (x, z). Matches the mesh
 * built by `createTerrainRenderer` exactly. Flat tiles return their exact integer height.
 */
export function surfaceHeight(heights: Float32Array, size: number, x: number, z: number): number {
  const cx = clampi(x, 0, size), cz = clampi(z, 0, size);
  const tx = Math.min(size - 1, Math.floor(cx)), tz = Math.min(size - 1, Math.floor(cz));
  if (tileEqual(heights, size, tx, tz)) return heights[tz * (size + 1) + tx];
  tileInfo(heights, size, tx, tz, scratchTile);
  return subQuadHeight(scratchTile, tx, tz, (cx - tx) * TERRAIN_SUB, (cz - tz) * TERRAIN_SUB);
}

/**
 * Samples the rendered surface on a regular grid with `res` samples per tile into `out`
 * ((size*res+1)^2, row-major; sample (i, j) at world (i/res, j/res)). Same values as surfaceHeight,
 * but evaluates each tile's corner data once, so it is much faster for whole-map resampling.
 */
export function sampleSurfaceGrid(heights: Float32Array, size: number, res: number, out: Float32Array): void {
  const w = size * res + 1;
  const tile = new Float64Array(12);
  const S = TERRAIN_SUB;
  for (let tz = 0; tz < size; tz++) {
    for (let tx = 0; tx < size; tx++) {
      const flat = tileEqual(heights, size, tx, tz);
      if (!flat) tileInfo(heights, size, tx, tz, tile);
      const v0 = heights[tz * (size + 1) + tx];
      const jMax = tz === size - 1 ? res : res - 1;
      const iMax = tx === size - 1 ? res : res - 1;
      for (let j = 0; j <= jMax; j++) {
        for (let i = 0; i <= iMax; i++) {
          out[(tz * res + j) * w + tx * res + i] = flat ? v0 : subQuadHeight(tile, tx, tz, (i / res) * S, (j / res) * S);
        }
      }
    }
  }
}

/**
 * Smooth ground height at continuous world (x, z), exactly on the rendered terrain triangles,
 * so entities never sink into or float above the mesh.
 */
export function groundY(t: Terrain, x: number, z: number): number {
  return surfaceHeight(t.heights, t.size, x, z);
}

/** Tiles per side of a terrain render chunk (frustum culling and LOD unit). */
export const TERRAIN_CHUNK = 8;
/** LOD vertex strides into the full-resolution grid; each divides TERRAIN_SUB. */
const LOD_STEPS = [1, 2, 5, 10] as const;

/** perLod: chunks at each LOD; medianErr: median geometric error per LOD (world units). */
export interface TerrainLodStats { chunks: number; perLod: number[]; medianErr: number[]; triangles: number }

export interface TerrainRenderer {
  /**
   * Picking/bounds proxy and parent of the chunk meshes. It draws nothing itself (placeholder
   * material); its children are per-chunk meshes that share its vertex attributes.
   */
  readonly mesh: THREE.Mesh;
  /** Surface material shared by all chunks. */
  readonly material: THREE.Material;
  /**
   * Picks a level of detail per chunk so the geometric error stays under `maxPixelError` pixels for
   * this camera. `viewHeightPx` is the drawing-buffer height. Returns true if any chunk changed LOD.
   */
  updateLod(camera: THREE.PerspectiveCamera, viewHeightPx: number, maxPixelError?: number): boolean;
  /** Temporarily override all chunks to a fixed LOD index (0..3), or pass null to restore main LODs. */
  setForceLod(lod: number | null): void;
  lodStats(): TerrainLodStats;
  /** Rebuilds the parts of the mesh whose heights changed since the last call. Returns true if anything changed. */
  update(terrain: Terrain): boolean;
  /** Feeds house positions to the terrain shader (trampled dirt around settlements). Cheap when unchanged. */
  setHouses(houses: readonly House[], size: number): void;
  /** Feeds hydrology & ecology maps (moisture, villager roads, wet riverbanks) into the terrain shader. */
  setEcology(ecology: WorldEcology | undefined): void;
  dispose(): void;
}

/** Uniforms the terrain renderer owns and the material reads. */
export interface TerrainMeshUniforms {
  /** RGBA8 texture, one texel per tile: R = trampled ground, G = soil moisture, B = road wear, A = river bank wetness. */
  uSettle: { value: THREE.Texture };
  /**
   * RGBA half-float texture, one texel per tile (freshwater banks and beds, see freshwaterField.ts):
   * R = water surface height, G = wet mask, B = sandbar, A = flow speed.
   */
  uFresh?: { value: THREE.Texture };
  uSize: { value: number };
}

/**
 * @param makeMaterial builds the surface material; receives uniforms owned by the renderer.
 */
/**
 * Writes ecology channels of the RGBA ground splat (`data`, size*size*4): G moisture and A river
 * wetness when `hydro`, B road wear when `roads`. Returns true if any byte changed.
 */
export function writeEcologySplat(
  data: Uint8Array,
  size: number,
  eco: Pick<WorldEcology, 'moisture' | 'roads' | 'flow'>,
  hydro: boolean,
  roads: boolean,
): boolean {
  const { moisture, flow } = eco;
  let changed = false;
  for (let z = 0; z < size; z++) {
    const row = z * size;
    for (let x = 0; x < size; x++) {
      const i = row + x;
      const o = i * 4;
      if (roads) {
        const r = eco.roads[i]!;
        if (data[o + 2] !== r) { data[o + 2] = r; changed = true; }
      }
      if (!hydro) continue;
      const m = Math.round(Math.max(0, Math.min(1, moisture[i]!)) * 255);
      if (data[o + 1] !== m) { data[o + 1] = m; changed = true; }
      const fl = flow[i]!;
      let wet = fl > 0 ? 0.72 + Math.min(1, fl * 0.25) * 0.28 : 0;
      if (wet === 0) {
        // Soft wet-bank & estuary halo along tiles directly bordering a river.
        const adj =
          (x > 0 && flow[i - 1]! > 0) ||
          (x + 1 < size && flow[i + 1]! > 0) ||
          (z > 0 && flow[i - size]! > 0) ||
          (z + 1 < size && flow[i + size]! > 0);
        if (adj) wet = 0.36;
      }
      const w = Math.round(wet * 255);
      if (data[o + 3] !== w) { data[o + 3] = w; changed = true; }
    }
  }
  return changed;
}

export function createTerrainRenderer(makeMaterial: (u: TerrainMeshUniforms) => THREE.Material): TerrainRenderer {
  let settleData = new Uint8Array([0, 90, 0, 0]);
  let settleTex = new THREE.DataTexture(settleData, 1, 1, THREE.RGBAFormat);
  let freshData = new Uint16Array([THREE.DataUtils.toHalfFloat(-50), 0, 0, 0]);
  let freshF = new Float32Array(4);
  let freshTex = new THREE.DataTexture(freshData, 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  const uniforms: TerrainMeshUniforms = { uSettle: { value: settleTex }, uFresh: { value: freshTex }, uSize: { value: 1 } };
  const geo0 = new THREE.BufferGeometry();
  const surfaceMat = makeMaterial(uniforms);
  // The proxy keeps the old single-mesh API (picking, bounds); chunks below do the drawing.
  const mesh = new THREE.Mesh(geo0, new THREE.MeshBasicMaterial({ visible: false }));
  mesh.name = '';

  // Chunks: one mesh per TERRAIN_CHUNK^2 tiles. Each has its own index buffer holding every LOD
  // back to back (drawRange picks one) and shares position/normal/aAo with the proxy geometry.
  interface Chunk {
    mesh: THREE.Mesh;
    geo: THREE.BufferGeometry;
    tx0: number; tz0: number; tx1: number; tz1: number; // tile range, exclusive end
    ranges: [number, number][]; // [start, count] per LOD
    err: Float32Array; // max vertical error per LOD (world units)
    lod: number;
    box: THREE.Box3;
  }
  let chunks: Chunk[] = [];
  const nChunkPerSide = (s: number): number => Math.ceil(s / TERRAIN_CHUNK);

  let size = -1;
  let W = 0; // render vertices per side
  let prev = new Float32Array(0);
  let terrainRef: Terrain | null = null;
  let pos: THREE.BufferAttribute | null = null;
  let nrm: THREE.BufferAttribute | null = null;
  let aoA: THREE.BufferAttribute | null = null;
  let vertAo = new Float32Array(0);
  let minH = 0, maxH = 0;
  const tile = new Float64Array(12);

  function allocate(s: number): void {
    size = s;
    W = s * TERRAIN_SUB + 1;
    const geo = new THREE.BufferGeometry();
    pos = new THREE.BufferAttribute(new Float32Array(W * W * 3), 3);
    nrm = new THREE.BufferAttribute(new Float32Array(W * W * 3), 3);
    aoA = new THREE.BufferAttribute(new Float32Array(W * W), 1);
    geo.setAttribute('position', pos);
    geo.setAttribute('normal', nrm);
    geo.setAttribute('aAo', aoA);
    mesh.geometry.dispose();
    mesh.geometry = geo;
    buildChunks();
    prev = new Float32Array((s + 1) * (s + 1));
    vertAo = new Float32Array((s + 1) * (s + 1));
    uniforms.uSize.value = s;
    settleData = new Uint8Array(s * s * 4);
    for (let i = 0; i < s * s; i++) settleData[i * 4 + 1] = 90; // default neutral moisture (~0.35)
    settleTex.dispose();
    settleTex = new THREE.DataTexture(settleData, s, s, THREE.RGBAFormat);
    settleTex.magFilter = THREE.LinearFilter;
    settleTex.minFilter = THREE.LinearFilter;
    settleTex.needsUpdate = true;
    uniforms.uSettle.value = settleTex;
    freshF = new Float32Array(s * s * 4);
    freshData = new Uint16Array(s * s * 4);
    for (let i = 0; i < s * s; i++) freshData[i * 4] = THREE.DataUtils.toHalfFloat(-50);
    freshTex.dispose();
    freshTex = new THREE.DataTexture(freshData, s, s, THREE.RGBAFormat, THREE.HalfFloatType);
    freshTex.magFilter = THREE.LinearFilter;
    freshTex.minFilter = THREE.LinearFilter;
    freshTex.wrapS = freshTex.wrapT = THREE.ClampToEdgeWrapping;
    freshTex.generateMipmaps = false;
    freshTex.needsUpdate = true;
    uniforms.uFresh!.value = freshTex;
    houseKey = -1;
    ecoHydroVer = -1;
    ecoVer = -1;
  }

  function disposeChunks(): void {
    for (const c of chunks) {
      mesh.remove(c.mesh);
      c.geo.dispose();
    }
    chunks = [];
  }

  /**
   * Indices for chunk tiles [tx0, tx1) x [tz0, tz1) at vertex stride `st`, appended to `out` from `o`.
   * Flat tiles (four equal corners) are exactly planar, so they always get a single quad; their
   * edges are straight at the tile height in every neighbour too, so this adds no cracks.
   * Coarse levels add vertical "curtain" fans along the chunk border of non-flat tiles that run
   * through every full-resolution edge vertex, so there are no cracks whatever LOD the neighbour
   * chunk uses. Returns the new end offset.
   */
  function chunkIndices(h: Float32Array, tx0: number, tz0: number, tx1: number, tz1: number, st: number, out: Uint32Array, o: number): number {
    const S = TERRAIN_SUB;
    const quad = (gx: number, gz: number, w: number): void => {
      const a = gz * W + gx, b = a + w, c = a + w * W, d = c + w;
      // Diagonal a-d (local (0,0)-(1,1)); surfaceHeight mirrors this split.
      out[o++] = a; out[o++] = c; out[o++] = d;
      out[o++] = a; out[o++] = d; out[o++] = b;
    };
    for (let tz = tz0; tz < tz1; tz++) {
      for (let tx = tx0; tx < tx1; tx++) {
        if (tileEqual(h, size, tx, tz)) {
          quad(tx * S, tz * S, S);
          continue;
        }
        for (let j = 0; j < S; j += st) for (let i = 0; i < S; i += st) quad(tx * S + i, tz * S + j, st);
      }
    }
    if (st === 1) return o;
    // Curtains: for each coarse edge segment A..B, fan (A, v_k, v_k+1) over the fine edge vertices.
    // These triangles lie in the vertical plane of the edge and only cover the chord-vs-curve gap.
    // Both windings, so the curtain fills the gap from either side of the edge.
    const edge = (fixed: number, from: number, to: number, alongX: boolean, tileOf: (k: number) => [number, number]): void => {
      const at = (k: number): number => (alongX ? fixed * W + k : k * W + fixed);
      for (let s0 = from; s0 < to; s0 += st) {
        const [ttx, ttz] = tileOf(s0);
        if (tileEqual(h, size, ttx, ttz)) continue;
        const A = at(s0);
        for (let k = s0 + 1; k < s0 + st; k++) {
          out[o++] = A; out[o++] = at(k); out[o++] = at(k + 1);
          out[o++] = A; out[o++] = at(k + 1); out[o++] = at(k);
        }
      }
    };
    const gx0 = tx0 * S, gz0 = tz0 * S, gx1 = tx1 * S, gz1 = tz1 * S;
    const tile = (g: number): number => Math.floor(g / S);
    edge(gz0, gx0, gx1, true, (k) => [tile(k), tz0]);
    edge(gz1, gx0, gx1, true, (k) => [tile(k), tz1 - 1]);
    edge(gx0, gz0, gz1, false, (k) => [tx0, tile(k)]);
    edge(gx1, gz0, gz1, false, (k) => [tx1 - 1, tile(k)]);
    return o;
  }

  /** Worst-case index count of one chunk, all LODs. */
  function chunkCapacity(tilesX: number, tilesZ: number): number {
    const S = TERRAIN_SUB;
    let n = 0;
    for (const st of LOD_STEPS) {
      const q = (S / st) * (S / st) * tilesX * tilesZ;
      n += q * 6 + (st > 1 ? 2 * (tilesX + tilesZ) * S * 6 : 0);
    }
    return n;
  }

  /** Rebuilds the index buffer (all LODs) of one chunk in place; uploads only the used range. */
  function writeChunkIndex(c: Chunk, h: Float32Array): void {
    const idx = c.geo.index!;
    const arr = idx.array as Uint32Array;
    let o = 0;
    for (let l = 0; l < LOD_STEPS.length; l++) {
      const start = o;
      o = chunkIndices(h, c.tx0, c.tz0, c.tx1, c.tz1, LOD_STEPS[l], arr, o);
      c.ranges[l] = [start, o - start];
    }
    idx.clearUpdateRanges();
    idx.addUpdateRange(0, o);
    idx.needsUpdate = true;
    c.geo.setDrawRange(c.ranges[c.lod][0], c.ranges[c.lod][1]);
  }

  function buildChunks(): void {
    disposeChunks();
    const nc = nChunkPerSide(size);
    for (let cz = 0; cz < nc; cz++) {
      for (let cx = 0; cx < nc; cx++) {
        const tx0 = cx * TERRAIN_CHUNK, tz0 = cz * TERRAIN_CHUNK;
        const tx1 = Math.min(size, tx0 + TERRAIN_CHUNK), tz1 = Math.min(size, tz0 + TERRAIN_CHUNK);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', pos!);
        geo.setAttribute('normal', nrm!);
        geo.setAttribute('aAo', aoA!);
        geo.setIndex(new THREE.BufferAttribute(new Uint32Array(chunkCapacity(tx1 - tx0, tz1 - tz0)), 1));
        geo.setDrawRange(0, 0);
        const box = new THREE.Box3(new THREE.Vector3(tx0, 0, tz0), new THREE.Vector3(tx1, 0, tz1));
        geo.boundingBox = box.clone();
        geo.boundingSphere = new THREE.Sphere();
        const m = new THREE.Mesh(geo, surfaceMat);
        m.receiveShadow = true;
        m.castShadow = true;
        m.name = '';
        m.raycast = () => {};
        mesh.add(m);
        const ranges: [number, number][] = LOD_STEPS.map(() => [0, 0]);
        chunks.push({ mesh: m, geo, tx0, tz0, tx1, tz1, ranges, err: new Float32Array(LOD_STEPS.length), lod: 0, box });
      }
    }
  }

  /** Recomputes bounds and per-LOD geometric error of chunks overlapping tiles tx0..tx1, tz0..tz1. */
  function refreshChunks(h: Float32Array, tx0: number, tz0: number, tx1: number, tz1: number): void {
    const S = TERRAIN_SUB;
    const P = pos!.array as Float32Array;
    const y = (gx: number, gz: number): number => P[(gz * W + gx) * 3 + 1];
    for (const c of chunks) {
      if (c.tx1 <= tx0 || c.tx0 > tx1 || c.tz1 <= tz0 || c.tz0 > tz1) continue;
      writeChunkIndex(c, h);
      const gx0 = c.tx0 * S, gz0 = c.tz0 * S, gx1 = c.tx1 * S, gz1 = c.tz1 * S;
      let lo = Infinity, hi = -Infinity;
      for (let gz = gz0; gz <= gz1; gz++) {
        for (let gx = gx0; gx <= gx1; gx++) {
          const v = y(gx, gz);
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      c.box.min.y = lo - 0.01;
      c.box.max.y = hi + 0.01;
      c.geo.boundingBox!.copy(c.box);
      c.box.getBoundingSphere(c.geo.boundingSphere!);
      c.err[0] = 0;
      for (let l = 1; l < LOD_STEPS.length; l++) {
        const st = LOD_STEPS[l];
        let e = 0;
        for (let gz = gz0; gz <= gz1; gz++) {
          const cz = Math.min(gz1 - st, gz0 + Math.floor((gz - gz0) / st) * st);
          const v = (gz - cz) / st;
          for (let gx = gx0; gx <= gx1; gx++) {
            const cx = Math.min(gx1 - st, gx0 + Math.floor((gx - gx0) / st) * st);
            const u = (gx - cx) / st;
            const h00 = y(cx, cz), h11 = y(cx + st, cz + st);
            // Slopes of the coarse triangle (per grid step), same split as the index buffer.
            const sx = u >= v ? y(cx + st, cz) - h00 : h11 - y(cx, cz + st);
            const sz = u >= v ? h11 - y(cx + st, cz) : y(cx, cz + st) - h00;
            const interp = h00 + sx * u + sz * v;
            // Distance to the coarse surface along its normal (|dy| * n.y): a cliff that moves
            // sideways by a sub-step reads as a small offset, not as its full height.
            const k = (S / st);
            const ny = 1 / Math.sqrt(1 + (sx * k) ** 2 + (sz * k) ** 2);
            const d = Math.abs(interp - y(gx, gz)) * ny;
            if (d > e) e = d;
          }
        }
        c.err[l] = Math.max(e, c.err[l - 1]);
      }
    }
  }

  const camPos = new THREE.Vector3();
  const closest = new THREE.Vector3();
  function updateLod(camera: THREE.PerspectiveCamera, viewHeightPx: number, maxPixelError = 1): boolean {
    camPos.setFromMatrixPosition(camera.matrixWorld);
    // Pixels per world unit at distance 1.
    const k = viewHeightPx / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
    let changed = false;
    for (const c of chunks) {
      const d = Math.max(0.5, c.box.clampPoint(camPos, closest).distanceTo(camPos));
      const px = k / d;
      let want = 0;
      for (let l = LOD_STEPS.length - 1; l > 0; l--) {
        // Hysteresis: only coarsen past the current level with 20% headroom.
        const limit = l > c.lod ? maxPixelError * 0.8 : maxPixelError;
        if (c.err[l] * px <= limit) { want = l; break; }
      }
      if (want !== c.lod) {
        c.lod = want;
        c.geo.setDrawRange(c.ranges[want][0], c.ranges[want][1]);
        changed = true;
      }
    }
    return changed;
  }

  function setForceLod(lod: number | null): void {
    const forced = lod === null ? null : clampi(lod, 0, LOD_STEPS.length - 1);
    for (const c of chunks) {
      const idx = forced === null ? c.lod : Math.max(c.lod, forced);
      c.geo.setDrawRange(c.ranges[idx][0], c.ranges[idx][1]);
    }
  }

  function lodStats(): TerrainLodStats {
    const perLod = LOD_STEPS.map(() => 0);
    let triangles = 0;
    for (const c of chunks) {
      perLod[c.lod]++;
      triangles += c.ranges[c.lod][1] / 3;
    }
    const medianErr = LOD_STEPS.map((_, l) => {
      const e = chunks.map((c) => c.err[l]).sort((a, b) => a - b);
      return e.length ? Math.round(e[e.length >> 1] * 1000) / 1000 : 0;
    });
    return { chunks: chunks.length, perLod, medianErr, triangles };
  }

  /** Concavity-based ambient occlusion per sim vertex (valleys darker, ridges slightly brighter). */
  function computeVertAo(h: Float32Array, x0: number, z0: number, x1: number, z1: number): void {
    const n = size + 1;
    const at = (x: number, z: number): number => h[clampi(z, 0, size) * n + clampi(x, 0, size)];
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const c0 = h[z * n + x];
        let s1 = 0;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (dx || dz) s1 += at(x + dx, z + dz);
        let s2 = 0;
        for (let dz = -2; dz <= 2; dz += 2) for (let dx = -2; dx <= 2; dx += 2) if (dx || dz) s2 += at(x + dx, z + dz);
        const c = 0.6 * (s1 / 8 - c0) + 0.24 * (s2 / 8 - c0);
        vertAo[z * n + x] = c > 0 ? 1 - Math.min(0.45, c * 0.42) : 1 + Math.min(0.05, -c * 0.04);
      }
    }
  }

  /** Recomputes render vertices of tiles tx0..tx1, tz0..tz1 (inclusive). */
  function buildTiles(h: Float32Array, tx0: number, tz0: number, tx1: number, tz1: number): void {
    const S = TERRAIN_SUB;
    const n = size + 1;
    const P = pos!.array as Float32Array, N = nrm!.array as Float32Array, A = aoA!.array as Float32Array;
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const flat = tileEqual(h, size, tx, tz);
        if (!flat) tileInfo(h, size, tx, tz, tile);
        const k = tz * n + tx;
        const h0 = h[k];
        const ao00 = vertAo[k], ao10 = vertAo[k + 1], ao01 = vertAo[k + n], ao11 = vertAo[k + n + 1];
        // A tile owns its sub-vertices 0..S-1, plus the far edge only on the last row/column,
        // the same ownership surfaceHeight uses.
        const iMax = tx === size - 1 ? S : S - 1;
        const jMax = tz === size - 1 ? S : S - 1;
        for (let j = 0; j <= jMax; j++) {
          const v = j / S;
          for (let i = 0; i <= iMax; i++) {
            const u = i / S;
            const gi = (tz * S + j) * W + tx * S + i;
            // [landscape] terraced height (see terraceAt); normals come from the grid below.
            const y = flat ? h0 : nodeHeight(tile, tx, tz, i, j);
            P[gi * 3] = tx + u; P[gi * 3 + 1] = y; P[gi * 3 + 2] = tz + v;
            A[gi] = (ao00 * (1 - u) + ao10 * u) * (1 - v) + (ao01 * (1 - u) + ao11 * u) * v;
            if (y < minH) minH = y;
            if (y > maxH) maxH = y;
          }
        }
      }
    }
    // [landscape] Grid normals by central differences over the final heights (one vertex margin,
    // since neighbours of the rebuilt block see changed heights too).
    const gx0 = Math.max(0, tx0 * S - 1), gx1 = Math.min(W - 1, (tx1 + 1) * S + 1);
    const gz0 = Math.max(0, tz0 * S - 1), gz1 = Math.min(W - 1, (tz1 + 1) * S + 1);
    const d2 = 2 / S;
    for (let gz = gz0; gz <= gz1; gz++) {
      const zl = gz > 0 ? gz - 1 : gz, zr = gz < W - 1 ? gz + 1 : gz;
      for (let gx = gx0; gx <= gx1; gx++) {
        const xl = gx > 0 ? gx - 1 : gx, xr = gx < W - 1 ? gx + 1 : gx;
        const dx = (P[(gz * W + xr) * 3 + 1] - P[(gz * W + xl) * 3 + 1]) / (((xr - xl) / 2) * d2);
        const dz = (P[(zr * W + gx) * 3 + 1] - P[(zl * W + gx) * 3 + 1]) / (((zr - zl) / 2) * d2);
        const inv = 1 / Math.sqrt(dx * dx + 1 + dz * dz);
        const gi = (gz * W + gx) * 3;
        N[gi] = -dx * inv; N[gi + 1] = inv; N[gi + 2] = -dz * inv;
      }
    }
    // Upload only the affected rows of render vertices.
    const r0 = gz0, r1 = gz1;
    for (const attr of [pos!, nrm!]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(r0 * W * 3, (r1 - r0 + 1) * W * 3);
      attr.needsUpdate = true;
    }
    aoA!.clearUpdateRanges();
    aoA!.addUpdateRange(r0 * W, (r1 - r0 + 1) * W);
    aoA!.needsUpdate = true;
    // Normals reach one render vertex past the block, which can touch the next chunk's border.
    refreshChunks(h, Math.max(0, tx0 - 1), Math.max(0, tz0 - 1), Math.min(size - 1, tx1 + 1), Math.min(size - 1, tz1 + 1));
  }

  function updateBounds(): void {
    const g = mesh.geometry;
    g.boundingBox = new THREE.Box3(new THREE.Vector3(0, minH - 0.01, 0), new THREE.Vector3(size, maxH + 0.01, size));
    g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  }

  let houseKey = -1;
  function setHouses(houses: readonly House[], s: number): void {
    if (s !== size) return;
    let key = houses.length * 2654435761;
    for (let i = 0; i < houses.length; i++) {
      const hs = houses[i];
      key = Math.imul(key ^ (Math.floor(hs.x) * 73856093 + Math.floor(hs.z) * 19349663 + hs.level * 83492791), 16777619);
    }
    key >>>= 0;
    if (key === houseKey) return;
    houseKey = key;
    // Splat trampled ground: full on the house tile, fading over a radius that grows with level.
    const acc = new Float32Array(size * size);
    for (const hs of houses) {
      const hx = Math.floor(hs.x), hz = Math.floor(hs.z);
      const r = 1 + Math.min(2, Math.floor(hs.level / 2));
      for (let dz = -r; dz <= r; dz++) {
        for (let dx = -r; dx <= r; dx++) {
          const x = hx + dx, z = hz + dz;
          if (x < 0 || z < 0 || x >= size || z >= size) continue;
          const d = Math.hypot(dx, dz) / (r + 0.5);
          const w = Math.max(0, 1 - d) * (0.55 + 0.1 * hs.level);
          acc[z * size + x] = Math.max(acc[z * size + x], dx === 0 && dz === 0 ? 1 : w);
        }
      }
    }
    for (let i = 0; i < acc.length; i++) settleData[i * 4] = Math.round(Math.min(1, acc[i]) * 255);
    settleTex.needsUpdate = true;
  }

  let ecoHydroVer = -1;
  let ecoVer = -1;
  /**
   * Ground splat from ecology: G = moisture, A = river wetness (hydrology), B = road wear (ecology),
   * plus the freshwater splat (`uFresh`) on hydrology changes.
   * Only the channels whose source version changed are rewritten, and the texture is re-uploaded
   * only if a byte actually changed. (three r188's WebGPU backend ignores Texture.updateRanges, so
   * a changed texture is uploaded whole; at 64x64 RGBA that is 16 KB.)
   */
  /** Freshwater bank / bed splat from the hydrology (surface heights, wet mask, sandbars, flow speed). */
  function writeFresh(eco: WorldEcology, terrain: Terrain): void {
    const field = buildFreshField(terrain, eco);
    const bars = computeSandbars(terrain, field, eco.flowDir, eco.flow);
    writeFreshSplat(freshF, terrain, field, bars, eco.flow);
    for (let i = 0; i < freshF.length; i++) freshData[i] = THREE.DataUtils.toHalfFloat(freshF[i]!);
    freshTex.needsUpdate = true;
  }

  function setEcology(eco: WorldEcology | undefined): void {
    if (!eco || eco.size !== size) return;
    const hydro = eco.hydroVersion !== ecoHydroVer;
    const roadsChanged = eco.ecoVersion !== ecoVer;
    if (!hydro && !roadsChanged) return;
    ecoHydroVer = eco.hydroVersion;
    ecoVer = eco.ecoVersion;
    if (writeEcologySplat(settleData, size, eco, hydro, roadsChanged)) settleTex.needsUpdate = true;
    if (hydro && terrainRef) writeFresh(eco, terrainRef);
  }

  function update(terrain: Terrain): boolean {
    terrainRef = terrain;
    const h = terrain.heights;
    const n = terrain.size + 1;
    if (terrain.size !== size) {
      allocate(terrain.size);
      prev.set(h);
      minH = Infinity;
      maxH = -Infinity;
      computeVertAo(h, 0, 0, size, size);
      buildTiles(h, 0, 0, size - 1, size - 1);
      // Whole buffers on first upload.
      for (const attr of [pos!, nrm!, aoA!]) attr.clearUpdateRanges();
      updateBounds();
      return true;
    }
    let x0 = n, z0 = n, x1 = -1, z1 = -1;
    for (let z = 0; z < n; z++) {
      const row = z * n;
      for (let x = 0; x < n; x++) {
        if (h[row + x] !== prev[row + x]) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (z < z0) z0 = z;
          if (z > z1) z1 = z;
        }
      }
    }
    if (x1 < 0) return false;
    prev.set(h);
    // Gradients reach 1 vertex, AO reaches 2 vertices; a tile depends on its 4 corners.
    computeVertAo(h, Math.max(0, x0 - 3), Math.max(0, z0 - 3), Math.min(size, x1 + 3), Math.min(size, z1 + 3));
    buildTiles(h, Math.max(0, x0 - 4), Math.max(0, z0 - 4), Math.min(size - 1, x1 + 3), Math.min(size - 1, z1 + 3));
    updateBounds();
    return true;
  }

  // Exact, cheap picking: march the ray over the analytic surface instead of testing ~300k triangles.
  const ray = new THREE.Ray();
  const inv = new THREE.Matrix4();
  const pt = new THREE.Vector3();
  mesh.raycast = (raycaster, intersects) => {
    const t = terrainRef;
    if (!t || size <= 0) return;
    inv.copy(mesh.matrixWorld).invert();
    ray.copy(raycaster.ray).applyMatrix4(inv);
    const box = mesh.geometry.boundingBox;
    if (!box) return;
    let tA = 0;
    if (!box.containsPoint(ray.origin)) {
      if (!ray.intersectBox(box, pt)) return;
      tA = ray.origin.distanceTo(pt);
    }
    const o = ray.origin, d = ray.direction;
    const f = (s: number): number => o.y + d.y * s - surfaceHeight(t.heights, size, o.x + d.x * s, o.z + d.z * s);
    const step = 0.5 / TERRAIN_SUB;
    const maxT = tA + Math.hypot(size, size, maxH - minH) + 1;
    let fA = f(tA);
    if (fA < 0) return;
    for (let s = tA + step; s <= maxT; s += step) {
      const px = o.x + d.x * s, pz = o.z + d.z * s;
      if (px < -1e-6 || pz < -1e-6 || px > size + 1e-6 || pz > size + 1e-6) return;
      const fB = f(s);
      if (fB <= 0) {
        let lo = s - step, hi = s;
        for (let it = 0; it < 24; it++) {
          const mid = (lo + hi) / 2;
          if (f(mid) > 0) lo = mid;
          else hi = mid;
        }
        const point = new THREE.Vector3().copy(d).multiplyScalar(hi).add(o).applyMatrix4(mesh.matrixWorld);
        const distance = raycaster.ray.origin.distanceTo(point);
        if (distance < raycaster.near || distance > raycaster.far) return;
        intersects.push({ distance, point, object: mesh });
        return;
      }
      fA = fB;
      tA = s;
    }
  };

  function dispose(): void {
    disposeChunks();
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
    surfaceMat.dispose();
    settleTex.dispose();
    freshTex.dispose();
  }

  return { mesh, material: surfaceMat, update, updateLod, setForceLod, lodStats, setHouses, setEcology, dispose };
}
