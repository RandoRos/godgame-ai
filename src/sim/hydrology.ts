// Deterministic hydrology simulation: springs (great rivers, lake springs, mountain streams), priority-flood routed
// rivers, lakes filled to their spill level, wide channels, delta splits, water surface heights, and diffused soil
// moisture/fertility. Pure TypeScript, no three.js.
import { emitEvent } from './events';
import { PACING } from './pacing';
import { isWaterTile, terrainFeatures } from './terrain';
import { WATER_LEVEL, type Spring, type Terrain, type WorldEcology, type WorldState } from './types';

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
    waterSurface: new Float32Array(tiles).fill(Number.NaN),
    bridges: new Uint8Array(tiles),
  };
}

/** Discharge (`Spring.discharge`) of a great river spring at a carved valley head. `riverWidth(6)` is 3.1 tiles. */
export const GREAT_RIVER_DISCHARGE = 6;
/** Discharge of the small spring that feeds each off-river lake (its outflow is a stream). */
export const LAKE_SPRING_DISCHARGE = 1.5;
/** A wide river also covers neighbouring sloped bank tiles at most this much higher (in levels) than its water surface. */
export const RIVER_BANK_TOLERANCE = 0.5;
/** Flow on a covered bank tile, as a fraction of the flow of the channel tile it belongs to. */
export const RIVER_BANK_FLOW_SHARE = 0.5;
/** Widest channel `riverWidth` returns, in tiles. */
export const RIVER_MAX_WIDTH = 4;

/**
 * Visual channel width in tiles for a tile's `flow` (the flow -> width mapping renderers should use):
 * 0 when dry, `0.6 + 0.5 * (flow - 1)` clamped to 0.6..RIVER_MAX_WIDTH. A stream (flow 1) is 0.6 tiles,
 * a great river (flow 6) 3.1 tiles, 8+ (after tributaries join) 4 tiles.
 * The sim's wet footprint matches it: a channel tile also wets the neighbours whose centres lie closer than
 * `riverWidth / 2` (so flow >= 4 covers the orthogonal banks, flow >= ~5 the diagonal ones too).
 */
export function riverWidth(flow: number): number {
  if (!(flow > 0)) return 0;
  return Math.min(RIVER_MAX_WIDTH, 0.6 + 0.5 * Math.max(0, flow - 1));
}

/** `riverWidth` of tile (tx, tz); 0 off the map or without ecology. Bank tiles carry RIVER_BANK_FLOW_SHARE of their channel's flow. */
export function riverWidthAt(eco: WorldEcology | undefined, tx: number, tz: number): number {
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return 0;
  return riverWidth(eco.flow[tz * eco.size + tx]!);
}

/**
 * Springs that map generation implies (no rng): one great spring (GREAT_RIVER_DISCHARGE) per carved river source and one
 * LAKE_SPRING_DISCHARGE spring per off-river lake, from `terrainFeatures`. Empty for terrains without features.
 */
export function featureSprings(terrain: Terrain): Spring[] {
  const springs: Spring[] = [];
  const feat = terrainFeatures(terrain);
  if (!feat) return springs;
  for (const r of feat.rivers) {
    if (!isWaterTile(terrain, r.source.x, r.source.z)) springs.push({ x: r.source.x, z: r.source.z, discharge: GREAT_RIVER_DISCHARGE });
  }
  for (const l of feat.lakes) {
    if (!l.onRiver && !isWaterTile(terrain, l.x, l.z)) springs.push({ x: l.x, z: l.z, discharge: LAKE_SPRING_DISCHARGE });
  }
  return springs;
}

/**
 * Tiles covered by the great rivers and lakes of `featureSprings` (1 = freshwater), or null when the terrain has none.
 * Used by `createWorld` to keep start sites out of river beds before the full ecology (with rng-placed streams) exists.
 */
