import * as THREE from 'three';
import { CSMShadowNode } from 'three/examples/jsm/csm/CSMShadowNode.js';

/**
 * Sun, sky bounce light, and 3-cascade Cascaded Shadow Maps (`CSMShadowNode`) for WebGPU/TSL.
 * Cascades automatically snap to texels and scale cleanly from 64x64 islands up to 256x256 worlds
 * without losing near-field crispness on villagers and roofs.
 * Drifting cloud shadows live in the post pipeline (postPipeline.ts).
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
  dispose(): void;
}

const SUN_LOW = new THREE.Color('#ff9a52');
const SUN_MID = new THREE.Color('#ffd3a0');
const SUN_HIGH = new THREE.Color('#fff1de');
const SUN_INTENSITY = 3.2;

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
  // Sky-coloured fill from above, warm grass/earth bounce from below. Kept low: the PMREM
  // environment already provides most ambient light.
  const hemi = new THREE.HemisphereLight('#bcd6f2', '#6b5a3a', 0.35);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(SUN_MID, SUN_INTENSITY);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0002;
  sun.shadow.normalBias = 0.03;
  sun.shadow.radius = 2.0;

  let maxFar = 180;
  function makeCsm(): CSMShadowNode {
    const node = new CSMShadowNode(sun, {
      cascades: 3,
      maxFar,
      mode: 'practical',
      lightMargin: 60,
    });
    node.fade = true;
    return node;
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
      tmpC.copy(SUN_LOW).lerp(SUN_MID, smooth(0.05, 0.35, e));
      sun.color.copy(tmpC.lerp(SUN_HIGH, smooth(0.45, 0.9, e)));
      sun.intensity = SUN_INTENSITY * smooth(-0.02, 0.18, e);
      hemi.intensity = 0.2 + 0.2 * smooth(0.0, 0.6, e);
    },
    setShadowsEnabled(on) {
      if (sun.castShadow === on) return;
      if (on) {
        // Re-create a fresh CSMShadowNode so re-enabling after `AnalyticLightNode.disposeShadow()` works cleanly.
        csm = makeCsm();
        sun.shadow.shadowNode = csm;
      }
      sun.castShadow = on;
    },
    setShadowQuality(q) {
      this.setShadowMapSize(q === 'high' ? 4096 : 2048);
    },
    setShadowMapSize(s) {
      const cs = cascadeSizeFor(s);
      if (sun.shadow.mapSize.x === cs) return;
      const rad = cs >= 2048 ? 2.0 : cs >= 1024 ? 1.5 : 1.0;
      sun.shadow.mapSize.set(cs, cs);
      sun.shadow.radius = rad;
      sun.shadow.map?.setSize(cs, cs);
      for (const l of csm.lights) {
        if (!l.shadow) continue;
        l.shadow.mapSize.set(cs, cs);
        l.shadow.radius = rad;
        l.shadow.map?.setSize(cs, cs);
      }
    },
    dispose() {
      csm.dispose();
      sun.shadow.map?.dispose();
    },
  };
}
