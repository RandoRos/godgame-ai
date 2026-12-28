import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createTerrain, mulberry32 } from '../src/sim';
import { WATER_LEVEL } from '../src/sim/types';
import { createTerrainRenderer, groundY, sampleSurfaceGrid, surfaceHeight, TERRAIN_SUB } from '../src/render/terrainMesh';
import { scatterVegetation } from '../src/render/vegetation';

const terrain = () => createTerrain(32, 7);

describe('render terrain surface', () => {
  it('passes through every sim vertex height', () => {
    const t = terrain();
    for (let z = 0; z <= t.size; z++) for (let x = 0; x <= t.size; x++) expect(groundY(t, x, z)).toBeCloseTo(t.heightAt(x, z), 9);
  });

  it('renders isFlat tiles exactly flat at their height', () => {
    const t = terrain();
    const rng = mulberry32(3);
    let flats = 0;
    for (let z = 0; z < t.size; z++) {
      for (let x = 0; x < t.size; x++) {
        if (!t.isFlat(x, z)) continue;
        flats++;
        const h = t.heightAt(x, z);
        for (let k = 0; k < 8; k++) expect(groundY(t, x + rng(), z + rng())).toBe(h);
        expect(groundY(t, x + 1, z + 1)).toBe(h);
      }
    }
    expect(flats).toBeGreaterThan(10);
  });

  it('is continuous across tile edges and stays within neighbouring levels', () => {
    const t = terrain();
    for (let z = 1; z < t.size; z++) {
      for (let x = 1; x < t.size; x++) {
        const a = groundY(t, x - 1e-7, z + 0.37), b = groundY(t, x + 1e-7, z + 0.37);
        expect(Math.abs(a - b)).toBeLessThan(1e-4);
        const y = groundY(t, x + 0.5, z + 0.5);
        const cs = [t.heightAt(x, z), t.heightAt(x + 1, z), t.heightAt(x, z + 1), t.heightAt(x + 1, z + 1)];
        expect(y).toBeGreaterThanOrEqual(Math.min(...cs) - 0.5);
        expect(y).toBeLessThanOrEqual(Math.max(...cs) + 0.5);
      }
    }
  });

  it('mesh vertices match surfaceHeight, and incremental updates match a full rebuild', () => {
    const t = terrain();
    const r = createTerrainRenderer(() => new THREE.MeshBasicMaterial());
    r.update(t);
    t.raise(10, 12);
    t.raise(10, 12);
    t.lower(20, 5);
    expect(r.update(t)).toBe(true);
    expect(r.update(t)).toBe(false);
    const fresh = createTerrainRenderer(() => new THREE.MeshBasicMaterial());
    fresh.update(t);
    const a = r.mesh.geometry.getAttribute('position').array as Float32Array;
    const b = fresh.mesh.geometry.getAttribute('position').array as Float32Array;
    expect(a.length).toBe(((t.size * TERRAIN_SUB + 1) ** 2) * 3);
    expect(Array.from(a)).toEqual(Array.from(b));
    for (let i = 0; i < a.length; i += 3 * 37) {
      expect(a[i + 1]).toBeCloseTo(surfaceHeight(t.heights, t.size, a[i], a[i + 2]), 4);
    }
  });

  it('sampleSurfaceGrid matches surfaceHeight', () => {
    const t = terrain();
    const res = 4, w = t.size * res + 1;
    const out = new Float32Array(w * w);
    sampleSurfaceGrid(t.heights, t.size, res, out);
    for (let j = 0; j < w; j += 3) for (let i = 0; i < w; i += 5) expect(out[j * w + i]).toBeCloseTo(surfaceHeight(t.heights, t.size, i / res, j / res), 5);
  });

  it('raycast hits the surface at the right tile', () => {
    const t = terrain();
    const r = createTerrainRenderer(() => new THREE.MeshBasicMaterial());
    r.update(t);
    r.mesh.updateMatrixWorld();
    const ray = new THREE.Raycaster(new THREE.Vector3(12.3, 50, 9.7), new THREE.Vector3(0, -1, 0));
    const hit = ray.intersectObject(r.mesh)[0];
    expect(hit).toBeDefined();
    expect(hit.point.x).toBeCloseTo(12.3, 5);
    expect(hit.point.z).toBeCloseTo(9.7, 5);
    expect(hit.point.y).toBeCloseTo(groundY(t, 12.3, 9.7), 3);
  });
});

describe('vegetation scatter', () => {
  it('is deterministic, stays on land and off house tiles and swamps', () => {
    const t = terrain();
    const houses = [] as { id: number; tribe: 0 | 1; x: number; z: number; level: number }[];
    for (let z = 0; z < t.size && houses.length < 6; z += 3) for (let x = 0; x < t.size && houses.length < 6; x += 3) if (t.isFlat(x, z)) houses.push({ id: houses.length, tribe: 0, x: x + 0.5, z: z + 0.5, level: 5 });
    const swamps = [{ x: 16, z: 16, tribe: 1 as const }];
    const run = () => {
      const out: string[] = [];
      scatterVegetation({ terrain: t, houses, swamps }, (p) => {
        out.push(`${p.kind}:${p.x.toFixed(3)},${p.z.toFixed(3)}`);
        expect(p.y).toBeGreaterThan(WATER_LEVEL);
        const tx = Math.floor(p.x), tz = Math.floor(p.z);
        expect(houses.some((h) => Math.floor(h.x) === tx && Math.floor(h.z) === tz)).toBe(false);
        expect(tx === 16 && tz === 16).toBe(false);
        if (p.kind === 'conifer' || p.kind === 'oak' || p.kind === 'birch') {
          for (const h of houses) expect(Math.hypot(p.x - h.x, p.z - h.z)).toBeGreaterThanOrEqual(1.0);
        }
      });
      return out;
    };
    const a = run();
    expect(a.length).toBeGreaterThan(100);
    expect(run()).toEqual(a);
  });
});
