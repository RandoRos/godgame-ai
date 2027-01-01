import * as THREE from 'three';
import { PMREMGenerator } from 'three/webgpu';
import type { CubeRenderTarget, WebGPURenderer, UniformNode } from 'three/webgpu';
import { SkyMesh } from 'three/examples/jsm/objects/SkyMesh.js';
import { DEFAULT_LOOK, tintFromHex, type LookSettings } from './look';
import { createRebakeState, markBaked, markLookChanged, shouldRebake } from './envRebake';
import {
  Fn, uniform, vec3, vec4, float, dot, mix, smoothstep, normalize, positionWorld, cameraPosition,
} from 'three/tsl';

/**
 * Physically based sky (Three.js r188 TSL `SkyMesh`) plus image-based lighting (`PMREMGenerator`).
 *
 * - `sky` is the visible sky dome, with soft horizon compression and below-horizon fog blending.
 * - `envSky` is a sun-disc-free copy rendered into a PMREM cube map for `scene.environment` IBL.
 * - Horizon and zenith colours are computed analytically from sun elevation (zero GPU readback stalls)
 *   and keep `scene.fog`, water reflections, and cloud lighting perfectly matched.
 */
export interface SkyEnvironment {
  sky: SkyMesh;
  /** Linear-space colours tracking the sky; updated when the sun moves. */
  horizon: THREE.Color;
  zenith: THREE.Color;
  /** Unit vector pointing at the sun; read-only for callers. */
  sunDir: THREE.Vector3;
  /** Call once per frame; rebuilds the PMREM environment map only when the sun moved noticeably. */
  update(sunDir: THREE.Vector3, camera: THREE.Camera, timeSec: number): void;
  /**
   * Dev Look sky values (#84). Sky gain, horizon/zenith and fog tint apply at once (uniforms and colours);
   * the IBL re-bake is throttled and coalesced (see envRebake.ts).
   */
  setLook(look: SkyLook): void;
  /** PMREM bakes since creation (debug / perf checks). */
  bakeCount(): number;
  dispose(): void;
}

export type SkyLook = Pick<LookSettings,
  'skyGain' | 'skyHorizonDay' | 'skyHorizonDusk' | 'skyZenithDay' | 'skyZenithDusk' | 'fogTint'>;

const ENV_SIZE = 128;

