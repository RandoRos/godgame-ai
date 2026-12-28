import * as THREE from 'three';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState, TribeId } from '../sim/types';
import { createHeightField, HF_RES } from './heightField';
import { colorTerrain, makeTerrainMaterial } from './terrainLook';
import type { TerrainUniforms } from './terrainLook';
import { createOcean } from './water';
import { createSkyEnvironment } from './envSky';
import { createSunRig } from './envLight';
import { createPostPipeline } from './postPipeline';
import type { PostPipeline } from './postPipeline';
import { makeHouseModels, makeWalkerModel } from './models';
import type { Model } from './models';

/**
 * Ground height at continuous world (x,z), exactly on the rendered terrain triangles
 * (same alternating diagonal as the mesh index buffer), so entities never sink into the mesh.
 */
export function groundY(t: WorldState['terrain'], x: number, z: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const h00 = t.heightAt(x0, z0), h10 = t.heightAt(x0 + 1, z0);
  const h01 = t.heightAt(x0, z0 + 1), h11 = t.heightAt(x0 + 1, z0 + 1);
  if ((x0 + z0) & 1) {
    // diagonal (x0+1,z0)-(x0,z0+1)
    if (fx + fz <= 1) return h00 + (h10 - h00) * fx + (h01 - h00) * fz;
    return h11 + (h01 - h11) * (1 - fx) + (h10 - h11) * (1 - fz);
  }
  // diagonal (x0,z0)-(x0+1,z0+1)
  if (fz >= fx) return h00 + (h11 - h01) * fx + (h01 - h00) * fz;
  return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
}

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

const TRIBE_COLORS: Record<TribeId, THREE.Color> = {
  0: new THREE.Color('#3b7bff'),
  1: new THREE.Color('#e5413a'),
};

const MAX_HOUSES = 2048;
const MAX_WALKERS = 4096;
const MAX_SWAMPS = 4096;

/**
 * Water surface sits slightly above WATER_LEVEL: the sim treats height <= WATER_LEVEL as water,
 * so flat tiles at exactly WATER_LEVEL must read as (very shallow) water, not land.
 */
const WATER_Y = WATER_LEVEL + 0.2;

/** Exp2 aerial perspective: ~2% at the island, gone by the horizon. Colour follows the sky. */
const FOG_DENSITY = 0.0016;
/** Default sun: late afternoon, low and warm, from the right of the default camera (side light). */
const SUN_AZIMUTH = -0.6;
const SUN_ELEVATION = THREE.MathUtils.degToRad(27);
const SUN_DISTANCE = 120;

