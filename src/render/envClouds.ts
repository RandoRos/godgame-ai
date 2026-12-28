import * as THREE from 'three';

/**
 * [landscape] Low, soft clouds drifting over the sea around the island.
 *
 * One horizontal layer at CLOUD_Y shaded in a single cheap pass: a 2D fbm density, masked to a
 * ring around the map so the playfield stays clear, lit by sampling the density again a little
 * toward the sun (self-shadowed undersides, bright sunlit tops). The post pipeline evaluates the
 * same `cloudDensity` along the sun ray from each surface point, so the shadows on the sea match
 * the visible clouds exactly.
 */
export const CLOUD_Y = 13;

export interface CloudUniforms {
  uCloudTime: { value: number };
  uCloudCentre: { value: THREE.Vector2 };
  uCloudSize: { value: number };
  uCloudY: { value: number };
}

/** GLSL: `float cloudDensity(vec2 xz)` in 0..1. Needs the CloudUniforms declared by the includer. */
export const CLOUD_GLSL = /* glsl */ `
  float cldHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float cldNoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(cldHash(i), cldHash(i + vec2(1.0, 0.0)), u.x), mix(cldHash(i + vec2(0.0, 1.0)), cldHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float cloudDensity(vec2 xz) {
    vec2 w = vec2(uCloudTime * 0.35, uCloudTime * 0.2);
    vec2 p = (xz + w) * 0.045;
    float n = cldNoise(p) * 0.5 + cldNoise(p * 2.1 + 3.7) * 0.25 + cldNoise(p * 4.3 - 1.9) * 0.15 + cldNoise(p * 9.1 + 7.3) * 0.1;
    float r = length(xz - uCloudCentre);
    float ring = smoothstep(uCloudSize * 0.62, uCloudSize * 0.95, r) * (1.0 - smoothstep(uCloudSize * 3.0, uCloudSize * 6.0, r));
    return smoothstep(0.5, 0.78, n * (0.75 + 0.35 * ring)) * ring;
  }
`;

const VERT = /* glsl */ `
  varying vec3 vW;
  varying float vViewDist;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    vec4 mv = viewMatrix * wp;
    vViewDist = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  uniform float uCloudTime;
  uniform vec2 uCloudCentre;
  uniform float uCloudSize;
  uniform float uCloudY;
  uniform vec3 uSunDir;
  uniform vec3 uSunCol;
  uniform vec3 uSkyCol;
  uniform float uFade;
  uniform vec3 fogColor;
  uniform float fogDensity;
  varying vec3 vW;
  varying float vViewDist;
  ${CLOUD_GLSL}
  void main() {
    float d = cloudDensity(vW.xz);
    if (d < 0.003) discard;
    // Light: density a little toward the sun shadows this point.
    vec2 toSun = normalize(uSunDir.xz + 1e-4) * 2.2;
    float occ = cloudDensity(vW.xz + toSun);
    float lit = clamp(1.0 - (occ - d * 0.35) * 1.3, 0.25, 1.0);
    vec3 col = uSkyCol * 0.55 + uSunCol * 0.36 * lit;
    col *= mix(0.78, 1.0, lit);
    float a = smoothstep(0.0, 0.55, d) * 0.92 * uFade;
    float fogF = 1.0 - exp(-fogDensity * fogDensity * vViewDist * vViewDist);
    col = mix(col, fogColor, fogF);
    gl_FragColor = vec4(col * a, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export interface CloudLayer {
  mesh: THREE.Mesh;
  uniforms: CloudUniforms;
  setMapSize(size: number): void;
  /** Per frame. `sunColor` is colour x intensity (linear), `sky` the zenith/ambient colour. */
  update(timeSec: number, sunDir: THREE.Vector3, sunColor: THREE.Color, sky: THREE.Color, cameraY: number): void;
  dispose(): void;
}

export function createCloudLayer(): CloudLayer {
  const uniforms: CloudUniforms = {
    uCloudTime: { value: 0 },
    uCloudCentre: { value: new THREE.Vector2(32, 32) },
    uCloudSize: { value: 64 },
    uCloudY: { value: CLOUD_Y },
  };
  const extra = {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunCol: { value: new THREE.Color(1, 1, 1) },
    uSkyCol: { value: new THREE.Color(0.5, 0.6, 0.8) },
    uFade: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: false,
    fog: true,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...uniforms, ...extra },
    vertexShader: VERT,
    fragmentShader: FRAG,
  });
  Object.assign(mat.uniforms, uniforms, extra);
  const geo = new THREE.PlaneGeometry(900, 900, 1, 1).rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = CLOUD_Y;
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  mesh.name = 'envClouds';
  mesh.raycast = () => {}; // never pickable

  return {
    mesh,
    uniforms,
    setMapSize(size) {
      uniforms.uCloudCentre.value.set(size / 2, size / 2);
      uniforms.uCloudSize.value = size;
      mesh.position.set(size / 2, CLOUD_Y, size / 2);
    },
    update(t, sunDir, sunColor, sky, camY) {
      uniforms.uCloudTime.value = t;
      extra.uSunDir.value.copy(sunDir);
      extra.uSunCol.value.copy(sunColor);
      extra.uSkyCol.value.copy(sky);
      // Fade out when the camera gets close to (or below) the layer.
      const f = Math.min(1, Math.max(0, (camY - CLOUD_Y - 3) / 12));
      extra.uFade.value = f;
      mesh.visible = f > 0;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
