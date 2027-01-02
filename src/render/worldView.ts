import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { WATER_LEVEL } from '../sim/types';
import type { SimEvent, WorldState } from '../sim/types';
import { createHeightField, HF_RES } from './heightField';
import type { TerrainSurfaceMaterial, TerrainUniforms } from './terrainLook';
import { createOcean } from './water';
import { createWaterViewport, resolveWaterFeatures } from './waterViewport';
import { createSkyEnvironment } from './envSky';
import { createSunRig } from './envLight';
import { createPostPipeline } from './postPipeline';
import type { PostPipeline } from './postPipeline';
import { createCloudLayer } from './envClouds'; // [landscape]
// [render-builder wiring] High-res terrain, procedural textures, 5-tier entities and vegetation.
import { makeTerrainSurfaceMaterial } from './terrainLook';
import { createTerrainRenderer, groundY, TERRAIN_SUB } from './terrainMesh';
import { createTerrainTextures, TERRAIN_LAYERS } from './texturesTerrain';
import { loadPhotoLayers, NO_PHOTO, PHOTO_LAYERS, type PhotoLayers } from './terrainPhoto';
import { waitForBuildingTextures } from './texturesBuildings';
import { createEntityLayer } from './models';
import { createVegetationLayer } from './vegetation';
import { createContactShadowMaterial } from './contactShadows';
import { createEffectsLayer } from './effects';
import { createFireLayer, type FireSoundSource } from './fireFx';
import { createTsunamiLayer } from './tsunamiFx';
import { createRiverLayer } from './rivers';
import { detectGpuCapabilities } from './backend';
import { DEFAULT_SETTINGS, PRESETS } from './settings';
import type { RenderSettings } from './settings';
import { DEFAULT_LOOK, normalizeLookValue, type LookKey, type LookSettings } from './look';

/** Ground height on the rendered terrain surface; implementation lives in terrainMesh.ts. */
export { groundY } from './terrainMesh';

export interface WorldView {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: WebGPURenderer;
  /** Resolves once `WebGPURenderer.init()` finishes (WebGPU or automatic WebGL2 fallback). */
  ready: Promise<void>;
  terrainMesh: THREE.Mesh;
  /**
   * Sync render state with `world`. Pass the drained `events` from the sim tick to avoid
   * per-frame hashing of terrain, houses and swamps (omitting `events` falls back to diffing). `tickAlpha` (0..1) is
   * the fraction of the next sim tick already elapsed, for effects that interpolate between ticks (Tsunami).
   */
  update(world: WorldState, events?: readonly SimEvent[], tickAlpha?: number): void;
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
  /** Merges `s` into the current settings and applies every changed field live (see settings.ts). */
  applySettings(s: Partial<RenderSettings>): void;
  /** A copy of the current settings. */
  getSettings(): RenderSettings;
  /** Apply dev-only Look colour overrides live (#83). Separate from `RenderSettings`. */
  applyLook(patch: Partial<LookSettings>): void;
  /** A copy of the current dev-only Look values. */
  getLook(): LookSettings;
  /** Active rendering backend once `ready` resolves. */
  backend(): 'webgpu' | 'webgl2';
  /** Burning houses' positions and smoothed stage levels from the fire VFX, for fire audio (src/ui/fireAudio.ts). */
  fireSounds(): readonly FireSoundSource[];
  /** Pre-compile all scene shaders (including initially hidden banners, VFX and empty prop pools). */
  warmUp(onProgress?: (fraction: number) => void): Promise<void>;
  /** Debug counters for the perf harness: LOD/culling state of the chunked layers. */
  renderStats(): Record<string, unknown>;
  /**
   * Resolves when the terrain photo textures (grass, dirt) are fetched, decoded and in the layer textures.
   * Starts at construction; `ready` also waits for it. `onProgress` gets 0..1. Never rejects (falls back).
   */
  loadTextures(onProgress?: (fraction: number) => void): Promise<void>;
}

/** Ocean/water fields of RenderSettings; forwarded to ocean, freshwater and terrain seabed mode. */
const OCEAN_KEYS = ['reflections', 'reflectionScale', 'waterRefraction', 'waveHeight', 'waveChoppiness', 'waterClarity', 'foam', 'clouds'] as const;

const MAX_HOUSES = 2048;
const MAX_WALKERS = 4096;
const MAX_SWAMPS = 4096;

/**
 * Water surface sits slightly above WATER_LEVEL: the sim treats height <= WATER_LEVEL as water,
 * so flat tiles at exactly WATER_LEVEL must read as (very shallow) water, not land.
 */
