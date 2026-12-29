import * as THREE from 'three';
import { SMOOTH_HEIGHT_GLSL } from './heightField';
import type { TerrainUniforms } from './terrainLook';
import type { RenderSettings } from './settings';
import { computeShoreDistance, makeFoamTexture, makeWaterNormalTexture } from './oceanTextures';
import { makeSpectrum, WAVE_COUNT } from './oceanWaves';
import type { WaveSpectrum } from './oceanWaves';

/**
 * Ocean.
 *
 * Geometry: one camera-following grid (~300k vertices) whose spacing grows with distance from its
 * centre (0.22 units near the camera's focus, kilometres at the rim). The centre follows the point the
 * camera looks at, snapped to the inner spacing so near vertices don't swim.
 *
 * Waves: 12 Gerstner components around a wind direction (oceanWaves.ts). The vertex shader displaces
 * (per-vertex LOD drops waves shorter than ~4 grid cells); the fragment shader re-evaluates the same sum
 * at the undisplaced (Lagrangian) position for analytic normals and the Jacobian (whitecaps), with
 * per-pixel LOD from the pixel footprint so distant waves don't alias. Waves calm down over shallow water
 * (depth from the height field). Near the coast, shore-parallel breakers roll in along iso-lines of a
 * signed distance-to-shore field computed from the height field (oceanTextures.ts).
 *
 * Shading: three scrolling detail normal layers with Toksvig roughness (mip-filtered normal length) so
 * the sun glints stay sharp up close and blur into a sun path far away; Schlick Fresnel (F0 = 0.02);
 * GGX sun specular; planar reflection (mirrored camera, oblique clip plane at the water, reduced
 * resolution, small objects culled) distorted by the wave normals, or an analytic sky when off.
 * Refraction: when drawn into an off-screen target (the 'high' post pipeline), the opaque scene colour is
 * copied once at the moment the ocean draws and sampled with a normal-driven offset; otherwise the
 * water alpha-blends over the seabed. Beer-Lambert absorption along the refracted view path, an
 * in-scatter colour for deep water, sub-surface tint on crests facing the sun, caustics on the seabed.
 * Foam: waterline lapping, breaker lines with trailing foam, Jacobian whitecaps, all thresholded
 * against a Worley lace texture so they read as foam rather than blobs.
 */
export interface WaterUniforms extends TerrainUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSize: { value: number };
  /** Sun colour times intensity (linear). */
  uSunColor: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uZenith: { value: THREE.Color };
}

export type OceanSettings = Pick<RenderSettings, 'reflections' | 'reflectionScale' | 'waveHeight' | 'waveChoppiness' | 'waterClarity' | 'foam'>;

