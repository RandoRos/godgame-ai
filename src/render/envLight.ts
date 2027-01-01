import * as THREE from 'three';
import { CSMShadowNode } from 'three/examples/jsm/csm/CSMShadowNode.js';
import { planCascadeUpdates, sunTurned } from './shadowCache';
import { DEFAULT_LOOK, shadowRadiusFor, type LookSettings } from './look';

/**
 * Sun, sky bounce light, and 3-cascade Cascaded Shadow Maps (`CSMShadowNode`) for WebGPU/TSL.
 * Cascades automatically snap to texels and scale cleanly from 64x64 islands up to 256x256 worlds
 * without losing near-field crispness on villagers and roofs.
 * Drifting cloud shadows live in the post pipeline (postPipeline.ts).
 *
 * Shadow cache: cascade maps are not re-rendered every frame. Each cascade frustum is fitted with
 * a margin (CASCADE_MARGIN), and a cascade is refreshed only when the view moves past that margin,
 * the sun turns, or static casters change (`invalidateShadows`); see shadowCache.ts. Moving
 * casters (walkers, animals) don't cast map shadows; screen-space contact shadows ground them.
 */
export interface SunRig {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** Map bounds the shadow cascades cover. */
  setBounds(size: number, minY: number, maxY: number): void;
  /** Call after camera aspect/FOV changes so CSM cascade frustums stay aligned. */
  updateFrustums(): void;
  /** Per frame: colour/intensity from elevation. */
  update(): void;
  /** Toggle sun shadows safely at runtime (recreates CSMShadowNode cleanly when re-enabled). */
  setShadowsEnabled(on: boolean): void;
  setShadowQuality(q: 'low' | 'high'): void;
  /** Shadow map resolution; maps global setting to per-cascade map size. */
  setShadowMapSize(size: number): void;
  /** The camera the cascades follow. Renders from any other camera (reflections) never refresh maps. */
  setCamera(camera: THREE.Camera): void;
  /** Static shadow casters changed: cascades refresh within ~CASTER_REFRESH_MS, one cascade per frame. */
  invalidateShadows(): void;
  /** Dev Look sun and ambient values (#84); read by `update()` each frame, no shader rebuilds. */
  setLook(look: SunLook): void;
  /** Debug counters: cascade map renders since creation, and in the last frame. */
  shadowStats(): { cascadeRenders: number; lastFrame: number; cascades: number };
  dispose(): void;
}

export type SunLook = Pick<LookSettings,
  'sunIntensity' | 'sunColorLow' | 'sunColorMid' | 'sunColorHigh' | 'shadowSoftness'
  | 'hemiSkyColor' | 'hemiGroundColor' | 'hemiBase' | 'hemiRange'>;

/*
 * Sun colour ramp and intensity, plus a cool sky bounce (graphics spec #88B2E0) and warm earth bounce,
 * come from the Look settings (#84, defaults in `DEFAULT_LOOK`). The hemisphere stays low: r188's
 * hemisphere light also adds specular, and the PMREM environment already provides most ambient light.
 * Hemisphere intensity = hemiBase + hemiRange * elevation.
 */

/** Extra half-width of each cascade map, as a fraction of the fitted half-width. */
const CASCADE_MARGIN = 0.15;
/** Re-render once the sun has turned this far (radians). */
const SHADOW_SUN_EPS = 0.002;
/** Stale (not view-forced) cascade refreshes per frame. */
const SHADOW_BUDGET = 1;
/**
 * Caster changes (growing forests, new houses) are applied at most this often (ms), so a busy
 * world at 20x speed doesn't keep a cascade re-rendering every frame. New shadows lag <= ~0.3 s.
 */
const CASTER_REFRESH_MS = 250;

interface CascadeCache {
  /** Light position the map was last rendered from. */
  pos: THREE.Vector3;
  /** Light direction the map was last rendered with. */
  dir: THREE.Vector3;
  map: unknown;
  stale: boolean;
  invalid: boolean;
  /** Main-camera frames since the last render. */
  age: number;
}

type FrameLike = { camera?: THREE.Camera | null };

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** Per-cascade shadow map size: 3 cascades at 2048px beats a single 4096px map on near detail. */
function cascadeSizeFor(settingSize: number): number {
  if (settingSize >= 4096) return 2048;
  if (settingSize >= 2048) return 1024;
  return 512;
}

