import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { NodeMaterial } from 'three/webgpu';
import { makeHouseGeometries, makeHouseLodGeometries, makeWalkerGeometry } from '../src/render/models';
import { createPropsLayer } from '../src/render/props';
import { makeEntityMaterial } from '../src/render/propsKit';
import { makeTerrainSurfaceMaterial } from '../src/render/terrainLook';
import { createTerrainTextures } from '../src/render/texturesTerrain';
import { createCloudLayer } from '../src/render/envClouds';
import { createOcean } from '../src/render/ocean';
import { createHeightField, HF_RES } from '../src/render/heightField';
import { createSunRig } from '../src/render/envLight';
import { createVegetationLayer } from '../src/render/vegetation';
import { createRiverLayer } from '../src/render/rivers';
import { createTerrain, createWorld } from '../src/sim';

const triCount = (g: THREE.BufferGeometry): number =>
  (g.index ? g.index.count : g.getAttribute('position').count) / 3;

describe('render geometry welding, house LODs, BatchedMesh props, and TSL NodeMaterials', () => {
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

  it('packs all 11 static prop kinds into 3 frustum-culled InstancedMesh groups without BatchedMesh (#29)', () => {
    const scene = new THREE.Scene();
    const instMat = makeEntityMaterial('instanced');
    const props = createPropsLayer(scene, instMat, instMat);
    const groupNames = ['props-field', 'props-small', 'props-tall'];
    const groups = groupNames.map((n) => scene.getObjectByName(n));
    for (const g of groups) expect(g).toBeInstanceOf(THREE.Group);
    const instanced: THREE.InstancedMesh[] = [];
    for (const g of groups) g!.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) instanced.push(o as THREE.InstancedMesh); });
    expect(instanced.length).toBe(11);
    for (const m of instanced) expect(m.frustumCulled).toBe(true);
    props.dispose();
    instMat.dispose();
  });

  it('builds every custom render layer with WebGPU-native TSL NodeMaterials and CSMShadowNode', () => {
    const scene = new THREE.Scene();

    // Entity materials (instanced, batched, walker)
    for (const mode of ['instanced', 'batched', 'walker'] as const) {
      const m = makeEntityMaterial(mode);
      expect(m).toBeInstanceOf(NodeMaterial);
      expect(m.colorNode).toBeTruthy();
      expect(m.roughnessNode).toBeTruthy();
      expect(m.normalNode).toBeTruthy();
      m.dispose();
    }

    // Terrain splat material
    const tex = createTerrainTextures();
    const settle = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const tMat = makeTerrainSurfaceMaterial(
      { uSettle: { value: settle }, uSize: { value: 64 }, uWaterY: { value: 0.2 } },
      tex,
    );
    expect(tMat).toBeInstanceOf(NodeMaterial);
    expect(tMat.colorNode).toBeTruthy();
    expect(tMat.normalNode).toBeTruthy();
    expect(tMat.roughnessNode).toBeTruthy();
    expect(tMat.aoNode).toBeTruthy();
    tMat.dispose();
    settle.dispose();
    tex.dispose();

    // Clouds & Ocean
    const clouds = createCloudLayer();
    expect(clouds.mesh.material).toBeInstanceOf(NodeMaterial);
    clouds.dispose();

    const hf = createHeightField(0.2);
    const ocean = createOcean(
      { uHeightTex: { value: hf.texture }, uHf: { value: new THREE.Vector2(HF_RES, 1) }, uWaterY: { value: 0.2 } },
      0.2,
    );
    expect(ocean.mesh.material).toBeInstanceOf(NodeMaterial);
    ocean.dispose();
    hf.dispose();

    // Vegetation, Rivers & CSM SunRig
    const veg = createVegetationLayer(scene);
    const rivers = createRiverLayer(scene);
    expect(rivers.mesh.material).toBeInstanceOf(NodeMaterial);
    // Exercise full spline river, waterfall mist, shrine, flora & bridge/watermill rebuild on a real world.
    const world = createWorld(createTerrain(64, 42), 7);
    rivers.update(world, 0.5);
    rivers.animate(1.0);
    expect(rivers.mesh.visible).toBe(true);
    expect(rivers.mesh.geometry.getAttribute('position').count).toBeGreaterThan(100);
    const rig = createSunRig(scene);
    expect(rig.sun.shadow.shadowNode).not.toBeNull();

    rig.dispose();
    rivers.dispose();
    veg.dispose();
  });
});