export function featureWaterMask(terrain: Terrain): Uint8Array | null {
  const springs = featureSprings(terrain);
  if (springs.length === 0) return null;
  const eco = createEmptyEcology(terrain.size);
  eco.springs = springs;
  const probe: WorldState = {
    tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null, ecology: eco,
  };
  recomputeHydrology(probe, false);
  const mask = new Uint8Array(eco.flow.length);
  for (let i = 0; i < mask.length; i++) mask[i] = eco.flow[i]! > 0 ? 1 : 0;
  return mask;
}

/**
 * Springs for a terrain: the great springs at carved valley heads (discharge GREAT_RIVER_DISCHARGE) and one spring per
 * off-river lake (LAKE_SPRING_DISCHARGE) from `terrainFeatures`, then 2..4 mountain streams (discharge 1, one fewer
 * per great river, at least 1) on the highest tiles, spaced apart from each other and from the great springs.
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
      candidates.push({ x, z, h, tie: rng() });
    }
  }
  const springs = featureSprings(terrain);
  if (candidates.length === 0) return springs;
  candidates.sort((a, b) => (b.h - a.h) || (a.tie - b.tie));

  const base = Math.max(2, Math.min(4, Math.round(size / 20)));
  const great = terrainFeatures(terrain)?.rivers.length ?? 0;
  const target = great > 0 ? Math.max(1, base - great) : base;
  const minDist = Math.max(8, Math.floor(size / 5));
  const minDistSq = minDist * minDist;
  let streams = 0;
  for (const c of candidates) {
    if (streams >= target) break;
    let farEnough = true;
    for (const s of springs) {
      const dx = c.x - s.x, dz = c.z - s.z;
      if (dx * dx + dz * dz < minDistSq) { farEnough = false; break; }
    }
    if (farEnough) { springs.push({ x: c.x, z: c.z }); streams++; }
  }
  return springs;
}

/** flowDir index for a step (dx, dz) in -1..1, indexed by (dz + 1) * 3 + (dx + 1); -1 for (0, 0). */
const DIR_OF = [5, 6, 7, 4, -1, 0, 3, 2, 1];

/** Min-heap of tile indices keyed by height; ties pop in push order (deterministic). */
class TileHeap {
  private readonly idx: Int32Array;
  private readonly key: Float64Array;
  private readonly seq: Float64Array;
  private n = 0;
  private pushes = 0;
  constructor(cap: number) {
    this.idx = new Int32Array(cap);
    this.key = new Float64Array(cap);
    this.seq = new Float64Array(cap);
  }
  get size(): number { return this.n; }
  private less(a: number, b: number): boolean {
    return this.key[a]! < this.key[b]! || (this.key[a] === this.key[b] && this.seq[a]! < this.seq[b]!);
  }
  private swap(a: number, b: number): void {
    const i = this.idx[a]!, k = this.key[a]!, s = this.seq[a]!;
    this.idx[a] = this.idx[b]!; this.key[a] = this.key[b]!; this.seq[a] = this.seq[b]!;
    this.idx[b] = i; this.key[b] = k; this.seq[b] = s;
  }
  push(i: number, k: number): void {
    let c = this.n++;
    this.idx[c] = i; this.key[c] = k; this.seq[c] = this.pushes++;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (!this.less(c, p)) break;
      this.swap(c, p);
      c = p;
    }
  }
  clear(): void { this.n = 0; }
  pop(): number {
    const top = this.idx[0]!;
    this.n--;
    if (this.n > 0) {
      this.swap(0, this.n);
      let c = 0;
      for (;;) {
        const l = c * 2 + 1, r = l + 1;
        let m = c;
        if (l < this.n && this.less(l, m)) m = l;
        if (r < this.n && this.less(r, m)) m = r;
        if (m === c) break;
        this.swap(c, m);
        c = m;
      }
    }
    return top;
  }
}

const EPS = 1e-4;

interface Lake {
  level: number;
  tiles: number[];
  inflow: number;
}

