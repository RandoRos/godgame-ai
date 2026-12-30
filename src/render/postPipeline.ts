import * as THREE from 'three';
import { RenderPipeline, BlendMode } from 'three/webgpu';
import type { WebGPURenderer, Node } from 'three/webgpu';
import {
  Fn, uniform, pass, mrt, output, velocity, screenUV, texture, builtinAOContext, sample, unpackRGBToNormal,
  vec2, vec3, vec4, float, int, dot, mix, smoothstep, step, length, atan, exp, floor, fract, sin, max,
  Loop, If,
  cameraProjectionMatrix, cameraProjectionMatrixInverse, cameraWorldMatrix,
  getViewPosition, getScreenPosition, isBackgroundDepth,
} from 'three/tsl';
import { ao } from 'three/examples/jsm/tsl/display/GTAONode.js';
import { bloom } from 'three/examples/jsm/tsl/display/BloomNode.js';
import { traa } from 'three/examples/jsm/tsl/display/TRAANode.js';
import { makeCloudDensityFn } from './envClouds';
import type { CloudUniforms } from './envClouds';
import { SCENE_NORMAL, sceneNormalNode } from './sceneNormals';
import { godRayColorFromHex, highlightTintFromHex, shadowTintFromHex, type LookSettings } from './look';

/**
 * Native WebGPU/TSL post-processing pipeline built on Three.js r188 `RenderPipeline`:
 *
 *   scene pass (HDR + depth + velocity + view-normal MRT; GTAO feeds the materials' indirect light)
 *     -> TRAA (temporal reprojection anti-aliasing, when antialias is on)
 *     -> half-res native GTAO (ground-truth ambient occlusion, when ao is on)
 *     -> screen-space contact shadows + drifting cloud shadows (matching `envClouds.ts`)
 *     -> quarter-res native HDR Bloom (when bloom is on)
 *     -> sun-projected 3D god rays + linear-light colour grade + vignette
 *     -> RenderPipeline AgX tone mapping + sRGB output
 *
 * Disabled heavy passes (GTAO, Bloom, TRAA) are omitted from the active node graph so they cost
 * zero GPU work. Sliders and toggles for contact/cloud shadows, god rays, and saturation update
 * uniforms live without recompiling shaders.
 */
export interface PostSettings {
  ao: boolean;
  aoIntensity: number;
  aoRadius: number;
  aoSamples: number;
  contactShadows: boolean;
  bloom: boolean;
  bloomStrength: number;
  bloomThreshold: number;
  bloomRadius: number;
  godRays: boolean;
  godRayStrength: number;
  clouds: boolean;
  cloudShadows: boolean;
  cloudShadowDarkness: number;
  antialias: boolean;
  saturation: number;
  shadowTint: number;
  highlightTint: number;
  vignette: number;
}

export interface PostPipeline {
  pipeline: RenderPipeline;
  applySettings(s: PostSettings): void;
  /** Dev-only Look colour overrides (shadow/highlight grade tints and god-ray colour, #83). */
  applyLook(look: Pick<LookSettings, 'shadowTintColor' | 'highlightTintColor' | 'godRayColor'>): void;
  /** Per-frame inputs for the drifting cloud shadows and 3D-projected god rays. */
  setClouds(sunDir: THREE.Vector3, timeSec: number, on: boolean): void;
  render(): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  /** Human-readable list of active post passes for `WorldView.renderStats()`. */
  activePasses(): string[];
  dispose(): void;
}

const BLOOM_STRENGTH = 0.18;
/** GTAO falloff scale; >1 widens and deepens occlusion. Tuned for AO on indirect light only. */
const AO_SCALE = 2.0;
/** Colour-grade tints at `shadowTint` / `highlightTint` = 1. The settings scale their distance from white. */
const SHADOW_TINT = new THREE.Vector3(0.93, 0.98, 1.08);
const HIGH_TINT = new THREE.Vector3(1.06, 1.0, 0.9);
const RAY_COLOR = new THREE.Vector3(1.0, 0.86, 0.62);
/** God-ray strength at full sun elevation and facing, before `godRayStrength`. */
const GOD_RAYS = 0.28;
const ONE = new THREE.Vector3(1, 1, 1);

