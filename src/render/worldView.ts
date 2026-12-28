import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState, TribeId } from '../sim/types';
import { createHeightField, HF_RES } from './heightField';
import { colorTerrain, makeTerrainMaterial } from './terrainLook';
import type { TerrainUniforms } from './terrainLook';
import { makeWaterMaterial } from './water';
import type { WaterUniforms } from './water';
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
  /** Directional sun; move/rotate it to change time of day. */
  sun: THREE.DirectionalLight;
  /** 'high' enables bloom post-processing, 'low' renders directly. */
  setQuality(q: 'low' | 'high'): void;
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

const FOG_COLOR = new THREE.Color('#a9cdee');
/** Linear fog that only starts well past the island, so it reads crisply and the horizon fades out. */
const FOG_NEAR = 140;
const FOG_FAR = 700;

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
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(FOG_COLOR, FOG_NEAR, FOG_FAR);

  const sunDirUniform = new THREE.Vector3(0.5, 0.7, 0.3).normalize();

  // Sky gradient dome with a soft sun glow.
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color('#2a6fd0') },
      uMid: { value: new THREE.Color('#7fb6ea') },
      uHorizon: { value: FOG_COLOR },
      uSunDir: { value: sunDirUniform },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uTop; uniform vec3 uMid; uniform vec3 uHorizon; uniform vec3 uSunDir; varying vec3 vDir;
      void main(){
        vec3 d = normalize(vDir);
        vec3 c = mix(uHorizon, uMid, smoothstep(0.0, 0.18, d.y));
        c = mix(c, uTop, smoothstep(0.18, 0.75, d.y));
        float s = max(dot(d, normalize(uSunDir)), 0.0);
        c += vec3(1.0, 0.8, 0.55) * (pow(s, 12.0) * 0.25 + pow(s, 400.0) * 2.0);
        gl_FragColor = vec4(c, 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 1500);
  camera.position.set(32, 45, 80);
  camera.lookAt(32, 0, 32);

  // Lights: warm key sun, cool low-intensity sky fill so shadows keep contrast.
  const hemi = new THREE.HemisphereLight('#a9cdf5', '#5b4a30', 0.75);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#ffd6a0', 3.4);
  sun.position.set(60, 70, 30);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.04;
  sun.shadow.radius = 2;
  scene.add(sun);
  scene.add(sun.target);

  function fitShadow(size: number): void {
    const half = size * 0.75;
    const c = sun.shadow.camera;
    c.left = -half;
    c.right = half;
    c.top = half;
    c.bottom = -half;
    c.near = 1;
    c.far = size * 4;
    c.updateProjectionMatrix();
  }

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

  // Water
  const waterUniforms: WaterUniforms = {
    ...hfUniforms,
    uTime: { value: 0 },
    uSunDir: { value: sunDirUniform },
    uSize: { value: 64 },
    uSky: { value: new THREE.Color('#5d9bdc') },
  };
  const waterMat = makeWaterMaterial(waterUniforms);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), waterMat);
  water.position.y = WATER_Y;
  water.renderOrder = 1;
  scene.add(water);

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

      water.scale.set(size * 24, 1, size * 24);
      water.position.x = size / 2;
      water.position.z = size / 2;
      waterUniforms.uSize.value = size;
      sun.target.position.set(size / 2, 0, size / 2);
      fitShadow(size);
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

  // Post-processing: built once, resized with setSize.
  let quality: 'low' | 'high' = 'high';
  let composer: EffectComposer | null = null;
  function getComposer(): EffectComposer {
    if (composer) return composer;
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(w, h), 0.22, 0.5, 0.95));
    composer.addPass(new OutputPass());
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
    return composer;
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (composer) {
      composer.setPixelRatio(renderer.getPixelRatio());
      composer.setSize(w, h);
    }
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
    waterUniforms.uTime.value = (performance.now() - t0) / 1000;
    dirTmp.copy(sun.position).sub(sun.target.position).normalize();
    sunDirUniform.copy(dirTmp);
    // Dim the light toward the horizon
    const elev = Math.max(0, dirTmp.y);
    sun.intensity = 3.4 * Math.min(1, elev * 3);
    sky.position.copy(camera.position);
    sky.scale.setScalar(camera.far * 0.9);
    if (quality === 'high') getComposer().render();
    else renderer.render(scene, camera);
  }

  function setQuality(q: 'low' | 'high'): void {
    quality = q;
    renderer.shadowMap.enabled = true;
    sun.shadow.mapSize.set(q === 'high' ? 2048 : 1024, q === 'high' ? 2048 : 1024);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
  }

  function dispose(): void {
    composer?.dispose();
    composer = null;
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

  return { scene, camera, renderer, terrainMesh, update, render, resize, dispose, sun, setQuality };
}