/** Reusable per-map-size scratch arrays so terrain sculpting doesn't allocate grids on every edit. */
interface HydroScratch {
  tiles: number;
  verts: number;
  elev: Float32Array;
  outlet: Uint8Array;
  filled: Float32Array;
  recv: Int32Array;
  closed: Uint8Array;
  pit: Int32Array;
  lakeOf: Int32Array;
  channel: Uint8Array;
  bankOf: Int32Array;
  moistureScratch: Float32Array;
  trialHeights: Float32Array;
  trialFlow: Float32Array;
  trialFlowDir: Int8Array;
  trialSurface: Float32Array;
  heap: TileHeap;
}

let cachedScratch: HydroScratch | null = null;

function getHydroScratch(size: number): HydroScratch {
  const tiles = size * size;
  const verts = (size + 1) * (size + 1);
  if (cachedScratch && cachedScratch.tiles === tiles && cachedScratch.verts === verts) return cachedScratch;
  cachedScratch = {
    tiles,
    verts,
    elev: new Float32Array(tiles),
    outlet: new Uint8Array(tiles),
    filled: new Float32Array(tiles),
    recv: new Int32Array(tiles),
    closed: new Uint8Array(tiles),
    pit: new Int32Array(tiles),
    lakeOf: new Int32Array(tiles),
    channel: new Uint8Array(tiles),
    bankOf: new Int32Array(tiles),
    moistureScratch: new Float32Array(tiles),
    trialHeights: new Float32Array(verts),
    trialFlow: new Float32Array(tiles),
    trialFlowDir: new Int8Array(tiles),
    trialSurface: new Float32Array(tiles),
    heap: new TileHeap(tiles),
  };
  return cachedScratch;
}

/**
 * Route spring water over the terrain. Fills `flow`, `flowDir` and `surface` (all reset by the caller).
 *
 * 1. Priority-flood fill (Barnes et al. 2014) from the sea and the map border over tile average heights gives every
 *    tile a filled height (the level water would pool to before spilling) and a receiver: the neighbour it drains to,
 *    always with filled height <= its own. Depressions get the spill height of their basin.
 * 2. Each spring walks its receiver chain adding its discharge to `flow`. Tiles whose filled height is above the ground
 *    belong to a lake: the 8-connected pooled basin at one spill level, `flowDir` -1. The walk continues at the lake's
 *    spill tile. It stops at the sea or the map border.
 * 3. At a great river's delta apex (from `terrainFeatures`) the flow splits evenly into the carved mouths that still
 *    run downhill to the sea (raised mouths are skipped; with none left the river keeps its receiver chain).
 * 4. Wide channels (riverWidth > 2) also wet the neighbouring bank tiles at most RIVER_BANK_TOLERANCE above the water.
 *
 * Surfaces: channel tiles = their filled height (= ground), lakes = spill level, banks = their channel's surface.
 * Following flowDir, the surface never rises.
 */