function smooth01(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

interface PatchedSky {
  mesh: SkyMesh;
  uHorizonColor: UniformNode<'color'>;
  uGroundColor: UniformNode<'color'>;
  uGroundBlend: UniformNode<'float'>;
  uHorizonBlend: UniformNode<'float'>;
  uHazeTop: UniformNode<'float'>;
  uSkyGain: UniformNode<'float'>;
}

function makeSky(gain: number): PatchedSky {
  const mesh = new SkyMesh();
  mesh.rayleigh.value = 1.1;
  mesh.mieCoefficient.value = 0.0035;
  mesh.mieDirectionalG.value = 0.82;
  mesh.cloudCoverage.value = 0.32;
  mesh.cloudDensity.value = 0.45;
  mesh.cloudElevation.value = 0.55;
  mesh.cloudScale.value = 0.00022;
  mesh.cloudSpeed.value = 0.00003;
  mesh.frustumCulled = false;

  const uSkyGain = uniform(gain);
  const uHorizonColor = uniform(new THREE.Color(0.6, 0.7, 0.8));
  const uGroundColor = uniform(new THREE.Color(0.05, 0.07, 0.06));
  const uGroundBlend = uniform(0);
  const uHorizonBlend = uniform(1);
  const uHazeTop = uniform(0.06);

  const baseSky = mesh.skyNode;
  const dirNode = normalize(positionWorld.sub(cameraPosition));
  const skyColorNode = Fn(() => {
    const raw = baseSky.rgb.mul(uSkyGain).toVar();
    const lum = dot(raw, vec3(0.2126, 0.7152, 0.0722));
    raw.divAssign(float(1.0).add(lum.mul(0.45)));
    const below = mix(uHorizonColor, uGroundColor, uGroundBlend.mul(smoothstep(0.0, -0.3, dirNode.y)));
    const blend = uHorizonBlend.mul(float(1.0).sub(smoothstep(-0.01, uHazeTop, dirNode.y)));
    return vec4(mix(raw, below, blend), 1.0);
  })();
  mesh.material.colorNode = skyColorNode;

  return { mesh, uHorizonColor, uGroundColor, uGroundBlend, uHorizonBlend, uHazeTop, uSkyGain };
}

export function createSkyEnvironment(renderer: WebGPURenderer, scene: THREE.Scene): SkyEnvironment {
  // Sky Look values (#84); defaults are the shipped constants.
  const horizonDusk = new THREE.Color(DEFAULT_LOOK.skyHorizonDusk);
  const horizonDay = new THREE.Color(DEFAULT_LOOK.skyHorizonDay);
  const zenithDusk = new THREE.Color(DEFAULT_LOOK.skyZenithDusk);
  const zenithDay = new THREE.Color(DEFAULT_LOOK.skyZenithDay);
  const tmpLook = new THREE.Color();
  const fogTint = new THREE.Color(1, 1, 1);
  let skyGain = DEFAULT_LOOK.skyGain;

  const main = makeSky(skyGain);
  const sky = main.mesh;
  sky.scale.setScalar(1000);
  sky.renderOrder = -10;
  scene.add(sky);

  // Environment copy: no sun disc (directional light provides it), dark bounce below horizon.
  const envScene = new THREE.Scene();
  const env = makeSky(skyGain);
  env.mesh.scale.setScalar(10);
  env.mesh.showSunDisc.value = 0;
  env.uGroundBlend.value = 1;
  env.uHazeTop.value = 0.0;
  envScene.add(env.mesh);

  const pmrem = new PMREMGenerator(renderer);
  let envRT: CubeRenderTarget | null = null;

  const horizon = new THREE.Color(0.62, 0.7, 0.78);
  const zenith = new THREE.Color(0.15, 0.3, 0.6);
  const sunDir = new THREE.Vector3(0, 1, 0);
  const bakedDir = new THREE.Vector3(0, -2, 0);
  const rebake = createRebakeState();
  /** Clock of the last `update()`, so `setLook()` can timestamp changes on the same clock. */
  let lastTime = 0;
  let bakes = 0;
  const tmpC = new THREE.Color();

  function updateAtmosphereColors(): void {
    const elev = Math.max(0, sunDir.y);
    const day = smooth01(0.05, 0.45, elev);
    const bright = 0.35 + 0.65 * smooth01(-0.02, 0.22, elev);
    horizon.copy(horizonDusk).lerp(horizonDay, day).multiplyScalar(bright);
    zenith.copy(zenithDusk).lerp(zenithDay, day).multiplyScalar(bright);
    main.uHorizonColor.value.copy(horizon);
    env.uHorizonColor.value.copy(horizon);
    env.uGroundColor.value.copy(horizon).multiply(tmpC.setRGB(0.22, 0.27, 0.27));
    if (scene.fog) scene.fog.color.copy(horizon).multiply(fogTint);
  }

  function bake(): void {
    bakes++;
    updateAtmosphereColors();
    const prevTarget = renderer.getRenderTarget();
    try {
      // Re-bake into the same target: a new environment texture would give every lit material a new
      // environment node and pipeline (a ~130 ms hitch per bake on an M3 Pro).
      envRT = pmrem.fromScene(envScene, 0, 0.1, 100, { size: ENV_SIZE, renderTarget: envRT });
      if (scene.environment !== envRT.texture) scene.environment = envRT.texture;
    } finally {
      renderer.setRenderTarget(prevTarget);
    }
  }

  return {
    sky,
    horizon,
    zenith,
    sunDir,
    update(dir, camera, timeSec) {
      sunDir.copy(dir).normalize();
      sky.sunPosition.value.copy(sunDir);
      env.mesh.sunPosition.value.copy(sunDir);
      sky.position.setFromMatrixPosition(camera.matrixWorld);
      lastTime = timeSec;
      rebake.first = bakedDir.y < -1;
      rebake.sunAngle = rebake.first ? 0 : bakedDir.angleTo(sunDir);
      if (shouldRebake(rebake, timeSec)) {
        bakedDir.copy(sunDir);
        markBaked(rebake, timeSec);
        bake();
      }
    },
    setLook(l) {
      // Only sky gain and the horizon colours reach envScene (the IBL bake); zenith and fog tint don't (review on #112).
      const bakeDirty = l.skyGain !== skyGain || !horizonDusk.equals(tmpLook.set(l.skyHorizonDusk))
        || !horizonDay.equals(tmpLook.set(l.skyHorizonDay));
      horizonDusk.set(l.skyHorizonDusk);
      horizonDay.set(l.skyHorizonDay);
      zenithDusk.set(l.skyZenithDusk);
      zenithDay.set(l.skyZenithDay);
      const t = tintFromHex(l.fogTint);
      fogTint.setRGB(t[0], t[1], t[2]);
      skyGain = l.skyGain;
      main.uSkyGain.value = skyGain;  // uniforms: no shader rebuild
      env.uSkyGain.value = skyGain;
      // The visible sky dome, fog, water and clouds follow at once; only the IBL bake waits.
      updateAtmosphereColors();
      if (bakeDirty) markLookChanged(rebake, lastTime);
    },
    bakeCount() {
      return bakes;
    },
    dispose() {
      envRT?.dispose();
      pmrem.dispose();
      sky.removeFromParent();
      sky.dispose();
      env.mesh.dispose();
    },
  };
}
