import * as THREE from 'three';
import type { Node, TextureNode, UniformNode } from 'three/webgpu';
import {
  Fn, viewportTexture, viewportDepthTexture, screenUV, vec2, vec3, vec4, float,
  clamp, max, min, mix, smoothstep, select,
  cameraNear, cameraFar, cameraProjectionMatrixInverse, cameraWorldMatrix,
  perspectiveDepthToViewZ, getViewPosition, isBackgroundDepth, positionWorld,
} from 'three/tsl';
import { makeCloudDensityFn } from './envClouds';
import type { CloudUniforms } from './envClouds';
import type { RenderSettings } from './settings';

/** Resolved water feature switches derived from `RenderSettings` (#134). */
export interface WaterFeatureFlags {
  refraction: boolean;
  dispersion: boolean;
  reflections: boolean;
  clouds: boolean;
}

/**
 * Pure mapping from `RenderSettings` to water shader features (#134).
 * Refraction follows its own `waterRefraction` toggle (independent of AO/reflections);
 * Ultra chromatic micro-dispersion enables when refraction + full-scale planar reflections are on.
 */
export function resolveWaterFeatures(
  s: Pick<RenderSettings, 'waterRefraction' | 'reflections' | 'reflectionScale' | 'clouds'>,
): WaterFeatureFlags {
  const refraction = s.waterRefraction;
  const dispersion = refraction && s.reflections && s.reflectionScale >= 0.9;
  return { refraction, dispersion, reflections: s.reflections, clouds: s.clouds };
}

/**
 * Shared opaque-scene color and depth snapshots for refractive water (`ocean.ts` + `freshwater.ts`).
 *
 * Both water layers sample through `.sample(uv)` on these same base nodes so Three.js r188's
 * `NodeFrame` deduplicates `copyFramebufferToTexture` to a single opaque-scene capture per render
 * pass (`renderId`), while `ViewportTextureNode`'s per-RenderTarget cache keeps HDR `scenePass` and
 * direct canvas formats isolated with zero format mismatches on WebGPU or WebGL2.
 */
export interface WaterViewport {
  /** Bilinear-filtered opaque scene color snapshot (`LinearFilter`, no mipmaps for WebGL2 completeness). */
  color: TextureNode;
  /** Nearest-filtered opaque scene depth snapshot. */
  depth: TextureNode;
  dispose(): void;
}

export function createWaterViewport(): WaterViewport {
  const fb = new THREE.FramebufferTexture();
  fb.minFilter = THREE.LinearFilter;
  fb.magFilter = THREE.LinearFilter;
  fb.wrapS = THREE.ClampToEdgeWrapping;
  fb.wrapT = THREE.ClampToEdgeWrapping;
  fb.generateMipmaps = false;

  const color = viewportTexture(screenUV, null, fb);
  const depth = viewportDepthTexture(screenUV);

  return {
    color,
    depth,
    dispose() {
      color.dispose();
      depth.dispose();
      fb.dispose();
    },
  };
}

export interface RefractSampleResult {
  /** Refracted opaque background colour (linear HDR). */
  sceneCol: Node<'vec3'>;
  /** Reconstructed 3D world-space position of the refracted seabed / rock / pier behind the water. */
  bedWorld: Node<'vec3'>;
  /** Line-of-sight optical thickness through water in world units (`sceneLinearZ - fragLinearZ`). */
  rayDepth: Node<'float'>;
  /** Unrefracted line-of-sight thickness at `screenUV` (for shoreline feathering & contact foam). */
  rayDepth0: Node<'float'>;
  /** Vertical depth (`positionWorld.y - bedWorld.y`) in world units. */
  vertDepth: Node<'float'>;
  /** True when the refracted depth sample hits the skybox / far background. */
  isBg: Node<'bool'>;
}

/**
 * Depth-guarded screen-space refraction + 3D underwater position reconstruction.
 *
 * Every fetch uses explicit `.level(float(0))` (both `color` and `depth` have `generateMipmaps = false`)
 * so callers can safely gate this helper inside non-uniform `If(...)` blocks (e.g. skipping deep open
 * ocean) while staying 100% WGSL + WebGL2 compliant. Refracted samples that hit foreground geometry
 * (`sceneZR <= fragZ`) fall back cleanly to `screenUV` so dry cliffs, trees, houses and bridges never
 * bleed into refracted water.
 */