function routeWater(
  terrain: Terrain,
  heights: Float32Array,
  springs: readonly Spring[],
  flow: Float32Array,
  flowDir: Int8Array,
  surface: Float32Array,
  ws: HydroScratch,
): void {
  const size = terrain.size;
  const n = size + 1;
  const tiles = size * size;

  const { elev, outlet, filled, recv, closed, pit, lakeOf, channel, bankOf, heap } = ws;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      const k = z * n + x;
      const h0 = heights[k]!, h1 = heights[k + 1]!, h2 = heights[k + n]!, h3 = heights[k + n + 1]!;
      elev[i] = (h0 + h1 + h2 + h3) * 0.25;
      outlet[i] = h0 <= WATER_LEVEL && h1 <= WATER_LEVEL && h2 <= WATER_LEVEL && h3 <= WATER_LEVEL ? 1 : 0;
    }
  }

  // 1. Priority flood.
  recv.fill(-1);
  closed.fill(0);
  heap.clear();
  let pitHead = 0, pitTail = 0;
  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      const i = z * size + x;
      if (outlet[i] || x === 0 || z === 0 || x === size - 1 || z === size - 1) {
        closed[i] = 1;
        filled[i] = elev[i]!;
        heap.push(i, elev[i]!);
      }
    }
  }
  while (pitHead < pitTail || heap.size > 0) {
    const c = pitHead < pitTail ? pit[pitHead++]! : heap.pop();
    const cx = c % size, cz = (c - cx) / size;
    const fc = filled[c]!;
    for (let d = 0; d < 8; d++) {
      const nx = cx + FLOW_DIRS[d]![0], nz = cz + FLOW_DIRS[d]![1];
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      const nIdx = nz * size + nx;
      if (closed[nIdx]) continue;
      closed[nIdx] = 1;
      recv[nIdx] = c;
      if (elev[nIdx]! <= fc) {
        filled[nIdx] = fc;
        pit[pitTail++] = nIdx;
      } else {
        filled[nIdx] = elev[nIdx]!;
        heap.push(nIdx, elev[nIdx]!);
      }
    }
  }
  const isPit = (i: number) => outlet[i] === 0 && filled[i]! > elev[i]! + EPS;
  const dirTo = (a: number, b: number) => {
    const ax = a % size, bx = b % size;
    return DIR_OF[((b - bx) / size - (a - ax) / size + 1) * 3 + (bx - ax + 1)]!;
  };

  // Lakes: 8-connected pooled tiles at one fill level, built when a river first enters them.
  lakeOf.fill(-1);
  const lakes: Lake[] = [];
  const lakeAt = (entry: number): Lake => {
    if (lakeOf[entry]! >= 0) return lakes[lakeOf[entry]!]!;
    const id = lakes.length;
    const level = filled[entry]!;
    const lake: Lake = { level, tiles: [entry], inflow: 0 };
    lakes.push(lake);
    lakeOf[entry] = id;
    for (let h = 0; h < lake.tiles.length; h++) {
      const c = lake.tiles[h]!;
      const cx = c % size, cz = (c - cx) / size;
      for (let d = 0; d < 8; d++) {
        const nx = cx + FLOW_DIRS[d]![0], nz = cz + FLOW_DIRS[d]![1];
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
        const nIdx = nz * size + nx;
        if (lakeOf[nIdx]! >= 0 || !isPit(nIdx) || Math.abs(filled[nIdx]! - level) > EPS) continue;
        lakeOf[nIdx] = id;
        lake.tiles.push(nIdx);
      }
    }
    return lake;
  };

  // Delta apexes from map generation: apex tile (and its neighbours, where a river may pass it) -> mouth tile lists.
  const feat = terrainFeatures(terrain);
  const apexNear = new Map<number, number>();
  const mouthsOf = new Map<number, number[][]>();
  if (feat && feat.rivers.length > 0) {
    for (const r of feat.rivers) {
      if (!r.apex || r.mouths.length === 0) continue;
      const a = r.apex.z * size + r.apex.x;
      mouthsOf.set(a, r.mouths.map((m) => m.map(([x, z]) => z * size + x)));
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        const x = r.apex.x + dx, z = r.apex.z + dz;
        if (x >= 0 && z >= 0 && x < size && z < size && !apexNear.has(z * size + x)) apexNear.set(z * size + x, a);
      }
    }
  }
  const validMouths = new Map<number, number[][]>();
  const mouthsFor = (apex: number): number[][] => {
    let v = validMouths.get(apex);
    if (v) return v;
    v = [];
    for (const m of mouthsOf.get(apex)!) {
      let prev = filled[apex]!;
      for (let j = 1; j < m.length; j++) {
        const t = m[j]!;
        if (outlet[t]) { if (j > 1) v.push(m.slice(0, j + 1)); break; }
        if (filled[t]! > prev + EPS) break;
        prev = filled[t]!;
      }
    }
    validMouths.set(apex, v);
    return v;
  };

  channel.fill(0);
  const wet = (i: number, q: number) => {
    flow[i] = flow[i]! + q;
    channel[i] = 1;
    surface[i] = filled[i]!;
  };
  /** Split `q` arriving at tile c (the apex or next to it) into the delta mouths. False when no mouth is open. */
  const split = (c: number, apex: number, q: number): boolean => {
    if (outlet[apex] || isPit(apex)) return false;
    const mouths = mouthsFor(apex);
    if (mouths.length === 0) return false;
    if (c !== apex) {
      if (filled[apex]! > filled[c]! + EPS) return false;
      flowDir[c] = dirTo(c, apex);
      wet(apex, q);
    }
    const share = q / mouths.length;
    for (const m of mouths) {
      for (let j = 1; j < m.length; j++) {
        flowDir[m[j - 1]!] = dirTo(m[j - 1]!, m[j]!);
        if (outlet[m[j]!]) break;
        wet(m[j]!, share);
      }
    }
    return true;
  };

  // 2. Trace springs.
  for (const sp of springs) {
    if (!Number.isInteger(sp.x) || !Number.isInteger(sp.z) || sp.x < 0 || sp.z < 0 || sp.x >= size || sp.z >= size) continue;
    const q = sp.discharge !== undefined && Number.isFinite(sp.discharge) && sp.discharge > 0 ? sp.discharge : 1;
    let c = sp.z * size + sp.x;
    const fed: number[] = []; // lakes this spring already fed (a river can leave and re-enter a lake over flat tiles)
    for (let step = 0; step < tiles; step++) {
      if (outlet[c]) break;
      if (isPit(c)) {
        const lake = lakeAt(c);
        if (!fed.includes(lakeOf[c]!)) { fed.push(lakeOf[c]!); lake.inflow += q; }
        while (c >= 0 && isPit(c)) c = recv[c]!; // receivers lead out of the basin to its spill tile
        if (c < 0) break;
        continue;
      }
      wet(c, q);
      const apex = apexNear.get(c);
      if (apex !== undefined && split(c, apex, q)) break;
      const r = recv[c]!;
      if (r < 0) break; // map border: drains off the edge
      flowDir[c] = dirTo(c, r);
      c = r;
    }
  }

  for (const lake of lakes) {
    for (const t of lake.tiles) {
      flow[t] = Math.max(flow[t]!, lake.inflow);
      flowDir[t] = -1;
      surface[t] = lake.level;
      channel[t] = 1;
    }
  }

  // 4. Wide channels wet their low banks. Each bank tile joins the highest-flow channel tile next to it.
  bankOf.fill(-1);
  for (let c = 0; c < tiles; c++) {
    if (!channel[c] || lakeOf[c]! >= 0) continue;
    const r = riverWidth(flow[c]!) / 2;
    if (r <= 1) continue;
    const cx = c % size, cz = (c - cx) / size;
    for (let d = 0; d < 8; d++) {
      if (FLOW_DIRS[d]![2] >= r) continue;
      const nx = cx + FLOW_DIRS[d]![0], nz = cz + FLOW_DIRS[d]![1];
      if (nx < 0 || nz < 0 || nx >= size || nz >= size) continue;
      const nIdx = nz * size + nx;
      // Only sloped banks partly under the channel's water; flat tiles stay dry as buildable floodplain.
      if (outlet[nIdx] || channel[nIdx] || elev[nIdx]! > surface[c]! + RIVER_BANK_TOLERANCE) continue;
      const k = nz * n + nx;
      const h0 = heights[k]!, h1 = heights[k + 1]!, h2 = heights[k + n]!, h3 = heights[k + n + 1]!;
      const flat = h0 > WATER_LEVEL && h0 === h1 && h0 === h2 && h0 === h3;
      if (flat || Math.min(h0, h1, h2, h3) > surface[c]!) continue;
      const b = bankOf[nIdx]!;
      if (b < 0 || flow[c]! > flow[b]!) bankOf[nIdx] = c;
    }
  }
  for (let i = 0; i < tiles; i++) {
    const c = bankOf[i]!;
    if (c < 0) continue;
    flow[i] = flow[c]! * RIVER_BANK_FLOW_SHARE;
    flowDir[i] = dirTo(i, c);
    surface[i] = surface[c]!;
  }
}