interface WalkerVis {
  x: number;
  z: number;
  yaw: number;
  phase: number;
  bob: number;
  seen: number;
}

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
  const heightField = createHeightField();
  const hfUniforms: TerrainUniforms = {
    uHeightTex: { value: heightField.texture },
    uHf: { value: new THREE.Vector2(HF_RES, 1) },
    uWaterY: { value: WATER_Y },
  };

  // Terrain
  let terrainSize = -1;
  let terrainHash = 0;
  let terrainGeo = new THREE.BufferGeometry();
  const terrainMat = makeTerrainMaterial(hfUniforms);
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  scene.add(terrainMesh);

  // Ocean to the horizon, with planar reflections in 'high'.
  const ocean = createOcean(hfUniforms, WATER_Y);
  const waterUniforms = ocean.uniforms;
  scene.add(ocean.mesh);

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
    const n = size + 1;
    const heights = world.terrain.heights;
    if (size !== terrainSize) {
      terrainGeo.dispose();
      terrainGeo = new THREE.BufferGeometry();
      const idx = new Uint32Array(size * size * 6);
      let k = 0;
      for (let z = 0; z < size; z++) {
        for (let x = 0; x < size; x++) {
          const a = z * n + x;
          const b = a + 1;
          const c = a + n;
          const d = c + 1;
          // alternate diagonal for less visible grid bias (groundY mirrors this)
          if ((x + z) & 1) idx.set([a, c, b, b, c, d], k);
          else idx.set([a, c, d, a, d, b], k);
          k += 6;
        }
      }
      terrainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
      terrainGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * n * 3), 3));
      terrainGeo.setAttribute('aAo', new THREE.BufferAttribute(new Float32Array(n * n), 1));
      terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
      terrainMesh.geometry = terrainGeo;
      terrainSize = size;

      ocean.setMapSize(size);
    }
    const pos = terrainGeo.getAttribute('position') as THREE.BufferAttribute;
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        pos.setXYZ(i, x, heights[i], z);
      }
    }
    terrainGeo.computeVertexNormals();
    colorTerrain(
      heights,
      size,
      WATER_LEVEL,
      terrainGeo.getAttribute('normal') as THREE.BufferAttribute,
      terrainGeo.getAttribute('color') as THREE.BufferAttribute,
      terrainGeo.getAttribute('aAo') as THREE.BufferAttribute,
    );
    pos.needsUpdate = true;
    terrainGeo.getAttribute('color').needsUpdate = true;
    terrainGeo.getAttribute('aAo').needsUpdate = true;
    terrainGeo.computeBoundingSphere();
    terrainGeo.computeBoundingBox();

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

  // Entities
  function instanced(geo: THREE.BufferGeometry, cap: number, tinted: boolean): THREE.InstancedMesh {
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: tinted ? 0.6 : 0.85, flatShading: true });
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.count = 0;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    if (tinted) {
      m.setColorAt(0, TRIBE_COLORS[0]);
      m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    }
    scene.add(m);
    return m;
  }
  interface ModelMeshes {
    neutral: THREE.InstancedMesh;
    tribe: THREE.InstancedMesh;
  }
  const meshesFor = (model: Model, cap: number): ModelMeshes => ({
    neutral: instanced(model.neutral, cap, false),
    tribe: instanced(model.tribe, cap, true),
  });
  const houseMeshes = makeHouseModels().map((m) => meshesFor(m, MAX_HOUSES));
  const walkerMeshes = meshesFor(makeWalkerModel(), MAX_WALKERS);

  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpP = new THREE.Vector3();
  const tmpS = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);
  const warned = { houses: false, walkers: false, swamps: false };
  function warnCap(kind: keyof typeof warned, count: number, cap: number): void {
    if (count <= cap || warned[kind]) return;
    warned[kind] = true;
    console.warn(`[render] ${count} ${kind} exceeds render cap ${cap}; extra ${kind} are not drawn.`);
  }

  const walkerVis = new Map<number, WalkerVis>();
  let frame = 0;
  let lastUpdate = -1;

  function finish(m: ModelMeshes, count: number): void {
    m.neutral.count = m.tribe.count = count;
    m.neutral.instanceMatrix.needsUpdate = m.tribe.instanceMatrix.needsUpdate = true;
    if (m.tribe.instanceColor) m.tribe.instanceColor.needsUpdate = true;
  }

  function updateEntities(world: WorldState, dt: number): void {
    const t = world.terrain;
    warnCap('houses', world.houses.length, MAX_HOUSES);
    const hc = Math.min(world.houses.length, MAX_HOUSES);
    const perLevel = [0, 0, 0];
    for (let i = 0; i < hc; i++) {
      const h = world.houses[i];
      const li = Math.min(2, Math.max(0, Math.round(h.level) - 1));
      const m = houseMeshes[li];
      const k = perLevel[li]++;
      // Sit on the lowest corner of the tile so nothing floats on uneven ground.
      const tx = Math.floor(h.x), tz = Math.floor(h.z);
      const y = Math.min(t.heightAt(tx, tz), t.heightAt(tx + 1, tz), t.heightAt(tx, tz + 1), t.heightAt(tx + 1, tz + 1));
      tmpP.set(h.x, y, h.z);
      tmpQ.setFromAxisAngle(upAxis, ((h.id * 7) % 4) * (Math.PI / 2));
      tmpS.set(1, 1, 1);
      tmpM.compose(tmpP, tmpQ, tmpS);
      m.neutral.setMatrixAt(k, tmpM);
      m.tribe.setMatrixAt(k, tmpM);
      m.tribe.setColorAt(k, TRIBE_COLORS[h.tribe]);
    }
    houseMeshes.forEach((m, li) => finish(m, perLevel[li]));

    // Walkers: ease the drawn position toward the sim position (the sim moves in tick-sized steps),
    // face the direction of travel, and bob while moving.
    warnCap('walkers', world.walkers.length, MAX_WALKERS);
    const wc = Math.min(world.walkers.length, MAX_WALKERS);
    const follow = 1 - Math.exp(-dt * 9);
    for (let i = 0; i < wc; i++) {
      const w = world.walkers[i];
      let v = walkerVis.get(w.id);
      if (!v) {
        v = { x: w.x, z: w.z, yaw: (w.id * 2.39996) % (Math.PI * 2), phase: w.id * 1.7, bob: 0, seen: frame };
        walkerVis.set(w.id, v);
      }
      v.seen = frame;
      const dx = w.x - v.x, dz = w.z - v.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 3) {
        v.x = w.x;
        v.z = w.z;
      } else {
        v.x += dx * follow;
        v.z += dz * follow;
      }
      const moving = dist > 0.02;
      if (moving) {
        const target = Math.atan2(dx, dz);
        let d = target - v.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        v.yaw += d * Math.min(1, dt * 10);
        v.phase += dt * 13;
      }
      v.bob += ((moving ? 1 : 0) - v.bob) * Math.min(1, dt * 6);
      const s = 1.1 + Math.min(1.2, Math.max(0, w.strength) * 0.01);
      const bobY = Math.abs(Math.sin(v.phase)) * 0.05 * v.bob;
      tmpP.set(v.x, groundY(t, v.x, v.z) + bobY, v.z);
      tmpQ.setFromAxisAngle(upAxis, v.yaw + Math.sin(v.phase) * 0.12 * v.bob);
      tmpS.set(s, s, s);
      tmpM.compose(tmpP, tmpQ, tmpS);
      walkerMeshes.neutral.setMatrixAt(i, tmpM);
      walkerMeshes.tribe.setMatrixAt(i, tmpM);
      walkerMeshes.tribe.setColorAt(i, TRIBE_COLORS[w.tribe]);
    }
    finish(walkerMeshes, wc);
    if (walkerVis.size > wc) {
      for (const [id, v] of walkerVis) if (v.seen !== frame) walkerVis.delete(id);
    }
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
    const G = 3; // vertices per side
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
      const flip = ((x + z) & 1) === 1;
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
    post = createPostPipeline(renderer, scene, camera);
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
    frame++;
    const hsh = hashHeights(world.terrain.heights);
    if (hsh !== terrainHash || world.terrain.size !== terrainSize) {
      terrainHash = hsh;
      buildTerrain(world);
    }
    updateEntities(world, dt);
    updateSwamps(world);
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
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose?.();
    });
    for (const m of [...houseMeshes, walkerMeshes]) {
      m.neutral.dispose();
      m.tribe.dispose();
    }
    heightField.dispose();
    sun.shadow.map?.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  resize();

  return { scene, camera, renderer, terrainMesh, update, render, resize, dispose, sun, setQuality, setSunAngles };
}
