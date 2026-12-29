import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createTerrain, createWorld, mulberry32, tickWorld } from '../src/sim';
import type { WorldState } from '../src/sim/types';
import { planCascadeUpdates, sunTurned, SOFT_MOVE } from '../src/render/shadowCache';
import { dirtyVegetationChunks, scatterVegetation, vegetationTileSignatures } from '../src/render/vegetation';
import type { TileRect } from '../src/render/vegetation';
import { layoutSettlements } from '../src/render/props';
import { ChunkedInstances } from '../src/render/instanceChunks';
import { riverDetailKey, riverReach } from '../src/render/rivers';
import { writeEcologySplat } from '../src/render/terrainMesh';
import { createPerfProbe } from '../src/render/perfHarness';
import type { WebGPURenderer } from 'three/webgpu';

describe('shadow cascade cache policy', () => {
  const base = { moved: [0, 0, 0], margin: [1, 3, 10], stale: [false, false, false], invalid: [false, false, false], budget: 1 };

  it('re-renders nothing when the view is still and nothing changed', () => {
    expect(planCascadeUpdates(base)).toEqual([false, false, false]);
  });

  it('always re-renders invalid maps and cascades moved past their margin, regardless of budget', () => {
    expect(planCascadeUpdates({ ...base, invalid: [true, true, true], budget: 0 })).toEqual([true, true, true]);
    expect(planCascadeUpdates({ ...base, moved: [1.5, 2, 2], budget: 0 })).toEqual([true, false, false]);
    expect(planCascadeUpdates({ ...base, moved: [Number.NaN, 0, 0], budget: 0 })).toEqual([true, false, false]);
  });

  it('spreads stale cascades over frames, at most `budget` per frame, oldest first', () => {
    const stale = [true, true, true];
    expect(planCascadeUpdates({ ...base, stale })).toEqual([true, false, false]);
    expect(planCascadeUpdates({ ...base, stale, age: [0, 5, 9] })).toEqual([false, false, true]);
    expect(planCascadeUpdates({ ...base, stale, budget: 2, age: [3, 3, 1] })).toEqual([true, true, false]);
    // Forced updates don't consume the budget.
    expect(planCascadeUpdates({ ...base, stale, invalid: [true, false, false] })).toEqual([true, true, false]);
  });

  it('refreshes a cascade early (budgeted) once it has used SOFT_MOVE of its margin', () => {
    const moved = [0, 3 * SOFT_MOVE + 0.01, 0];
    expect(planCascadeUpdates({ ...base, moved })).toEqual([false, true, false]);
    expect(planCascadeUpdates({ ...base, moved, budget: 0 })).toEqual([false, false, false]);
  });

  it('detects sun turns larger than eps', () => {
    const a = new THREE.Vector3(1, 1, 0).normalize();
    const b = a.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.001);
    const c = a.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.01);
    expect(sunTurned(a.x, a.y, a.z, b.x, b.y, b.z, 0.002)).toBe(false);
    expect(sunTurned(a.x, a.y, a.z, c.x, c.y, c.z, 0.002)).toBe(true);
    // Uninitialised (zero) direction always counts as turned.
    expect(sunTurned(a.x, a.y, a.z, 0, 0, 0, 0.002)).toBe(true);
  });
});

describe('vegetation dirty chunks', () => {
  it('marks every chunk without a previous scan', () => {
    const next = new Uint32Array(64 * 64);
    expect(dirtyVegetationChunks(null, next, 64, 16)).toEqual([...Array(16).keys()]);
  });

  it('marks the chunk of a changed tile plus chunks its neighbours fall in', () => {
    const prev = new Uint32Array(64 * 64);
    const at = (x: number, z: number): number[] => {
      const next = prev.slice();
      next[z * 64 + x] = 1;
      return dirtyVegetationChunks(prev, next, 64, 16);
    };
    expect(at(20, 20)).toEqual([5]);
    expect(at(15, 20)).toEqual([4, 5]);
    expect(at(16, 16)).toEqual([0, 1, 4, 5]);
    expect(at(0, 0)).toEqual([0]);
    expect(at(63, 63)).toEqual([15]);
    expect(dirtyVegetationChunks(prev, prev.slice(), 64, 16)).toEqual([]);
  });
});

type Rec = string[];
const CH = 16;
const chunkOf = (x: number, z: number, per: number): number =>
  Math.min(per - 1, Math.max(0, Math.floor(z / CH))) * per + Math.min(per - 1, Math.max(0, Math.floor(x / CH)));

/** Full scatter grouped by chunk. */
function scatterByChunk(world: WorldState, per: number, region?: TileRect): Rec[] {
  const out: Rec[] = Array.from({ length: per * per }, () => []);
  scatterVegetation(world, (p) => {
    out[chunkOf(p.x, p.z, per)]!.push(`${p.kind}:${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)},${p.scale.toFixed(4)}`);
  }, region);
  return out;
}

