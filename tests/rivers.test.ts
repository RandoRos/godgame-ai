import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import { asciiMap } from './helpers/asciiMap';
import {
  FLOW_DIRS, GRID_SIZE, GREAT_RIVER_DISCHARGE, LAKE_RADIUS_MAX, START_MIN_FLAT, START_SITE_RADIUS, applyAction,
  createEmptyEcology, createTerrain, createWorld, houseLevelFor, isRiverTile, isWaterTile, mulberry32, recomputeHydrology,
  removeInvalidHouses, riverWidth, riverWidthAt, stepPeople, terrainFeatures, tileCornerHeights,
} from '../src/sim';
import type { Terrain, WorldEcology, WorldState } from '../src/sim';

const SEEDS = [[1, 1], [2, 7], [42, 3], [3, 5]] as const;
const world = (ts: number, ws: number) => createWorld(createTerrain(GRID_SIZE, ts), ws);
const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

function step(size: number, i: number, d: number): number {
  const x = (i % size) + FLOW_DIRS[d]![0], z = Math.floor(i / size) + FLOW_DIRS[d]![1];
  return x < 0 || z < 0 || x >= size || z >= size ? -1 : z * size + x;
}

/** 8-connected components of lake tiles (flow > 0, flowDir -1). */
function lakes(eco: WorldEcology): number[][] {
  const size = eco.size;
  const seen = new Uint8Array(size * size);
  const out: number[][] = [];
  // Map-border tiles with flowDir -1 drain off the edge (hand-built maps only); they are not lakes.
  const edge = (i: number) => i % size === 0 || i % size === size - 1 || i < size || i >= size * (size - 1);
  const isLake = (i: number) => i >= 0 && !edge(i) && eco.flow[i]! > 0 && eco.flowDir[i] === -1;
  for (let i = 0; i < size * size; i++) {
    if (seen[i] || !isLake(i)) continue;
    const comp = [i];
    seen[i] = 1;
    for (let h = 0; h < comp.length; h++) {
      for (let d = 0; d < 8; d++) {
        const n = step(size, comp[h]!, d);
        if (n >= 0 && !seen[n] && isLake(n)) { seen[n] = 1; comp.push(n); }
      }
    }
    out.push(comp);
  }
  return out;
}

/**
 * Follow a river from tile `start` downstream: flowDir steps, and through a lake (flowDir -1) to the neighbouring
 * tile that flows out of it. Returns the channel tiles visited (lakes excluded) and whether it reached the sea.
 */
function trace(w: WorldState, start: number): { channel: number[]; sea: boolean } {
  const eco = w.ecology!;
  const size = eco.size;
  const seen = new Uint8Array(size * size);
  const channel: number[] = [];
  const queue = [start];
  let sea = false;
  while (queue.length > 0) {
    const t = queue.shift()!;
    if (seen[t]) continue;
    seen[t] = 1;
    const d = eco.flowDir[t]!;
    if (d >= 0) {
      channel.push(t);
      const n = step(size, t, d);
      if (n < 0 || isWaterTile(w.terrain, n % size, Math.floor(n / size))) sea = true;
      else if (eco.flow[n]! > 0) queue.push(n);
      continue;
    }
    const x = t % size, z = Math.floor(t / size);
    if (x === 0 || z === 0 || x === size - 1 || z === size - 1) { sea = true; continue; } // drains off the map edge
    // Lake tile: spread through the lake and leave by neighbours that flow away from it.
    for (let k = 0; k < 8; k++) {
      const n = step(size, t, k);
      if (n < 0 || seen[n] || eco.flow[n]! <= 0) continue;
      const nd = eco.flowDir[n]!;
      if (nd === -1) { queue.push(n); continue; }
      const into = step(size, n, nd);
      if (into >= 0 && eco.flowDir[into] === -1 && eco.flow[into]! > 0) continue; // flows into the lake
      queue.push(n);
    }
  }
  return { channel, sea };
}

