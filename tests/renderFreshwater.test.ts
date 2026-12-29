import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  buildFreshField, buildSurfaceGrid, computeSandbars, FALLBACK_LIFT, fallSurface, riverHalfWidth, tileGround,
} from '../src/render/freshwaterField';
import { createRiverFixture, FIXTURE_SIZE } from '../src/render/freshwaterFixture';
import { createRiverLayer } from '../src/render/rivers';
import { groundY } from '../src/render/terrainMesh';
import { countVertexBuffers, WEBGPU_MAX_VERTEX_BUFFERS } from '../src/render/propsKit';
import type { WorldState } from '../src/sim/types';

function fixtureGrid() {
  const { terrain, ecology } = createRiverFixture();
  const field = buildFreshField(terrain, ecology);
  const grid = buildSurfaceGrid(
    field, ecology.flow, ecology.flowDir,
    (x, z) => groundY(terrain, x, z), (x, z) => tileGround(terrain, x, z), 2,
  );
  return { terrain, ecology, field, grid };
}

describe('riverHalfWidth', () => {
  it('grows with flow and caps for great rivers', () => {
    expect(riverHalfWidth(1)).toBeCloseTo(0.3);
    expect(riverHalfWidth(0)).toBeCloseTo(0.3);
    expect(riverHalfWidth(4)).toBeGreaterThan(riverHalfWidth(2));
    expect(riverHalfWidth(20)).toBeGreaterThan(1.8);
    expect(riverHalfWidth(1e6)).toBe(2.4);
  });
});

describe('fallSurface', () => {
  it('interpolates linearly on a level reach', () => {
    expect(fallSurface(3.1, 3.0, 3, 3, 3, 0.5)).toBeCloseTo(3.05);
  });
  it('holds the upper level to the lip and follows the ground down a drop', () => {
    // Upper pool 3.1 on ground 3, lower pool 2.1 on ground 2.
    expect(fallSurface(3.1, 2.1, 3, 2, 3, 0.1)).toBeCloseTo(3.1);
    expect(fallSurface(3.1, 2.1, 3, 2, 2, 0.9)).toBeCloseTo(2.1);
    expect(fallSurface(3.1, 2.1, 3, 2, 2.5, 0.5)).toBeCloseTo(2.6);
  });
});

describe('buildFreshField', () => {
  it('falls back to tile ground + lift on flowing tiles when the sim has no waterSurface', () => {
    const { terrain, ecology } = createRiverFixture();
    const field = buildFreshField(terrain, { ...ecology, waterSurface: undefined });
    expect(field.measured).toBe(false);
    let wet = 0;
    for (let i = 0; i < field.surf.length; i++) {
      if (!Number.isFinite(field.surf[i]!)) continue;
      wet++;
      const x = i % FIXTURE_SIZE, z = Math.floor(i / FIXTURE_SIZE);
      if (ecology.flowDir[i]! >= 0) expect(field.surf[i]!).toBeCloseTo(tileGround(terrain, x, z) + FALLBACK_LIFT, 4);
    }
    expect(wet).toBeGreaterThan(0);
  });
  it('uses the measured waterSurface when present', () => {
    const { terrain, ecology } = createRiverFixture();
    const field = buildFreshField(terrain, ecology);
    expect(field.measured).toBe(true);
    expect(field.pool.some((p) => p === 1)).toBe(true);
  });
});

describe('buildSurfaceGrid (river fixture)', () => {
  it('has finite corners on every drawn cell and channel values in range', () => {
    const { grid } = fixtureGrid();
    const { n } = grid, cn = n - 1;
    let cells = 0;
    for (let b = 0; b < cn; b++) {
      for (let a = 0; a < cn; a++) {
        if (!grid.cells[b * cn + a]) continue;
        cells++;
        const v = b * n + a;
        for (const k of [v, v + 1, v + n, v + n + 1]) expect(Number.isFinite(grid.y[k]!)).toBe(true);
      }
    }
    expect(cells).toBeGreaterThan(100);
    for (let v = 0; v < n * n; v++) {
      expect(grid.fade[v]!).toBeGreaterThanOrEqual(0);
      expect(grid.fade[v]!).toBeLessThanOrEqual(1);
      expect(grid.steep[v]!).toBeGreaterThanOrEqual(0);
      expect(grid.steep[v]!).toBeLessThanOrEqual(1);
      expect(grid.foam[v]!).toBeGreaterThanOrEqual(0);
      expect(grid.foam[v]!).toBeLessThanOrEqual(1);
      expect(grid.still[v]!).toBeGreaterThanOrEqual(0);
      expect(grid.still[v]!).toBeLessThanOrEqual(1);
    }
  });
  it('has waterfall faces with churn, and still water that is flat', () => {
    const { grid, field } = fixtureGrid();
    const { n, sub } = grid;
    expect(grid.steep.some((s) => s > 0.5)).toBe(true);
    expect(grid.foam.some((f) => f > 0.05)).toBe(true);
    // Vertices at the centre of a pool tile surrounded by pool tiles sit at that tile's level.
    const size = field.size;
    let checked = 0;
    for (let z = 1; z < size - 1; z++) {
      for (let x = 1; x < size - 1; x++) {
        let all = true;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (!field.pool[(z + dz) * size + x + dx]) all = false;
        if (!all) continue;
        const s = field.surf[z * size + x]!;
        let flat = true;
        for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (Math.abs(field.surf[(z + dz) * size + x + dx]! - s) > 1e-4) flat = false;
        if (!flat) continue;
        const v = (z * sub + 1) * n + x * sub + 1; // vertex at the tile centre
        expect(grid.y[v]!).toBeCloseTo(s, 3);
        expect(grid.steep[v]!).toBeLessThan(0.05);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(4);
  });
});

describe('computeSandbars', () => {
  it('returns masks in 0..1 and marks some bars on the fixture', () => {
    const { terrain, ecology, field } = fixtureGrid();
    const bars = computeSandbars(terrain, field, ecology.flowDir, ecology.flow);
    expect(bars.length).toBe(FIXTURE_SIZE * FIXTURE_SIZE);
    for (const b of bars) { expect(b).toBeGreaterThanOrEqual(0); expect(b).toBeLessThanOrEqual(1); }
    expect(bars.some((b) => b > 0.2)).toBe(true);
  });
});

describe('river layer on the fixture', () => {
  it('builds rivers, falls and mist within the vertex buffer budget and without NaN positions', () => {
    const { terrain, ecology } = createRiverFixture();
    const world = {
      tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
      stances: ['settle', 'settle'], banners: [null, null], winner: null, ecology,
    } as unknown as WorldState;
    const scene = new THREE.Scene();
    const rivers = createRiverLayer(scene);
    rivers.update(world, 0.5);
    const meshes: THREE.Mesh[] = [];
    scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    const names = new Set(meshes.map((m) => m.name));
    for (const n of ['rivers', 'river-falls', 'river-mist']) expect(names.has(n), n).toBe(true);
    for (const m of meshes) {
      expect(countVertexBuffers(m), m.name).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS - 1);
      const p = m.geometry.getAttribute('position');
      if (!p) continue;
      for (let i = 0; i < p.array.length; i++) expect(Number.isFinite(p.array[i]!), m.name).toBe(true);
    }
    rivers.dispose();
  });
});