/**
 * Run a trial water-routing pass (`routeWater`) on a scratch copy of `world.terrain.heights` with vertex
 * overrides (`verts[k] -> newHeights[k]`), without mutating `world.terrain` or `world.ecology` (no moisture
 * diffusion, bridge validation or events). Returns true if any currently dry tile index in `protectedTiles`
 * (`tz * size + tx`) would receive freshwater (`flow > 0`).
 * Used by the rival AI to reject terrain edits that reroute rivers onto its own houses at any distance (#86).
 * When `flooded` is given, it is cleared and filled with every protected tile that would flood (in `protectedTiles`
 * order, duplicates kept) instead of stopping at the first one; the return value is the same (#115).
 */
export function wouldFloodTiles(
  world: WorldState,
  verts: readonly number[],
  newHeights: readonly number[],
  protectedTiles: readonly number[],
  flooded?: number[],
): boolean {
  if (flooded) flooded.length = 0;
  const eco = world.ecology;
  if (!eco || eco.springs.length === 0 || protectedTiles.length === 0) return false;
  const terrain = world.terrain;
  const tiles = terrain.size * terrain.size;
  const ws = getHydroScratch(terrain.size);
  ws.trialHeights.set(terrain.heights);
  const len = Math.min(verts.length, newHeights.length);
  for (let i = 0; i < len; i++) ws.trialHeights[verts[i]!] = newHeights[i]!;
  ws.trialFlow.fill(0);
  ws.trialFlowDir.fill(-1);
  ws.trialSurface.fill(Number.NaN);
  routeWater(terrain, ws.trialHeights, eco.springs, ws.trialFlow, ws.trialFlowDir, ws.trialSurface, ws);
  for (let i = 0; i < protectedTiles.length; i++) {
    const ti = protectedTiles[i]!;
    if (ti >= 0 && ti < tiles && ws.trialFlow[ti]! > 0 && !(eco.flow[ti]! > 0)) {
      if (!flooded) return true;
      flooded.push(ti);
    }
  }
  return flooded !== undefined && flooded.length > 0;
}

