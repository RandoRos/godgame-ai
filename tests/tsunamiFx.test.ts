// Tsunami wave visual (#44): timeline logic (phases, arrival from the sim's tile ticks, front position, dry tiles stay
// dry) and the pooled render layer (hidden when idle, a few draws while active, slot reuse, overlayMRT, vertex budget).
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ARRIVAL_LEAD, GRID_BACK, GRID_DU, GRID_DV, GRID_HALF_W, GRID_NV, LINGER_TICKS, buildWaveField, createWaveField,
  fxPhase, sampleWater, waveClock, type TsunamiFxSource, type WaveClock, type WaveField,
} from '../src/render/tsunamiFxLogic';
import { createTsunamiLayer } from '../src/render/tsunamiFx';
import { countVertexBuffers, WEBGPU_MAX_VERTEX_BUFFERS } from '../src/render/propsKit';
import { fakeTerrain } from './helpers/fakeTerrain';

// Sea for x < 4 (height 0), land at level 1 from x = 4 (tile 4 is the first land tile).
const SIZE = 24;
const terrain = fakeTerrain(SIZE, (x) => (x <= 4 ? 0 : 1));
/** Bilinear over the vertex heights, like worldView's groundY. */
const ground = (x: number, z: number) => {
  const v = SIZE + 1, x0 = Math.min(SIZE - 1, Math.max(0, Math.floor(x))), z0 = Math.min(SIZE - 1, Math.max(0, Math.floor(z)));
  const ax = Math.min(1, Math.max(0, x - x0)), az = Math.min(1, Math.max(0, z - z0));
  const h = (a: number, b: number) => terrain.heights[(z0 + b) * v + x0 + a]!;
  return (h(0, 0) * (1 - ax) + h(1, 0) * ax) * (1 - az) + (h(0, 1) * (1 - ax) + h(1, 1) * ax) * az;
};

/** A wave running +x onto tiles x = 4..9, z = 6..10 (d = x - 4), like the sim lays it out. */
function wave(id = 1, castTick = 0): TsunamiFxSource {
  const landfallTick = castTick + 30;
  const tiles: TsunamiFxSource['tiles'][number][] = [];
  for (let d = 0; d <= 5; d++) for (let z = 6; z <= 10; z++) tiles.push({ x: 4 + d, z, d, tick: landfallTick + d * 3 });
  const endTick = landfallTick + 15;
  return {
    id, x: 6.5, z: 8.5, originX: -2.5, originZ: 8.5, dirX: 1, dirZ: 0, castTick, landfallTick, endTick,
    recedeTick: endTick + 40, tiles,
  };
}

function field(w: TsunamiFxSource): WaveField {
  const f = createWaveField();
  buildWaveField(w, terrain, ground, f, new Float32Array(SIZE * SIZE), new Float32Array(SIZE * SIZE));
  return f;
}

/** Grid vertex index nearest world (x, z). */
function vertexAt(f: WaveField, x: number, z: number): number {
  const fr = f.frame;
  const u = (x - fr.ox) * fr.dx + (z - fr.oz) * fr.dz;
  const v = (x - fr.ox) * fr.px + (z - fr.oz) * fr.pz;
  const i = Math.round((u + GRID_BACK) / GRID_DU), j = Math.round((v + GRID_HALF_W) / GRID_DV);
  return i * GRID_NV + j;
}

const out = new Float32Array(6);
function waterAt(w: TsunamiFxSource, f: WaveField, x: number, z: number, now: number): Float32Array {
  const k = vertexAt(f, x, z);
  const c = waveClock(w, now, f.frame.dMax, {} as WaveClock);
  sampleWater(c, f.arrival[k]!, f.d[k]!, f.cover[k]!, f.sea[k] === 1, f.taper[k]!, f.ground[k]!, out);
  return out;
}