function grownWorld(ticks: number): { world: WorldState; rng: () => number } {
  const world = createWorld(createTerrain());
  const rng = mulberry32(99);
  for (let i = 0; i < ticks; i++) tickWorld(world, rng);
  return { world, rng };
}

describe('incremental vegetation re-scatter', () => {
  it('a chunk scattered from its own region (plus a 1-tile border) matches the full scatter', () => {
    const { world } = grownWorld(300);
    const size = world.terrain.size, per = Math.ceil(size / CH);
    const full = scatterByChunk(world, per);
    for (const c of [0, 5, per * per - 1]) {
      const cx = c % per, cz = Math.floor(c / per);
      const part = scatterByChunk(world, per, { x0: cx * CH - 1, z0: cz * CH - 1, x1: (cx + 1) * CH + 1, z1: (cz + 1) * CH + 1 });
      expect(part[c]).toEqual(full[c]);
    }
  });

  it('chunks outside the dirty set are unchanged after inputs change', () => {
    const { world } = grownWorld(300);
    const size = world.terrain.size, per = Math.ceil(size / CH);
    const sig0 = vegetationTileSignatures(world, layoutSettlements(world));
    const before = scatterByChunk(world, per);
    const eco = world.ecology!;
    // Clear a grove, wear a road, add a house and a swamp by hand.
    const wooded = eco.forest.findIndex((f) => f > 100);
    expect(wooded).toBeGreaterThanOrEqual(0);
    eco.forest[wooded] = 0;
    eco.roads[40 * size + 50] = 200;
    let flat = -1;
    for (let i = 0; i < size * size && flat < 0; i++) {
      const x = i % size, z = Math.floor(i / size);
      if (x > 20 && z > 20 && world.terrain.isFlat(x, z) && !world.houses.some((h) => Math.floor(h.x) === x && Math.floor(h.z) === z)) flat = i;
    }
    expect(flat).toBeGreaterThanOrEqual(0);
    world.houses.push({ id: 9999, tribe: 0, x: (flat % size) + 0.5, z: Math.floor(flat / size) + 0.5, level: 3 });
    world.swamps.push({ x: 5, z: 50, tribe: 1 });
    const sig1 = vegetationTileSignatures(world, layoutSettlements(world));
    const dirty = new Set(dirtyVegetationChunks(sig0, sig1, size, CH));
    const after = scatterByChunk(world, per);
    expect(dirty.has(chunkOf(wooded % size, Math.floor(wooded / size), per))).toBe(true);
    expect(dirty.size).toBeLessThan(per * per); // some chunks stay clean, so the check below is meaningful
    for (let c = 0; c < per * per; c++) if (!dirty.has(c)) expect(after[c]).toEqual(before[c]);
    expect(after.some((a, c) => dirty.has(c) && JSON.stringify(a) !== JSON.stringify(before[c]))).toBe(true);
  });

  it('marks chunks dirty as the living world evolves, but not for in-band forest growth', () => {
    const { world, rng } = grownWorld(200);
    const size = world.terrain.size;
    const sig0 = vegetationTileSignatures(world, layoutSettlements(world));
    for (let i = 0; i < 400; i++) tickWorld(world, rng);
    const sig1 = vegetationTileSignatures(world, layoutSettlements(world));
    expect(dirtyVegetationChunks(sig0, sig1, size, CH).length).toBeGreaterThan(0);
    const eco = world.ecology!;
    const grove = eco.forest.findIndex((f) => f >= 64 && f % 32 < 20);
    expect(grove).toBeGreaterThanOrEqual(0);
    eco.forest[grove] = eco.forest[grove]! + 5; // same band (forest >> 5)
    const sig2 = vegetationTileSignatures(world, layoutSettlements(world));
    expect(dirtyVegetationChunks(sig1, sig2, size, CH)).toEqual([]);
  });

  it('signatures only change on tiles whose inputs changed', () => {
    const { world } = grownWorld(50);
    const size = world.terrain.size;
    const layout = layoutSettlements(world);
    const a = vegetationTileSignatures(world, layout);
    world.ecology!.forest[7 * size + 9] = (world.ecology!.forest[7 * size + 9]! + 64) % 256; // next band
    const b = vegetationTileSignatures(world, layout);
    const diff: number[] = [];
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff.push(i);
    expect(diff).toEqual([7 * size + 9]);
  });
});

