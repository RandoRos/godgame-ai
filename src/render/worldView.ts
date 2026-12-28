import * as THREE from 'three';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState } from '../sim/types';
import { createHeightField, HF_RES } from './heightField';
import type { TerrainUniforms } from './terrainLook';
import { createOcean } from './water';
import { createSkyEnvironment } from './envSky';
import { createSunRig } from './envLight';
import { createPostPipeline } from './postPipeline';
import type { PostPipeline } from './postPipeline';
import { createCloudLayer } from './envClouds'; // [landscape]
// [render-builder wiring] High-res terrain, procedural textures, 5-tier entities and vegetation.
import { makeTerrainSurfaceMaterial } from './terrainLook';
import { createTerrainRenderer, groundY, TERRAIN_SUB } from './terrainMesh';
import { createTerrainTextures } from './texturesTerrain';
import { createEntityLayer } from './models';
import { createVegetationLayer } from './vegetation';

/** Ground height on the rendered terrain surface; implementation lives in terrainMesh.ts. */
export { groundY } from './terrainMesh';

export interface WorldView {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  terrainMesh: THREE.Mesh;
  update(world: WorldState): void;
  render(): void;
  resize(): void;
  dispose(): void;
  /** Directional sun; move it (relative to `sun.target`) to change time of day. Sky, IBL and fog follow. */
  sun: THREE.DirectionalLight;
  /**
   * 'high': planar water reflections, 4096 soft shadows, AO + cloud shadows + bloom + grade + SMAA.
   * 'low': direct render, sky-only water reflection, 2048 shadows.
   */
  setQuality(q: 'low' | 'high'): void;
  /** Convenience: place the sun by azimuth (radians, 0 = +x, towards +z) and elevation above the horizon. */
  setSunAngles?(azimuth: number, elevation: number): void;
}

const MAX_HOUSES = 2048;
const MAX_WALKERS = 4096;
const MAX_SWAMPS = 4096;

/**
 * Water surface sits slightly above WATER_LEVEL: the sim treats height <= WATER_LEVEL as water,
 * so flat tiles at exactly WATER_LEVEL must read as (very shallow) water, not land.
 */
const WATER_Y = WATER_LEVEL + 0.2;

/** Exp2 aerial perspective: ~2% at the island, gone by the horizon. Colour follows the sky. */
const FOG_DENSITY = 0.0024; // [landscape] a touch more aerial haze
/** [landscape] Default sun: warm late morning from the left of the default camera (yaw 45 deg), a little
 * in front of it, so cliff faces toward the viewer catch light as in the reference. */
const SUN_AZIMUTH = 2.0;
const SUN_ELEVATION = THREE.MathUtils.degToRad(42);
const SUN_DISTANCE = 120;

