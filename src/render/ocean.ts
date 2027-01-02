import * as THREE from 'three';
import { MeshBasicNodeMaterial, RenderTarget } from 'three/webgpu';
import type { WebGPURenderer, Node } from 'three/webgpu';
import {
  Fn, uniform, uniformArray, attribute, texture, reference, vec2, vec3, vec4, float,
  sin, cos, dot, cross, normalize, reflect, refract, mix, smoothstep, clamp, max, min, pow, exp, sqrt, log2,
  fract, length, fwidth, Loop, If, select, positionGeometry, positionLocal, positionWorld, positionView,
  cameraPosition, cameraViewMatrix, varying,
} from 'three/tsl';
import type { TerrainUniforms } from './terrainLook';
import type { RenderSettings } from './settings';
import type { CloudUniforms } from './envClouds';
import { DEFAULT_LOOK, seaWaterPalette, type LookSettings } from './look';
import { computeShoreDistance, makeFoamTexture, makeWaterNormalTexture } from './oceanTextures';
import { makeSpectrum, WAVE_COUNT } from './oceanWaves';
import type { WaveSpectrum } from './oceanWaves';
import { makeSkyCloudReflFn, sampleRefractedScene, type WaterViewport } from './waterViewport';

/**
 * TSL Gerstner Ocean (`MeshBasicNodeMaterial`) for WebGPURenderer + WebGL2 fallback.
 *
 * - Camera-following radial grid (~300k vertices) with spacing growing from 0.22 units to 3.2 km.
 * - 12 Gerstner wave components with per-vertex & per-pixel LOD, analytic Lagrangian normals,
 *   Jacobian whitecaps, shore-parallel breakers from signed distance-to-shore field, 3 scrolling
 *   detail normal layers with Toksvig roughness, Schlick Fresnel, GGX sun specular, planar reflection
 *   (mirrored camera + oblique clip plane), Beer-Lambert depth absorption, caustics, and Worley foam.
 */
export interface WaterUniforms extends TerrainUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSize: { value: number };
  /** Sun colour times intensity (linear). */
  uSunColor: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uZenith: { value: THREE.Color };
  /**
   * Estuary mask, one texel per tile (freshwaterField `estuaryMask`, written by rivers.ts): R = fresh share
   * (the sea fades out over inland channels and across river mouths), G = sea share (freshwater fades out).
   */
  uFreshMask: { value: THREE.Texture };
}

export type OceanSettings = Pick<RenderSettings, 'reflections' | 'reflectionScale' | 'waveHeight' | 'waveChoppiness' | 'waterClarity' | 'foam'> & {
  /** Screen-space refraction + scene-depth Beer-Lambert + 3D caustics (off on `low` preset). */
  refraction?: boolean;
  /** Subtle chromatic micro-dispersion on `ultra` preset. */
  dispersion?: boolean;
  /** Whether drifting clouds are visible in sky fallback reflections. */
  clouds?: boolean;
};

export interface OceanOptions {
  /** Shared opaque-scene colour & depth snapshots (reused by freshwater so only 1 copy runs per pass). */
  viewport?: WaterViewport;
  /** Drifting cloud uniforms for sky fallback reflections. */
  clouds?: CloudUniforms;
}

export interface Ocean {
  mesh: THREE.Mesh;
  uniforms: WaterUniforms;
  /** Tell the ocean the map size (tiles). The mesh itself follows the camera. */
  setMapSize(size: number): void;
  /** Sync camera-following grid origin and shore distance field before drawing. */
  updateCamera(camera: THREE.Camera): void;
  /** Render the planar reflection for `camera` (call before the main render). No-op when reflections are off. */
  renderReflection(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void;
  setReflections(on: boolean): void;
  /** Drawing-buffer size in pixels; the reflection target uses `reflectionScale` of it. */
  setSize(width: number, height: number): void;
  /** Apply the ocean subset of the render settings. Cheap; resizes the reflection target if needed. */
  applySettings(s: OceanSettings): void;
  /** Dev-only Look water colour override (shallow/deep/subsurface scatter + adaptive absorption, #83). */
  applyLook(look: Pick<LookSettings, 'seaWaterColor'>): void;
  /** Top-level scene objects whose name starts with one of these are skipped in the reflection pass. */
  reflectionCull: string[];
  dispose(): void;
}

export function applyOceanSettings(ocean: Ocean, s: OceanSettings): void {
  ocean.applySettings(s);
}

const DEFAULT_REFLECTION_CULL = ['veg-tuft', 'veg-flower', 'veg-bush', 'veg-rock', 'walkers-', 'props-field', 'props-small',
  'props-haystack', 'props-woodpile', 'props-barrels', 'props-well', 'props-cart', 'props-pen', 'props-bannerPole',
  'props-sheep', 'props-cow', 'vfx-', 'rivers', 'river-falls', 'river-mist', 'river-rocks'];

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
    const z = coord[j], sz = spacing[j];
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      pos[k * 3] = coord[i];
      pos[k * 3 + 2] = z;
      sp[k] = Math.max(spacing[i], sz);
    }
  }
  const idx = new Uint32Array((n - 1) * (n - 1) * 6);
  let k = 0;
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[k++] = a; idx[k++] = c; idx[k++] = b;
      idx[k++] = b; idx[k++] = c; idx[k++] = d;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aSpacing', new THREE.BufferAttribute(sp, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), GRID_R * 2);
  return g;
}