export function sampleRefractedScene(
  vp: WaterViewport,
  refractOff: Node<'vec2'>,
  fragZ: Node<'float'>,
  dispersionOn: boolean,
): RefractSampleResult {
  const zero = float(0);
  const rawD0 = vp.depth.sample(screenUV).level(zero).r;
  const isBg0 = isBackgroundDepth(rawD0);
  const sceneZ0 = select(isBg0, fragZ.add(24.0), perspectiveDepthToViewZ(rawD0, cameraNear, cameraFar).negate());
  const rayDepth0 = max(sceneZ0.sub(fragZ), 0.0);

  // Zero refraction right at the 0-depth contact line to prevent edge cracks.
  const scaledOff = refractOff.mul(smoothstep(0.0, 0.35, rayDepth0));
  const refractUV = clamp(screenUV.add(scaledOff), vec2(0.002), vec2(0.998));

  const rawDR = vp.depth.sample(refractUV).level(zero).r;
  const isBgR = isBackgroundDepth(rawDR);
  const sceneZR = select(isBgR, fragZ.add(24.0), perspectiveDepthToViewZ(rawDR, cameraNear, cameraFar).negate());

  const refrValid = sceneZR.greaterThan(fragZ.add(0.005));
  const validUV = select(refrValid, refractUV, screenUV);
  const rawD = select(refrValid, rawDR, rawD0);
  const isBg = select(refrValid, isBgR, isBg0);
  const rayDepth = max(select(refrValid, sceneZR, sceneZ0).sub(fragZ), 0.0);

  let sceneCol: Node<'vec3'>;
  if (dispersionOn) {
    // Ultra preset: subtle chromatic micro-dispersion (~±14% of valid refraction vector), clamped inside validUV.
    const validOff = validUV.sub(screenUV);
    const uvR = clamp(screenUV.add(validOff.mul(0.86)), vec2(0.002), vec2(0.998));
    const uvB = clamp(screenUV.add(validOff.mul(1.14)), vec2(0.002), vec2(0.998));
    const rawDB = vp.depth.sample(uvB).level(zero).r;
    const isBgB = isBackgroundDepth(rawDB);
    const sceneZB = select(isBgB, fragZ.add(24.0), perspectiveDepthToViewZ(rawDB, cameraNear, cameraFar).negate());
    const safeUvB = select(sceneZB.greaterThan(fragZ.add(0.005)), uvB, validUV);
    const colG = vp.color.sample(validUV).level(zero).rgb;
    const colR = vp.color.sample(uvR).level(zero).r;
    const colB = vp.color.sample(safeUvB).level(zero).b;
    sceneCol = vec3(colR, colG.g, colB);
  } else {
    sceneCol = vp.color.sample(validUV).level(zero).rgb;
  }

  const bedView = getViewPosition(validUV, rawD, cameraProjectionMatrixInverse);
  const bedWorld = cameraWorldMatrix.mul(vec4(bedView, 1.0)).xyz;
  const vertDepth = select(isBg, float(12.0), max(positionWorld.y.sub(bedWorld.y), 0.0));

  return { sceneCol, bedWorld, rayDepth, rayDepth0, vertDepth, isBg };
}

/**
 * Analytic sky gradient + reflected sunlit drifting clouds for lakes, rivers, and non-planar ocean.
 * Combines the real coastal `envClouds` ring (`makeCloudDensityFn`) with soft high-altitude
 * reflected wisps overhead so inland lakes and rivers also mirror sunlit drifting clouds.
 */
export function makeSkyCloudReflFn(
  uHorizon: Node<'vec3'>,
  uZenith: Node<'vec3'>,
  uSunColor: Node<'vec3'>,
  uSunDir: Node<'vec3'>,
  uCloudsOn: UniformNode<'float'>,
  foamTexNode: TextureNode,
  cloudUniforms?: CloudUniforms,
) {
  const cloudDensity = cloudUniforms ? makeCloudDensityFn(cloudUniforms) : null;
  const uCloudY = cloudUniforms?.uCloudY ?? float(13.0);
  const uCloudTime = cloudUniforms?.uCloudTime ?? float(0.0);

  return Fn(([P, R]: [Node<'vec3'>, Node<'vec3'>]) => {
    const ry = max(R.y, 0.0);
    const skyBase = mix(uHorizon.mul(1.06), uZenith, smoothstep(0.0, 0.58, ry));

    // Project reflected ray onto the cloud altitude plane (matches envClouds.ts).
    const rayH = max(uCloudY.sub(P.y), 2.5);
    const rayT = min(rayH.div(max(R.y, 0.06)), 260.0);
    const cloudXZ = P.xz.add(R.xz.mul(rayT));
    const ringCld = cloudDensity ? cloudDensity(cloudXZ) : float(0.0);

    // High-altitude sunlit cloud wisps overhead (using the shared fbm G channel of foamTexNode)
    // so inland rivers and lakes reflect soft drifting clouds even inside the clear playfield ring.
    // Explicit `.level(float(0))` keeps this helper WGSL-legal inside any `If(...)` branch.
    const drift = vec2(uCloudTime.mul(0.35), uCloudTime.mul(0.2));
    const highT = min(float(32.0).div(max(R.y, 0.08)), 300.0);
    const highXZ = P.xz.add(R.xz.mul(highT)).add(drift.mul(1.35));
    const w1 = foamTexNode.sample(highXZ.mul(0.011)).level(float(0)).g;
    const w2 = foamTexNode.sample(highXZ.mul(0.025).add(vec2(0.37, 0.61))).level(float(0)).g;
    const highCld = smoothstep(0.54, 0.84, w1.mul(0.65).add(w2.mul(0.35)))
      .mul(smoothstep(0.04, 0.22, R.y))
      .mul(float(1.0).sub(smoothstep(0.6, 0.92, R.y)));

    const cld = clamp(max(ringCld, highCld.mul(0.55)), 0.0, 1.0)
      .mul(uCloudsOn)
      .mul(smoothstep(0.01, 0.12, R.y));
    const sunElev = smoothstep(0.0, 0.42, uSunDir.y);
    // Keep reflected cloud luminance restrained (avoid >1.5 HDR white washout on calm lakes, #133).
    const cldCol = mix(
      uHorizon.mul(0.82),
      uHorizon.mul(0.54).add(uSunColor.mul(0.16)),
      sunElev,
    );
    return mix(skyBase, cldCol, cld.mul(0.65));
  });
}