describe('great rivers and lakes: terrain generation', () => {
  it('carves 1-2 great rivers and 1-3 lakes on every default-size island, deterministically', () => {
    for (const [ts] of SEEDS) {
      const a = createTerrain(GRID_SIZE, ts), b = createTerrain(GRID_SIZE, ts);
      expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
      expect(terrainFeatures(a)).toEqual(terrainFeatures(b));
      const f = terrainFeatures(a)!;
      expect(f.rivers.length, `seed ${ts}`).toBeGreaterThanOrEqual(1);
      expect(f.rivers.length).toBeLessThanOrEqual(2);
      expect(f.lakes.length, `seed ${ts}`).toBeGreaterThanOrEqual(1);
      expect(f.lakes.length).toBeLessThanOrEqual(3);
      for (const l of f.lakes) expect(l.radius).toBeLessThanOrEqual(LAKE_RADIUS_MAX);
      // Integer levels and the step rule still hold after carving.
      const n = a.size + 1;
      for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
        const h = a.heights[z * n + x]!;
        expect(Number.isInteger(h)).toBe(true);
        if (x + 1 < n) expect(Math.abs(h - a.heights[z * n + x + 1]!)).toBeLessThanOrEqual(1);
        if (z + 1 < n) expect(Math.abs(h - a.heights[(z + 1) * n + x]!)).toBeLessThanOrEqual(1);
        if (x + 1 < n && z + 1 < n) expect(Math.abs(h - a.heights[(z + 1) * n + x + 1]!)).toBeLessThanOrEqual(1);
      }
    }
  });

  it('gives at least one river a delta with 2-3 mouths that open into the sea', () => {
    let deltas = 0;
    for (const [ts] of SEEDS) {
      const t = createTerrain(GRID_SIZE, ts);
      for (const r of terrainFeatures(t)!.rivers) {
        if (!r.apex) continue;
        deltas++;
        expect(r.mouths.length).toBeGreaterThanOrEqual(2);
        expect(r.mouths.length).toBeLessThanOrEqual(3);
        for (const m of r.mouths) {
          expect(m[0]).toEqual([r.apex.x, r.apex.z]);
          expect(m.some(([x, z]) => isWaterTile(t, x, z))).toBe(true);
          for (let j = 1; j < m.length; j++) {
            expect(Math.max(Math.abs(m[j]![0] - m[j - 1]![0]), Math.abs(m[j]![1] - m[j - 1]![1]))).toBe(1);
          }
        }
      }
    }
    expect(deltas).toBeGreaterThan(0);
  });

  it('leaves small maps as plain islands (no features)', () => {
    expect(terrainFeatures(createTerrain(32, 7))).toEqual({ rivers: [], lakes: [] });
  });
});

