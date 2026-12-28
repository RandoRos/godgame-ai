import * as THREE from 'three';
import { SMOOTH_HEIGHT_GLSL } from './heightField';
import type { TerrainUniforms } from './terrainLook';

/**
 * Ocean: one large, centre-weighted grid that reaches the horizon, with
 * - Gerstner vertex waves that calm down over shallow water,
 * - three scrolling layers of a procedurally generated tiling normal map,
 * - planar reflection (mirrored camera into a half-resolution target, 'high' only) or an
 *   analytic sky reflection ('low'),
 * - Schlick Fresnel, sharp + broad sun specular, depth-based absorption and scattering
 *   (turquoise shallows to deep blue), caustics in the shallows and depth-driven shore foam.
 * Depth comes from the smoothed terrain height texture (heightField.ts). Beyond the map edge the
 * depth keeps increasing so the open sea is uniformly deep: no seabed outline, no foam.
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

export interface Ocean {
  mesh: THREE.Mesh;
  uniforms: WaterUniforms;
  /** Re-centre and size the ocean for a map of `size` tiles. */
  setMapSize(size: number): void;
  /** Render the planar reflection for `camera` (call before the main render). No-op when disabled. */
  renderReflection(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void;
  setReflections(on: boolean): void;
  /** Drawing-buffer size in pixels; the reflection target uses half of it. */
  setSize(width: number, height: number): void;
  dispose(): void;
}