describe('ChunkedInstances partial rebuild', () => {
  const total = (ci: ChunkedInstances): number => {
    ci.updateView(new THREE.Vector3(32, 0, 32));
    const [a, b, c] = ci.stats();
    return a + b + c;
  };

  it('replaces only the listed chunks and drops instances pushed elsewhere', () => {
    const scene = new THREE.Scene();
    const ci = new ChunkedInstances(scene, { name: 't', geometry: new THREE.BoxGeometry(), material: new THREE.MeshBasicMaterial(), chunk: 16 });
    ci.setMapSize(64);
    const m = new THREE.Matrix4();
    const pushAt = (x: number, z: number): void => ci.push(m.makeTranslation(x, 0, z).elements);
    ci.begin();
    for (let i = 0; i < 10; i++) pushAt(2 + i, 2); // chunk 0
    for (let i = 0; i < 5; i++) pushAt(40, 40 + i); // chunk 10
    ci.end();
    expect(ci.chunkIndexAt(40, 40)).toBe(10);
    expect(total(ci)).toBe(15);
    ci.begin([0]);
    pushAt(3, 3);
    pushAt(3, 4);
    pushAt(40, 40); // chunk 10 is not being rebuilt: ignored
    ci.end();
    expect(total(ci)).toBe(7);
    ci.dispose();
  });
});

describe('river rebuild gating', () => {
  const size = 16;
  const flow = new Float32Array(size * size);
  for (let z = 0; z < size; z++) flow[z * size + 8] = 1; // river along x = 8
  const reach = riverReach(flow, size);

  it('ignores roads and houses far from rivers', () => {
    const roads = new Uint8Array(size * size);
    const k0 = riverDetailKey(reach, roads, []);
    roads[3 * size + 1] = 255; // 7 tiles from the river
    expect(riverDetailKey(reach, roads, [{ x: 0.5, z: 0.5, level: 3 }])).toBe(k0);
  });

  it('changes when a road band near the river or a house near it changes', () => {
    const roads = new Uint8Array(size * size);
    const k0 = riverDetailKey(reach, roads, []);
    roads[4 * size + 9] = 39;
    expect(riverDetailKey(reach, roads, [])).toBe(k0); // below the bridge band
    roads[4 * size + 9] = 41;
    const k1 = riverDetailKey(reach, roads, []);
    expect(k1).not.toBe(k0);
    roads[4 * size + 9] = 55;
    expect(riverDetailKey(reach, roads, [])).not.toBe(k1);
    expect(riverDetailKey(reach, new Uint8Array(size * size), [{ x: 10.5, z: 4.5, level: 2 }])).not.toBe(k0);
  });

  it('ignores upgrades beyond level 2 and far tents, but not tents next to the river', () => {
    const roads = new Uint8Array(size * size);
    const k0 = riverDetailKey(reach, roads, []);
    const lv = (level: number, x = 12.5) => riverDetailKey(reach, roads, [{ x, z: 4.5, level, tribe: 0 }]);
    expect(lv(3)).toBe(lv(2));
    expect(lv(5)).toBe(lv(2));
    expect(lv(1)).toBe(k0); // 4 tiles away: a tent can't block a mill spot
    expect(lv(1, 9.5)).not.toBe(k0);
  });
});

describe('ground splat ecology channels', () => {
  it('reports changes only when bytes change and leaves untouched channels alone', () => {
    const size = 4;
    const data = new Uint8Array(size * size * 4);
    const eco = { moisture: new Float32Array(size * size).fill(0.5), roads: new Uint8Array(size * size), flow: new Float32Array(size * size) };
    eco.flow[5] = 2;
    expect(writeEcologySplat(data, size, eco, true, true)).toBe(true);
    expect(writeEcologySplat(data, size, eco, true, true)).toBe(false);
    eco.roads[3] = 90;
    eco.moisture[3] = 1;
    expect(writeEcologySplat(data, size, eco, false, true)).toBe(true);
    expect(data[3 * 4 + 2]).toBe(90);
    expect(data[3 * 4 + 1]).toBe(128); // moisture channel not rewritten without a hydro change
    expect(data[5 * 4 + 3]).toBe(Math.round((0.72 + 0.5 * 0.28) * 255));
    expect(data[4 * 4 + 3]).toBe(Math.round(0.36 * 255)); // wet bank next to the river tile
  });
});

describe('perf harness', () => {
  it('resolves with a partial report when the time limit is hit', async () => {
    const renderer = {
      backend: { isWebGPUBackend: true },
      info: { render: { drawCalls: 3, triangles: 9 } },
      getPixelRatio: () => 1,
      domElement: { width: 1, height: 1 },
    } as unknown as WebGPURenderer;
    const probe = createPerfProbe(renderer, new THREE.Scene(), new THREE.PerspectiveCamera());
    const done = probe.run(1_000_000, 0, { maxMs: 60 });
    let report: Awaited<typeof done> | null = null;
    void done.then((r) => { report = r; });
    const t0 = performance.now();
    while (!report && performance.now() - t0 < 2000) {
      probe.frame(() => {}, () => {});
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(report).not.toBeNull();
    const r = report!;
    expect(r.timedOut).toBe(true);
    expect(r.frames).toBeGreaterThan(0);
    expect(r.calls).toBe(3);
    probe.dispose();
  });
});