describe('great rivers and lakes: hydrology', () => {
  it('is deterministic: same seed gives identical springs, flow, flowDir and waterSurface', () => {
    for (const [ts, ws] of SEEDS) {
      const a = world(ts, ws).ecology!, b = world(ts, ws).ecology!;
      expect(a.springs).toEqual(b.springs);
      expect(Array.from(a.flow)).toEqual(Array.from(b.flow));
      expect(Array.from(a.flowDir)).toEqual(Array.from(b.flowDir));
      expect(Array.from(a.waterSurface!)).toEqual(Array.from(b.waterSurface!)); // NaN-safe deep equality
    }
  });

  it('puts a great spring (discharge GREAT_RIVER_DISCHARGE) at every valley head', () => {
    const w = world(1, 1);
    const f = terrainFeatures(w.terrain)!;
    for (const r of f.rivers) {
      expect(w.ecology!.springs).toContainEqual({ x: r.source.x, z: r.source.z, discharge: GREAT_RIVER_DISCHARGE });
    }
  });

  it('waterSurface is NaN exactly where dry, never below the bed, and never rises along flowDir', () => {
    for (const [ts, ws] of SEEDS) {
      const w = world(ts, ws);
      const eco = w.ecology!;
      const size = eco.size;
      const s = eco.waterSurface!;
      for (let i = 0; i < size * size; i++) {
        const x = i % size, z = Math.floor(i / size);
        expect(Number.isNaN(s[i]!), `tile ${x},${z}`).toBe(eco.flow[i] === 0);
        if (eco.flow[i] === 0) continue;
        expect(s[i]!).toBeGreaterThanOrEqual(Math.min(...tileCornerHeights(w.terrain, x, z)));
        const d = eco.flowDir[i]!;
        if (d < 0) continue;
        const n = step(size, i, d);
        if (n >= 0 && !Number.isNaN(s[n]!)) expect(s[n]!, `downstream of ${x},${z}`).toBeLessThanOrEqual(s[i]! + 1e-5);
      }
    }
  });

  it('lakes are flat: every pooled basin shares one surface level at or above its tiles', () => {
    let total = 0;
    for (const [ts, ws] of SEEDS) {
      const w = world(ts, ws);
      const eco = w.ecology!;
      const ls = lakes(eco);
      total += ls.length;
      for (const lake of ls) {
        const level = eco.waterSurface![lake[0]!]!;
        for (const t of lake) {
          expect(eco.waterSurface![t]).toBe(level);
          const x = t % eco.size, z = Math.floor(t / eco.size);
          expect(Math.min(...tileCornerHeights(w.terrain, x, z))).toBeLessThan(level);
        }
      }
    }
    expect(total).toBeGreaterThanOrEqual(SEEDS.length); // at least one lake per map on average
  });

  it('every great river reaches the sea and is >= 2 tiles wide for most of its length', () => {
    for (const [ts, ws] of SEEDS) {
      const w = world(ts, ws);
      const eco = w.ecology!;
      const size = eco.size;
      for (const sp of eco.springs.filter((s) => s.discharge === GREAT_RIVER_DISCHARGE)) {
        const { channel, sea } = trace(w, sp.z * size + sp.x);
        expect(sea, `seed ${ts} spring ${sp.x},${sp.z}`).toBe(true);
        expect(channel.length, `seed ${ts} spring ${sp.x},${sp.z}`).toBeGreaterThan(8);
        // Cross-section perpendicular to the flow direction (2 tiles each side).
        let wide = 0;
        for (const t of channel) {
          const [dx, dz] = FLOW_DIRS[eco.flowDir[t]!]!;
          const tx = t % size, tz = Math.floor(t / size);
          let n = 0;
          for (let k = -2; k <= 2; k++) {
            const x = tx - dz * k, z = tz + dx * k;
            if (x >= 0 && z >= 0 && x < size && z < size && eco.flow[z * size + x]! > 0) n++;
          }
          if (n >= 2) wide++;
        }
        expect(wide / channel.length, `seed ${ts} spring ${sp.x},${sp.z}`).toBeGreaterThanOrEqual(0.7);
      }
    }
  });

  it('flow scales with spring discharge, and riverWidth maps flow to channel width', () => {
    // Ramp falling toward x = 0 (the map border drains it).
    const ramp = () => fakeTerrain(16, (x) => 2 + Math.floor(x / 2));
    const run = (discharge?: number) => {
      const w = mkWorld(ramp());
      w.ecology = createEmptyEcology(16);
      w.ecology.springs = [{ x: 10, z: 8, discharge }];
      recomputeHydrology(w);
      return w.ecology;
    };
    const one = run(undefined), four = run(4);
    const column = (eco: WorldEcology, x: number) => Array.from({ length: 16 }, (_, z) => eco.flow[z * 16 + x]!);
    expect(one.flow[8 * 16 + 10]).toBe(1);
    expect(four.flow[8 * 16 + 10]).toBe(4);
    expect(Math.max(...column(one, 5))).toBe(1); // downstream channel
    expect(Math.max(...column(four, 5))).toBe(4);
    expect(riverWidth(0)).toBe(0);
    expect(riverWidth(1)).toBeCloseTo(0.6);
    expect(riverWidth(GREAT_RIVER_DISCHARGE)).toBeCloseTo(3.1);
    expect(riverWidth(100)).toBe(4);
    expect(riverWidthAt(four, 10, 8)).toBeCloseTo(2.1);
    expect(riverWidthAt(four, -1, 8)).toBe(0);
    // A stream is one tile wide; flow 4 (width 2.1) also wets bank tiles beside the channel.
    expect(column(one, 5).filter((f) => f > 0).length).toBe(1);
    expect(column(four, 5).filter((f) => f > 0).length).toBeGreaterThan(1);
  });

  it('fills a closed basin to its spill height and keeps flowing from the spill point', () => {
    // Plateau at 3 falling off to the border, with a 3x3-vertex pit at 1 around vertex (8, 8).
    const t = fakeTerrain(16, (x, z) => {
      const edge = Math.min(x, z, 16 - x, 16 - z);
      if (Math.abs(x - 8) <= 1 && Math.abs(z - 8) <= 1) return 1;
      return Math.min(3, 1 + edge);
    });
    const w = mkWorld(t);
    w.ecology = createEmptyEcology(16);
    w.ecology.springs = [{ x: 8, z: 8 }];
    recomputeHydrology(w);
    const eco = w.ecology;
    const ls = lakes(eco);
    expect(ls.length).toBe(1);
    for (const i of ls[0]!) expect(eco.waterSurface![i]).toBe(3);
    expect(ls[0]!.length).toBeGreaterThanOrEqual(4);
    expect(trace(w, 8 * 16 + 8).sea).toBe(true); // over the plateau and off the map edge
  });

  it('flowing rivers destroy houses on impact, evict to dry land, and block building on water (#38)', () => {
    const t = fakeTerrain(16, () => 2);
    const w = mkWorld(t);
    w.ecology = createEmptyEcology(16);
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 2 });
    // Before river flows through (8, 8): flat land supports upgrades and house survives.
    expect(houseLevelFor(w, 8, 8)).toBeGreaterThan(0);
    expect(removeInvalidHouses(w)).toEqual([]);

    // Now flood tile (8, 8) with flowing river water.
    w.ecology.flow[8 * 16 + 8] = 4;
    expect(isRiverTile(w, 8, 8)).toBe(true);
    expect(houseLevelFor(w, 8, 8)).toBe(0);
    const destroyed = removeInvalidHouses(w);
    expect(destroyed).toEqual([1]);
    expect(w.houses).toEqual([]);
    expect(w.events.some((e) => e.kind === 'houseDestroyed' && e.id === 1)).toBe(true);
    // Evicted occupant spawns on dry, river-free land nearby.
    expect(w.walkers.length).toBe(1);
    const wk = w.walkers[0]!;
    expect(isRiverTile(w, Math.floor(wk.x), Math.floor(wk.z))).toBe(false);

    // Walkers standing on river tiles cannot settle there. A shallow ford (flow below riverBlockFlow) is used: a walker
    // left on a deep river tile is moved to dry land instead (#59), where it could settle.
    const w2 = mkWorld(t);
    w2.ecology = createEmptyEcology(16);
    w2.ecology.flow[8 * 16 + 8] = 1;
    w2.ecology.flowDir[8 * 16 + 8] = 0; // flowing (a pool with flowDir -1 is a lake and blocks)
    w2.walkers.push({ id: 5, tribe: 0, x: 8.5, z: 8.5, strength: 1 });
    const rng = mulberry32(1);
    for (let i = 0; i < 60; i++) {
      w2.walkers[0]!.x = 8.5; w2.walkers[0]!.z = 8.5;
      stepPeople(w2, rng);
    }
    expect(w2.houses).toEqual([]);
  });
});

