import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { makeHouseGeometries } from '../src/render/models';
import { C, Kit, MAT, bakeEaveHeights, makeEntityMaterial } from '../src/render/propsKit';
import {
  BUILDING_LAYERS,
  BUILDING_LAYER_NAMES,
  buildingAlbedoUrl,
  buildingDetailUrl,
  createBuildingTextures,
  getBuildingTextures,
  loadBuildingTextures,
  waitForBuildingTextures,
} from '../src/render/texturesBuildings';

/** A tagged part like the ones Kit.add produces: position, normal, color (vec4), aMat (vec4). */
function part(geo: THREE.BufferGeometry, mat: number, at: [number, number, number], pivot = 0): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  g.translate(at[0], at[1], at[2]);
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 4);
  const am = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { col[i * 4 + 3] = pivot; am[i * 4] = mat; }
  g.setAttribute('color', new THREE.BufferAttribute(col, 4));
  g.setAttribute('aMat', new THREE.BufferAttribute(am, 4));
  return g;
}

describe('bakeEaveHeights', () => {
  it('finds the lowest roof surface above a wall, and nothing for uncovered or non-wall parts', () => {
    const wall = part(new THREE.BoxGeometry(1, 1, 1), MAT.PLASTER, [0, 0.5, 0]);
    // Flat roof slab: its underside at y = 1.2, top at 1.3.
    const roof = part(new THREE.BoxGeometry(1.4, 0.1, 1.4), MAT.THATCH, [0, 1.25, 0]);
    const farWall = part(new THREE.BoxGeometry(0.5, 1, 0.5), MAT.STONE, [5, 0.5, 5]);
    const glow = part(new THREE.BoxGeometry(0.2, 0.2, 0.2), MAT.EMBER, [0, 0.5, 0]);
    const eaves = bakeEaveHeights([wall, roof, farWall, glow]);
    expect(eaves[0]).toBeCloseTo(1.2, 5);
    expect(eaves[1]).toBe(0); // roofs themselves get none
    expect(eaves[2]).toBe(0); // no roof above
    expect(eaves[3]).toBe(0); // not a wall material
  });

  it('skips parts that already use color.a (walker pivots, chimney soot) and models without roofs', () => {
    const wall = part(new THREE.BoxGeometry(1, 1, 1), MAT.PLASTER, [0, 0.5, 0], 0.4);
    const roof = part(new THREE.BoxGeometry(1.4, 0.1, 1.4), MAT.SHINGLE, [0, 1.25, 0]);
    expect(bakeEaveHeights([wall, roof])[0]).toBe(0);
    const solo = part(new THREE.BoxGeometry(1, 1, 1), MAT.STONE, [0, 0.5, 0]);
    expect(bakeEaveHeights([solo])).toEqual([0]);
  });

  it('Kit.build writes eave heights and chimney soot into color.a, scaled with the model', () => {
    const k = new Kit();
    k.box(1, 1, 1, 0, 0, 0, C.plaster, { mat: MAT.PLASTER });
    k.box(1.4, 0.1, 1.4, 0, 1.2, 0, C.thatch, { mat: MAT.THATCH });
    k.box(0.1, 0.6, 0.1, 0.3, 1.0, 0.3, C.stone, { mat: MAT.STONE, soot: true });
    const g = k.build(2, 0);
    const pos = g.getAttribute('position');
    const col = g.getAttribute('color');
    const mat = g.getAttribute('aMat');
    let eave = 0, soot = 0;
    for (let i = 0; i < pos.count; i++) {
      const w = col.getW(i);
      if (mat.getX(i) === MAT.PLASTER) eave = Math.max(eave, w);
      if (w < 0) soot = Math.min(soot, w);
    }
    expect(eave).toBeGreaterThan(1.9); // roof underside ~1.0 * scale 2
    expect(soot).toBeLessThan(-2.5); // -(chimney top 1.6) * 2
    g.dispose();
  });
});

