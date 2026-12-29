import * as THREE from 'three';
import { PMREMGenerator } from 'three/webgpu';
import type { WebGPURenderer, UniformNode } from 'three/webgpu';
import { SkyMesh } from 'three/examples/jsm/objects/SkyMesh.js';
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
  dispose(): void;
}

const SKY_GAIN = 0.22;
const REBAKE_ANGLE = THREE.MathUtils.degToRad(2);
const REBAKE_MIN_INTERVAL = 0.5;
const ENV_SIZE = 128;

const HORIZON_DUSK = new THREE.Color('#c98862');
const HORIZON_DAY = new THREE.Color('#9ec4e6');
const ZENITH_DUSK = new THREE.Color('#203864');
const ZENITH_DAY = new THREE.Color('#1d5ca8');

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
}

function makeSky(): PatchedSky {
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

  const uSkyGain = uniform(SKY_GAIN);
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

  return { mesh, uHorizonColor, uGroundColor, uGroundBlend, uHorizonBlend, uHazeTop };
}

export function createSkyEnvironment(renderer: WebGPURenderer, scene: THREE.Scene): SkyEnvironment {
  const main = makeSky();
  const sky = main.mesh;
  sky.scale.setScalar(1000);
  sky.renderOrder = -10;
  scene.add(sky);

  // Environment copy: no sun disc (directional light provides it), dark bounce below horizon.
  const envScene = new THREE.Scene();
  const env = makeSky();
  env.mesh.scale.setScalar(10);
  env.mesh.showSunDisc.value = 0;
  env.uGroundBlend.value = 1;
  env.uHazeTop.value = 0.0;
  envScene.add(env.mesh);

  const pmrem = new PMREMGenerator(renderer);
  let envRT: THREE.RenderTarget | null = null;

  const horizon = new THREE.Color(0.62, 0.7, 0.78);
  const zenith = new THREE.Color(0.15, 0.3, 0.6);
  const sunDir = new THREE.Vector3(0, 1, 0);
  const bakedDir = new THREE.Vector3(0, -2, 0);
  let bakedAt = 0;
  const tmpC = new THREE.Color();

  function updateAtmosphereColors(): void {
    const elev = Math.max(0, sunDir.y);
    const day = smooth01(0.05, 0.45, elev);
    const bright = 0.35 + 0.65 * smooth01(-0.02, 0.22, elev);
    horizon.copy(HORIZON_DUSK).lerp(HORIZON_DAY, day).multiplyScalar(bright);
    zenith.copy(ZENITH_DUSK).lerp(ZENITH_DAY, day).multiplyScalar(bright);
    main.uHorizonColor.value.copy(horizon);
    env.uHorizonColor.value.copy(horizon);
    env.uGroundColor.value.copy(horizon).multiply(tmpC.setRGB(0.22, 0.27, 0.27));
    if (scene.fog) scene.fog.color.copy(horizon);
  }

  function bake(): void {
    updateAtmosphereColors();
    const prevTarget = renderer.getRenderTarget();
    try {
      envRT?.dispose();
      envRT = pmrem.fromScene(envScene, 0, 0.1, 100, { size: ENV_SIZE });
      scene.environment = envRT.texture;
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
      const first = bakedDir.y < -1;
      if (first || (bakedDir.angleTo(sunDir) > REBAKE_ANGLE && timeSec - bakedAt > REBAKE_MIN_INTERVAL)) {
        bakedDir.copy(sunDir);
        bakedAt = timeSec;
        bake();
      }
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
