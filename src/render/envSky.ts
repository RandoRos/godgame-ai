import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';

/**
 * Physically based sky (Preetham, three's Sky.js) plus image-based lighting.
 *
 * - `sky` is the visible sky box. Below and just above the horizon it blends into the fog
 *   colour so the sea fades into the sky without a visible seam.
 * - A second, sun-disc-free copy of the sky lives in a private scene and is rendered into a
 *   PMREM cube map that becomes `scene.environment`: PBR materials get sky-coloured ambient
 *   light and specular reflections from it (our stand-in for global illumination).
 * - The horizon and zenith colours are read back from the sky after each sun change and drive
 *   the fog, so aerial perspective always matches the sky.
 */
export interface SkyEnvironment {
  sky: Sky;
  /** Linear-space colours sampled from the sky; updated when the sun moves. */
  horizon: THREE.Color;
  zenith: THREE.Color;
  /** Unit vector pointing at the sun; read-only for callers. */
  sunDir: THREE.Vector3;
  /** Call once per frame; rebuilds the environment map only when the sun moved noticeably. */
  update(sunDir: THREE.Vector3, camera: THREE.Camera, timeSec: number): void;
  dispose(): void;
}

/** Linear radiance scale applied to Sky.js output so the sky sits around exposure 1. */
const SKY_GAIN = 0.22;
/** Re-bake the environment when the sun direction moves more than this (radians). */
const REBAKE_ANGLE = THREE.MathUtils.degToRad(2);
/** ...and at most this often (seconds), so a fast-moving sun doesn't re-bake every frame. */
const REBAKE_MIN_INTERVAL = 0.5;
const ENV_SIZE = 128;

const SKY_PATCH = /* glsl */ `
  texColor *= uSkyGain;
  // Soft-compress the bright horizon band so it stays blue instead of washing out to white.
  texColor /= 1.0 + 0.45 * dot(texColor, vec3(0.2126, 0.7152, 0.0722));
  {
    // Below the horizon: haze (visible sky) or a dim ground/sea bounce (environment map).
    vec3 below = mix(uHorizonColor, uGroundColor, uGroundBlend * smoothstep(0.0, -0.3, direction.y));
    texColor = mix(texColor, below, uHorizonBlend * (1.0 - smoothstep(-0.01, uHazeTop, direction.y)));
  }
  gl_FragColor = vec4( texColor, 1.0 );`;

function makeSky(): Sky {
  const sky = new Sky();
  const m = sky.material;
  Object.assign(m.uniforms, {
    uSkyGain: { value: SKY_GAIN },
    uHorizonColor: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uGroundColor: { value: new THREE.Color(0.05, 0.07, 0.06) },
    uGroundBlend: { value: 0 },
    uHorizonBlend: { value: 1 },
    uHazeTop: { value: 0.06 },
  });
  m.fragmentShader = m.fragmentShader
    .replace(
      'uniform vec3 cameraDirection;',
      `uniform vec3 cameraDirection;
      uniform float uSkyGain; uniform vec3 uHorizonColor; uniform vec3 uGroundColor;
      uniform float uGroundBlend; uniform float uHorizonBlend; uniform float uHazeTop;`,
    )
    .replace('gl_FragColor = vec4( texColor, 1.0 );', SKY_PATCH);
  const u = m.uniforms;
  // Warm, slightly hazy late-afternoon atmosphere with scattered fair-weather cumulus.
  u.rayleigh.value = 1.1;
  u.mieCoefficient.value = 0.0035;
  u.mieDirectionalG.value = 0.82;
  u.cloudCoverage.value = 0.32;
  u.cloudDensity.value = 0.45;
  u.cloudElevation.value = 0.55;
  u.cloudScale.value = 0.00022;
  u.cloudSpeed.value = 0.00003;
  sky.frustumCulled = false;
  return sky;
}