describe('building textures', () => {
  it('ships an albedo and a detail WebP for every layer', async () => {
    const fsName = 'node:fs'; // kept out of tsc's view: the project has no Node types
    const fs = (await import(/* @vite-ignore */ fsName)) as { existsSync(p: URL): boolean; statSync(p: URL): { size: number } };
    for (const name of BUILDING_LAYER_NAMES) {
      for (const url of [buildingAlbedoUrl(name), buildingDetailUrl(name)]) {
        const file = new URL(`../public${url}`, import.meta.url);
        expect(fs.existsSync(file), file.pathname).toBe(true);
        expect(fs.statSync(file).size, file.pathname).toBeGreaterThan(1000);
        expect(file.pathname.endsWith('.webp')).toBe(true);
      }
    }
  });

  it('starts as neutral layers: albedo at the normalisation mean and a flat normal', () => {
    const tex = createBuildingTextures(8);
    expect(tex.albedo.image.depth).toBe(BUILDING_LAYER_NAMES.length);
    expect(tex.albedo.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(tex.detail.colorSpace).toBe(THREE.NoColorSpace);
    const a = tex.albedo.image.data as Uint8Array;
    const d = tex.detail.image.data as Uint8Array;
    expect([a[0], a[1], a[2]]).toEqual([128, 128, 128]);
    expect([d[0], d[1]]).toEqual([128, 128]);
    expect(Object.values(tex.loaded).every((v) => !v)).toBe(true);
    tex.dispose();
  });

  it('writeLayer checks its range and size, and marks the layer loaded', () => {
    const N = 8;
    const tex = createBuildingTextures(N);
    const bytes = new Uint8Array(N * N * 4).fill(200);
    expect(() => tex.writeLayer(-1, bytes, bytes)).toThrow(RangeError);
    expect(() => tex.writeLayer(BUILDING_LAYER_NAMES.length, bytes, bytes)).toThrow(RangeError);
    expect(() => tex.writeLayer(0, bytes.subarray(4), bytes)).toThrow(RangeError);
    const v0 = tex.albedo.version;
    tex.writeLayer(BUILDING_LAYERS.plaster, bytes, bytes);
    expect(tex.loaded.plaster).toBe(true);
    expect(tex.albedo.version).toBeGreaterThan(v0);
    expect((tex.albedo.image.data as Uint8Array)[BUILDING_LAYERS.plaster * N * N * 4]).toBe(200);
    tex.dispose();
  });

  it('loadBuildingTextures never rejects: a failing layer stays neutral and warns', async () => {
    const N = 16;
    const tex = createBuildingTextures(N);
    const warnings: string[] = [];
    const img = new Uint8Array(N * N * 4);
    for (let i = 0; i < img.length; i += 4) { img[i] = img[i + 1] = img[i + 2] = 60 + ((i / 4) % 7) * 20; img[i + 3] = 255; }
    const ms = await loadBuildingTextures(tex, {
      loadRgba: async (url) => { if (url.includes('timber')) throw new Error('nope'); return img; },
      warn: (m) => warnings.push(m),
    });
    expect(ms).toBeGreaterThanOrEqual(0);
    expect(tex.loaded).toEqual({ stone: true, thatch: true, plaster: true, timber: false, shingle: true, slate: true });
    expect(warnings.length).toBe(1);
    expect(warnings[0]).toContain('timber');
    tex.dispose();
  });
});

describe('weathered house models', () => {
  it('keep exactly four vertex attributes (no extra vertex buffers) and carry eave / soot heights', () => {
    for (const tribe of [0, 1] as const) {
      const geos = makeHouseGeometries(tribe);
      let eaves = 0, soot = 0;
      for (const g of geos) {
        expect(Object.keys(g.attributes).sort()).toEqual(['aMat', 'color', 'normal', 'position']);
        const col = g.getAttribute('color');
        for (let i = 0; i < col.count; i++) { const w = col.getW(i); if (w > 0) eaves++; else if (w < 0) soot++; }
        g.dispose();
      }
      expect(eaves, `tribe ${tribe} eaves`).toBeGreaterThan(0);
      expect(soot, `tribe ${tribe} soot`).toBeGreaterThan(0);
    }
  });

  it('builds the entity material for every mode (texture path compiles into the node graph)', () => {
    for (const mode of ['instanced', 'batched', 'walker'] as const) {
      const m = makeEntityMaterial(mode);
      expect(m.colorNode, mode).toBeTruthy();
      expect(m.normalNode, mode).toBeTruthy();
      m.dispose();
    }
  });

  it('disposes the shared building textures once the last entity material disposes and resolves readiness', async () => {
    const m1 = makeEntityMaterial('instanced');
    const t1 = getBuildingTextures();
    await expect(waitForBuildingTextures()).resolves.toBeUndefined();
    const m2 = makeEntityMaterial('walker');
    expect(getBuildingTextures()).toBe(t1);
    m1.dispose();
    expect(getBuildingTextures()).toBe(t1); // still referenced by m2
    m2.dispose();
    // After the last material disposes, the next acquisition creates a fresh BuildingTextures instance.
    const m3 = makeEntityMaterial('batched');
    expect(getBuildingTextures()).not.toBe(t1);
    m3.dispose();
  });
});