describe('great rivers and lakes: player edits', () => {
  it('a dam across the valley backs the river up into a lake; the river still reaches the sea', () => {
    const w = world(1, 1);
    const eco = w.ecology!;
    const size = eco.size;
    const great = eco.springs.find((s) => s.discharge === GREAT_RIVER_DISCHARGE)!;
    const before = trace(w, great.z * size + great.x).channel;
    const surfBefore = Float32Array.from(eco.waterSurface!);
    const lakeTiles = () => { let n = 0; for (let i = 0; i < size * size; i++) if (eco.flow[i]! > 0 && eco.flowDir[i] === -1) n++; return n; };
    const lakesBefore = lakeTiles();
    // Dam at 40% of the way down: raise a wall of tiles across the flow, twice.
    const k = Math.floor(before.length * 0.4);
    const t = before[k]!;
    const [dx, dz] = FLOW_DIRS[eco.flowDir[t]!]!;
    const tx = t % size, tz = Math.floor(t / size);
    const rng = mulberry32(1);
    for (let pass = 0; pass < 2; pass++) {
      for (let j = -4; j <= 4; j++) applyAction(w, { kind: 'raise', tribe: 0, x: tx - dz * j, z: tz + dx * j }, rng);
    }
    expect(lakeTiles()).toBeGreaterThan(lakesBefore);
    // Some tile just upstream of the dam is now a lake standing higher than the river did there.
    const upstream = before.slice(Math.max(0, k - 10), k);
    expect(upstream.some((u) => eco.flowDir[u] === -1 && eco.flow[u]! > 0 && eco.waterSurface![u]! > surfBefore[u]!)).toBe(true);
    expect(trace(w, great.z * size + great.x).sea).toBe(true);
  });

  it('lowering a dry tile beside a river lets the water into it', () => {
    const w = world(1, 1);
    const eco = w.ecology!;
    const size = eco.size;
    const great = eco.springs.find((s) => s.discharge === GREAT_RIVER_DISCHARGE)!;
    const path = trace(w, great.z * size + great.x).channel;
    const rng = mulberry32(2);
    let target = -1;
    for (const t of path.slice(3)) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const x = (t % size) + dx!, z = Math.floor(t / size) + dz!;
        const i = z * size + x;
        if (eco.flow[i] === 0 && !isWaterTile(w.terrain, x, z)) { target = i; break; }
      }
      if (target >= 0) break;
    }
    expect(target).toBeGreaterThanOrEqual(0);
    const x = target % size, z = Math.floor(target / size);
    for (let i = 0; i < 4 && eco.flow[target] === 0; i++) applyAction(w, { kind: 'lower', tribe: 0, x, z }, rng);
    expect(eco.flow[target]!).toBeGreaterThan(0);
  });
});