const WATER_Y = WATER_LEVEL + 0.2;

/** Which subsystem consumes each Look key (#83, #84, #85). */
const LOOK_TARGET: Readonly<Record<LookKey, 'post' | 'sea' | 'river' | 'sun' | 'sky' | 'terrain' | 'foliage'>> = {
  shadowTintColor: 'post', highlightTintColor: 'post', godRayColor: 'post',
  seaWaterColor: 'sea', riverWaterColor: 'river',
  sunIntensity: 'sun', sunColorLow: 'sun', sunColorMid: 'sun', sunColorHigh: 'sun', shadowSoftness: 'sun',
  hemiSkyColor: 'sun', hemiGroundColor: 'sun', hemiBase: 'sun', hemiRange: 'sun',
  skyGain: 'sky', skyHorizonDay: 'sky', skyHorizonDusk: 'sky', skyZenithDay: 'sky', skyZenithDusk: 'sky', fogTint: 'sky',
  terrainGrassBase: 'terrain', terrainGrassMeadow: 'terrain', terrainGrassMoist: 'terrain',
  terrainGrassDry: 'terrain', terrainGrassHigh: 'terrain',
  terrainCliffDark: 'terrain', terrainCliffWarm: 'terrain', terrainRockPeak: 'terrain',
  terrainPebble: 'terrain', terrainSilt: 'terrain',
  foliageBroadleafTint: 'foliage', foliageBushTint: 'foliage', foliageConiferTint: 'foliage', foliageTrunkTint: 'foliage',
};

/** Exp2 aerial perspective: ~2% at the island, gone by the horizon. Colour follows the sky. */
const FOG_DENSITY = 0.0024; // [landscape] a touch more aerial haze
/** Terrain LOD target: max geometric error in drawing-buffer pixels. */
const TERRAIN_PIXEL_ERROR = 2;
/** [landscape] Default sun: warm late morning from the left of the default camera (yaw 45 deg), a little
 * in front of it, so cliff faces toward the viewer catch light as in the reference. */
const SUN_AZIMUTH = 2.0;
const SUN_ELEVATION = THREE.MathUtils.degToRad(38);
const SUN_DISTANCE = 120;