export function createSunRig(scene: THREE.Scene): SunRig {
  // Mutable Look values read every frame by update(); setLook() rewrites them in place.
  const sunLow = new THREE.Color(DEFAULT_LOOK.sunColorLow);
  const sunMid = new THREE.Color(DEFAULT_LOOK.sunColorMid);
  const sunHigh = new THREE.Color(DEFAULT_LOOK.sunColorHigh);
  let sunIntensity = DEFAULT_LOOK.sunIntensity;
  let softness = DEFAULT_LOOK.shadowSoftness;
  let hemiBase = DEFAULT_LOOK.hemiBase;
  let hemiRange = DEFAULT_LOOK.hemiRange;

  const hemi = new THREE.HemisphereLight(DEFAULT_LOOK.hemiSkyColor, DEFAULT_LOOK.hemiGroundColor, hemiBase + hemiRange);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(sunMid, sunIntensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = shadowRadiusFor(2048, softness);

  let maxFar = 180;
  let mainCamera: THREE.Camera | null = null;
  let cache: CascadeCache[] = [];
  /** Per cascade: extra coverage in world units added by `widen`. */
  let margins: number[] = [];
  let cascadeRenders = 0;
  let lastFrame = 0;
  let casterPending = false;
  let casterAppliedAt = -Infinity;
  const lightDir = new THREE.Vector3();
  const diff = new THREE.Vector3();

  function invalidateAll(hard: boolean): void {
    for (const c of cache) {
      c.stale = true;
      if (hard) c.invalid = true;
    }
  }

  /** Widens each cascade's ortho frustum by CASCADE_MARGIN so a cached map survives small view moves. */
  function widen(node: CSMShadowNode): void {
    node.lights.forEach((l, i) => {
      const cam = l.shadow?.camera;
      if (!cam) return;
      const half = (cam.right - cam.left) / 2;
      const extra = half * CASCADE_MARGIN;
      cam.left = -(half + extra);
      cam.right = half + extra;
      cam.bottom = -(half + extra);
      cam.top = half + extra;
      cam.updateProjectionMatrix();
      margins[i] = extra;
    });
  }

  /** Called inside CSMShadowNode.updateBefore, right before the cascade shadow nodes update. */
  function planShadows(node: CSMShadowNode, frame: FrameLike): void {
    const lights = node.lights;
    if (cache.length !== lights.length) {
      cache = lights.map(() => ({ pos: new THREE.Vector3(), dir: new THREE.Vector3(), map: null, stale: true, invalid: true, age: 0 }));
    }
    const isMain = !mainCamera || frame.camera === mainCamera;
    if (!isMain) {
      // Reflection and other cameras sample the cached maps but never render them.
      for (const l of lights) if (l.shadow) { l.shadow.autoUpdate = false; l.shadow.needsUpdate = false; }
      return;
    }
    if (casterPending) {
      const now = performance.now();
      if (now - casterAppliedAt >= CASTER_REFRESH_MS) {
        casterPending = false;
        casterAppliedAt = now;
        invalidateAll(false);
      }
    }
    lightDir.subVectors(sun.target.position, sun.position).normalize();
    const moved: number[] = [];
    const margin: number[] = [];
    const stale: boolean[] = [];
    const invalid: boolean[] = [];
    const age: number[] = [];
    lights.forEach((l, i) => {
      const c = cache[i]!;
      c.age++;
      const sh = l.shadow;
      if (sh) sh.autoUpdate = false;
      if (!sh || sh.map !== c.map) c.invalid = true;
      if (sunTurned(lightDir.x, lightDir.y, lightDir.z, c.dir.x, c.dir.y, c.dir.z, SHADOW_SUN_EPS)) c.stale = true;
      diff.subVectors(l.position, c.pos);
      const along = diff.dot(lightDir);
      moved.push(Math.sqrt(Math.max(0, diff.lengthSq() - along * along)));
      margin.push(margins[i] ?? 0);
      stale.push(c.stale);
      invalid.push(c.invalid);
      age.push(c.age);
    });
    const plan = planCascadeUpdates({ moved, margin, stale, invalid, age, budget: SHADOW_BUDGET });
    lastFrame = 0;
    lights.forEach((l, i) => {
      const sh = l.shadow;
      if (!plan[i] || !sh) {
        if (sh) sh.needsUpdate = false;
        return;
      }
      const c = cache[i]!;
      sh.needsUpdate = true;
      c.pos.copy(l.position);
      c.dir.copy(lightDir);
      // The map object exists once the shadow node is set up; remember it to detect re-creation.
      c.map = sh.map;
      c.stale = false;
      c.age = 0;
      c.invalid = sh.map == null;
      lastFrame++;
      cascadeRenders++;
    });
  }

  function makeCsm(): CSMShadowNode {
    const node = new CSMShadowNode(sun, {
      cascades: 3,
      maxFar,
      mode: 'practical',
      lightMargin: 60,
    });
    node.fade = true;
    cache = [];
    margins = [];
    const updateFrustums = node.updateFrustums.bind(node);
    node.updateFrustums = () => {
      updateFrustums();
      widen(node);
      invalidateAll(true);
    };
    const updateBefore = node.updateBefore.bind(node);
    node.updateBefore = (frame) => {
      const f = frame as unknown as FrameLike;
      // CSM binds to whichever camera first builds it (often the reflection camera): pin the main one.
      if (mainCamera && node.camera && node.camera !== mainCamera) {
        node.camera = mainCamera;
        node.updateFrustums();
      }
      const r = updateBefore(frame);
      planShadows(node, f);
      return r;
    };
    return node;
  }

  /** PCF radius is a `reference()` uniform in r188, so changing it needs no shader rebuild or map re-render. */
  function applyRadius(): void {
    const rad = shadowRadiusFor(sun.shadow.mapSize.x, softness);
    sun.shadow.radius = rad;
    for (const l of csm.lights) if (l.shadow) l.shadow.radius = rad;
  }

  let csm = makeCsm();
  sun.shadow.shadowNode = csm;

  scene.add(sun);
  scene.add(sun.target);

  const dir = new THREE.Vector3();
  const tmpC = new THREE.Color();

  return {
    sun,
    hemi,
    setBounds(s, _lo, _hi) {
      const targetFar = Math.max(160, s * 2.8);
      if (Math.abs(maxFar - targetFar) > 1) {
        maxFar = targetFar;
        csm.maxFar = targetFar;
        if (csm.mainFrustum) csm.updateFrustums();
      }
      if (sun.target.position.x !== s / 2) {
        // Keep the caller's sun direction, recentred on the map.
        dir.copy(sun.position).sub(sun.target.position);
        sun.target.position.set(s / 2, 0, s / 2);
        sun.position.copy(sun.target.position).add(dir);
      }
    },
    updateFrustums() {
      if (csm.mainFrustum) csm.updateFrustums();
    },
    update() {
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();
      dir.copy(sun.position).sub(sun.target.position).normalize();
      const e = dir.y;
      // Orange near the horizon, warm white at noon; fade out as the sun sets.
      tmpC.copy(sunLow).lerp(sunMid, smooth(0.05, 0.35, e));
      sun.color.copy(tmpC.lerp(sunHigh, smooth(0.45, 0.9, e)));
      sun.intensity = sunIntensity * smooth(-0.02, 0.18, e);
      hemi.intensity = hemiBase + hemiRange * smooth(0.0, 0.6, e);
    },
    setLook(l) {
      sunLow.set(l.sunColorLow);
      sunMid.set(l.sunColorMid);
      sunHigh.set(l.sunColorHigh);
      sunIntensity = l.sunIntensity;
      hemiBase = l.hemiBase;
      hemiRange = l.hemiRange;
      hemi.color.set(l.hemiSkyColor);
      hemi.groundColor.set(l.hemiGroundColor);
      if (l.shadowSoftness !== softness) {
        softness = l.shadowSoftness;
        applyRadius();
      }
    },
    setShadowsEnabled(on) {
      if (sun.castShadow === on) return;
      if (on) {
        // Re-create a fresh CSMShadowNode so re-enabling after `AnalyticLightNode.disposeShadow()` works cleanly.
        csm = makeCsm();
        sun.shadow.shadowNode = csm;
        applyRadius(); // the new cascades take the current shadowSoftness (review on #112)
      }
      sun.castShadow = on;
    },
    setShadowQuality(q) {
      this.setShadowMapSize(q === 'high' ? 4096 : 2048);
    },
    setShadowMapSize(s) {
      const cs = cascadeSizeFor(s);
      if (sun.shadow.mapSize.x === cs) return;
      invalidateAll(true);
      sun.shadow.mapSize.set(cs, cs);
      sun.shadow.map?.setSize(cs, cs);
      for (const l of csm.lights) {
        if (!l.shadow) continue;
        l.shadow.mapSize.set(cs, cs);
        l.shadow.map?.setSize(cs, cs);
      }
      applyRadius();
    },
    setCamera(camera) {
      mainCamera = camera;
    },
    invalidateShadows() {
      casterPending = true;
    },
    shadowStats() {
      return { cascadeRenders, lastFrame, cascades: cache.length };
    },
    dispose() {
      csm.dispose();
      sun.shadow.map?.dispose();
    },
  };
}
