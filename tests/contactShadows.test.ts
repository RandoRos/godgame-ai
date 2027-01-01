import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ContactSkirts, HOUSE_SKIRT_PAD, HOUSE_SKIRT_STRENGTH, PLANT_SKIRTS, PROP_SKIRTS, SKIRT_RECORD, SkirtCells,
  createContactShadowMaterial, houseSkirtFootprint, makeSkirtGeometry,
} from '../src/render/contactShadows';
import { overlayMRT } from '../src/render/sceneNormals';
import { DEFAULT_SETTINGS, PRESETS } from '../src/render/settings';
import { specFor } from '../src/ui/settingsPanelLogic';

const box = (hx: number, hz: number) => ({ minX: -hx, maxX: hx, minZ: -hz, maxZ: hz });

describe('house skirt footprints', () => {
  it('covers the model box plus the tier pad and grows with the tier', () => {
    let prevArea = 0;
    for (let level = 1; level <= 5; level++) {
      const f = houseSkirtFootprint(level, box(0.6, 0.5));
      expect(f.hx).toBeCloseTo(0.6 + HOUSE_SKIRT_PAD[level - 1]);
      expect(f.hz).toBeCloseTo(0.5 + HOUSE_SKIRT_PAD[level - 1]);
      expect(f.shape[0]).toBe(HOUSE_SKIRT_STRENGTH[level - 1]);
      expect(f.shape[2]).toBeGreaterThan(0);
      expect(f.shape[2]).toBeLessThanOrEqual(0.7);
      expect(f.hx * f.hz).toBeGreaterThan(prevArea);
      prevArea = f.hx * f.hz;
    }
  });

  it('centres on an off-centre box', () => {
    const f = houseSkirtFootprint(3, { minX: -0.2, maxX: 0.6, minZ: -0.5, maxZ: 0.3 });
    expect(f.cx).toBeCloseTo(0.2);
    expect(f.cz).toBeCloseTo(-0.1);
  });

  it('makes the tent rounder, only the castle hollow, and clamps out-of-range levels', () => {
    const tent = houseSkirtFootprint(1, box(0.5, 0.5));
    const cottage = houseSkirtFootprint(3, box(0.5, 0.5));
    const castle = houseSkirtFootprint(5, box(1.2, 1.2));
    expect(tent.shape[1]).toBeGreaterThan(cottage.shape[1]);
    expect(castle.shape[3]).toBe(1);
    for (let l = 1; l <= 4; l++) expect(houseSkirtFootprint(l, box(0.5, 0.5)).shape[3]).toBe(0);
    expect(houseSkirtFootprint(0, box(0.5, 0.5))).toEqual(tent);
    expect(houseSkirtFootprint(9, box(1.2, 1.2))).toEqual(castle);
  });

  it('keeps prop and plant tables in range; only the pen is hollow', () => {
    for (const [k, [hx, hz, s, r, soft, hollow]] of Object.entries(PROP_SKIRTS)) {
      expect(hx).toBeGreaterThan(0); expect(hz).toBeGreaterThan(0);
      for (const v of [s, r, soft, hollow]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
      expect(hollow).toBe(k === 'pen' ? 1 : 0);
    }
    for (const [frac, s] of Object.values(PLANT_SKIRTS)) {
      expect(frac).toBeGreaterThan(0.5); expect(s).toBeGreaterThan(0); expect(s).toBeLessThanOrEqual(1);
    }
  });
});

describe('skirt material and geometry', () => {
  it('darkens only, writes no depth and uses the overlay MRT', () => {
    const m = createContactShadowMaterial();
    const mat = m.material;
    expect(mat.transparent).toBe(true);
    expect(mat.depthWrite).toBe(false);
    expect(mat.blending).toBe(THREE.NormalBlending);
    expect(mat.mrtNode).toBeTruthy();
    expect(mat.mrtNode?.constructor).toBe(overlayMRT().constructor);
    m.setStrength(0);
    expect(mat.visible).toBe(false);
    m.setStrength(9);
    expect(m.strength).toBe(1.5);
    expect(mat.visible).toBe(true);
    m.dispose();
  });

  it('builds a subdivided, upward unit quad', () => {
    const g = makeSkirtGeometry(4);
    expect(g.getAttribute('position').count).toBe(25);
    expect(g.getAttribute('uv')).toBeUndefined();
    const n = g.getAttribute('normal');
    expect(n.getY(0)).toBeCloseTo(1);
    g.computeBoundingBox();
    expect(g.boundingBox!.min.x).toBeCloseTo(-1);
    expect(g.boundingBox!.max.z).toBeCloseTo(1);
  });
});

describe('SkirtCells bookkeeping', () => {
  const shape = [0.8, 1, 0.7, 0] as const;

  it('counts records per cell, clears one or all, honours `only`', () => {
    const c = new SkirtCells(16);
    c.setMapSize(64);
    expect(c.cellsPerSide).toBe(4);
    c.add(1, 0, 1, 0, 1, 1, shape);
    c.add(2, 0, 3, 0, 1, 1, shape);
    c.add(40, 0, 20, 0, 1, 1, shape);
    expect(c.count()).toBe(3);
    expect(c.count(c.cellAt(1, 1))).toBe(2);
    c.add(50, 0, 50, 0, 1, 1, shape, new Set([c.cellAt(1, 1)]));
    expect(c.count()).toBe(3);
    c.clear(c.cellAt(1, 1));
    expect(c.count()).toBe(1);
    c.clear();
    expect(c.count()).toBe(0);
  });

  it('grows cell storage past the initial capacity', () => {
    const c = new SkirtCells(16);
    c.setMapSize(32);
    for (let i = 0; i < 100; i++) c.add(3, 0, 3, 0, 1, 1, shape);
    expect(c.count()).toBe(100);
    expect(SKIRT_RECORD).toBe(10);
  });

  it('maps cells to the covering skirt chunks', () => {
    const c = new SkirtCells(16);
    c.setMapSize(128);
    const chunk32 = { chunkIndexAt: (x: number, z: number) => Math.floor(z / 32) * 4 + Math.floor(x / 32) };
    expect(c.targetChunks(chunk32, [c.cellAt(20, 5)])).toEqual([0]);
    expect(c.targetChunks(chunk32, [c.cellAt(40, 40)])).toEqual([5]);
    expect(c.targetChunks(chunk32)).toHaveLength(16);
  });

  it('flushes every record into the skirt layer, and only the touched chunks on a partial flush', () => {
    const mat = createContactShadowMaterial();
    const parent = new THREE.Group();
    const skirts = new ContactSkirts(parent, { name: 'skirts-test', material: mat, segments: 2, chunk: 32 });
    skirts.setMapSize(64);
    const c = new SkirtCells(16);
    c.setMapSize(64);
    c.add(4, 0, 4, 0, 1, 1, shape);
    c.add(5, 0, 6, 0.3, 1, 0.5, shape);
    c.add(40, 0, 40, 0, 1, 1, shape);
    c.flush(skirts);
    const cam = new THREE.Vector3(32, 20, 32);
    skirts.updateView(cam);
    expect(skirts.stats()).toEqual([3, 0, 0]);

    // Re-scatter the far cell only: the near chunk keeps its two skirts.
    const far = c.cellAt(40, 40);
    c.clear(far);
    c.add(41, 0, 41, 0, 1, 1, shape);
    c.add(42, 0, 43, 0, 1, 1, shape);
    c.flush(skirts, [far]);
    skirts.updateView(cam);
    expect(skirts.stats()).toEqual([4, 0, 0]);
    skirts.dispose();
    mat.dispose();
  });
});

describe('contactSkirts setting', () => {
  it('has a default, a value on every preset and a panel spec', () => {
    expect(DEFAULT_SETTINGS.contactSkirts).toBeGreaterThan(0);
    for (const p of Object.values(PRESETS)) {
      expect(p.contactSkirts).toBeGreaterThan(0);
      expect(p.contactSkirts).toBeLessThanOrEqual(1.5);
    }
    // Low has no GTAO or screen-space contact shadows, so it leans on the skirts hardest.
    expect(PRESETS.low.contactSkirts).toBeGreaterThan(PRESETS.high.contactSkirts);
    const spec = specFor('contactSkirts');
    expect(spec?.kind).toBe('range');
    expect(spec?.group).toBe('Effects');
  });
});