export function createWorldView(container: HTMLElement): WorldView {
  const renderer = new WebGPURenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  // Output dithering (applied in RenderPipeline's tone-map/sRGB output on both backends) against 8-bit
  // banding in the sky, haze and water gradients.
  renderer.dithering = true;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  container.appendChild(renderer.domElement);

  let rendererReady = false;
  let disposed = false;

  const scene = new THREE.Scene();
  // Placeholder until the first sky bake: envSky sets fog = horizon colour x Look `fogTint` (#84).
  scene.fog = new THREE.FogExp2(new THREE.Color(0.62, 0.7, 0.78), FOG_DENSITY);
  scene.environmentIntensity = DEFAULT_SETTINGS.environmentIntensity;

  // Physically based sky, PMREM environment (IBL) and fog colour.
  const env = createSkyEnvironment(renderer, scene);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 3500);
  camera.position.set(32, 45, 80);
  camera.lookAt(32, 0, 32);

  // Sun, sky bounce, shadow fitting, cloud shadows.
  const rig = createSunRig(scene);
  rig.setCamera(camera);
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
  const skipProcedural = DEFAULT_SETTINGS.terrainPhotoTextures
    ? new Set<number>(PHOTO_LAYERS.map((l) => TERRAIN_LAYERS[l]))
    : undefined;
  const terrainTextures = createTerrainTextures(undefined, skipProcedural);
  let terrainSurfaceMat: TerrainSurfaceMaterial | null = null;
  const terrainR = createTerrainRenderer((u) => {
    terrainSurfaceMat = makeTerrainSurfaceMaterial({ ...u, uWaterY: hfUniforms.uWaterY }, terrainTextures);
    return terrainSurfaceMat;
  });
  const terrainMesh = terrainR.mesh;
  // Photo terrain layers: fetched in parallel with renderer init; failures keep the procedural layer.
  let photoLayers: PhotoLayers | null = null;
  let photoProgress: ((f: number) => void) | undefined;
  const photoLoad = loadPhotoLayers(terrainTextures, {
    base: import.meta.env.BASE_URL,
    onProgress: (f) => photoProgress?.(f),
  }).then((p) => {
    photoLayers = p;
    applyPhotoTextures();
    console.info(`[terrain] photo textures ${p.loaded.grass ? 'grass' : '-'} ${p.loaded.dirt ? 'dirt' : '-'} in ${Math.round(p.loadMs)} ms`);
  });
  function applyPhotoTextures(): void {
    if (disposed || !photoLayers) return;
    const active = photoLayers.setEnabled(settings.terrainPhotoTextures);
    terrainSurfaceMat?.setPhotoLayers(active);
  }
  function loadTextures(onProgress?: (fraction: number) => void): Promise<void> {
    if (onProgress) {
      photoProgress = onProgress;
      if (photoLayers) onProgress(1);
    }
    return Promise.all([photoLoad, vegetation.ready(), waitForBuildingTextures()]).then(() => {});
  }
  scene.add(terrainMesh);

  // [landscape] Low drifting clouds over the sea; shared by post shadows & water sky reflections.
  const clouds = createCloudLayer();
  // Shared opaque-scene colour & depth snapshots for refractive ocean + freshwater (1 copy per pass).
  const waterViewport = createWaterViewport();
  // Ocean to the horizon, with planar reflections in 'high' and shared screen-space refraction.
  const ocean = createOcean(hfUniforms, WATER_Y, { viewport: waterViewport, clouds: clouds.uniforms });
  const waterUniforms = ocean.uniforms;
  scene.add(ocean.mesh);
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
    if (terrainChanged) shadowCastersDirty = true;

    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < heights.length; i++) {
      lo = Math.min(lo, heights[i]);
      hi = Math.max(hi, heights[i]);
    }
    rig.setBounds(size, lo, hi);

    heightField.update(heights, size);
    hfUniforms.uHeightTex.value = heightField.texture;
    hfUniforms.uHf.value.set(HF_RES, heightField.width);
    skirtMat.setHeightField(heightField.texture, heightField.width, HF_RES);
  }

  // Entities [render-builder wiring]: one instanced mesh per house tier + animated walkers (models.ts).
  // Contact-shadow skirts (#103): one shared decal material for houses, props, trees and walkers.
  const skirtMat = createContactShadowMaterial();
  const entities = createEntityLayer(scene, MAX_HOUSES, MAX_WALKERS, skirtMat);
  const vegetation = createVegetationLayer(scene, skirtMat);
  ocean.reflectionCull.push('skirts-');
  const rivers = createRiverLayer(scene, {
    hf: hfUniforms,
    light: waterUniforms,
    estuary: waterUniforms.uFreshMask,
    viewport: waterViewport,
    clouds: clouds.uniforms,
  }); // freshwater shares sea lighting, height field, opaque viewport snapshots & drifting clouds
  const warned = { swamps: false };
  function warnCap(kind: keyof typeof warned, count: number, cap: number): void {
    if (count <= cap || warned[kind]) return;
    warned[kind] = true;
    console.warn(`[render] ${count} ${kind} exceeds render cap ${cap}; extra ${kind} are not drawn.`);
  }
  let lastUpdate = -1;
  /** Static shadow casters changed outside the versioned layers (terrain, banners). */
  let shadowCastersDirty = true;
  let casterVegVer = -1;
  let casterEntVer = -1;
  let casterRiverVer = -1;
  let bannerKey = '';

  function updateEntities(world: WorldState, dt: number): void {
    const t = world.terrain;
    entities.update(world, dt, (x, z) => groundY(t, x, z), terrainChanged);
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

  // Tribe rally banners: compact gilded pole + tapered war pennant + subtle ground ring.
  const bannerPoleGeo = new THREE.CylinderGeometry(0.018, 0.024, 1.1, 8);
  bannerPoleGeo.translate(0, 0.55, 0);
  const bannerOrbGeo = new THREE.SphereGeometry(0.045, 10, 8);
  bannerOrbGeo.translate(0, 1.13, 0);
  const pennantShape = new THREE.Shape();
  pennantShape.moveTo(0, 0.13);
  pennantShape.lineTo(0.42, 0.07);
  pennantShape.lineTo(0.32, 0);
  pennantShape.lineTo(0.42, -0.07);
  pennantShape.lineTo(0, -0.13);
  pennantShape.closePath();
  const bannerClothGeo = new THREE.ShapeGeometry(pennantShape);
  bannerClothGeo.translate(0.015, 0.93, 0);
  const bannerRingGeo = new THREE.RingGeometry(0.22, 0.3, 24);
  bannerRingGeo.rotateX(-Math.PI / 2);
  bannerRingGeo.translate(0, 0.05, 0);
  const bannerPoleMat = new THREE.MeshStandardMaterial({ color: '#6b4527', roughness: 0.75, metalness: 0.1 });
  const bannerGoldMat = new THREE.MeshStandardMaterial({ color: '#f0c050', roughness: 0.3, metalness: 0.75, emissive: '#6a4508', emissiveIntensity: 0.5 });
  const makeCloth = (tribe: 0 | 1): THREE.Mesh => new THREE.Mesh(
    bannerClothGeo,
    new THREE.MeshStandardMaterial({
      color: tribe === 0 ? '#2f7fff' : '#e03a2f',
      emissive: tribe === 0 ? '#0d2b66' : '#5e110c',
      emissiveIntensity: 0.45,
      roughness: 0.65,
      side: THREE.DoubleSide,
    }),
  );
  const bannerCloths: [THREE.Mesh, THREE.Mesh] = [makeCloth(0), makeCloth(1)];
  const makeRingMat = (tribe: 0 | 1) => new THREE.MeshBasicMaterial({
    color: tribe === 0 ? '#66c2ff' : '#ff6a5c',
    transparent: true,
    opacity: 0.75,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const bannerRingMats: [THREE.MeshBasicMaterial, THREE.MeshBasicMaterial] = [makeRingMat(0), makeRingMat(1)];
  const bannerBaseY: [number, number] = [0, 0];
  const bannerBounce: [number, number] = [0, 0];
  const bannerAttack: [boolean, boolean] = [false, false];
  const makeBannerGroup = (tribe: 0 | 1): THREE.Group => {
    const g = new THREE.Group();
    g.name = `banner-${tribe}`;
    const pole = new THREE.Mesh(bannerPoleGeo, bannerPoleMat);
    pole.castShadow = true;
    const orb = new THREE.Mesh(bannerOrbGeo, bannerGoldMat);
    const cloth = bannerCloths[tribe];
    cloth.castShadow = true;
    const ring = new THREE.Mesh(bannerRingGeo, bannerRingMats[tribe]);
    g.add(pole, orb, cloth, ring);
    g.visible = false;
    scene.add(g);
    return g;
  };
  const bannerGroups: [THREE.Group, THREE.Group] = [makeBannerGroup(0), makeBannerGroup(1)];
  const effects = createEffectsLayer(scene);
  // Burning houses, ruins and forest fires (#77): flames, smoke, embers and scorch, rebuilt from world.fires each frame.
  const fireFx = createFireLayer(scene);
  // Tsunami waves (#44): swell, land sheet, drain and spray from world.tsunamis, lit like the sea.
  const tsunamiFx = createTsunamiLayer(scene, waterUniforms);

  function updateBanners(world: WorldState): void {
    for (const tribe of [0, 1] as const) {
      const b = world.banners[tribe];
      const g = bannerGroups[tribe];
      if (!b) {
        g.visible = false;
      } else {
        const bx = b.x + 0.5;
        const bz = b.z + 0.5;
        const by = groundY(world.terrain, bx, bz);
        bannerBaseY[tribe] = by;
        bannerAttack[tribe] = world.stances[tribe] === 'attack';
        bannerRingMats[tribe].color.set(
          tribe === 1 ? '#ff4a3a' : bannerAttack[tribe] ? '#ff9b3d' : world.stances[tribe] === 'settle' ? '#58e080' : '#66c2ff',
        );
        g.position.set(bx, by, bz);
        g.visible = true;
      }
    }
  }
  let swampKey = '';
  const SWAMP_A = new THREE.Color('#465626');
  const SWAMP_B = new THREE.Color('#5e5630');
  const SWAMP_C = new THREE.Color('#34502c');

  function updateSwamps(world: WorldState, force = false): void {
    warnCap('swamps', world.swamps.length, MAX_SWAMPS);
    const count = Math.min(world.swamps.length, MAX_SWAMPS);
    if (!force) {
      let key = `${terrainHash}:${count}`;
      for (let i = 0; i < count; i++) key += `|${world.swamps[i].x},${world.swamps[i].z}`;
      if (key === swampKey) return;
      swampKey = key;
    } else if (count === 0 && !swampMesh.visible) {
      return;
    } else {
      swampKey = '';
    }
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
  let post: PostPipeline | null = null;
  const settings: RenderSettings = { ...DEFAULT_SETTINGS };
  const look: LookSettings = { ...DEFAULT_LOOK };
  tsunamiFx.applySettings(settings);
  /** The post pipeline is only needed for screen-space effects or the grade; otherwise render direct. */
  const needsPost = (): boolean =>
    settings.ao || settings.contactShadows || settings.bloom || (settings.clouds && settings.cloudShadows)
    || settings.godRays || settings.antialias || Math.abs(settings.saturation - 1) > 1e-3
    || settings.vignette > 1e-3 || settings.shadowTint > 1e-3 || settings.highlightTint > 1e-3;
  function getPost(): PostPipeline {
    if (post) return post;
    post = createPostPipeline(renderer, scene, camera, clouds.uniforms); // [landscape] cloud shadows match the cloud layer
    post.setSize(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight), renderer.getPixelRatio());
    post.applySettings(settings);
    post.applyLook(look);
    return post;
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    rig.updateFrustums();
    if (!rendererReady || disposed) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2) * settings.renderScale);
    renderer.setSize(w, h);
    const pr = renderer.getPixelRatio();
    ocean.setSize(w * pr, h * pr);
    post?.setSize(w, h, pr);
  }

  const t0 = performance.now();
  const dirTmp = new THREE.Vector3();
  const camPos = new THREE.Vector3();
  const bufSize = new THREE.Vector2();

  let initialized = false;

  function update(world: WorldState, events?: readonly SimEvent[], tickAlpha = 0): void {
    const now = performance.now() / 1000;
    const dt = lastUpdate < 0 ? 0 : Math.min(0.1, now - lastUpdate);
    lastUpdate = now;

    if (events === undefined) {
      const hsh = hashHeights(world.terrain.heights);
      if (hsh !== terrainHash || world.terrain.size !== terrainSize) {
        terrainHash = hsh;
        buildTerrain(world);
      }
      updateEntities(world, dt);
      fireFx.update(world.fires, dt, (x, z) => groundY(world.terrain, x, z), camera, entities.tierBounds);
      tsunamiFx.update(world.tsunamis, world.tick, tickAlpha, world.terrain, (x, z) => groundY(world.terrain, x, z), camera, terrainChanged, world.houses);
      updateSwamps(world);
      updateBanners(world);
      const bk = world.banners.map((b) => (b ? `${b.x},${b.z}` : '-')).join('|');
      if (bk !== bannerKey) {
        bannerKey = bk;
        shadowCastersDirty = true;
      }
      // [render-builder wiring] vegetation + trampled ground + hydrology/ecology.
      terrainR.setHouses(world.houses, world.terrain.size);
      terrainR.setEcology(world.ecology);
      rivers.update(world, now);
      vegetation.update(world, terrainChanged, now);
      terrainChanged = false;
      initialized = true;
      return;
    }

    let terrainDirty = !initialized || world.terrain.size !== terrainSize;
    let housesDirty = terrainDirty;
    let swampsDirty = terrainDirty;
    let bannersDirty = terrainDirty;
    for (let i = 0; i < events.length; i++) {
      const e = events[i]!;
      switch (e.kind) {
        case 'tileEdited':
          terrainDirty = true;
          break;
        case 'powerCast':
          if (e.power === 'earthquake') terrainDirty = true;
          break;
        case 'houseBuilt':
        case 'houseUpgraded':
        case 'houseDowngraded':
        case 'houseDestroyed':
        case 'houseIgnited':
        case 'houseBurning':
        case 'ruinCleared':
          housesDirty = true;
          break;
        case 'swampCreated':
        case 'swampConsumed':
          swampsDirty = true;
          break;
        case 'bannerPlaced':
          bannersDirty = true;
          bannerBounce[e.tribe] = 1;
          break;
        case 'bannerCleared':
        case 'stanceChanged':
          bannersDirty = true;
          break;
      }
    }
    initialized = true;

    if (terrainDirty) {
      buildTerrain(world);
      terrainHash++;
    }
    const layoutDirty = terrainChanged || housesDirty || swampsDirty;
    entities.update(world, dt, (x, z) => groundY(world.terrain, x, z), terrainChanged, housesDirty, layoutDirty);
    if (swampsDirty || (terrainChanged && world.swamps.length > 0)) {
      updateSwamps(world, true);
    }
    if (bannersDirty || terrainChanged) {
      updateBanners(world);
      shadowCastersDirty = true;
    }
    if (events.length > 0) {
      effects.onEvents(events, world, (x, z) => groundY(world.terrain, x, z));
    }
    effects.update(dt);
    fireFx.update(world.fires, dt, (x, z) => groundY(world.terrain, x, z), camera, entities.tierBounds);
    tsunamiFx.update(world.tsunamis, world.tick, tickAlpha, world.terrain, (x, z) => groundY(world.terrain, x, z), camera, terrainChanged, world.houses);
    for (let t = 0; t < 2; t++) {
      if (bannerBounce[t]! > 0) {
        bannerBounce[t] = Math.max(0, bannerBounce[t]! - dt * 3.5);
        bannerGroups[t]!.position.y = bannerBaseY[t]! + bannerBounce[t]! * bannerBounce[t]! * 0.55;
      }
    }
    if (housesDirty || terrainChanged) {
      terrainR.setHouses(world.houses, world.terrain.size);
    }
    terrainR.setEcology(world.ecology);
    rivers.update(world, now);
    vegetation.update(world, terrainChanged, now, layoutDirty);
    terrainChanged = false;
  }

  function render(): void {
    if (!rendererReady || disposed) return;
    const time = (performance.now() - t0) / 1000;
    rig.update();
    dirTmp.copy(sun.position).sub(sun.target.position).normalize();
    camera.updateMatrixWorld();
    // Per-view LOD and distance culling of terrain chunks and instanced layers.
    camPos.setFromMatrixPosition(camera.matrixWorld);
    renderer.getDrawingBufferSize(bufSize);
    terrainR.updateLod(camera, bufSize.y, TERRAIN_PIXEL_ERROR);
    const vegView = vegetation.updateView(camPos);
    const entView = entities.updateView(camPos);
    // Shadow cache: cascades re-render only when casters, the sun or the view (past a margin) change.
    if (vegView || entView || shadowCastersDirty || vegetation.version !== casterVegVer
      || entities.version !== casterEntVer || rivers.version !== casterRiverVer) {
      shadowCastersDirty = false;
      casterVegVer = vegetation.version;
      casterEntVer = entities.version;
      casterRiverVer = rivers.version;
      rig.invalidateShadows();
    }
    env.update(dirTmp, camera, time);
    waterUniforms.uTime.value = time;
    waterUniforms.uSunDir.value.copy(dirTmp);
    waterUniforms.uSunColor.value.copy(sun.color).multiplyScalar(sun.intensity);
    vegetation.setSun(dirTmp, sun.color, sun.intensity);
    waterUniforms.uHorizon.value.copy(env.horizon);
    waterUniforms.uZenith.value.copy(env.zenith);
    clouds.update(time, dirTmp, waterUniforms.uSunColor.value, env.horizon, camera.position.y); // [landscape]
    if (!settings.clouds) clouds.mesh.visible = false;
    rivers.animate(time);
    for (let t = 0; t < 2; t++) {
      if (bannerGroups[t]!.visible) {
        bannerCloths[t]!.rotation.y = Math.sin(time * 3.2 + t * 1.7) * 0.24;
        if (bannerAttack[t]) {
          bannerRingMats[t]!.opacity = 0.55 + 0.35 * Math.sin(time * 5.5 + t);
        } else {
          bannerRingMats[t]!.opacity = 0.7;
        }
      }
    }
    // Reflection pass uses coarse terrain/house/tree LODs (~4-6x fewer reflection triangles).
    if (settings.reflections) {
      terrainR.setForceLod(2);
      entities.setForceLod(true);
      vegetation.setForceLod(true);
      ocean.renderReflection(renderer, scene, camera);
      terrainR.setForceLod(null);
      entities.setForceLod(false);
      vegetation.setForceLod(false);
    }
    ocean.updateCamera(camera);
    if (needsPost()) {
      const pp = getPost();
      pp.setClouds(dirTmp, time, settings.clouds && settings.cloudShadows);
      pp.render();
    } else {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
    }
  }

  function setQuality(q: 'low' | 'high'): void {
    applySettings(PRESETS[q]);
  }

  /** Hands water settings to ocean, freshwater, and terrain seabed mode. */
  function applyOceanSettings(s: RenderSettings): void {
    const wf = resolveWaterFeatures(s);
    ocean.applySettings({
      reflections: wf.reflections,
      reflectionScale: s.reflectionScale,
      waveHeight: s.waveHeight,
      waveChoppiness: s.waveChoppiness,
      waterClarity: s.waterClarity,
      foam: s.foam,
      refraction: wf.refraction,
      dispersion: wf.dispersion,
      clouds: wf.clouds,
    });
    rivers.applySettings({
      waterClarity: s.waterClarity,
      foam: s.foam,
      refraction: wf.refraction,
      dispersion: wf.dispersion,
      clouds: wf.clouds,
    });
    terrainSurfaceMat?.setWaterRefraction(wf.refraction);
  }

  function applySettings(patch: Partial<RenderSettings>): void {
    const prev = { ...settings };
    for (const [k, v] of Object.entries(patch)) if (v !== undefined && k in settings) (settings as unknown as Record<string, unknown>)[k] = v;
    const s = settings;
    s.renderScale = Math.min(1, Math.max(0.25, s.renderScale));
    const changed = (k: keyof RenderSettings): boolean => prev[k] !== s[k];
    if (changed('renderScale')) resize();
    if (changed('shadows')) {
      renderer.shadowMap.enabled = s.shadows;
      rig.setShadowsEnabled(s.shadows);
    }
    if (changed('shadowMapSize')) {
      rig.setShadowMapSize(s.shadowMapSize);
    }
    post?.applySettings(s);
    if (changed('vegetationDensity')) vegetation.setDensity(s.vegetationDensity);
    if (changed('grass')) vegetation.setGrass(s.grass);
    if (changed('props')) {
      entities.setProps(s.props);
    }
    if (changed('contactSkirts')) skirtMat.setStrength(s.contactSkirts);
    if (changed('fogDensity')) (scene.fog as THREE.FogExp2).density = FOG_DENSITY * s.fogDensity;
    if (changed('exposure')) renderer.toneMappingExposure = s.exposure;
    if (changed('environmentIntensity')) scene.environmentIntensity = s.environmentIntensity;
    if (changed('sunAzimuth') || changed('sunElevation')) setSunAngles(s.sunAzimuth, Math.min(1.5, Math.max(0.05, s.sunElevation)));
    if (OCEAN_KEYS.some(changed)) applyOceanSettings(s);
    if (changed('foam') || changed('ao') || changed('bloom')) tsunamiFx.applySettings(s);
    if (changed('terrainPhotoTextures')) applyPhotoTextures();
  }

  function getSettings(): RenderSettings {
    return { ...settings };
  }

  function applyLook(patch: Partial<LookSettings>): void {
    let postDirty = false;
    let seaDirty = false;
    let riverDirty = false;
    let sunDirty = false;
    let skyDirty = false;
    let terrainDirty = false;
    let foliageDirty = false;
    for (const k of Object.keys(DEFAULT_LOOK) as LookKey[]) {
      const raw = patch[k];
      if (raw === undefined) continue;
      const next = normalizeLookValue(k, raw, look[k]);
      if (next === look[k]) continue;
      (look as Record<LookKey, string | number>)[k] = next;
      const group = LOOK_TARGET[k];
      if (group === 'sea') seaDirty = true;
      else if (group === 'river') riverDirty = true;
      else if (group === 'sun') sunDirty = true;
      else if (group === 'sky') skyDirty = true;
      else if (group === 'terrain') terrainDirty = true;
      else if (group === 'foliage') foliageDirty = true;
      else postDirty = true;
    }
    if (postDirty) post?.applyLook(look);
    if (seaDirty) {
      ocean.applyLook(look);
      tsunamiFx.applyLook(look);
    }
    if (riverDirty) rivers.applyLook(look);
    if (sunDirty) rig.setLook(look);
    if (skyDirty) env.setLook(look);
    if (terrainDirty) terrainSurfaceMat?.applyLook(look);
    if (foliageDirty) vegetation.applyLook(look);
  }

  function getLook(): LookSettings {
    return { ...look };
  }

  function backend(): 'webgpu' | 'webgl2' {
    return detectGpuCapabilities(renderer).backend;
  }

  async function warmUp(onProgress?: (fraction: number) => void): Promise<void> {
    if (!rendererReady || disposed) return;
    // Temporarily reveal hidden scene objects (banners, empty VFX/swamp/prop meshes) so compileAsync
    // builds their pipelines off the main thread instead of stalling on the first attack or cast.
    const savedVis: Array<{ obj: THREE.Object3D; visible: boolean }> = [];
    const savedCount: Array<{ mesh: THREE.InstancedMesh; count: number }> = [];
    const savedBannerY = [bannerGroups[0].position.y, bannerGroups[1].position.y] as const;
    let tempSwampGeo: THREE.BufferGeometry | null = null;
    const prevSwampGeo = swampMesh.geometry;
    if (!prevSwampGeo.getAttribute('position')) {
      tempSwampGeo = new THREE.BufferGeometry();
      tempSwampGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, -100, 0, 0.1, -100, 0, 0, -100, 0.1], 3));
      tempSwampGeo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
      tempSwampGeo.setAttribute('color', new THREE.Float32BufferAttribute([0.2, 0.2, 0.1, 0.2, 0.2, 0.1, 0.2, 0.2, 0.1], 3));
      swampMesh.geometry = tempSwampGeo;
    }
    bannerGroups[0].position.y = -100;
    bannerGroups[1].position.y = -100;
    scene.traverse((obj) => {
      const m = obj as THREE.Mesh;
      // Hide unpopulated geometries (e.g. brush feedback children under a hidden group) during compileAsync.
      if (m.isMesh && !m.geometry?.getAttribute('position')) {
        if (m.visible) {
          savedVis.push({ obj: m, visible: true });
          m.visible = false;
        }
        return;
      }
      if (!obj.visible) {
        savedVis.push({ obj, visible: false });
        obj.visible = true;
      }
      const im = obj as THREE.InstancedMesh;
      if (im.isInstancedMesh && im.count === 0) {
        savedCount.push({ mesh: im, count: 0 });
        im.count = 1;
      }
    });
    try {
      await renderer.compileAsync(scene, camera, null, (e) => {
        if (onProgress && e.total > 0) onProgress(e.loaded / e.total);
      });
    } finally {
      for (const s of savedCount) s.mesh.count = s.count;
      for (const s of savedVis) s.obj.visible = s.visible;
      bannerGroups[0].position.y = savedBannerY[0];
      bannerGroups[1].position.y = savedBannerY[1];
      if (tempSwampGeo) {
        swampMesh.geometry = prevSwampGeo;
        tempSwampGeo.dispose();
      }
    }
  }

  function renderStats(): Record<string, unknown> {
    const passes = post && needsPost()
      ? post.activePasses()
      : ['direct render (no post)'];
    return {
      gpu: detectGpuCapabilities(renderer),
      terrain: terrainR.lodStats(),
      vegetation: vegetation.stats(),
      entities: entities.stats(),
      envBakes: env.bakeCount(),
      post: passes,
      shadowMapSize: sun.shadow.mapSize.x,
      shadows: rig.shadowStats(),
      riverRebuilds: rivers.version,
      tsunami: tsunamiFx.stats(),
      terrainPhoto: photoLayers ? { loaded: photoLayers.loaded, active: photoLayers.active, loadMs: Math.round(photoLayers.loadMs) } : { loaded: NO_PHOTO, active: NO_PHOTO, loadMs: -1 },
    };
  }

  function dispose(): void {
    disposed = true;
    rendererReady = false;
    post?.dispose();
    post = null;
    env.dispose();
    rig.dispose();
    ocean.dispose();
    waterViewport.dispose();
    clouds.dispose(); // [landscape]
    scene.remove(swampMesh);
    swampMesh.geometry.dispose();
    swampMat.dispose();
    for (const g of bannerGroups) scene.remove(g);
    bannerPoleGeo.dispose();
    bannerOrbGeo.dispose();
    bannerClothGeo.dispose();
    bannerRingGeo.dispose();
    bannerPoleMat.dispose();
    bannerGoldMat.dispose();
    for (const c of bannerCloths) (c.material as THREE.Material).dispose();
    for (const m of bannerRingMats) m.dispose();
    effects.dispose();
    fireFx.dispose();
    tsunamiFx.dispose();
    rivers.dispose();
    // [render-builder wiring]
    entities.dispose();
    vegetation.dispose();
    skirtMat.dispose();
    terrainR.dispose();
    terrainTextures.dispose();
    heightField.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  resize();
  // Initial state: everything that differs from the construction defaults above.
  sun.castShadow = settings.shadows;
  rig.setShadowMapSize(settings.shadowMapSize);
  renderer.toneMappingExposure = settings.exposure;
  scene.environmentIntensity = settings.environmentIntensity;
  (scene.fog as THREE.FogExp2).density = FOG_DENSITY * settings.fogDensity;
  vegetation.setDensity(settings.vegetationDensity);
  vegetation.setGrass(settings.grass);
  entities.setProps(settings.props);
  skirtMat.setStrength(settings.contactSkirts);
  applyOceanSettings(settings);

  const ready = Promise.all([renderer.init(), photoLoad, vegetation.ready(), waitForBuildingTextures()]).then(() => {
    if (disposed) return;
    rendererReady = true;
    resize();
  });

  return {
    scene, camera, renderer, ready, terrainMesh, update, render, resize, dispose, sun, setQuality,
    setSunAngles: (azimuth, elevation) => applySettings({ sunAzimuth: azimuth, sunElevation: elevation }),
    applySettings, getSettings, applyLook, getLook, backend, fireSounds: () => fireFx.sounds(), warmUp, renderStats, loadTextures,
  };
}