export function createWorldView(container: HTMLElement): WorldView {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(new THREE.Color(0.62, 0.7, 0.78), FOG_DENSITY);
  scene.environmentIntensity = 0.75;

  // Physically based sky, PMREM environment (IBL) and fog colour.
  const env = createSkyEnvironment(renderer, scene);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 3500);
  camera.position.set(32, 45, 80);
  camera.lookAt(32, 0, 32);

  // Sun, sky bounce, shadow fitting, cloud shadows.
  const rig = createSunRig(scene);
  const sun = rig.sun;
  function setSunAngles(azimuth: number, elevation: number): void {
    const c = Math.cos(elevation);
    sun.position
      .set(Math.cos(azimuth) * c, Math.sin(elevation), Math.sin(azimuth) * c)
      .multiplyScalar(SUN_DISTANCE)
      .add(sun.target.position);
  }
  sun.target.position.set(32, 0, 32);
  setSunAngles(SUN_AZIMUTH, SUN_ELEVATION);

  // Shared smoothed height field (render-only) for shoreline and water depth.
  const heightField = createHeightField(WATER_Y); // [landscape] coast field needs the water level
  const hfUniforms: TerrainUniforms = {
    uHeightTex: { value: heightField.texture },
    uHf: { value: new THREE.Vector2(HF_RES, 1) },
    uWaterY: { value: WATER_Y },
  };

  // Terrain [render-builder wiring]: subdivided Hermite-patch mesh with splat material (terrainMesh.ts).
  let terrainSize = -1;
  let terrainHash = 0;
  let terrainChanged = false;
  const terrainTextures = createTerrainTextures();
  const terrainR = createTerrainRenderer((u) =>
    makeTerrainSurfaceMaterial({ ...u, uWaterY: hfUniforms.uWaterY }, terrainTextures),
  );
  const terrainMesh = terrainR.mesh;
  scene.add(terrainMesh);

  // Ocean to the horizon, with planar reflections in 'high'.
  const ocean = createOcean(hfUniforms, WATER_Y);
  const waterUniforms = ocean.uniforms;
  scene.add(ocean.mesh);
  // [landscape] Low drifting clouds over the sea; the post pass draws their shadows.
  const clouds = createCloudLayer();
  scene.add(clouds.mesh);

  function hashHeights(h: Float32Array): number {
    const u = new Uint32Array(h.buffer, h.byteOffset, h.length);
    let x = 2166136261;
    for (let i = 0; i < u.length; i++) {
      x ^= u[i];
      x = Math.imul(x, 16777619);
    }
    return x >>> 0;
  }

  function buildTerrain(world: WorldState): void {
    const size = world.terrain.size;
    const heights = world.terrain.heights;
    if (size !== terrainSize) {
      terrainSize = size;

      ocean.setMapSize(size);
      clouds.setMapSize(size); // [landscape]
    }
    // [render-builder wiring] incremental rebuild of the changed region only.
    terrainChanged = terrainR.update(world.terrain) || terrainChanged;

    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < heights.length; i++) {
      lo = Math.min(lo, heights[i]);
      hi = Math.max(hi, heights[i]);
    }
    rig.setBounds(size, lo, hi);

    heightField.update(heights, size);
    hfUniforms.uHeightTex.value = heightField.texture;
    hfUniforms.uHf.value.set(HF_RES, heightField.width);
  }

  // Entities [render-builder wiring]: one instanced mesh per house tier + animated walkers (models.ts).
  const entities = createEntityLayer(scene, MAX_HOUSES, MAX_WALKERS);
  const vegetation = createVegetationLayer(scene);
  const warned = { swamps: false };
  function warnCap(kind: keyof typeof warned, count: number, cap: number): void {
    if (count <= cap || warned[kind]) return;
    warned[kind] = true;
    console.warn(`[render] ${count} ${kind} exceeds render cap ${cap}; extra ${kind} are not drawn.`);
  }
  let lastUpdate = -1;

  function updateEntities(world: WorldState, dt: number): void {
    const t = world.terrain;
    entities.update(world, dt, (x, z) => groundY(t, x, z));
  }

  // Swamps: dark, slightly glossy patches draped over their tile just above the ground.
  const swampMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.35,
    metalness: 0,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const swampMesh = new THREE.Mesh(new THREE.BufferGeometry(), swampMat);
  swampMesh.receiveShadow = true;
  swampMesh.frustumCulled = false;
  scene.add(swampMesh);
  let swampKey = '';
  const SWAMP_A = new THREE.Color('#465626');
  const SWAMP_B = new THREE.Color('#5e5630');
  const SWAMP_C = new THREE.Color('#34502c');

  function updateSwamps(world: WorldState): void {
    warnCap('swamps', world.swamps.length, MAX_SWAMPS);
    const count = Math.min(world.swamps.length, MAX_SWAMPS);
    let key = `${terrainHash}:${count}`;
    for (let i = 0; i < count; i++) key += `|${world.swamps[i].x},${world.swamps[i].z}`;
    if (key === swampKey) return;
    swampKey = key;
    const t = world.terrain;
    const G = TERRAIN_SUB + 1; // [render-builder wiring] one vertex per terrain sub-vertex, so the patch drapes the smooth surface
    const pos = new Float32Array(count * G * G * 3);
    const col = new Float32Array(count * G * G * 3);
    const idx = new Uint32Array(count * (G - 1) * (G - 1) * 6);
    const c = new THREE.Color();
    let vi = 0, ii = 0;
    for (let s = 0; s < count; s++) {
      const { x, z } = world.swamps[s];
      const base = vi;
      for (let j = 0; j < G; j++) {
        for (let i = 0; i < G; i++) {
          const inset = 0; // adjacent swamp tiles join into one patch
          const px = x + inset + (i / (G - 1)) * (1 - 2 * inset);
          const pz = z + inset + (j / (G - 1)) * (1 - 2 * inset);
          pos.set([px, groundY(t, px, pz) + 0.04, pz], vi * 3);
          const r = Math.sin(px * 91.7 + pz * 47.3) * 43758.5453;
          const f = r - Math.floor(r);
          c.copy(SWAMP_A).lerp(f > 0.5 ? SWAMP_B : SWAMP_C, Math.abs(f - 0.5) * 1.6);
          col.set([c.r, c.g, c.b], vi * 3);
          vi++;
        }
      }
      // Split each sub-quad along the same diagonal as the terrain tile so the patch lies
      // exactly on the terrain planes (vertex heights come from groundY).
      const flip = false; // [render-builder wiring] terrain sub-quads all split along (0,0)-(1,1)
      for (let j = 0; j < G - 1; j++) {
        for (let i = 0; i < G - 1; i++) {
          const a = base + j * G + i, b = a + 1, d = a + G, e = d + 1;
          if (flip) idx.set([a, d, b, b, d, e], ii);
          else idx.set([a, d, e, a, e, b], ii);
          ii += 6;
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    swampMesh.geometry.dispose();
    swampMesh.geometry = geo;
    swampMesh.visible = count > 0;
  }

  // Post-processing: built lazily once, resized with setSize.
  let quality: 'low' | 'high' = 'high';
  let post: PostPipeline | null = null;
  function getPost(): PostPipeline {
    if (post) return post;
    post = createPostPipeline(renderer, scene, camera, clouds.uniforms); // [landscape] cloud shadows match the cloud layer
    post.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight), renderer.getPixelRatio());
    return post;
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const pr = renderer.getPixelRatio();
    ocean.setSize(w * pr, h * pr);
    post?.setSize(w, h, pr);
  }

  const t0 = performance.now();
  const dirTmp = new THREE.Vector3();

  function update(world: WorldState): void {
    const now = performance.now() / 1000;
    const dt = lastUpdate < 0 ? 0 : Math.min(0.1, now - lastUpdate);
    lastUpdate = now;
    const hsh = hashHeights(world.terrain.heights);
    if (hsh !== terrainHash || world.terrain.size !== terrainSize) {
      terrainHash = hsh;
      buildTerrain(world);
    }
    updateEntities(world, dt);
    updateSwamps(world);
    // [render-builder wiring] vegetation + trampled ground around houses.
    terrainR.setHouses(world.houses, world.terrain.size);
    vegetation.update(world, terrainChanged, now);
    terrainChanged = false;
  }

  function render(): void {
    const time = (performance.now() - t0) / 1000;
    rig.update();
    dirTmp.copy(sun.position).sub(sun.target.position).normalize();
    camera.updateMatrixWorld();
    env.update(dirTmp, camera, time);
    waterUniforms.uTime.value = time;
    waterUniforms.uSunDir.value.copy(dirTmp);
    waterUniforms.uSunColor.value.copy(sun.color).multiplyScalar(sun.intensity);
    waterUniforms.uHorizon.value.copy(env.horizon);
    waterUniforms.uZenith.value.copy(env.zenith);
    clouds.update(time, dirTmp, waterUniforms.uSunColor.value, env.horizon, camera.position.y); // [landscape]
    if (quality === 'high') {
      ocean.renderReflection(renderer, scene, camera);
      const pp = getPost();
      pp.setClouds(dirTmp, time, true);
      pp.render();
    } else {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
  }

  function setQuality(q: 'low' | 'high'): void {
    quality = q;
    renderer.shadowMap.enabled = true;
    rig.setShadowQuality(q);
    ocean.setReflections(q === 'high');
  }

  function dispose(): void {
    post?.dispose();
    post = null;
    env.dispose();
    rig.dispose();
    ocean.dispose();
    clouds.dispose(); // [landscape]
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose?.();
    });
    // [render-builder wiring]
    entities.dispose();
    vegetation.dispose();
    terrainR.dispose();
    terrainTextures.dispose();
    heightField.dispose();
    sun.shadow.map?.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  resize();

  return { scene, camera, renderer, terrainMesh, update, render, resize, dispose, sun, setQuality, setSunAngles };
}