describe('great rivers and lakes: playable map', () => {
  it('both tribes start on roomy flat land outside the rivers and can walk to each other', () => {
    for (const [ts, ws] of SEEDS) {
      const w = world(ts, ws);
      const size = w.terrain.size;
      const free = (x: number, z: number) => w.terrain.isFlat(x, z) && !isRiverTile(w, x, z);
      for (const tribe of [0, 1] as const) {
        const mine = w.walkers.filter((k) => k.tribe === tribe);
        expect(mine.length).toBeGreaterThan(0);
        for (const k of mine) expect(free(Math.floor(k.x), Math.floor(k.z)), `seed ${ts},${ws} tribe ${tribe}`).toBe(true);
        // Walkers stand within 3 tiles of the start site, so this window always contains the site's own window.
        const r = START_SITE_RADIUS + 3;
        const k0 = mine[0]!;
        let n = 0;
        for (let z = Math.floor(k0.z) - r; z <= Math.floor(k0.z) + r; z++) for (let x = Math.floor(k0.x) - r; x <= Math.floor(k0.x) + r; x++) if (free(x, z)) n++;
        expect(n, `seed ${ts},${ws} tribe ${tribe}`).toBeGreaterThanOrEqual(START_MIN_FLAT);
      }
      // Walkers step orthogonally over any non-sea tile (river tiles included): tribe 1 must be reachable from tribe 0.
      const a = w.walkers.find((k) => k.tribe === 0)!, b = w.walkers.find((k) => k.tribe === 1)!;
      const seen = new Uint8Array(size * size);
      const q = [Math.floor(a.z) * size + Math.floor(a.x)];
      seen[q[0]!] = 1;
      for (let h = 0; h < q.length; h++) {
        const x = q[h]! % size, z = Math.floor(q[h]! / size);
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= size || nz >= size || seen[nz * size + nx] || isWaterTile(w.terrain, nx, nz)) continue;
          seen[nz * size + nx] = 1;
          q.push(nz * size + nx);
        }
      }
      expect(seen[Math.floor(b.z) * size + Math.floor(b.x)], `seed ${ts},${ws}`).toBe(1);
    }
  });

  it('prints an ASCII map with rivers, lakes, sea and both tribes', () => {
    const map = asciiMap(world(1, 1));
    expect(map.split('\n').length).toBe(GRID_SIZE);
    for (const ch of ['.', '~', 'O', 'S', 'A', 'B']) expect(map).toContain(ch);
  });
});