const gHash = Fn(([x]: [Node<'float'>]) => fract(sin(x.mul(127.1)).mul(43758.5453)));
const gNoise = Fn(([x]: [Node<'float'>]) => {
  const i = floor(x);
  const f = fract(x);
  return mix(gHash(i), gHash(i.add(1.0)), f.mul(f).mul(float(3.0).sub(f.mul(2.0))));
});

export function createPostPipeline(
  renderer: WebGPURenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  cloudUniforms?: CloudUniforms,
): PostPipeline {
  const renderPipeline = new RenderPipeline(renderer);
  renderPipeline.outputColorTransform = true;

  // Disable MSAA on the offscreen scene pass so depth sampling (GTAO + contact/cloud shadows)
  // and TRAA work cleanly on WebGPU and WebGL2 alike.
  const scenePass = pass(scene, camera, { samples: 0 });
  // View-space normals go to an 8-bit RGBA attachment (4 B/px) for GTAO creases; output stays HDR half float.
  // normalView reads the existing `normal` attribute, so no material gains a vertex buffer.
  // Materials with faked normals override the attachment with facet normals (sceneNormals.ts).
  const sceneMRT = mrt({ output, velocity, [SCENE_NORMAL]: sceneNormalNode() });
  // Non-output attachments default to no blending, so an additive overlay (brush cube, power rings) would
  // overwrite the ground's normal and velocity and GTAO would draw a dark box under it. With material
  // blending, overlays that write zero there (`overlayMRT`) leave the ground's values in place; opaque
  // materials are unaffected.
  sceneMRT.setBlendMode(SCENE_NORMAL, new BlendMode(THREE.MaterialBlending));
  sceneMRT.setBlendMode('velocity', new BlendMode(THREE.MaterialBlending));
  scenePass.setMRT(sceneMRT);
  scenePass.getTexture(SCENE_NORMAL).type = THREE.UnsignedByteType;

  const scenePassColor = scenePass.getTextureNode('output');
  const scenePassDepth = scenePass.getTextureNode('depth');
  const scenePassVelocity = scenePass.getTextureNode('velocity');
  const scenePassNormalTex = scenePass.getTextureNode(SCENE_NORMAL);
  const scenePassNormal = sample((uv) => unpackRGBToNormal(scenePassNormalTex.sample(uv).xyz));

  // Native half-res GTAO on the scene pass depth and MRT view normals (sharper creases than depth-derived).
  const aoPass = ao(scenePassDepth, scenePassNormal as unknown as Node, camera);
  aoPass.resolutionScale = 0.5;
  aoPass.radius.value = 2.0;
  aoPass.scale.value = AO_SCALE;
  aoPass.samples.value = 12;
  const aoTex = aoPass.getTextureNode();
  /**
   * AO in lighting: the scene pass samples GTAO through `builtinAOContext`, so occlusion only darkens
   * indirect light (hemisphere + environment) and gets r188's multi-bounce AO; direct sun stays intact.
   * GTAO needs this frame's depth, which the scene pass is still writing, so the materials read the
   * previous frame's AO, reprojected with the per-pixel velocity (one-frame lag, no extra geometry pass).
   * A plain `texture()` (not the pass texture node) keeps the GTAO pass out of the scene materials' graph.
   */
  const aoPrevTex = texture(aoTex.value);
  const uAoStrength = uniform(1);
  const aoContextNode = builtinAOContext(
    Fn(() => {
      // Pixels revealed at the screen edge during a pan have no previous-frame AO: use no occlusion instead of
      // the clamped border texel, which would smear a streak along the edge for a frame.
      const prevUV = screenUV.sub(velocity.xy.mul(vec2(0.5, -0.5)));
      const onScreen = step(0.0, prevUV.x).mul(step(prevUV.x, 1.0)).mul(step(0.0, prevUV.y)).mul(step(prevUV.y, 1.0));
      return mix(float(1.0), aoPrevTex.sample(prevUV).r, uAoStrength.mul(onScreen));
    })(),
  );

  // Native temporal reprojection anti-aliasing (uses scene depth + velocity MRT).
  const traaPass = traa(scenePassColor, scenePassDepth, scenePassVelocity, camera);

  // Live uniforms shared by composite & colour-grade TSL nodes.
  const uContactOn = uniform(1);
  const uCloudOn = uniform(1);
  const uCloudDark = uniform(cloudUniforms ? 0.45 : 0);
  const uCloudY = cloudUniforms?.uCloudY ?? uniform(13);
  const uSunDir = uniform(new THREE.Vector3(0, 1, 0));
  const uSunView = uniform(new THREE.Vector3(0, 1, 0));

  const shadowBase = SHADOW_TINT.clone();
  const highBase = HIGH_TINT.clone();
  let shadowStrength = 1;
  let highStrength = 1;
  const uShadowTint = uniform(SHADOW_TINT.clone());
  const uHighTint = uniform(HIGH_TINT.clone());
  const uSaturation = uniform(1.1);
  const uVignette = uniform(0.22);
  const uAspect = uniform(16 / 9);
  const uTime = uniform(0);
  const uRays = uniform(0.0);
  const uRayColor = uniform(RAY_COLOR.clone());
  const uSunUv = uniform(new THREE.Vector2(-0.06, 1.1));

  const cloudDensity = cloudUniforms ? makeCloudDensityFn(cloudUniforms) : null;

  /**
   * Applies optional GTAO, short screen-space contact shadows (grounding walkers, sheep, fences & tufts),
   * and drifting cloud shadows projected along the sun onto the world heightfield.
   */
  const makeLitNode = (baseColor: Node<'vec4'>, withAo: boolean) =>
    Fn(() => {
      const c = baseColor.toVar();
      if (withAo) {
        // The AO is applied in the scene pass (aoContextNode); referencing the pass texture here keeps
        // the GTAO pass in the frame graph so it renders every frame.
        c.rgb.addAssign(aoTex.sample(screenUV).r.mul(0.0));
      }

      const d = scenePassDepth.sample(screenUV).r;
      If(isBackgroundDepth(d).not().and(uSunDir.y.greaterThan(0.05)), () => {
        const vp = getViewPosition(screenUV, d, cameraProjectionMatrixInverse);

        // Short screen-space contact shadow raymarch along the sun.
        If(uContactOn.greaterThan(0.5).and(vp.z.negate().lessThan(75.0)), () => {
          const fadeDist = smoothstep(75.0, 32.0, vp.z.negate());
          const hit = float(0.0).toVar();
          const CS_STEPS = 6;
          Loop({ start: int(1), end: int(CS_STEPS), condition: '<=' }, ({ i }) => {
            const qv = vp.add(uSunView.mul(float(i).mul(0.085)));
            const quv = getScreenPosition(qv, cameraProjectionMatrix);
            const inBounds = quv.x.greaterThan(0.0).and(quv.x.lessThan(1.0))
              .and(quv.y.greaterThan(0.0)).and(quv.y.lessThan(1.0));
            If(inBounds, () => {
              const sd = scenePassDepth.sample(quv).level(float(0)).r;
              const sv = getViewPosition(quv, sd, cameraProjectionMatrixInverse);
              const dz = sv.z.sub(qv.z);
              If(dz.greaterThan(0.025).and(dz.lessThan(0.42)), () => {
                hit.assign(max(hit, float(1.0).sub(float(i).sub(1.0).div(float(CS_STEPS)))));
              });
            });
          });
          const lumCs = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
          c.rgb.mulAssign(float(1.0).sub(hit.mul(0.34).mul(fadeDist).mul(smoothstep(0.02, 0.22, lumCs))));
        });

        // Cloud shadows: project world surface point along the sun onto the cloud plane.
        if (cloudDensity) {
          If(uCloudOn.greaterThan(0.5), () => {
            const wp = cameraWorldMatrix.mul(vec4(vp, 1.0)).xyz;
            If(wp.y.lessThan(uCloudY), () => {
              const q = wp.add(uSunDir.mul(uCloudY.sub(wp.y).div(uSunDir.y)));
              const cloud = cloudDensity(q.xz);
              const lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
              c.rgb.mulAssign(float(1.0).sub(uCloudDark.mul(cloud).mul(smoothstep(0.02, 0.25, lum))));
            });
          });
        }
      });

      return c;
    })();

  /**
   * Linear-light colour grade, sun-projected god rays, and subtle vignette (before AgX tone mapping).
   */
  const applyGrade = (inputColor: Node<'vec4'>) =>
    Fn(() => {
      const t = inputColor;
      const c = t.rgb.toVar();

      If(uRays.greaterThan(0.0), () => {
        const d = screenUV.sub(uSunUv).mul(vec2(uAspect, 1.0));
        const r = length(d);
        const ang = atan(d.y, d.x);
        const shaftsRaw = gNoise(ang.mul(9.0).add(uTime.mul(0.03))).mul(0.65)
          .add(gNoise(ang.mul(23.0).sub(uTime.mul(0.05)).add(4.0)).mul(0.35));
        const shafts = smoothstep(0.3, 0.95, shaftsRaw);
        const fall = exp(r.mul(-2.2)).mul(smoothstep(0.02, 0.3, r));
        const glow = exp(r.mul(-3.8));
        c.addAssign(uRayColor.mul(uRays).mul(shafts.mul(fall).mul(0.5).add(glow.mul(0.38))));
      });

      const l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c.mulAssign(mix(uShadowTint, vec3(1.0), smoothstep(0.02, 0.3, l)));
      c.mulAssign(mix(vec3(1.0), uHighTint, smoothstep(0.35, 1.5, l)));
      const l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c.assign(max(mix(vec3(l2), c, uSaturation), vec3(0.0)));
      const vd = screenUV.sub(0.5);
      c.mulAssign(float(1.0).sub(uVignette.mul(smoothstep(0.15, 0.7, dot(vd, vd).mul(2.0)))));
      return vec4(c, t.a);
    })();

  let aoOn = true;
  let bloomOn = true;
  let bloomStrength = BLOOM_STRENGTH;
  let bloomThreshold = 1.1;
  let bloomRadius = 0.55;
  let godRayGain = 1;
  let antialiasOn = true;
  let godRaysOn = true;
  let cloudShadowsOn = true;
  let bloomPass: ReturnType<typeof bloom> | null = null;
  let graphKey = '';

  function rebuildGraph(): void {
    const key = `${aoOn ? 1 : 0}:${bloomOn ? 1 : 0}:${antialiasOn ? 1 : 0}`;
    if (key === graphKey) return;
    const aoChanged = graphKey === '' || graphKey[0] !== key[0];
    graphKey = key;
    if (aoChanged) {
      // AO off: no context node, so the scene materials compile without the AO sample.
      scenePass.contextNode = aoOn ? aoContextNode : null;
      scenePass.needsUpdate = true;
    }

    const baseColor = (antialiasOn ? traaPass : scenePassColor) as Node<'vec4'>;
    const litColor = makeLitNode(baseColor, aoOn) as Node<'vec4'>;
    let combined: Node<'vec4'> = litColor;
    // The bloom input (lit node) changes with the graph, so each graph gets its own BloomNode. Free the
    // previous one's render targets and materials; the old graph is never rendered again.
    if (bloomPass) {
      bloomPass.dispose();
      bloomPass = null;
    }
    if (bloomOn) {
      bloomPass = bloom(litColor, bloomStrength, bloomRadius, bloomThreshold);
      bloomPass.setResolutionScale(0.25);
      combined = litColor.add(bloomPass) as Node<'vec4'>;
    }
    renderPipeline.outputNode = applyGrade(combined);
    renderPipeline.needsUpdate = true;
  }

  rebuildGraph();

  const sunDirNorm = new THREE.Vector3(0, 1, 0);
  const sunWorld = new THREE.Vector3();
  const camFwd = new THREE.Vector3();

  return {
    pipeline: renderPipeline,
    applySettings(st) {
      aoOn = st.ao;
      uContactOn.value = st.contactShadows ? 1 : 0;
      // AO only touches indirect light now, so it can run at full strength; intensity > 1 deepens it via scale.
      uAoStrength.value = Math.min(1, Math.max(0, st.aoIntensity));
      aoPass.scale.value = AO_SCALE * Math.max(0.25, st.aoIntensity);
      aoPass.radius.value = st.aoRadius;
      aoPass.samples.value = st.aoSamples;
      cloudShadowsOn = st.clouds && st.cloudShadows;
      if (cloudUniforms) uCloudDark.value = st.cloudShadowDarkness;
      bloomStrength = BLOOM_STRENGTH * (st.bloomStrength / 0.35);
      bloomOn = st.bloom && st.bloomStrength > 0;
      bloomThreshold = st.bloomThreshold;
      bloomRadius = st.bloomRadius;
      godRaysOn = st.godRays;
      godRayGain = st.godRayStrength;
      antialiasOn = st.antialias;
      uSaturation.value = st.saturation;
      shadowStrength = st.shadowTint;
      highStrength = st.highlightTint;
      uShadowTint.value.copy(ONE).lerp(shadowBase, shadowStrength);
      uHighTint.value.copy(ONE).lerp(highBase, highStrength);
      uVignette.value = st.vignette;
      rebuildGraph();
      if (bloomPass) {
        bloomPass.strength.value = bloomStrength;
        bloomPass.threshold.value = bloomThreshold;
        bloomPass.radius.value = bloomRadius;
      }
    },
    applyLook(look) {
      shadowBase.set(...shadowTintFromHex(look.shadowTintColor));
      highBase.set(...highlightTintFromHex(look.highlightTintColor));
      uRayColor.value.set(...godRayColorFromHex(look.godRayColor));
      uShadowTint.value.copy(ONE).lerp(shadowBase, shadowStrength);
      uHighTint.value.copy(ONE).lerp(highBase, highStrength);
    },
    setClouds(sunDir, timeSec, on) {
      sunDirNorm.copy(sunDir).normalize();
      uSunDir.value.copy(sunDirNorm);
      uSunView.value.copy(sunDirNorm).transformDirection(camera.matrixWorldInverse).normalize();
      uCloudOn.value = on && cloudShadowsOn ? 1 : 0;
      uTime.value = timeSec;

      if (godRaysOn && sunDirNorm.y > 0.08) {
        camera.getWorldDirection(camFwd);
        const facing = Math.min(1, Math.max(0, (camFwd.dot(sunDirNorm) + 0.15) / 0.65));
        if (facing > 0.001) {
          sunWorld.copy(camera.position).addScaledVector(sunDirNorm, 1000).project(camera);
          const su = Math.max(-0.6, Math.min(1.6, sunWorld.x * 0.5 + 0.5));
          // TSL `screenUV` has origin at top-left (v = 0 at top, v = 1 at bottom).
          const sv = Math.max(-0.4, Math.min(1.5, 0.5 - sunWorld.y * 0.5));
          uSunUv.value.set(su, sv);
          const elev = Math.min(1, Math.max(0, (sunDirNorm.y - 0.08) / 0.38));
          uRays.value = GOD_RAYS * godRayGain * elev * facing;
        } else {
          uRays.value = 0;
        }
      } else {
        uRays.value = 0;
      }
    },
    render() {
      renderPipeline.render();
    },
    setSize(w, h, _pr) {
      uAspect.value = w / Math.max(1, h);
    },
    activePasses() {
      const list = ['ScenePass(MRT:color+depth+velocity+normal)'];
      if (antialiasOn) list.push('TRAANode');
      if (aoOn) list.push(`GTAONode(0.5x strength=${uAoStrength.value.toFixed(2)})`);
      if (uContactOn.value > 0.5) list.push('ContactShadows');
      if (cloudShadowsOn && cloudUniforms) list.push('CloudShadows');
      if (bloomOn && bloomPass) list.push(`BloomNode(0.25x strength=${bloomPass.strength.value.toFixed(3)})`);
      list.push(godRaysOn ? 'Grade+GodRays+AgX' : 'Grade+AgX');
      return list;
    },
    dispose() {
      renderPipeline.dispose();
      scenePass.dispose();
      aoPass.dispose();
      traaPass.dispose();
      bloomPass?.dispose();
      bloomPass = null;
    },
  };
}