export interface Ocean {
  mesh: THREE.Mesh;
  uniforms: WaterUniforms;
  /** Tell the ocean the map size (tiles). The mesh itself follows the camera. */
  setMapSize(size: number): void;
  /** Render the planar reflection for `camera` (call before the main render). No-op when reflections are off. */
  renderReflection(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void;
  setReflections(on: boolean): void;
  /** Drawing-buffer size in pixels; the reflection target uses `reflectionScale` of it. */
  setSize(width: number, height: number): void;
  /** Apply the ocean subset of the render settings. Cheap; resizes the reflection target if needed. */
  applySettings(s: OceanSettings): void;
  /** Top-level scene objects whose name starts with one of these are skipped in the reflection pass. */
  reflectionCull: string[];
  dispose(): void;
}

/** Applies the ocean's render settings (see `Ocean.applySettings`). */
export function applyOceanSettings(ocean: Ocean, s: OceanSettings): void {
  ocean.applySettings(s);
}

/** Small or flat things that don't read in a rippled reflection; skipping them keeps the pass cheap. */
const DEFAULT_REFLECTION_CULL = ['veg-tuft', 'veg-flower', 'veg-bush', 'veg-rock', 'walkers-', 'props-field', 'props-small',
  'props-haystack', 'props-woodpile', 'props-barrels', 'props-well', 'props-cart', 'props-pen', 'props-bannerPole',
  'props-sheep', 'props-cow', 'vfx-'];

/** Grid: rings spaced s(r) = S0 + A r + B r^2 out to ~3.2 km (about 270 steps per half-side). */
const GRID_S0 = 0.22;
const GRID_A = 0.006;
const GRID_B = 0.00008;
const GRID_R = 3200;

function makeOceanGeometry(): THREE.BufferGeometry {
  const half: number[] = [0];
  let r = 0;
  while (r < GRID_R) {
    r += GRID_S0 + GRID_A * r + GRID_B * r * r;
    half.push(r);
  }
  const coord = [...half.slice(1).reverse().map((v) => -v), ...half];
  const spacing = coord.map((_, i) => {
    const a = coord[Math.max(0, i - 1)], b = coord[Math.min(coord.length - 1, i + 1)];
    return (b - a) / (i === 0 || i === coord.length - 1 ? 1 : 2);
  });
  const n = coord.length;
  const pos = new Float32Array(n * n * 3);
  const sp = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      pos[k * 3] = coord[i];
      pos[k * 3 + 2] = coord[j];
      sp[k] = Math.max(spacing[i], spacing[j]);
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      // Alternate the diagonal by quadrant so triangles stay symmetric around the centre.
      if ((i < n / 2) === (j < n / 2)) idx.set([a, c, d, a, d, b], k);
      else idx.set([a, c, b, b, c, d], k);
      k += 6;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSpacing', new THREE.BufferAttribute(sp, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), GRID_R * 1.5);
  return g;
}

const COMMON = /* glsl */ `
  #define NW ${WAVE_COUNT}
  uniform float uTime;
  uniform float uWaterY;
  uniform float uSize;
  uniform vec4 uWaveA[NW];
  uniform vec4 uWaveB[NW];
  uniform sampler2D uShoreTex;
  uniform float uWaveH;
  ${SMOOTH_HEIGHT_GLSL}
  vec2 hfUv(vec2 xz) { return (xz * uHf.x + 0.5) / uHf.y; }
  vec2 outside(vec2 xz) { return max(vec2(0.0), max(-xz, xz - uSize)); }
  float depthAt(vec2 xz) { return uWaterY - smoothHeight(xz) + length(outside(xz)) * 0.35; }
  float shoreAt(vec2 xz) { return texture2D(uShoreTex, hfUv(xz)).r + length(outside(xz)); }
  float waveAtten(float d) { return 0.1 + 0.9 * smoothstep(0.05, 2.2, d); }
  // Shore-parallel breakers: phase runs along the distance-to-shore field and moves shoreward.
  float surfPhase(vec2 p, float sd) {
    float warp = vnoise(p * 0.19) * 1.2 + vnoise(p * 0.77 + 3.1) * 0.3;
    return fract(sd * 0.75 + uTime * 0.21 + warp);
  }
  float surfEnv(float sd) { return smoothstep(0.0, 0.5, sd) * (1.0 - smoothstep(1.0, 3.4, sd)); }
  // Steep front (u -> 1), long back slope; continuous across the wrap.
  float surfShape(float u) { return u > 0.86 ? smoothstep(0.86, 1.0, u) : pow(1.0 - u / 0.86, 2.2); }
`;

const VERT = /* glsl */ `
  ${COMMON}
  attribute float aSpacing;
  uniform vec2 uGridOrigin;
  uniform mat4 uReflMatrix;
  varying vec3 vWorld;
  varying vec2 vP0;
  varying float vHeight;
  varying vec4 vReflCoord;
  varying float vViewDist;

  void main() {
    vec2 p = position.xz + uGridOrigin;
    float depth = depthAt(p);
    float sd = shoreAt(p);
    float att = waveAtten(depth);
    vec3 disp = vec3(0.0);
    for (int i = 0; i < NW; i++) {
      vec4 a = uWaveA[i];
      vec4 b = uWaveB[i];
      float lod = 1.0 - smoothstep(b.z * 0.16, b.z * 0.4, aSpacing);
      float th = a.z * dot(a.xy, p) - a.w * uTime + b.w;
      float w = att * lod;
      disp.xz += b.y * w * a.xy * cos(th);
      disp.y += b.x * w * sin(th);
    }
    float u = surfPhase(p, sd);
    disp.y += 0.06 * uWaveH * surfEnv(sd) * (surfShape(u) - 0.3) * (1.0 - smoothstep(0.5, 1.5, aSpacing));
    vec3 wp = vec3(p.x, uWaterY, p.y) + disp;
    vWorld = wp;
    vP0 = p;
    vHeight = disp.y;
    vReflCoord = uReflMatrix * vec4(wp, 1.0);
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    vViewDist = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  ${COMMON}
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform sampler2D uNormalMap;
  uniform sampler2D uFoamTex;
  uniform sampler2D uReflTex;
  uniform sampler2D uRefrTex;
  uniform float uReflOn;
  uniform float uRefrOn;
  uniform vec2 uInvRes;
  uniform vec2 uWind;
  uniform vec3 uAbsorb;
  uniform float uFoamAmt;
  uniform float uChop;
  uniform float uWavePeak;
  uniform vec3 fogColor;
  uniform float fogDensity;
  varying vec3 vWorld;
  varying vec2 vP0;
  varying float vHeight;
  varying vec4 vReflCoord;
  varying float vViewDist;

  vec3 skyColor(vec3 R) {
    float y = max(R.y, 0.0);
    return mix(uHorizon * 1.05, uZenith, smoothstep(0.0, 0.6, y));
  }
  float caustics(vec2 p, float t) {
    float a = texture2D(uFoamTex, p * 0.31 + vec2(t * 0.031, t * 0.017)).b;
    float b = texture2D(uFoamTex, vec2(p.y, -p.x) * 0.26 + vec2(-t * 0.022, t * 0.029) + 0.41).b;
    return a * b * 2.2 + (a + b) * 0.12;
  }
  float toksvig(vec3 n) {
    float l = clamp(length(n), 0.05, 1.0);
    return (1.0 - l) / l;
  }

  void main() {
    float t = uTime;
    vec2 p = vP0;
    vec3 toCam = cameraPosition - vWorld;
    float dist = length(toCam);
    vec3 V = toCam / dist;
    float depthRaw = depthAt(p);
    float depth = max(depthRaw, 0.0);
    float sd = shoreAt(p);
    float att = waveAtten(depth);

    // Analytic Gerstner normal + Jacobian at the Lagrangian position, filtered by pixel footprint.
    vec2 fw = fwidth(p);
    float foot = max(max(fw.x, fw.y), 1e-4);
    float sx = 0.0, sz = 0.0, sxz = 0.0, gx = 0.0, gz = 0.0, lost = 0.0;
    for (int i = 0; i < NW; i++) {
      vec4 a = uWaveA[i];
      vec4 b = uWaveB[i];
      float lod = 1.0 - smoothstep(b.z * 0.09, b.z * 0.3, foot);
      float th = a.z * dot(a.xy, p) - a.w * t + b.w;
      float s = sin(th), c = cos(th);
      float kA = a.z * b.x * att;
      float kH = a.z * b.y * att * s * lod;
      gx += a.x * kA * c * lod;
      gz += a.y * kA * c * lod;
      sx += a.x * a.x * kH;
      sz += a.y * a.y * kH;
      sxz += a.x * a.y * kH;
      lost += (1.0 - lod) * kA * kA * 0.5;
    }
    // Breakers: slope = d(height)/d(phase) * d(phase)/d(sd) * grad(sd).
    float u = surfPhase(p, sd);
    float env = surfEnv(sd);
    const float E = 0.25;
    vec2 sg = vec2(shoreAt(p + vec2(E, 0.0)) - shoreAt(p - vec2(E, 0.0)),
                   shoreAt(p + vec2(0.0, E)) - shoreAt(p - vec2(0.0, E))) / (2.0 * E);
    float dS = (surfShape(fract(u + 0.01)) - surfShape(fract(u - 0.01))) / 0.02;
    vec2 surfSlope = 0.06 * uWaveH * env * clamp(dS, -6.0, 6.0) * 0.75 * sg * (1.0 - smoothstep(0.03, 0.12, foot));
    gx += surfSlope.x;
    gz += surfSlope.y;
    vec3 Tx = vec3(1.0 - sx, gx, -sxz);
    vec3 Tz = vec3(-sxz, gz, 1.0 - sz);
    vec3 Ng = normalize(cross(Tz, Tx));
    float J = (1.0 - sx) * (1.0 - sz) - sxz * sxz;

    // Detail normals: three scrolling layers (one rotated to the wind), Toksvig roughness from mips.
    vec2 w = uWind;
    vec2 wq = vec2(-w.y, w.x);
    vec3 n1 = texture2D(uNormalMap, p * 0.12 + w * t * 0.014).xyz * 2.0 - 1.0;
    vec3 n2 = texture2D(uNormalMap, vec2(dot(p, w), dot(p, wq)) * 0.31 + vec2(t * 0.024, 0.37)).xyz * 2.0 - 1.0;
    vec3 n3 = texture2D(uNormalMap, p * 0.83 + vec2(-t * 0.034, t * 0.021)).xyz * 2.0 - 1.0;
    float wd = mix(0.35, 1.0, att);
    vec2 s1 = n1.xy / max(n1.z, 0.2);
    vec2 s2r = n2.xy / max(n2.z, 0.2);
    vec2 s2 = s2r.x * w + s2r.y * wq;
    vec2 s3 = n3.xy / max(n3.z, 0.2);
    vec2 ds = (s1 * 0.42 + s2 * 0.3 + s3 * 0.2) * wd;
    vec3 N = normalize(vec3(Ng.x / Ng.y + ds.x, 1.0, Ng.z / Ng.y + ds.y));
    float variance = (toksvig(n1) * 0.18 + toksvig(n2) * 0.09 + toksvig(n3) * 0.04) * wd * wd + lost;
    float a2 = clamp(0.0016 + 2.0 * variance, 0.0016, 0.3);

    float NdV = dot(N, V);
    if (NdV < 0.03) { N = normalize(N + V * (0.03 - NdV)); NdV = dot(N, V); }
    NdV = clamp(NdV, 0.03, 1.0);
    float F = 0.02 + 0.98 * pow(1.0 - NdV, 5.0);

    vec3 L = normalize(uSunDir);
    float sunUp = smoothstep(-0.02, 0.1, L.y);

    // Reflection: planar (distorted by the surface slope) or sky.
    vec3 R = reflect(-V, N);
    vec3 refl = skyColor(R);
    if (uReflOn > 0.5) {
      vec2 ruv = vReflCoord.xy / vReflCoord.w + (N.xz - Ng.xz * 0.5) * (0.05 / (1.0 + dist * 0.008));
      refl = texture2D(uReflTex, clamp(ruv, vec2(0.002), vec2(0.998))).rgb;
    }

    // Sun: GGX with height-correlated Smith visibility.
    vec3 H = normalize(L + V);
    float NdL = max(dot(N, L), 0.0);
    float NdH = max(dot(N, H), 0.0);
    float VdH = max(dot(V, H), 0.0);
    float dd = NdH * NdH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159 * dd * dd);
    float vis = 0.5 / (NdL * sqrt(NdV * NdV * (1.0 - a2) + a2) + NdV * sqrt(NdL * NdL * (1.0 - a2) + a2) + 1e-4);
    float Fs = 0.02 + 0.98 * pow(1.0 - VdH, 5.0);
    vec3 spec = min(uSunColor * D * vis * Fs * NdL * sunUp, vec3(40.0));

    // Water body: in-scattered light of deep water, brighter on faces turned to the sun.
    vec3 sunIrr = uSunColor * max(L.y, 0.0) * 0.3183;
    vec3 ambient = mix(uZenith, uHorizon, 0.4) * 0.9;
    float sunFacing = clamp(dot(N, L) / max(L.y, 0.2), 0.0, 2.0);
    vec3 light = sunIrr * (0.35 + 0.65 * sunFacing) + ambient * (0.7 + 0.3 * N.y);
    // In-scatter colour: turquoise over the shallow shelf, rich blue-teal offshore.
    vec3 deepAlb = mix(lin(vec3(0.12, 0.62, 0.6)) * 1.1, lin(vec3(0.035, 0.22, 0.36)) * 1.2, smoothstep(0.4, 3.0, depth));
    vec3 scatter = deepAlb * light;
    // Sub-surface tint: thin wave crests glow green-turquoise when the sun is behind or beside them.
    float crest = clamp(vHeight / uWavePeak, 0.0, 1.0);
    float back = pow(clamp(dot(-V, L) * 0.5 + 0.5, 0.0, 1.0), 2.0);
    scatter += lin(vec3(0.2, 0.8, 0.65)) * uSunColor * crest * crest * (0.03 + 0.12 * back) * sunUp * att;

    // Absorption along the refracted view ray (Beer-Lambert).
    vec3 Tr = refract(-V, N, 0.75);
    float cosT = max(-Tr.y, 0.3);
    // A small optical-depth floor keeps even the shallowest shelf tinted turquoise.
    vec3 Tv = exp(-uAbsorb * (depth + 0.3) / cosT) * (1.0 - 0.85 * smoothstep(1.2, 2.8, depth));
    vec2 bedP = p + Tr.xz / cosT * depth;
    float cau = caustics(bedP, t) * exp(-uAbsorb.g * depth * 2.0) * smoothstep(0.02, 0.3, depth) * sunUp;

    vec3 col;
    float alpha;
    if (uRefrOn > 0.5) {
      vec2 suv = gl_FragCoord.xy * uInvRes;
      vec2 off = (N.xz) * (0.03 * smoothstep(0.0, 0.7, depth) / (1.0 + dist * 0.015));
      vec3 bed = texture2D(uRefrTex, suv + off).rgb;
      bed *= (1.0 + cau * 0.8) * exp(-uAbsorb * depth * 0.5);
      vec3 under = bed * Tv + scatter * (1.0 - Tv);
      col = under * (1.0 - F) + refl * F + spec;
      alpha = 1.0;
    } else {
      float Tm = dot(Tv, vec3(0.25, 0.45, 0.3));
      float cover = 1.0 - Tm;
      col = scatter * (1.0 - Tv) * (1.0 - F) + refl * F + spec + sunIrr * cau * 0.12 * Tm;
      alpha = clamp(cover * (1.0 - F) + F, 0.0, 1.0);
    }

    // Foam: coverage fields thresholded against a Worley lace texture.
    vec2 drift = w * t * 0.03;
    float fn = texture2D(uFoamTex, p * 0.05 + vec2(t * 0.004, 0.0)).g;
    float lace = texture2D(uFoamTex, p * 0.36 + drift).r;
    float lace2 = texture2D(uFoamTex, p * 0.93 - drift * 1.7 + 0.3).r;
    float bub = texture2D(uFoamTex, p * 1.9 + drift * 0.5).a;
    float pat = clamp(lace * 0.5 + lace2 * 0.35 + bub * 0.3, 0.0, 1.0);
    // Waterline: lapping band that swells as each breaker arrives.
    float arrive = smoothstep(0.75, 1.0, surfPhase(p, 0.06));
    float cw = 1.0 - smoothstep(0.02, 0.3 + 0.45 * fn + 0.35 * arrive, sd);
    // Breaker lines with foam trailing seaward.
    float sf = u > 0.92 ? pow(smoothstep(0.92, 1.0, u), 1.5) : exp(-u * 5.0);
    float brk = smoothstep(0.2, 0.6, texture2D(uFoamTex, p * 0.06 + vec2(0.0, t * 0.005)).g + (1.0 - smoothstep(0.5, 1.6, sd)) * 0.45);
    float cs = sf * env * brk;
    // Whitecaps where the Gerstner surface compresses (Jacobian), stronger with choppiness.
    float cj = smoothstep(0.64, 0.4, J) * 0.9 * min(uChop, 1.5) * smoothstep(1.5, 3.0, depth);
    // Residual foam: lacy patches drifting in the surf zone between breakers.
    float res = (1.0 - smoothstep(0.3, 2.2 + 0.8 * fn, sd)) * smoothstep(0.35, 0.75, fn) * 0.55;
    float cov = clamp(max(max(cw, cs), res) + cj, 0.0, 1.0) * uFoamAmt;
    cov = min(cov, 1.0);
    float foam = smoothstep(1.0 - cov, 1.0 - cov + 0.28, pat) * smoothstep(0.0, 0.12, cov);
    foam *= 1.0 - smoothstep(0.08, 0.3, foot) * 0.5;
    vec3 foamCol = vec3(0.9, 0.94, 0.95) * (sunIrr * (0.55 + 0.45 * sunFacing) + ambient);
    col = mix(col, foamCol, foam);
    alpha = mix(alpha, 1.0, foam);

    // Aerial perspective (exp2 fog), premultiplied.
    float fogF = 1.0 - exp(-fogDensity * fogDensity * vViewDist * vViewDist);
    col = mix(col, fogColor, fogF);
    alpha = mix(alpha, 1.0, fogF);

    gl_FragColor = vec4(col, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

export function createOcean(hf: TerrainUniforms, waterY: number): Ocean {
  const normalMap = makeWaterNormalTexture();
  const foamTex = makeFoamTexture();
  const reflRT = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType });
  reflRT.texture.generateMipmaps = false;
  const reflMatrix = new THREE.Matrix4();
  let refrTex: THREE.FramebufferTexture | null = null;

  // Distance-to-shore field, rebuilt when the height texture changes.
  let shoreData = new Uint16Array(1);
  let shoreTex = new THREE.DataTexture(shoreData, 1, 1, THREE.RedFormat, THREE.HalfFloatType);
  let shoreSrc: THREE.Texture | null = null;
  let shoreVersion = -1;
  let shoreF = new Float32Array(1);
  let surfF = new Float32Array(1);

  const uniforms: WaterUniforms = {
    ...hf,
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
    uSize: { value: 64 },
    uSunColor: { value: new THREE.Color(3, 2.6, 2.2) },
    uHorizon: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uZenith: { value: new THREE.Color(0.15, 0.3, 0.6) },
  };
  const windAngle = 0.62;
  let spectrum: WaveSpectrum = makeSpectrum(null, windAngle, 1, 1);
  const extra = {
    uNormalMap: { value: normalMap },
    uFoamTex: { value: foamTex },
    uShoreTex: { value: shoreTex as THREE.Texture },
    uReflTex: { value: reflRT.texture as THREE.Texture },
    uReflOn: { value: 1 },
    uReflMatrix: { value: reflMatrix },
    uRefrTex: { value: reflRT.texture as THREE.Texture },
    uRefrOn: { value: 0 },
    uInvRes: { value: new THREE.Vector2(1, 1) },
    uGridOrigin: { value: new THREE.Vector2() },
    uWaveA: { value: spectrum.a },
    uWaveB: { value: spectrum.b },
    uWavePeak: { value: spectrum.peak },
    uWaveH: { value: 1 },
    uChop: { value: 1 },
    uWind: { value: new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle)) },
    uAbsorb: { value: new THREE.Vector3() },
    uFoamAmt: { value: 1 },
  };
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    premultipliedAlpha: true,
    depthWrite: true,
    fog: true,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...uniforms, ...extra },
    vertexShader: VERT,
    fragmentShader: FRAG,
  });
  // Keep shared uniform objects (height texture, sun) shared rather than cloned.
  Object.assign(mat.uniforms, uniforms, extra);

  const geo = makeOceanGeometry();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;

  function rebuildShore(): void {
    const src = hf.uHeightTex.value as THREE.DataTexture;
    const img = src.image as { data: Uint16Array | null; width: number; height: number } | undefined;
    if (!img?.data || img.width < 2) return;
    const w = img.width;
    if (shoreF.length !== w * w) {
      shoreF = new Float32Array(w * w);
      surfF = new Float32Array(w * w);
      shoreData = new Uint16Array(w * w);
      shoreTex.dispose();
      shoreTex = new THREE.DataTexture(shoreData, w, w, THREE.RedFormat, THREE.HalfFloatType);
      shoreTex.magFilter = shoreTex.minFilter = THREE.LinearFilter;
      shoreTex.wrapS = shoreTex.wrapT = THREE.ClampToEdgeWrapping;
      shoreTex.generateMipmaps = false;
      extra.uShoreTex.value = shoreTex;
    }
    const stride = img.data.length / (w * w);
    for (let i = 0; i < w * w; i++) surfF[i] = THREE.DataUtils.fromHalfFloat(img.data[i * stride]);
    computeShoreDistance(surfF, w, hf.uHf.value.x, waterY, shoreF);
    for (let i = 0; i < w * w; i++) shoreData[i] = THREE.DataUtils.toHalfFloat(shoreF[i]);
    shoreTex.needsUpdate = true;
  }

  // Per draw: follow the camera, refresh the shore field, grab the opaque scene for refraction.
  const camPos = new THREE.Vector3();
  const fwd = new THREE.Vector3();
  let refrAllowed = true;
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    const src = hf.uHeightTex.value;
    if (src !== shoreSrc || src.version !== shoreVersion) {
      shoreSrc = src;
      shoreVersion = src.version;
      rebuildShore();
    }
    camPos.setFromMatrixPosition(camera.matrixWorld);
    camera.getWorldDirection(fwd);
    const h = Math.max(1, camPos.y - waterY);
    const reach = Math.min(h * 2.2, 220);
    let fx: number, fz: number;
    if (fwd.y < -1e-3) {
      const tHit = Math.min(h / -fwd.y, reach / Math.max(1e-3, Math.hypot(fwd.x, fwd.z)));
      fx = camPos.x + fwd.x * tHit;
      fz = camPos.z + fwd.z * tHit;
    } else {
      const l = Math.max(1e-3, Math.hypot(fwd.x, fwd.z));
      fx = camPos.x + (fwd.x / l) * reach * 0.5;
      fz = camPos.z + (fwd.z / l) * reach * 0.5;
    }
    extra.uGridOrigin.value.set(Math.round(fx / GRID_S0) * GRID_S0, Math.round(fz / GRID_S0) * GRID_S0);

    const rt = renderer.getRenderTarget();
    const tex = rt?.texture;
    if (refrAllowed && rt && tex && rt.samples === 0 && tex.format === THREE.RGBAFormat && !(rt as THREE.WebGLCubeRenderTarget).isWebGLCubeRenderTarget) {
      if (!refrTex || refrTex.image.width !== rt.width || refrTex.image.height !== rt.height || refrTex.type !== tex.type) {
        refrTex?.dispose();
        refrTex = new THREE.FramebufferTexture(rt.width, rt.height);
        refrTex.type = tex.type;
        refrTex.minFilter = refrTex.magFilter = THREE.LinearFilter;
        extra.uRefrTex.value = refrTex;
      }
      renderer.copyFramebufferToTexture(refrTex);
      extra.uRefrOn.value = 1;
      extra.uInvRes.value.set(1 / rt.width, 1 / rt.height);
    } else {
      extra.uRefrOn.value = 0;
    }
  };

  let reflections = true;
  let reflScale = 0.5;
  let bufW = 1, bufH = 1;
  const reflectionCull = [...DEFAULT_REFLECTION_CULL];
  const hidden: THREE.Object3D[] = [];
  const reflCam = new THREE.PerspectiveCamera();
  const lookAt = new THREE.Vector3();
  const rot = new THREE.Matrix4();
  const up = new THREE.Vector3();
  const plane = new THREE.Plane();
  const planeN = new THREE.Vector3(0, 1, 0);
  const clip = new THREE.Vector4();
  const q = new THREE.Vector4();

  function resizeRefl(): void {
    reflRT.setSize(Math.max(1, Math.floor(bufW * reflScale)), Math.max(1, Math.floor(bufH * reflScale)));
  }

  function renderReflection(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (!reflections) return;
    camera.updateMatrixWorld();
    camPos.setFromMatrixPosition(camera.matrixWorld);
    if (camPos.y <= waterY + 0.05) return;
    // Mirror the camera in the plane y = waterY.
    rot.extractRotation(camera.matrixWorld);
    lookAt.set(0, 0, -1).applyMatrix4(rot).add(camPos);
    reflCam.position.set(camPos.x, 2 * waterY - camPos.y, camPos.z);
    lookAt.y = 2 * waterY - lookAt.y;
    up.set(0, 1, 0).applyMatrix4(rot);
    up.y = -up.y;
    reflCam.up.copy(up);
    reflCam.lookAt(lookAt);
    reflCam.far = camera.far;
    reflCam.updateMatrixWorld();
    reflCam.projectionMatrix.copy(camera.projectionMatrix);
    reflCam.projectionMatrix.elements[8] *= -1;
    reflCam.projectionMatrix.elements[12] *= -1;

    reflMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    reflMatrix.multiply(reflCam.projectionMatrix).multiply(reflCam.matrixWorldInverse);

    // Oblique near plane at the water surface (Lengyel), a little below it to hide seams at the waterline.
    plane.setFromNormalAndCoplanarPoint(planeN, lookAt.set(0, waterY - 0.08, 0));
    plane.applyMatrix4(reflCam.matrixWorldInverse);
    clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const pm = reflCam.projectionMatrix.elements;
    q.set((Math.sign(clip.x) + pm[8]) / pm[0], (Math.sign(clip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    pm[2] = clip.x;
    pm[6] = clip.y;
    pm[10] = clip.z + 1;
    pm[14] = clip.w;
    reflCam.projectionMatrixInverse.copy(reflCam.projectionMatrix).invert();

    // Skip small objects (grass, walkers, props) in the reflection.
    hidden.length = 0;
    for (const o of scene.children) {
      if (!o.visible || !o.name) continue;
      for (const pre of reflectionCull) {
        if (o.name.startsWith(pre)) {
          o.visible = false;
          hidden.push(o);
          break;
        }
      }
    }
    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    mesh.visible = false;
    renderer.setRenderTarget(reflRT);
    renderer.clear();
    renderer.render(scene, reflCam);
    mesh.visible = true;
    for (const o of hidden) o.visible = true;
    hidden.length = 0;
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadow;
  }

  function applySettings(s: OceanSettings): void {
    reflections = s.reflections;
    extra.uReflOn.value = s.reflections ? 1 : 0;
    const scale = THREE.MathUtils.clamp(s.reflectionScale, 0.25, 1);
    if (scale !== reflScale) {
      reflScale = scale;
      resizeRefl();
    }
    const height = THREE.MathUtils.clamp(s.waveHeight, 0, 2);
    const chop = THREE.MathUtils.clamp(s.waveChoppiness, 0, 2);
    spectrum = makeSpectrum(spectrum, windAngle, height, chop);
    extra.uWavePeak.value = spectrum.peak;
    extra.uWaveH.value = height;
    extra.uChop.value = chop;
    // Clarity 1 = very clear (long visibility), 0 = murky. Red absorbs fastest: turquoise shallows, teal deep.
    const murk = THREE.MathUtils.lerp(2.0, 0.6, THREE.MathUtils.clamp(s.waterClarity, 0, 1));
    extra.uAbsorb.value.set(2.2, 0.42, 0.3).multiplyScalar(murk);
    extra.uFoamAmt.value = THREE.MathUtils.clamp(s.foam, 0, 2);
  }
  applySettings({ reflections: true, reflectionScale: 0.5, waveHeight: 1, waveChoppiness: 1, waterClarity: 0.7, foam: 1 });

  return {
    mesh,
    uniforms,
    reflectionCull,
    setMapSize(size) {
      uniforms.uSize.value = size;
    },
    renderReflection,
    setReflections(on) {
      reflections = on;
      extra.uReflOn.value = on ? 1 : 0;
    },
    setSize(w, h) {
      bufW = w;
      bufH = h;
      resizeRefl();
    },
    applySettings,
    dispose() {
      geo.dispose();
      mat.dispose();
      normalMap.dispose();
      foamTex.dispose();
      shoreTex.dispose();
      reflRT.dispose();
      refrTex?.dispose();
      refrAllowed = false;
    },
  };
}