export function createSkyEnvironment(renderer: THREE.WebGLRenderer, scene: THREE.Scene): SkyEnvironment {
  const sky = makeSky();
  sky.scale.setScalar(1000);
  sky.renderOrder = -10;
  scene.add(sky);

  // Environment copy: no sun disc (the directional light provides it), no haze band, dark bounce below.
  const envScene = new THREE.Scene();
  const envSky = makeSky();
  envSky.scale.setScalar(10);
  envSky.material.uniforms.showSunDisc.value = 0;
  envSky.material.uniforms.uGroundBlend.value = 1;
  envSky.material.uniforms.uHazeTop.value = 0.0;
  envScene.add(envSky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT: THREE.WebGLRenderTarget | null = null;

  // Tiny target for reading back sky colours.
  const probeRT = new THREE.WebGLRenderTarget(8, 8, { type: THREE.HalfFloatType, depthBuffer: false });
  const probeCam = new THREE.PerspectiveCamera(20, 1, 0.1, 100);
  const probeBuf = new Uint16Array(8 * 8 * 4);
  const probeScene = new THREE.Scene();

  const horizon = new THREE.Color(0.62, 0.7, 0.78);
  const zenith = new THREE.Color(0.15, 0.3, 0.6);
  const sunDir = new THREE.Vector3(0, 1, 0);
  const bakedDir = new THREE.Vector3(0, -2, 0);
  let bakedAt = 0;
  const tmpC = new THREE.Color();

  function probe(dir: THREE.Vector3, out: THREE.Color): void {
    probeCam.position.set(0, 0, 0);
    probeCam.lookAt(dir);
    probeCam.updateMatrixWorld();
    renderer.setRenderTarget(probeRT);
    renderer.render(probeScene, probeCam);
    renderer.readRenderTargetPixels(probeRT, 0, 0, 8, 8, probeBuf);
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < 64; i++) {
      r += THREE.DataUtils.fromHalfFloat(probeBuf[i * 4]);
      g += THREE.DataUtils.fromHalfFloat(probeBuf[i * 4 + 1]);
      b += THREE.DataUtils.fromHalfFloat(probeBuf[i * 4 + 2]);
    }
    out.setRGB(r / 64, g / 64, b / 64);
  }

  function bake(): void {
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    const eu = envSky.material.uniforms;
    // Sample the raw sky (no haze blend) just above the horizon, all round, to get the fog colour.
    eu.uHorizonBlend.value = 0;
    probeScene.add(envSky);
    const acc = new THREE.Color(0, 0, 0);
    const d = new THREE.Vector3();
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      probe(d.set(Math.cos(a), 0.05, Math.sin(a)), tmpC);
      acc.add(tmpC);
    }
    horizon.copy(acc.multiplyScalar(1 / 6));
    probe(d.set(0.001, 1, 0), zenith);
    probeScene.remove(envSky);
    envScene.add(envSky);
    eu.uHorizonBlend.value = 1;
    eu.uHorizonColor.value.copy(horizon);
    // Ground bounce under the horizon: dim, slightly green-blue (sea and land).
    eu.uGroundColor.value.copy(horizon).multiply(tmpC.setRGB(0.22, 0.27, 0.27));

    envRT?.dispose();
    envRT = pmrem.fromScene(envScene, 0, 0.1, 100, { size: ENV_SIZE });
    scene.environment = envRT.texture;
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadow;

    sky.material.uniforms.uHorizonColor.value.copy(horizon);
    if (scene.fog) scene.fog.color.copy(horizon);
  }

  return {
    sky,
    horizon,
    zenith,
    sunDir,
    update(dir, camera, timeSec) {
      sunDir.copy(dir).normalize();
      sky.material.uniforms.sunPosition.value.copy(sunDir);
      envSky.material.uniforms.sunPosition.value.copy(sunDir);
      sky.material.uniforms.time.value = timeSec;
      sky.position.setFromMatrixPosition(camera.matrixWorld);
      const first = bakedDir.y < -1;
      if (first || (bakedDir.angleTo(sunDir) > REBAKE_ANGLE && timeSec - bakedAt > REBAKE_MIN_INTERVAL)) {
        bakedDir.copy(sunDir);
        bakedAt = timeSec;
        envSky.material.uniforms.time.value = timeSec;
        bake();
      }
    },
    dispose() {
      envRT?.dispose();
      pmrem.dispose();
      probeRT.dispose();
      sky.removeFromParent();
      sky.dispose();
      envSky.dispose();
    },
  };
}