export function createOcean(hf: TerrainUniforms, waterY: number, opts: OceanOptions = {}): Ocean {
  const normalMap = makeWaterNormalTexture();
  const foamTex = makeFoamTexture();
  const reflRT = new RenderTarget(16, 16, { type: THREE.HalfFloatType });
  reflRT.texture.generateMipmaps = false;
  reflRT.texture.name = 'Ocean / Reflection'; // perf harness classifies passes by target name

  // Distance-to-shore field, rebuilt when the height texture changes.
  let shoreData = new Uint16Array(1);
  let shoreTex = new THREE.DataTexture(shoreData, 1, 1, THREE.RedFormat, THREE.HalfFloatType);
  let shoreSrc: THREE.Texture | null = null;
  let shoreVersion = -1;
  let shoreF = new Float32Array(1);
  let surfF = new Float32Array(1);
  const emptyMask = new THREE.DataTexture(new Uint16Array([0, 0]), 1, 1, THREE.RGFormat, THREE.HalfFloatType);
  emptyMask.needsUpdate = true;

  const uniforms: WaterUniforms = {
    ...hf,
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.5, 0.5) },
    uSize: { value: 64 },
    uSunColor: { value: new THREE.Color(3, 2.6, 2.2) },
    uHorizon: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uZenith: { value: new THREE.Color(0.15, 0.3, 0.6) },
    uFreshMask: { value: emptyMask },
  };

  const windAngle = 0.62;
  let spectrum: WaveSpectrum = makeSpectrum(null, windAngle, 1, 1);

  // TSL uniforms synced from `uniforms` & settings.
  const uTime = reference('value', 'float', uniforms.uTime);
  const uSunDir = reference('value', 'vec3', uniforms.uSunDir);
  const uSize = reference('value', 'float', uniforms.uSize);
  const uSunColor = reference('value', 'color', uniforms.uSunColor);
  const uHorizon = reference('value', 'color', uniforms.uHorizon);
  const uZenith = reference('value', 'color', uniforms.uZenith);
  const uHf = reference('value', 'vec2', uniforms.uHf);
  const uWaterY = reference('value', 'float', uniforms.uWaterY);

  const uReflOn = uniform(1);
  const uCloudsOn = uniform(1);
  const uReflMatrix = uniform(new THREE.Matrix4());
  const uGridOrigin = uniform(new THREE.Vector2());
  const uWaveA = uniformArray(spectrum.a, 'vec4');
  const uWaveB = uniformArray(spectrum.b, 'vec4');
  const uWavePeak = uniform(spectrum.peak);
  const uWaveH = uniform(1);
  const uChop = uniform(1);
  const uWind = uniform(new THREE.Vector2(Math.cos(windAngle), Math.sin(windAngle)));
  const defaultSeaPal = seaWaterPalette(DEFAULT_LOOK.seaWaterColor);
  const absorbBase = new THREE.Vector3(...defaultSeaPal.absorb);
  let curClarity = 0.7;
  const uAbsorb = uniform(absorbBase.clone());
  const syncAbsorb = (): void => {
    const murk = THREE.MathUtils.lerp(2.0, 0.6, THREE.MathUtils.clamp(curClarity, 0, 1));
    uAbsorb.value.copy(absorbBase).multiplyScalar(murk);
  };
  const uShallowCol = uniform(new THREE.Vector3(...defaultSeaPal.shallow));
  const uDeepCol = uniform(new THREE.Vector3(...defaultSeaPal.deep));
  const uSubsurfaceCol = uniform(new THREE.Vector3(...defaultSeaPal.subsurface));
  const uFoamAmt = uniform(1);

  const heightTexNode = texture(hf.uHeightTex.value);
  const shoreTexNode = texture(shoreTex);
  const normalMapNode = texture(normalMap);
  const foamTexNode = texture(foamTex);
  const reflTexNode = texture(reflRT.texture);
  const freshMaskNode = texture(emptyMask);
  const skyCloudRefl = makeSkyCloudReflFn(
    uHorizon as unknown as Node<'vec3'>,
    uZenith as unknown as Node<'vec3'>,
    uSunColor as unknown as Node<'vec3'>,
    uSunDir,
    uCloudsOn,
    foamTexNode,
    opts.clouds,
  );

  // Shared helper functions in TSL.
  const hfUv = (p: Node<'vec2'>) => p.mul(uHf.x).add(0.5).div(uHf.y);
  const inMap = (p: Node<'vec2'>) => {
    const e = min(min(p.x, p.y), min(uSize.sub(p.x), uSize.sub(p.y)));
    return smoothstep(-1.5, 1.5, e);
  };
  const depthAt = (p: Node<'vec2'>) => {
    const h = heightTexNode.sample(hfUv(p)).r;
    return mix(float(5.0), uWaterY.sub(h), inMap(p));
  };
  const shoreAt = (p: Node<'vec2'>) => {
    const s = shoreTexNode.sample(hfUv(p)).r;
    return mix(float(12.0), s, inMap(p));
  };
  const waveAtten = (depth: Node<'float'>) => smoothstep(0.05, 2.4, depth);
  const surfEnv = (sd: Node<'float'>) =>
    smoothstep(0.0, 0.35, sd).mul(float(1.0).sub(smoothstep(1.8, 4.5, sd)));
  const surfPhase = (p: Node<'vec2'>, sd: Node<'float'>) => {
    const w = sin(p.x.mul(0.27).add(p.y.mul(0.19))).mul(0.14).add(sin(p.x.mul(-0.13).add(p.y.mul(0.31))).mul(0.1));
    return fract(sd.mul(0.58).add(uTime.mul(0.24)).add(w));
  };
  const surfShape = (u: Node<'float'>) =>
    select(u.greaterThan(0.86), smoothstep(0.86, 1.0, u), pow(float(1.0).sub(u.div(0.86)), 2.2));

  // Vertex displacement: Gerstner sum + shore breakers (uses unmodified `positionGeometry` so
  // `uGridOrigin` is applied exactly once and not doubled when `positionNode` updates `positionLocal`).
  const aSpacing = attribute('aSpacing', 'float');
  const displaced = Fn(() => {
    const p = positionGeometry.xz.add(uGridOrigin);
    const depth = depthAt(p);
    const sd = shoreAt(p);
    const att = waveAtten(depth);
    const disp = vec3(0.0).toVar();
    Loop(WAVE_COUNT, ({ i }) => {
      const a = uWaveA.element(i) as unknown as Node<'vec4'>;
      const b = uWaveB.element(i) as unknown as Node<'vec4'>;
      const lod = float(1.0).sub(smoothstep(b.z.mul(0.16), b.z.mul(0.4), aSpacing));
      const th = a.z.mul(dot(a.xy, p)).sub(a.w.mul(uTime)).add(b.w);
      const w = att.mul(lod);
      disp.x.addAssign(b.y.mul(w).mul(a.x).mul(cos(th)));
      disp.z.addAssign(b.y.mul(w).mul(a.y).mul(cos(th)));
      disp.y.addAssign(b.x.mul(w).mul(sin(th)));
    });
    const u = surfPhase(p, sd);
    disp.y.addAssign(
      float(0.06).mul(uWaveH).mul(surfEnv(sd)).mul(surfShape(u).sub(0.3)).mul(float(1.0).sub(smoothstep(0.5, 1.5, aSpacing))),
    );
    const freshAtten = float(1.0).sub(freshMaskNode.sample(p.div(uSize)).r.mul(inMap(p)));
    disp.mulAssign(freshAtten);
    return vec3(p.x.add(disp.x), uWaterY.add(disp.y), p.y.add(disp.z));
  })();

  const vP0 = varying(positionGeometry.xz.add(uGridOrigin), 'vOceanP0');
  const vReflCoord = varying(uReflMatrix.mul(vec4(positionLocal, 1.0)), 'vOceanRefl');

  const buildWaterFrag = (refractOn: boolean, dispersionOn: boolean) => Fn(() => {
    const t = uTime;
    const p = vP0;
    const toCam = cameraPosition.sub(positionWorld);
    const dist = length(toCam);
    const V = toCam.div(max(dist, 1e-4));
    const vHeight = positionWorld.y.sub(uWaterY);
    const inMapVal = inMap(p);
    const depthRaw = mix(float(5.0), uWaterY.sub(heightTexNode.sample(hfUv(p)).r), inMapVal);
    const depth = max(depthRaw, 0.0);
    const sd = mix(float(12.0), shoreTexNode.sample(hfUv(p)).r, inMapVal);
    const att = waveAtten(depth);

    const fw = fwidth(p);
    const foot = max(max(fw.x, fw.y), 1e-4);
    const sx = float(0.0).toVar();
    const sz = float(0.0).toVar();
    const sxz = float(0.0).toVar();
    const gx = float(0.0).toVar();
    const gz = float(0.0).toVar();
    const lost = float(0.0).toVar();

    Loop(WAVE_COUNT, ({ i }) => {
      const a = uWaveA.element(i) as unknown as Node<'vec4'>;
      const b = uWaveB.element(i) as unknown as Node<'vec4'>;
      const lod = float(1.0).sub(smoothstep(b.z.mul(0.09), b.z.mul(0.3), foot));
      const th = a.z.mul(dot(a.xy, p)).sub(a.w.mul(t)).add(b.w);
      const s = sin(th);
      const c = cos(th);
      const kA = a.z.mul(b.x).mul(att);
      const kH = a.z.mul(b.y).mul(att).mul(s).mul(lod);
      gx.addAssign(a.x.mul(kA).mul(c).mul(lod));
      gz.addAssign(a.y.mul(kA).mul(c).mul(lod));
      sx.addAssign(a.x.mul(a.x).mul(kH));
      sz.addAssign(a.y.mul(a.y).mul(kH));
      sxz.addAssign(a.x.mul(a.y).mul(kH));
      lost.addAssign(float(1.0).sub(lod).mul(kA).mul(kA).mul(0.5));
    });

    // Shore breakers slope (only near coasts where surfEnv > 0; skips 4 texture fetches on ~85% deep sea).
    const u = surfPhase(p, sd);
    const env = surfEnv(sd);
    If(sd.lessThan(4.6).and(inMapVal.greaterThan(0.01)), () => {
      const E = float(0.25);
      const z0 = float(0);
      const sR = mix(float(12.0), shoreTexNode.sample(hfUv(p.add(vec2(E, 0.0)))).level(z0).r, inMapVal);
      const sL = mix(float(12.0), shoreTexNode.sample(hfUv(p.sub(vec2(E, 0.0)))).level(z0).r, inMapVal);
      const sU = mix(float(12.0), shoreTexNode.sample(hfUv(p.add(vec2(0.0, E)))).level(z0).r, inMapVal);
      const sD = mix(float(12.0), shoreTexNode.sample(hfUv(p.sub(vec2(0.0, E)))).level(z0).r, inMapVal);
      const sg = vec2(sR.sub(sL), sU.sub(sD)).div(E.mul(2.0));
      const dS = surfShape(fract(u.add(0.01))).sub(surfShape(fract(u.sub(0.01)))).div(0.02);
      const surfSlope = sg.mul(float(0.06).mul(uWaveH).mul(env).mul(clamp(dS, -6.0, 6.0)).mul(0.75).mul(float(1.0).sub(smoothstep(0.03, 0.12, foot))));
      gx.addAssign(surfSlope.x);
      gz.addAssign(surfSlope.y);
    });

    const Tx = vec3(float(1.0).sub(sx), gx, sxz.negate());
    const Tz = vec3(sxz.negate(), gz, float(1.0).sub(sz));
    const Ng = normalize(cross(Tz, Tx));
    const J = float(1.0).sub(sx).mul(float(1.0).sub(sz)).sub(sxz.mul(sxz));

    // Three scrolling detail normal layers + Toksvig roughness.
    const w = uWind;
    const wq = vec2(w.y.negate(), w.x);
    const n1 = normalMapNode.sample(p.mul(0.12).add(w.mul(t.mul(0.014)))).xyz.mul(2.0).sub(1.0);
    const n2 = normalMapNode.sample(vec2(dot(p, w), dot(p, wq)).mul(0.31).add(vec2(t.mul(0.024), 0.37))).xyz.mul(2.0).sub(1.0);
    const n3 = normalMapNode.sample(p.mul(0.83).add(vec2(t.mul(-0.034), t.mul(0.021)))).xyz.mul(2.0).sub(1.0);
    const wd = mix(0.35, 1.0, att);
    const s1 = n1.xy.div(max(n1.z, 0.2));
    const s2r = n2.xy.div(max(n2.z, 0.2));
    const s2 = w.mul(s2r.x).add(wq.mul(s2r.y));
    const s3 = n3.xy.div(max(n3.z, 0.2));
    const ds = s1.mul(0.42).add(s2.mul(0.3)).add(s3.mul(0.2)).mul(wd);
    const N = normalize(vec3(Ng.x.div(max(Ng.y, 0.1)).add(ds.x), 1.0, Ng.z.div(max(Ng.y, 0.1)).add(ds.y))).toVar();

    const toksvig = (n: Node<'vec3'>) => {
      const l = clamp(length(n), 0.05, 1.0);
      return float(1.0).sub(l).div(l);
    };
    const variance = toksvig(n1).mul(0.18).add(toksvig(n2).mul(0.09)).add(toksvig(n3).mul(0.04)).mul(wd).mul(wd).add(lost);
    const a2 = clamp(float(0.0016).add(variance.mul(2.0)), 0.0016, 0.3);

    const NdVRaw = dot(N, V).toVar();
    If(NdVRaw.lessThan(0.03), () => {
      N.assign(normalize(N.add(V.mul(float(0.03).sub(NdVRaw)))));
      NdVRaw.assign(dot(N, V));
    });
    const NdV = clamp(NdVRaw, 0.03, 1.0);
    const F = float(0.02).add(pow(float(1.0).sub(NdV), 5.0).mul(0.98));

    const L = normalize(uSunDir);
    const sunUp = smoothstep(-0.02, 0.1, L.y);

    // Reflection: planar (distorted by slope) OR analytic sky + drifting clouds.
    // Uniform branch avoids evaluating multi-octave cloud noise on every ocean pixel when planar reflections are ON.
    const refl = vec3(0.0).toVar();
    If(uReflOn.greaterThan(0.5), () => {
      const ruv = clamp(
        vReflCoord.xy.div(max(vReflCoord.w, 1e-4)).add(N.xz.sub(Ng.xz.mul(0.5)).mul(float(0.05).div(float(1.0).add(dist.mul(0.008))))),
        vec2(0.002), vec2(0.998),
      );
      refl.assign(reflTexNode.sample(ruv).level(float(0)).rgb);
    }).Else(() => {
      const R = reflect(V.negate(), N);
      refl.assign(skyCloudRefl(positionWorld, R));
    });

    // GGX sun specular.
    const H = normalize(L.add(V));
    const NdL = max(dot(N, L), 0.0);
    const NdH = max(dot(N, H), 0.0);
    const VdH = max(dot(V, H), 0.0);
    const dd = NdH.mul(NdH).mul(a2.sub(1.0)).add(1.0);
    const D = a2.div(float(3.14159).mul(dd).mul(dd));
    const vis = float(0.5).div(
      NdL.mul(sqrt(NdV.mul(NdV).mul(float(1.0).sub(a2)).add(a2)))
        .add(NdV.mul(sqrt(NdL.mul(NdL).mul(float(1.0).sub(a2)).add(a2))))
        .add(1e-4),
    );
    const Fs = float(0.02).add(pow(float(1.0).sub(VdH), 5.0).mul(0.98));
    const spec = min(uSunColor.mul(D).mul(vis).mul(Fs).mul(NdL).mul(sunUp), vec3(40.0));

    // Shared lighting terms & wave-crest subsurface glow.
    const sunIrr = uSunColor.mul(max(L.y, 0.0)).mul(0.3183);
    const ambient = mix(uZenith, uHorizon, 0.4).mul(0.9);
    const sunFacing = clamp(dot(N, L).div(max(L.y, 0.2)), 0.0, 2.0);
    const light = sunIrr.mul(float(0.35).add(sunFacing.mul(0.65))).add(ambient.mul(float(0.7).add(N.y.mul(0.3))));
    const crest = clamp(vHeight.div(max(uWavePeak, 1e-4)), 0.0, 1.0);
    const back = pow(clamp(dot(V.negate(), L).mul(0.5).add(0.5), 0.0, 1.0), 2.0);
    const sss = uSubsurfaceCol.mul(uSunColor).mul(crest).mul(crest).mul(float(0.03).add(back.mul(0.12))).mul(sunUp).mul(att);

    // Calmer natural coastal jade-teal shallow palette (avoids electric/neon cyan in shallow strips).
    const jadeShallow = mix(uShallowCol.mul(vec3(1.12, 0.8, 0.7)), uDeepCol, 0.24);
    const foamCol = vec3(0.9, 0.94, 0.95).mul(sunIrr.mul(float(0.55).add(sunFacing.mul(0.45))).add(ambient));
    const freshShare = freshMaskNode.sample(p.div(uSize)).r.mul(inMapVal);
    const cj = smoothstep(0.64, 0.4, J).mul(0.9).mul(min(uChop, 1.5)).mul(smoothstep(1.5, 3.0, depth));

    const Tr = refract(V.negate(), N, 0.75);
    const cosT = max(Tr.y.negate(), 0.32);

    if (refractOn && opts.viewport) {
      // Default to deep open-ocean body colour; skip refraction + depth + 3D caustics on ~85% deep sea pixels!
      const underwater = uDeepCol.mul(light).add(sss).toVar();
      const objContact = float(0.0).toVar();
      const edgeAlpha = float(1.0).toVar();
      const nearCoast = depth.lessThan(4.2).and(inMapVal.greaterThan(0.01));

      If(nearCoast, () => {
        const fragZ = positionView.z.negate();
        const nView = cameraViewMatrix.mul(vec4(N.x, 0.0, N.z, 0.0)).xy;
        const refractOff = vec2(nView.x, nView.y.negate())
          .mul(float(0.032).mul(float(1.0).sub(F)).div(float(1.0).add(dist.mul(0.024))));
        const refr = sampleRefractedScene(opts.viewport!, refractOff, fragZ, dispersionOn);
        const optDepth = refr.rayDepth;
        const vDepth = refr.vertDepth;
        const depthTint = select(refr.isBg, depth, vDepth);

        // Luminous crystal-aqua tint in 0.05..0.8 shallows transitioning smoothly into coastal jade-teal & deep ocean.
        const crystalShallow = jadeShallow.mul(mix(vec3(1.12, 1.18, 1.14), vec3(1.0), smoothstep(0.12, 1.2, depthTint)));
        const deepAlb = mix(crystalShallow, uDeepCol, smoothstep(0.24, 2.9, depthTint));
        const scatter = deepAlb.mul(light).add(sss);

        // Sun-projected 3D caustics crisp in 0.04..1.0 shallows & sandbars, fading cleanly past vDepth ~ 1.25
        // so mid/deep ocean wave troughs stay clean, deep, and glassy without stippling.
        const cauProj = refr.bedWorld.xz.sub(L.xz.div(max(L.y, 0.25)).mul(refr.bedWorld.y));
        const cauLod = clamp(log2(max(foot.mul(80.0), 1.0)), 0.0, 3.0);
        const cauA = foamTexNode.sample(cauProj.mul(0.34).add(vec2(t.mul(0.032), t.mul(0.018)))).level(cauLod).b;
        const cauB = foamTexNode.sample(vec2(cauProj.y, cauProj.x.negate()).mul(0.27).add(vec2(t.mul(-0.024), t.mul(0.031))).add(0.41)).level(cauLod).b;
        const cauFade = exp(vDepth.mul(-2.2))
          .mul(smoothstep(0.02, 0.1, vDepth))
          .mul(smoothstep(1.35, 0.35, vDepth))
          .mul(smoothstep(0.2, 0.58, NdV))
          .mul(smoothstep(44.0, 14.0, dist))
          .mul(sunUp).mul(smoothstep(0.06, 0.3, L.y))
          .mul(select(refr.isBg, float(0.0), float(1.0)));
        const cau = cauA.mul(cauB).mul(2.8).add(cauA.add(cauB).mul(0.1)).mul(cauFade);

        // Apply caustics to the underwater scene BEFORE RGB Beer-Lambert absorption so they tint with depth.
        const litScene = refr.sceneCol.add(sunIrr.mul(cau).mul(refr.sceneCol.mul(0.82).add(0.16)).mul(0.75));
        // Natural red-first Beer-Lambert absorption with a gentle shallow optical bridge so 10-40 cm
        // sandbars read as sparkling crystal-aqua and transition seamlessly over shelf drop-offs.
        const smoothDepth = optDepth.add(smoothstep(0.02, 0.55, optDepth).mul(0.22));
        const pathLen = smoothDepth.add(0.1).mul(mix(float(0.84), float(1.0), cosT));
        const coastFade = float(1.0).sub(smoothstep(2.9, 4.15, depth));
        const Tv = exp(uAbsorb.negate().mul(pathLen)).mul(select(refr.isBg, float(0.0), coastFade));
        underwater.assign(litScene.mul(Tv).add(scatter.mul(float(1.0).sub(Tv))));

        // Scene-depth object-contact foam around submerged rocks, coastal islets & cliff walls.
        const arriveObj = smoothstep(0.75, 1.0, surfPhase(p, float(0.06)));
        objContact.assign(
          float(1.0).sub(smoothstep(0.015, float(0.22).add(arriveObj.mul(0.14)), refr.rayDepth0))
            .mul(select(refr.isBg, float(0.0), float(1.0))),
        );
        edgeAlpha.assign(select(refr.isBg, float(1.0), smoothstep(0.0, 0.055, refr.rayDepth0)));
      });

      // Foam evaluation gated on coastal surf, whitecaps, or object contact (skips 5 texture fetches on ~80% calm deep sea).
      const foam = float(0.0).toVar();
      const needFoam = sd.lessThan(4.6).or(cj.greaterThan(0.01)).or(objContact.greaterThan(0.01));
      If(needFoam, () => {
        const fLod = clamp(log2(max(foot.mul(96.0), 1.0)), 0.0, 4.0);
        const drift = w.mul(t.mul(0.03));
        const fn = foamTexNode.sample(p.mul(0.05).add(vec2(t.mul(0.004), 0.0))).level(fLod).g;
        const lace = foamTexNode.sample(p.mul(0.36).add(drift)).level(fLod).r;
        const lace2 = foamTexNode.sample(p.mul(0.93).sub(drift.mul(1.7)).add(0.3)).level(fLod).r;
        const bub = foamTexNode.sample(p.mul(1.9).add(drift.mul(0.5))).level(fLod).a;
        const pat = clamp(lace.mul(0.5).add(lace2.mul(0.35)).add(bub.mul(0.3)), 0.0, 1.0);
        const arrive = smoothstep(0.75, 1.0, surfPhase(p, float(0.06)));
        // Organic frothy breakup right up to cliff/beach edges so shallow surf never reads as a solid white wall.
        const shoreBreak = mix(0.42, 0.88, smoothstep(0.18, 0.78, fn.mul(0.6).add(lace.mul(0.5))));
        const cwShore = float(1.0).sub(smoothstep(0.0, float(0.24).add(fn.mul(0.36)).add(arrive.mul(0.28)), sd)).mul(shoreBreak);
        const sf = select(u.greaterThan(0.92), pow(smoothstep(0.92, 1.0, u), 1.5), exp(u.mul(-5.0)));
        const brk = smoothstep(0.2, 0.6, foamTexNode.sample(p.mul(0.06).add(vec2(0.0, t.mul(0.005)))).level(fLod).g.add(float(1.0).sub(smoothstep(0.5, 1.6, sd)).mul(0.45)));
        const cs = sf.mul(env).mul(brk);
        const res = float(1.0).sub(smoothstep(0.3, float(2.2).add(fn.mul(0.8)), sd)).mul(smoothstep(0.35, 0.75, fn)).mul(0.48);
        const cw = max(cwShore, objContact.mul(shoreBreak).mul(0.85));
        const cov = min(clamp(max(max(cw, cs), res).add(cj), 0.0, 1.0).mul(uFoamAmt), 1.0);
        // Keep a floor of 0.16 on the pattern threshold so surf retains lacy translucent holes even at peak coverage.
        const loEdge = max(float(1.0).sub(cov), float(0.16));
        foam.assign(
          smoothstep(loEdge, loEdge.add(0.3), pat)
            .mul(smoothstep(0.0, 0.12, cov))
            .mul(float(1.0).sub(smoothstep(0.08, 0.3, foot).mul(0.5))),
        );
      });

      const col = mix(mix(underwater, refl, F).add(spec), foamCol, foam);
      // Soft feather only over the very thin 0..5 cm shoreline edge; stay 1.0 across estuary mouths
      // (fading out only well inland) so freshwater cross-fades cleanly over the sea with zero seam.
      const inlandFade = float(1.0).sub(smoothstep(0.65, 0.98, freshShare));
      return vec4(col, edgeAlpha.mul(inlandFade));
    }

    // Fast fallback (`low` preset): heightfield Beer-Lambert + scalar alpha (zero framebuffer copy).
    const drift = w.mul(t.mul(0.03));
    const fn = foamTexNode.sample(p.mul(0.05).add(vec2(t.mul(0.004), 0.0))).g;
    const lace = foamTexNode.sample(p.mul(0.36).add(drift)).r;
    const lace2 = foamTexNode.sample(p.mul(0.93).sub(drift.mul(1.7)).add(0.3)).r;
    const bub = foamTexNode.sample(p.mul(1.9).add(drift.mul(0.5))).a;
    const pat = clamp(lace.mul(0.5).add(lace2.mul(0.35)).add(bub.mul(0.3)), 0.0, 1.0);
    const arrive = smoothstep(0.75, 1.0, surfPhase(p, float(0.06)));
    const cwShore = float(1.0).sub(smoothstep(0.02, float(0.3).add(fn.mul(0.45)).add(arrive.mul(0.35)), sd));
    const sf = select(u.greaterThan(0.92), pow(smoothstep(0.92, 1.0, u), 1.5), exp(u.mul(-5.0)));
    const brk = smoothstep(0.2, 0.6, foamTexNode.sample(p.mul(0.06).add(vec2(0.0, t.mul(0.005)))).g.add(float(1.0).sub(smoothstep(0.5, 1.6, sd)).mul(0.45)));
    const cs = sf.mul(env).mul(brk);
    const res = float(1.0).sub(smoothstep(0.3, float(2.2).add(fn.mul(0.8)), sd)).mul(smoothstep(0.35, 0.75, fn)).mul(0.55);

    const deepAlb = mix(jadeShallow, uDeepCol, smoothstep(0.45, 3.2, depth));
    const scatter = deepAlb.mul(light).add(sss);
    const Tv = exp(uAbsorb.negate().mul(depth.add(0.3)).div(cosT)).mul(float(1.0).sub(smoothstep(1.2, 2.8, depth).mul(0.85)));
    const bedP = p.add(Tr.xz.div(cosT).mul(depth));
    const cauA = foamTexNode.sample(bedP.mul(0.31).add(vec2(t.mul(0.031), t.mul(0.017)))).b;
    const cauB = foamTexNode.sample(vec2(bedP.y, bedP.x.negate()).mul(0.26).add(vec2(t.mul(-0.022), t.mul(0.029))).add(0.41)).b;
    const cau = cauA.mul(cauB).mul(2.2).add(cauA.add(cauB).mul(0.12)).mul(exp(uAbsorb.y.negate().mul(depth).mul(2.0))).mul(smoothstep(0.02, 0.3, depth)).mul(sunUp);

    const Tm = dot(Tv, vec3(0.25, 0.45, 0.3));
    const cover = float(1.0).sub(Tm);
    const col = scatter.mul(float(1.0).sub(Tv)).mul(float(1.0).sub(F)).add(refl.mul(F)).add(spec).add(sunIrr.mul(cau).mul(0.12).mul(Tm)).toVar();
    const alpha = clamp(cover.mul(float(1.0).sub(F)).add(F), 0.0, 1.0).toVar();

    const cov = min(clamp(max(max(cwShore, cs), res).add(cj), 0.0, 1.0).mul(uFoamAmt), 1.0);
    const foam = smoothstep(float(1.0).sub(cov), float(1.0).sub(cov).add(0.28), pat).mul(smoothstep(0.0, 0.12, cov)).mul(float(1.0).sub(smoothstep(0.08, 0.3, foot).mul(0.5)));
    col.assign(mix(col, foamCol, foam));
    alpha.assign(mix(alpha, 1.0, foam));
    return vec4(col.div(max(alpha, 0.02)), alpha.mul(float(1.0).sub(freshShare)));
  })();

  const mat = new MeshBasicNodeMaterial();
  mat.transparent = true;
  mat.premultipliedAlpha = false;
  mat.alphaTest = 0.01;
  mat.depthWrite = true;
  mat.fog = true;
  mat.positionNode = displaced;

  let curRefract = !!opts.viewport;
  let curDispersion = false;
  const applyShaderGraph = (refractOn: boolean, dispersionOn: boolean): void => {
    const frag = buildWaterFrag(refractOn, dispersionOn);
    mat.colorNode = frag.rgb;
    mat.opacityNode = frag.a;
  };
  applyShaderGraph(curRefract, curDispersion);

  const geo = makeOceanGeometry();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ocean';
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
      shoreTexNode.value = shoreTex;
    }
    const stride = img.data.length / (w * w);
    for (let i = 0; i < w * w; i++) surfF[i] = THREE.DataUtils.fromHalfFloat(img.data[i * stride]);
    computeShoreDistance(surfF, w, hf.uHf.value.x, waterY, shoreF);
    for (let i = 0; i < w * w; i++) shoreData[i] = THREE.DataUtils.toHalfFloat(shoreF[i]);
    shoreTex.needsUpdate = true;
  }

  const camPos = new THREE.Vector3();
  const fwd = new THREE.Vector3();

  function updateCamera(camera: THREE.Camera): void {
    const src = hf.uHeightTex.value;
    if (src !== shoreSrc || src.version !== shoreVersion) {
      shoreSrc = src;
      shoreVersion = src.version;
      heightTexNode.value = src;
      rebuildShore();
    }
    if (freshMaskNode.value !== uniforms.uFreshMask.value) freshMaskNode.value = uniforms.uFreshMask.value;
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
    uGridOrigin.value.set(Math.round(fx / GRID_S0) * GRID_S0, Math.round(fz / GRID_S0) * GRID_S0);
  }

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

  function renderReflection(renderer: WebGPURenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): void {
    if (!reflections) return;
    camera.updateMatrixWorld();
    camPos.setFromMatrixPosition(camera.matrixWorld);
    if (camPos.y <= waterY + 0.05) return;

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

    // TSL RenderTarget UV convention has origin at top-left (same as `screenUV`), so clip Y is flipped.
    uReflMatrix.value.set(0.5, 0, 0, 0.5, 0, -0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    uReflMatrix.value.multiply(reflCam.projectionMatrix).multiply(reflCam.matrixWorldInverse);

    // Oblique near plane at the water surface (Lengyel).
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
    const prevShadows = renderer.shadowMap.enabled;
    renderer.shadowMap.enabled = false;
    mesh.visible = false;
    renderer.setRenderTarget(reflRT);
    renderer.clear();
    renderer.render(scene, reflCam);
    mesh.visible = true;
    for (const o of hidden) o.visible = true;
    hidden.length = 0;
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.enabled = prevShadows;
  }

  function applySettings(s: OceanSettings): void {
    reflections = s.reflections;
    uReflOn.value = s.reflections ? 1 : 0;
    if (s.clouds !== undefined) uCloudsOn.value = s.clouds ? 1 : 0;
    const scale = THREE.MathUtils.clamp(s.reflectionScale, 0.25, 1);
    if (scale !== reflScale) {
      reflScale = scale;
      resizeRefl();
    }
    const height = THREE.MathUtils.clamp(s.waveHeight, 0, 2);
    const chop = THREE.MathUtils.clamp(s.waveChoppiness, 0, 2);
    spectrum = makeSpectrum(spectrum, windAngle, height, chop);
    uWavePeak.value = spectrum.peak;
    uWaveH.value = height;
    uChop.value = chop;
    curClarity = s.waterClarity;
    syncAbsorb();
    uFoamAmt.value = THREE.MathUtils.clamp(s.foam, 0, 2);

    const nextRefract = !!opts.viewport && (s.refraction ?? true);
    const nextDispersion = nextRefract && (s.dispersion ?? false);
    if (nextRefract !== curRefract || nextDispersion !== curDispersion) {
      curRefract = nextRefract;
      curDispersion = nextDispersion;
      applyShaderGraph(curRefract, curDispersion);
      mat.needsUpdate = true;
    }
  }
  function applyLook(look: Pick<LookSettings, 'seaWaterColor'>): void {
    const pal = seaWaterPalette(look.seaWaterColor);
    uShallowCol.value.set(...pal.shallow);
    uDeepCol.value.set(...pal.deep);
    uSubsurfaceCol.value.set(...pal.subsurface);
    absorbBase.set(...pal.absorb);
    syncAbsorb();
  }
  applySettings({ reflections: true, reflectionScale: 0.5, waveHeight: 1, waveChoppiness: 1, waterClarity: 0.7, foam: 1 });

  return {
    mesh,
    uniforms,
    reflectionCull,
    setMapSize(size) {
      uniforms.uSize.value = size;
    },
    updateCamera,
    renderReflection,
    setReflections(on) {
      reflections = on;
      uReflOn.value = on ? 1 : 0;
    },
    setSize(w, h) {
      bufW = w;
      bufH = h;
      resizeRefl();
    },
    applySettings,
    applyLook,
    dispose() {
      geo.dispose();
      mat.dispose();
      normalMap.dispose();
      foamTex.dispose();
      shoreTex.dispose();
      emptyMask.dispose();
      reflRT.dispose();
    },
  };
}