/**
 * Recompute rivers, lakes, `waterSurface` and soil moisture/fertility from `world.ecology.springs` (see `routeWater`).
 * Pure & deterministic. Called on world creation and once per tick at most after terrain-changing actions.
 */
export function recomputeHydrology(world: WorldState, emit = false): void {
  const eco = world.ecology;
  if (!eco) return;
  const terrain = world.terrain;
  const size = terrain.size;
  const tiles = size * size;
  const { flow, flowDir, moisture } = eco;
  let surface = eco.waterSurface;
  if (!surface || surface.length !== tiles) surface = eco.waterSurface = new Float32Array(tiles);

  flow.fill(0);
  flowDir.fill(-1);
  surface.fill(Number.NaN);
  const ws = getHydroScratch(size);
  if (eco.springs.length > 0) routeWater(terrain, terrain.heights, eco.springs, flow, flowDir, surface, ws);
  validateBridges(world);

  // Base soil moisture from rivers, swamps, coast proximity, and elevation.
  const scratch = ws.moistureScratch;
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

/** Maximum tile corner height difference a calm river bridge can sit on (blocks cliffs/waterfalls). */
export const BRIDGE_MAX_SLOPE = 1.0;

/** Bridge crossing axis at tile (tx, tz): 0 = none, 1 = E-W (along X), 2 = N-S (along Z). */
export function bridgeAxisAt(world: WorldState, tx: number, tz: number): 0 | 1 | 2 {
  const eco = world.ecology;
  if (!eco?.bridges || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return 0;
  const v = eco.bridges[tz * eco.size + tx]!;
  return v === 1 || v === 2 ? v : 0;
}

/** True when tile (tx, tz) has an intact settler-built wooden bridge. */
export function isBridgeTile(world: WorldState, tx: number, tz: number): boolean {
  return bridgeAxisAt(world, tx, tz) > 0;
}

/** True when tile (tx, tz) is a pooled freshwater lake/pond (impassable and unbridgeable). */
export function isLakeTile(world: WorldState, tx: number, tz: number): boolean {
  const eco = world.ecology;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return false;
  const ti = tz * eco.size + tx;
  return eco.flow[ti]! > 0 && eco.flowDir[ti]! < 0;
}

/**
 * True when freshwater on tile (tx, tz) blocks walkers from stepping onto it (#12):
 * - Lakes / pooled basins always block movement.
 * - Deep rivers (flow >= PACING.riverBlockFlow) block movement unless bridged.
 * - Shallow mountain streams (0 < flow < PACING.riverBlockFlow) remain passable natural fords.
 */
export function isWaterBlocked(world: WorldState, tx: number, tz: number): boolean {
  const eco = world.ecology;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return false;
  const ti = tz * eco.size + tx;
  const fl = eco.flow[ti]!;
  if (!(fl > 0)) return false;
  if (eco.bridges && eco.bridges[ti]! > 0) return false;
  if (eco.flowDir[ti]! < 0) return true;
  return fl >= PACING.riverBlockFlow;
}

/** True when tile (tx, tz) is a calm flowing river tile capable of supporting a bridge pier. */
export function canTileHoldBridge(world: WorldState, tx: number, tz: number): boolean {
  const eco = world.ecology;
  const t = world.terrain;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return false;
  if (isWaterTile(t, tx, tz)) return false;
  const ti = tz * eco.size + tx;
  if (!(eco.flow[ti]! > 0) || eco.flowDir[ti]! < 0) return false;
  return tileSlope(t, tx, tz) <= BRIDGE_MAX_SLOPE;
}

/**
 * From dry riverbank tile (bx, bz) looking orthogonally along (dx, dz), find the contiguous river tile
 * indices that a settler bridge would span to reach the opposite dry bank. Returns null if the water
 * is a lake, shallow ford, cascade, wider than PACING.bridgeMaxSpan, already bridged, or within
 * PACING.bridgeMinSpacing of another bridge.
 */
export function findBridgeSpan(world: WorldState, bx: number, bz: number, dx: number, dz: number): number[] | null {
  const eco = world.ecology;
  if (!eco) return null;
  if (Math.abs(dx) + Math.abs(dz) !== 1) return null;
  const t = world.terrain;
  const size = eco.size;
  if (bx < 0 || bz < 0 || bx >= size || bz >= size) return null;
  if (isWaterTile(t, bx, bz) || eco.flow[bz * size + bx]! > 0) return null;

  const span: number[] = [];
  let anyBlocked = false;
  let prevH = tileAvgHeight(t, bx, bz);
  let farBankX = -1, farBankZ = -1;

  for (let k = 1; k <= PACING.bridgeMaxSpan + 1; k++) {
    const cx = bx + dx * k;
    const cz = bz + dz * k;
    if (cx < 0 || cz < 0 || cx >= size || cz >= size) return null;
    if (isWaterTile(t, cx, cz)) return null;
    const ci = cz * size + cx;
    const fl = eco.flow[ci]!;
    const curH = tileAvgHeight(t, cx, cz);
    if (!(fl > 0)) {
      if (span.length === 0 || !anyBlocked) return null;
      if (Math.abs(curH - prevH) > 1.25) return null;
      farBankX = cx; farBankZ = cz;
      break;
    }
    if (k > PACING.bridgeMaxSpan) return null;
    if (!canTileHoldBridge(world, cx, cz)) return null;
    if (eco.bridges && eco.bridges[ci]! > 0) return null;
    const maxStep = k === 1 ? 1.25 : 0.85;
    if (Math.abs(curH - prevH) > maxStep) return null;
    if (fl >= PACING.riverBlockFlow) anyBlocked = true;
    span.push(ci);
    prevH = curH;
  }

  if (farBankX < 0 || farBankZ < 0 || span.length === 0) return null;

  // Enforce spacing from any existing bridge so crossings stay distinct strategic chokepoints.
  if (eco.bridges) {
    const sp = PACING.bridgeMinSpacing;
    let minX = size, maxX = -1, minZ = size, maxZ = -1;
    for (const ti of span) {
      const x = ti % size, z = (ti - x) / size;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const x0 = Math.max(0, minX - sp), x1 = Math.min(size - 1, maxX + sp);
    const z0 = Math.max(0, minZ - sp), z1 = Math.min(size - 1, maxZ + sp);
    for (let z = z0; z <= z1; z++) {
      const row = z * size;
      for (let x = x0; x <= x1; x++) {
        if (eco.bridges[row + x]! > 0) return null;
      }
    }
  }
  return span;
}

/** Commit a settler-built bridge across `span` tiles with crossing `axis` (1 = E-W, 2 = N-S). */
export function buildBridgeSpan(world: WorldState, span: readonly number[], axis: 1 | 2): boolean {
  const eco = world.ecology;
  if (!eco || span.length === 0) return false;
  if (!eco.bridges || eco.bridges.length !== eco.size * eco.size) {
    eco.bridges = new Uint8Array(eco.size * eco.size);
  }
  for (const ti of span) eco.bridges[ti] = axis;
  eco.hydroVersion++;
  emitEvent(world, { kind: 'riversUpdated', tick: world.tick });
  return true;
}

/**
 * Remove any bridge span that is no longer valid after hydrology recomputation (river dried up,
 * diverted, pooled into a lake, flooded by sea, steepened into a cascade, or lost a dry bank).
 */
function validateBridges(world: WorldState): void {
  const eco = world.ecology;
  const bridges = eco?.bridges;
  if (!eco || !bridges) return;
  const size = eco.size;
  const t = world.terrain;
  const tiles = size * size;

  const clearSpanFrom = (ti: number, axis: number): void => {
    const dx = axis === 1 ? 1 : 0;
    const dz = axis === 2 ? 1 : 0;
    const sx = ti % size, sz = (ti - sx) / size;
    bridges[ti] = 0;
    for (const dir of [-1, 1]) {
      let x = sx + dx * dir, z = sz + dz * dir;
      while (x >= 0 && z >= 0 && x < size && z < size && bridges[z * size + x] === axis) {
        bridges[z * size + x] = 0;
        x += dx * dir; z += dz * dir;
      }
    }
  };

  for (let i = 0; i < tiles; i++) {
    const axis = bridges[i]!;
    if (!axis) continue;
    const x = i % size, z = (i - x) / size;
    if (!canTileHoldBridge(world, x, z)) clearSpanFrom(i, axis);
  }

  // Ensure every remaining contiguous span still connects two dry walkable banks.
  for (let i = 0; i < tiles; i++) {
    const axis = bridges[i]!;
    if (!axis) continue;
    const dx = axis === 1 ? 1 : 0;
    const dz = axis === 2 ? 1 : 0;
    const sx = i % size, sz = (i - sx) / size;
    const px = sx - dx, pz = sz - dz;
    if (px >= 0 && pz >= 0 && bridges[pz * size + px] === axis) continue; // not the start of this span
    let ex = sx, ez = sz, len = 1;
    while (ex + dx < size && ez + dz < size && bridges[(ez + dz) * size + (ex + dx)] === axis) {
      ex += dx; ez += dz; len++;
    }
    const bx0 = sx - dx, bz0 = sz - dz;
    const bx1 = ex + dx, bz1 = ez + dz;
    const dryBank = (bx: number, bz: number) =>
      bx >= 0 && bz >= 0 && bx < size && bz < size && !isWaterTile(t, bx, bz) && !(eco.flow[bz * size + bx]! > 0);
    if (len > PACING.bridgeMaxSpan || !dryBank(bx0, bz0) || !dryBank(bx1, bz1)) {
      clearSpanFrom(i, axis);
    }
  }
}