describe('tsunami visual timeline', () => {
  it('phases follow the sim ticks, then linger while the wet ground fades', () => {
    const w = wave();
    expect(fxPhase(w, 0)).toBe('incoming');
    expect(fxPhase(w, 29.9)).toBe('incoming');
    expect(fxPhase(w, 30)).toBe('landed');
    expect(fxPhase(w, w.endTick)).toBe('receding');
    expect(fxPhase(w, w.recedeTick)).toBe('linger');
    expect(fxPhase(w, w.recedeTick + LINGER_TICKS)).toBe('done');
  });

  it('land arrival at a tile centre is the sim tile tick minus the lead', () => {
    const w = wave();
    const f = field(w);
    for (const t of w.tiles) {
      const k = vertexAt(f, t.x + 0.5, t.z + 0.5);
      expect(f.arrival[k]).toBeCloseTo(t.tick - ARRIVAL_LEAD, 5);
      expect(f.cover[k]).toBeCloseTo(1, 5);
      expect(f.sea[k]).toBe(0);
    }
  });

  it('the sea crest leaves the origin at the cast tick and reaches the coast at landfall', () => {
    const w = wave();
    const f = field(w);
    expect(f.arrival[vertexAt(f, w.originX, w.originZ)]).toBeCloseTo(w.castTick, 3);
    // uCoast sits half a tile before the first land tile centres: the coastline at x = 4.
    const coast = f.arrival[vertexAt(f, 4, 8.5)]!;
    expect(coast).toBeGreaterThan(w.landfallTick - 2);
    expect(coast).toBeLessThanOrEqual(w.landfallTick);
    const mid = f.arrival[vertexAt(f, (w.originX + 4) / 2, 8.5)]!;
    expect(mid).toBeGreaterThan(w.castTick + 10);
    expect(mid).toBeLessThan(w.landfallTick - 10);
  });

  it('the front is over a tile when the sim hits it, and not yet over the tiles ahead', () => {
    const w = wave();
    const f = field(w);
    const t = w.tiles.find((q) => q.d === 3 && q.z === 8)!;
    expect(waterAt(w, f, t.x + 0.5, t.z + 0.5, t.tick)[0]).toBeGreaterThan(0.05);
    expect(waterAt(w, f, t.x + 2.5, t.z + 0.5, t.tick)[0]).toBe(0);
    expect(waterAt(w, f, t.x + 0.5, t.z + 0.5, t.tick - 2)[0]).toBe(0);
  });

  it('dry land outside the plan never gets water', () => {
    const w = wave();
    const f = field(w);
    // Beyond the reach (x = 12) and beside the band (z = 12) are land the sim does not hit.
    for (const [x, z] of [[12.5, 8.5], [6.5, 12.6], [6.5, 4.4]] as const) {
      const k = vertexAt(f, x, z);
      expect(f.cover[k], `${x},${z}`).toBe(0);
      for (const now of [30, 40, 50, 70]) {
        const s = waterAt(w, f, x, z, now);
        expect(s[0], `${x},${z}@${now}`).toBe(0);
        expect(s[3]).toBe(0);
      }
    }
  });

  it('the shore beside the band takes no water from the sea tiles next to it (no curtain up a cliff face)', () => {
    const w = wave();
    const f = field(w);
    // x = 4.3 is land (the ground rises from x = 4), its nearest tile centres are sea tile 3 and dry land tile 4.
    for (const z of [4.4, 11.6, 12.6]) {
      const k = vertexAt(f, 4.3, z);
      expect(f.sea[k], `sea ${z}`).toBe(0);
      expect(f.cover[k], `cover ${z}`).toBe(0);
    }
    // The same shore inside the band is flooded.
    expect(f.cover[vertexAt(f, 4.3, 8.5)]).toBeGreaterThan(0.4);
  });

  it('drains: the land is empty near the end of the recede, wet ground fades during the linger', () => {
    const w = wave();
    const f = field(w);
    const x = 6.5, z = 8.5;
    expect(waterAt(w, f, x, z, w.endTick)[0]).toBeGreaterThan(0.05);
    expect(waterAt(w, f, x, z, w.recedeTick)[0]).toBeLessThan(0.01);
    expect(waterAt(w, f, x, z, w.recedeTick)[3]).toBeGreaterThan(0);
    expect(waterAt(w, f, x, z, w.recedeTick + LINGER_TICKS)[3]).toBe(0);
  });
});

describe('tsunami render layer', () => {
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(6, 16, 24);
  cam.lookAt(6, 0, 8);
  cam.updateMatrixWorld();
  const BUDGET = WEBGPU_MAX_VERTEX_BUFFERS - 1;

  it('is hidden and free when idle', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    fx.update(undefined, 100, 0, terrain, ground, cam, false);
    fx.update([], 101, 0.5, terrain, ground, cam, false);
    expect(fx.stats()).toEqual({ waves: 0, spray: 0, draws: 0 });
    scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) expect(o.visible, o.name).toBe(false); });
    fx.dispose();
  });

  it('draws an active wave in two calls, with overlayMRT node materials within the vertex-buffer budget', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    fx.update([wave()], 24, 0.5, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(1);
    expect(fx.stats().spray).toBeGreaterThan(0);
    expect(fx.stats().draws).toBe(2);
    for (const name of ['vfx-tsunami-0', 'vfx-tsunami-spray']) {
      const m = scene.getObjectByName(name) as THREE.Mesh;
      expect(m, name).toBeDefined();
      expect(m.visible, name).toBe(true);
      const mat = m.material as unknown as { isNodeMaterial: boolean; mrtNode: unknown };
      expect(mat.isNodeMaterial, name).toBe(true);
      expect(mat.mrtNode, name).toBeTruthy();
      expect(countVertexBuffers(m), name).toBeLessThanOrEqual(BUDGET);
    }
    fx.dispose();
  });

  it('keeps a wave in its slot after the sim drops it, then hides once the linger is over', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    const w = wave();
    fx.update([w], 40, 0, terrain, ground, cam, false);
    const sheet = scene.getObjectByName('vfx-tsunami-0')!;
    // The sim removes the wave at recedeTick; the wet ground lingers.
    fx.update([], w.recedeTick + 5, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(1);
    expect(sheet.visible).toBe(true);
    fx.update([], w.recedeTick + LINGER_TICKS + 1, 0, terrain, ground, cam, false);
    expect(fx.stats()).toEqual({ waves: 0, spray: 0, draws: 0 });
    expect(sheet.visible).toBe(false);
    fx.dispose();
  });

  it('reuses slots: the same wave keeps its slot, a fourth wave steals the oldest', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    const waves = [wave(1, 0), wave(2, 2), wave(3, 4)];
    for (let t = 20; t < 24; t++) fx.update(waves, t, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(3);
    fx.update([...waves, wave(4, 6)], 24, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(3);
    const visible = [0, 1, 2].filter((i) => scene.getObjectByName(`vfx-tsunami-${i}`)!.visible).length;
    expect(visible).toBe(3);
    expect(scene.getObjectByName('vfx-tsunami-3')).toBeUndefined();
    fx.dispose();
  });

  it('is deterministic for a frozen tick: the same spray count each frame', () => {
    const fx = createTsunamiLayer(new THREE.Scene());
    fx.update([wave()], 31, 0.25, terrain, ground, cam, false);
    const a = fx.stats().spray;
    fx.update([wave()], 31, 0.25, terrain, ground, cam, false);
    expect(fx.stats().spray).toBe(a);
    fx.dispose();
  });
});
