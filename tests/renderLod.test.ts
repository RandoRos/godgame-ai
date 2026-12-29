import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { makeHouseGeometries, makeHouseLodGeometries, makeWalkerGeometry } from '../src/render/models';
import { createPropsLayer } from '../src/render/props';
import { makeEntityMaterial } from '../src/render/propsKit';

const triCount = (g: THREE.BufferGeometry): number =>
  (g.index ? g.index.count : g.getAttribute('position').count) / 3;

describe('render geometry welding, house LODs, and BatchedMesh props', () => {
  it('welds procedural house and walker geometries into indexed buffers', () => {
    for (const tribe of [0, 1] as const) {
      const hi = makeHouseGeometries(tribe);
      const lo = makeHouseLodGeometries(tribe);
      expect(hi.length).toBe(5);
      expect(lo.length).toBe(5);
      for (let i = 0; i < 5; i++) {
        expect(hi[i]!.index).not.toBeNull();
        expect(lo[i]!.index).not.toBeNull();
        // Welded vertex count must be strictly lower than unindexed triangle*3 count.
        expect(hi[i]!.getAttribute('position').count).toBeLessThan(hi[i]!.index!.count);
        hi[i]!.dispose();
        lo[i]!.dispose();
      }
    }
    const wHi = makeWalkerGeometry(0, false);
    const wLo = makeWalkerGeometry(0, true);
    expect(wHi.index).not.toBeNull();
    expect(wLo.index).not.toBeNull();
    expect(triCount(wLo)).toBeLessThan(triCount(wHi));
    wHi.dispose();
    wLo.dispose();
  });

  it('house far LODs cut high-tier triangle counts by >10x', () => {
    const hi = makeHouseGeometries(0);
    const lo = makeHouseLodGeometries(0);
    for (const tier of [2, 3, 4]) { // cottage, manor, castle (0-based)
      expect(triCount(lo[tier]!)).toBeLessThan(triCount(hi[tier]!) / 10);
    }
    for (const g of [...hi, ...lo]) g.dispose();
  });

  it('packs all 11 static prop kinds into 3 BatchedMesh buckets without attribute mismatches', () => {
    const scene = new THREE.Scene();
    const mat = makeEntityMaterial(false);
    const props = createPropsLayer(scene, mat);
    const batches = scene.children.filter((o) => (o as THREE.BatchedMesh).isBatchedMesh);
    expect(batches.map((b) => b.name).sort()).toEqual(['props-field', 'props-small', 'props-tall']);
    props.dispose();
    mat.dispose();
  });
});