/** Tiling normal map: sum of wrapped value-noise octaves and a few integer-frequency swells. */
export function makeWaterNormalTexture(size = 256, seed = 7): THREE.DataTexture {
  let s = seed >>> 0;
  const rnd = (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const h = new Float32Array(size * size);
  const octave = (cells: number, amp: number): void => {
    const g = new Float32Array(cells * cells);
    for (let i = 0; i < g.length; i++) g[i] = rnd();
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * cells;
      const y0 = Math.floor(fy), ty = fy - y0;
      const uy = ty * ty * (3 - 2 * ty);
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * cells;
        const x0 = Math.floor(fx), tx = fx - x0;
        const ux = tx * tx * (3 - 2 * tx);
        const a = g[(y0 % cells) * cells + (x0 % cells)];
        const b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
        const c = g[((y0 + 1) % cells) * cells + (x0 % cells)];
        const d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
        h[y * size + x] += ((a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy) * amp;
      }
    }
  };
  octave(4, 1.0);
  octave(8, 0.5);
  octave(16, 0.28);
  octave(32, 0.14);
  octave(64, 0.06);
  // Directional ripples with integer frequencies so the texture still tiles.
  const swells: [number, number, number][] = [[3, 1, 0.35], [-2, 5, 0.22], [7, -4, 0.12], [-9, -6, 0.07]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (const [kx, ky, a] of swells) v += Math.sin(((kx * x + ky * y) / size) * Math.PI * 2 + kx) * a;
      h[y * size + x] += v;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const strength = 6.0;
  const at = (x: number, y: number): number => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((-dx / len * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((-dy / len * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Square grid centred on the origin whose spacing grows with distance: ~0.6 units over the map,
 * kilometres at the rim, so one mesh covers the island at detail and reaches the horizon.
 */
function makeOceanGeometry(halfSegs: number, inner: number, outer: number): THREE.BufferGeometry {
  const n = halfSegs * 2 + 1;
  const coord = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = (i - halfSegs) / halfSegs;
    const a = Math.abs(t);
    coord[i] = Math.sign(t) * (inner * a + (outer - inner) * a ** 5);
  }
  const pos = new Float32Array(n * n * 3);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pos.set([coord[i], 0, coord[j]], (j * n + i) * 3);
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx.set([a, c, b, b, c, d], k);
      k += 6;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), outer * 1.5);
  return g;
}

const VERT = /* glsl */ `
  uniform float uTime;
  uniform float uWaterY;
  uniform float uSize;
  uniform mat4 uReflMatrix;
  ${SMOOTH_HEIGHT_GLSL}
  varying vec3 vWorld;
  varying vec3 vWaveN;
  varying float vDepth;
  varying float vCrest;
  varying vec4 vReflCoord;
  varying float vViewDist;

  float depthAt(vec2 xz) {
    vec2 o = max(vec2(0.0), max(-xz, xz - uSize));
    return uWaterY - smoothHeight(xz) + length(o) * 0.35;
  }

  // One Gerstner wave: dir, wavelength, amplitude, steepness.
  void gerstner(vec2 dir, float len, float amp, float q, vec2 p, float t,
                inout vec3 disp, inout vec3 nrm, inout float crest) {
    float k = 6.2831853 / len;
    float c = sqrt(9.8 / k) * 0.55;
    float f = k * (dot(dir, p) - c * t);
    float cf = cos(f), sf = sin(f);
    disp.xz += q * amp * dir * cf;
    disp.y += amp * sf;
    nrm.xz -= dir * k * amp * cf;
    nrm.y -= q * k * amp * sf;
    crest += max(sf, 0.0) * amp;
  }

  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vec2 p = wp.xz;
    float depth = depthAt(p);
    // Waves build up away from the shore and fade out far from the island (sub-pixel there).
    float calm = smoothstep(0.3, 3.0, depth);
    float far = 1.0 - smoothstep(250.0, 900.0, length(p - vec2(uSize * 0.5)));
    float s = calm * far;
    vec3 disp = vec3(0.0);
    vec3 nrm = vec3(0.0, 1.0, 0.0);
    float crest = 0.0;
    gerstner(normalize(vec2(0.86, 0.5)), 11.0, 0.085 * s, 0.55, p, uTime, disp, nrm, crest);
    gerstner(normalize(vec2(0.3, 0.95)), 6.3, 0.05 * s, 0.6, p, uTime, disp, nrm, crest);
    gerstner(normalize(vec2(0.98, -0.2)), 3.7, 0.028 * s, 0.6, p, uTime, disp, nrm, crest);
    gerstner(normalize(vec2(-0.4, 0.92)), 2.3, 0.016 * s, 0.5, p, uTime, disp, nrm, crest);
    wp.xyz += disp;
    vWorld = wp.xyz;
    vWaveN = normalize(nrm);
    vDepth = depth;
    vCrest = crest / (0.18 + 1e-4) ;
    vReflCoord = uReflMatrix * wp;
    vec4 mv = viewMatrix * wp;
    vViewDist = -mv.z;
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uWaterY;
  uniform float uSize;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uHorizon;
  uniform vec3 uZenith;
  uniform sampler2D uNormalMap;
  uniform sampler2D uReflTex;
  uniform float uReflOn;
  uniform vec3 fogColor;
  uniform float fogDensity;
  ${SMOOTH_HEIGHT_GLSL}
  varying vec3 vWorld;
  varying vec3 vWaveN;
  varying float vDepth;
  varying float vCrest;
  varying vec4 vReflCoord;
  varying float vViewDist;

  vec3 nSample(vec2 uv) { return texture2D(uNormalMap, uv).xyz * 2.0 - 1.0; }

  float caustic(vec2 p, float t) {
    float a = 1.0 - abs(vnoise(p + vec2(t * 0.35, t * 0.2)) * 2.0 - 1.0);
    float b = 1.0 - abs(vnoise(p * 1.37 + vec2(-t * 0.3, t * 0.27) + 5.2) * 2.0 - 1.0);
    return pow(min(a, b), 7.0);
  }

  void main() {
    float t = uTime;
    vec3 toCam = cameraPosition - vWorld;
    float dist = length(toCam);
    vec3 V = toCam / dist;
    float depth = max(vDepth, 0.0);

    // Detail normals: three scrolling layers, flattened with distance to avoid sparkle noise.
    vec2 p = vWorld.xz;
    vec3 n1 = nSample(p * 0.045 + vec2(t * 0.006, t * 0.004));
    vec3 n2 = nSample(p * 0.13 + vec2(-t * 0.011, t * 0.014));
    vec3 n3 = nSample(p * 0.41 + vec2(t * 0.025, -t * 0.019));
    float detail = mix(0.8, 0.12, smoothstep(40.0, 260.0, dist)); // [landscape] calmer far sea, no glitter
    vec2 slope = (n1.xy * 0.45 + n2.xy * 0.32 + n3.xy * 0.15) * detail * mix(0.45, 1.0, smoothstep(0.0, 1.5, depth));
    vec3 N = normalize(vWaveN + vec3(slope.x, 0.0, slope.y));
    float NdV = dot(N, V);
    if (NdV < 0.02) { N = normalize(N + V * (0.02 - NdV)); NdV = dot(N, V); }

    // Fresnel (water F0 = 0.02).
    // Slightly boosted over physical water (0.02) so sky and island reflections read from above.
    float F = 0.025 + 0.975 * pow(1.0 - clamp(NdV, 0.0, 1.0), 5.0);

    // Reflection.
    vec3 R = reflect(-V, N);
    vec3 skyRefl = mix(uHorizon, uZenith, smoothstep(0.0, 0.7, max(R.y, 0.0)));
    vec3 refl = skyRefl;
    if (uReflOn > 0.5) {
      vec2 ruv = vReflCoord.xy / vReflCoord.w + N.xz * 0.025 * detail;
      refl = texture2D(uReflTex, clamp(ruv, vec2(0.001), vec2(0.999))).rgb;
    }
    // [landscape] Soft-compress bright reflections (sky, clouds) so open sea doesn't streak white.
    refl /= 1.0 + 0.9 * dot(refl, vec3(0.2126, 0.7152, 0.0722));

    // Lighting terms.
    vec3 L = normalize(uSunDir);
    float sunUp = smoothstep(-0.02, 0.12, L.y);
    vec3 ambient = mix(uZenith, uHorizon, 0.4) * 0.9;
    vec3 sunIrr = uSunColor * max(L.y, 0.0) * 0.3183;

    // Water body: scattering colour by depth (turquoise shallows -> deep blue).
    // [landscape] Coast proximity (wide-blurred height): turquoise hugs every coast, even at cliffs.
    float coast = coastHeight(p) - uWaterY;          // ~0 at the coast, -2 offshore
    float near = smoothstep(-1.7, -0.3, coast) * step(vDepth, 6.0);
    float dShallow = smoothstep(0.0, 1.4, depth) * (1.0 - near * 0.35);
    float dDeep = smoothstep(1.0, 3.2, depth) * (1.0 - near * 0.6);
    vec3 cShallow = lin(vec3(0.3, 0.86, 0.8));
    vec3 cMid = lin(vec3(0.08, 0.55, 0.62));
    vec3 cDeep = lin(vec3(0.03, 0.3, 0.4));
    vec3 albedo = mix(mix(cShallow, cMid, dShallow), cDeep, dDeep) * 1.7;
    // Wave faces turned toward the sun scatter more light; troughs facing away read darker.
    float sunFacing = clamp(dot(N, L) / max(L.y, 0.2), 0.0, 2.0);
    vec3 body = albedo * (sunIrr * (0.45 + 0.55 * sunFacing) + ambient * (0.75 + 0.25 * N.y));
    // Light scattering through wave crests.
    body += cShallow * 0.05 * vCrest * uSunColor * max(dot(V, -L) * 0.5 + 0.5, 0.0) * sunUp;

    // Transmission to the seabed (blended with what's behind).
    float T = exp(-(depth + 0.12) * 2.3); // [landscape] seabed visible but tinted turquoise

    // Caustics on the seabed seen through shallow water.
    float cau = caustic(p * 1.6, t) * smoothstep(0.02, 0.25, depth) * (1.0 - smoothstep(0.6, 1.6, depth));
    vec3 causticLight = uSunColor * 0.06 * cau * sunUp;

    // Sun specular: sharp glint + broad sheen.
    vec3 H = normalize(L + V);
    float NdH = max(dot(N, H), 0.0);
    float spec = (pow(NdH, 900.0) * 6.0 + pow(NdH, 90.0) * 0.6) * mix(1.0, 0.25, smoothstep(40.0, 200.0, dist));
    vec3 specCol = uSunColor * spec * sunUp * (0.25 + 0.75 * F) * 0.25;

    // [landscape] Surf: a bright lacy band at the waterline (also at cliff bases via the coast field)
    // plus breaking lines that roll in toward the shore and fade as they arrive.
    float fn = vnoise(p * 1.6 + vec2(t * 0.2, -t * 0.15));
    float lace = smoothstep(0.35, 0.75, vnoise(p * 5.5 + vec2(t * 0.35, t * 0.1)) * 0.6 + vnoise(p * 13.0 - vec2(t * 0.3, -t * 0.45)) * 0.4);
    float shore = 1.0 - smoothstep(0.0, 0.18 + 0.14 * fn, depth);
    float hug = smoothstep(-0.55 - 0.2 * fn, -0.1, coast) * step(vDepth, 4.0);
    float ph = coast * 7.0 - t * 0.9 + fn * 3.0;
    float band = smoothstep(0.55, 1.0, sin(ph)) * smoothstep(-1.3, -0.6, coast) * (1.0 - smoothstep(-0.25, 0.1, coast));
    float foam = clamp(max(shore, hug) * (0.6 + 0.4 * lace) + band * (0.35 + 0.65 * lace) * 0.85, 0.0, 1.0);
    foam *= step(vDepth, 3.0) * step(-0.05, vDepth);
    vec3 foamCol = vec3(0.92, 0.95, 0.96) * (sunIrr * (0.6 + 0.4 * N.y) + ambient);

    // Premultiplied composite: body and reflection cover the seabed by (1 - T), Fresnel and foam.
    float cover = 1.0 - T;
    vec3 col = body * cover * (1.0 - F) + refl * F + specCol + causticLight * T;
    float alpha = clamp(cover * (1.0 - F) + F, 0.0, 1.0);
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
  const reflRT = new THREE.WebGLRenderTarget(16, 16, { type: THREE.HalfFloatType, samples: 4 });
  reflRT.texture.generateMipmaps = false;
  const reflMatrix = new THREE.Matrix4();

  const uniforms: WaterUniforms = {
    ...hf,
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
    uSize: { value: 64 },
    uSunColor: { value: new THREE.Color(3, 2.6, 2.2) },
    uHorizon: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uZenith: { value: new THREE.Color(0.15, 0.3, 0.6) },
  };
  const extra = {
    uNormalMap: { value: normalMap },
    uReflTex: { value: reflRT.texture },
    uReflOn: { value: 1 },
    uReflMatrix: { value: reflMatrix },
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

  const geo = makeOceanGeometry(200, 105, 3200);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = waterY;
  mesh.renderOrder = 1;
  mesh.frustumCulled = false;

  let reflections = true;
  const reflCam = new THREE.PerspectiveCamera();
  const camPos = new THREE.Vector3();
  const lookAt = new THREE.Vector3();
  const rot = new THREE.Matrix4();
  const up = new THREE.Vector3();
  const plane = new THREE.Plane();
  const clip = new THREE.Vector4();
  const q = new THREE.Vector4();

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

    // Oblique near plane at the water surface (Lengyel), slightly below to hide seams.
    plane.set(new THREE.Vector3(0, 1, 0), -(waterY - 0.05));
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

    const prevTarget = renderer.getRenderTarget();
    const prevShadow = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    mesh.visible = false;
    renderer.setRenderTarget(reflRT);
    renderer.clear();
    renderer.render(scene, reflCam);
    mesh.visible = true;
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevShadow;
  }

  return {
    mesh,
    uniforms,
    setMapSize(size) {
      uniforms.uSize.value = size;
      mesh.position.set(size / 2, waterY, size / 2);
    },
    renderReflection,
    setReflections(on) {
      reflections = on;
      extra.uReflOn.value = on ? 1 : 0;
    },
    setSize(w, h) {
      reflRT.setSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
    },
    dispose() {
      geo.dispose();
      mat.dispose();
      normalMap.dispose();
      reflRT.dispose();
    },
  };
}
