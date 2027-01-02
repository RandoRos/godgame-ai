import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, uniform, attribute, reference, texture, uv, vec2, vec3, vec4, float, dot, mix, smoothstep, clamp, max, min,
  pow, exp, sqrt, normalize, reflect, refract, length, step, fract, select, If,
  positionWorld, positionView, cameraPosition, cameraViewMatrix, normalWorld,
} from 'three/tsl';
import type { CloudUniforms } from './envClouds';
import { makeFoamTexture, makeWaterNormalTexture } from './oceanTextures';
import type { TerrainUniforms } from './terrainLook';
import { DEFAULT_LOOK, riverWaterPalette, type LookSettings } from './look';
import { makeSkyCloudReflFn, sampleRefractedScene, type WaterViewport } from './waterViewport';

/**
 * Shared freshwater material for rivers, waterfalls, lakes and ponds (TSL `MeshBasicNodeMaterial`,
 * lit in the shader like the ocean so both waters match; compiles to WGSL and GLSL).
 *
 * Geometry attributes (built by rivers.ts):
 * - `uv`: x = across the channel in world units (0 on the centre line), y = distance downstream.
 *   Lakes use world xz.
 * - `aWater` (vec4): steep (0 calm .. 1 waterfall face), foam (lip / plunge churn), depth bias
 *   (fake depth for fallback ribbons draped on uncarved ground), fade (alpha at ribbon ends and banks).
 * - `aInfo` (vec4): flow speed, kind (0 river, 1 lake/pond, 2 waterfall veil sheet), flow dir x, z.
 *
 * Depth below the surface comes from the shared smoothed height texture (`uHeightTex`), so colour,
 * clarity, shoreline softness and shore foam follow the real terrain without a scene-depth pass.
 */
export interface FreshwaterLightUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uHorizon: { value: THREE.Color };
  uZenith: { value: THREE.Color };
}

export interface FreshwaterOptions {
  /** Shared opaque-scene colour & depth snapshots (same instance as ocean.ts -> 1 copy per pass). */
  viewport?: WaterViewport;
  /** Drifting cloud uniforms for glassy lake/river sky+cloud reflections. */
  clouds?: CloudUniforms;
}

export interface FreshwaterSettings {
  waterClarity: number;
  foam: number;
  refraction?: boolean;
  dispersion?: boolean;
  clouds?: boolean;
}

export interface Freshwater {
  material: MeshBasicNodeMaterial;
  /** Time in seconds for flow scrolling (rivers.ts sets it every frame). */
  uTime: { value: number };
  /** Rebinds the height texture after the world view replaced it (map size change). */
  syncHeightTexture(): void;
  /**
   * Estuary mask (freshwaterField `estuaryMask` as an RG texture, one texel per tile over a `size` map):
   * freshwater fades out by its G (sea share) channel, so mouths cross-fade into the sea. Without it the
   * surface fades out by height just above sea level.
   */
  setEstuaryMask(tex: THREE.Texture, size: number): void;
  applySettings(s: FreshwaterSettings): void;
  /** Dev-only Look freshwater colour override (shallow/mid/deep body ramp, #83). */
  applyLook(look: Pick<LookSettings, 'riverWaterColor'>): void;
  dispose(): void;
}

export function createFreshwater(
  hf?: TerrainUniforms,
  light?: FreshwaterLightUniforms,
  opts: FreshwaterOptions = {},
): Freshwater {
  const normalMap = makeWaterNormalTexture();
  const foamTex = makeFoamTexture();
  const L0: FreshwaterLightUniforms = light ?? {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.5, 0.7, 0.4).normalize() },
    uSunColor: { value: new THREE.Color(3, 2.6, 2.2) },
    uHorizon: { value: new THREE.Color(0.6, 0.7, 0.8) },
    uZenith: { value: new THREE.Color(0.15, 0.3, 0.6) },
  };
  const hf0: TerrainUniforms = hf ?? {
    uHeightTex: { value: new THREE.DataTexture(new Uint16Array([0, 0]), 1, 1, THREE.RGFormat, THREE.HalfFloatType) },
    uHf: { value: new THREE.Vector2(1, 1) },
    uWaterY: { value: 0.2 },
  };
  const hasHf = !!hf;

  const uTimeObj = { value: 0 };
  const uTime = reference('value', 'float', uTimeObj);
  const uSunDir = reference('value', 'vec3', L0.uSunDir);
  const uSunColor = reference('value', 'color', L0.uSunColor);
  const uHorizon = reference('value', 'color', L0.uHorizon);
  const uZenith = reference('value', 'color', L0.uZenith);
  const uHf = reference('value', 'vec2', hf0.uHf);
  const uSeaY = reference('value', 'float', hf0.uWaterY);
  const uAbsorb = uniform(new THREE.Vector3(2.6, 0.85, 0.7));
  const defaultRiverPal = riverWaterPalette(DEFAULT_LOOK.riverWaterColor);
  const uShallowCol = uniform(new THREE.Vector3(...defaultRiverPal.shallow));
  const uMidCol = uniform(new THREE.Vector3(...defaultRiverPal.mid));
  const uDeepCol = uniform(new THREE.Vector3(...defaultRiverPal.deep));
  const uFoamAmt = uniform(1);
  const uCloudsOn = uniform(1);
  const uUseHf = uniform(hasHf ? 1 : 0);
  const uUseMask = uniform(0);
  const uMaskSize = uniform(1);
  const emptyMask = new THREE.DataTexture(new Uint16Array([0, 0]), 1, 1, THREE.RGFormat, THREE.HalfFloatType);
  emptyMask.needsUpdate = true;
  const maskNode = texture(emptyMask);

  const heightTexNode = texture(hf0.uHeightTex.value);
  const normalNode = texture(normalMap);
  const foamNode = texture(foamTex);
  const skyCloudRefl = makeSkyCloudReflFn(
    uHorizon as unknown as Node<'vec3'>,
    uZenith as unknown as Node<'vec3'>,
    uSunColor as unknown as Node<'vec3'>,
    uSunDir,
    uCloudsOn,
    foamNode,
    opts.clouds,
  );

  const aWater = attribute('aWater', 'vec4');
  const aInfo = attribute('aInfo', 'vec4');
  const lin = (c: Node<'vec3'>) => pow(c, vec3(2.2));
  const nrm0 = (p: Node<'vec2'>) => {
    const n = normalNode.sample(p).level(float(0)).xyz.mul(2.0).sub(1.0);
    return n.xy.div(max(n.z, 0.25));
  };

  const buildShade = (refractOn: boolean, dispersionOn: boolean) => Fn(() => {
    const t = uTime;
    const P = positionWorld;
    const toCam = cameraPosition.sub(P);
    const dist = length(toCam);
    const V = toCam.div(max(dist, 1e-4));
    const fuv = uv();
    const steep = aWater.x;
    const foamAttr = aWater.y;
    const depthBias = aWater.z;
    const fade = aWater.w;
    const speed = aInfo.x;
    const kind = aInfo.y;
    const isLake = clamp(kind, 0.0, 1.0).mul(float(1.0).sub(step(1.5, kind)));
    const isPlunge = step(2.5, kind);
    const isVeil = step(1.5, kind).mul(float(1.0).sub(isPlunge));
    const isOverlay = max(isVeil, isPlunge);
    const dir = normalize(vec2(aInfo.z, aInfo.w).add(vec2(1e-4, 0.0)));
    const acrossDir = vec2(dir.y.negate(), dir.x);
    const fx = fuv.x;
    const fy = fuv.y;
    const sp = speed.mul(float(1.0).sub(isLake));
    const Ng = normalize(normalWorld);
    const L = normalize(uSunDir);
    const sunUp = smoothstep(-0.02, 0.1, L.y);
    const sunIrr = uSunColor.mul(max(L.y, 0.0)).mul(0.3183);
    const ambient = mix(uZenith, uHorizon, 0.45).mul(0.85);
    const z0 = float(0);
    // Game-zoom factor: 0 at close-up shots (~14 units), 1 at the default game camera (~40 units). Thin foam
    // streaks alias away at distance, so falls, chutes and plunge boil fill in towards solid whitewater (#132).
    const farK = smoothstep(16.0, 40.0, dist);

    // Helper for distinct frothy vertical waterfall streams (only evaluated on waterfall veils & steep faces).
    const sampleFallRibbons = () => {
      const fAcross = mix(dot(P.xz, acrossDir), fx, isVeil);
      const fAlong = mix(P.y.negate().mul(1.6), fy, isVeil);
      const colStream = foamNode.sample(vec2(fAcross.mul(1.35), fAlong.mul(0.11).sub(t.mul(0.62)))).level(z0).g;
      const r1s = foamNode.sample(vec2(fAcross.mul(2.4).add(0.23), fAlong.mul(0.22).sub(t.mul(0.95)))).level(z0).r;
      const r2s = foamNode.sample(vec2(fAcross.mul(4.8).add(0.61), fAlong.mul(0.45).sub(t.mul(1.38)))).level(z0).g;
      const br = foamNode.sample(vec2(fAcross.mul(0.9).add(0.13), fAlong.mul(0.14).sub(t.mul(0.55)))).level(z0).g;
      // Fine streak octaves settle towards their mean at the game camera (no sparkling sub-pixel speckle).
      // ALU blend, not a variable-LOD fetch: per-pixel .level() cost ~0.8 ms GPU on the wide view.
      const r1 = mix(r1s, float(0.5), farK.mul(0.6));
      const r2 = mix(r2s, float(0.5), farK.mul(0.7));
      // Distinct frothy columns separated by translucent turquoise/dark-rock channels (#132).
      const streamEnv = smoothstep(0.28, 0.82, colStream);
      const patNear = clamp(
        streamEnv.mul(0.58).add(r1.mul(0.42)).add(r1.mul(r2).mul(0.76)).mul(mix(float(0.46), float(1.1), br)),
        0.0,
        1.0,
      );
      // At the game camera the curtain fills towards a solid white sheet; broad columns still modulate it.
      const patFar = clamp(streamEnv.mul(0.34).add(br.mul(0.3)).add(0.5), 0.0, 1.0);
      const patR = mix(patNear, max(patNear, patFar), farK);
      return { patR, br };
    };

    const outCol = vec3(0.0).toVar();
    const outAlpha = float(0.0).toVar();

    If(isOverlay.greaterThan(0.5), () => {
      // Waterfall veil sheets (kind 2) & organic boiling plunge-pool foam (kind 3).
      // Skips all refraction, depth, caustic & cloud-reflection fetches!
      const NdLOverlay = max(dot(Ng, L), 0.25);

      // Ragged organic lateral & top/bottom veil edge fade (no straight polygonal borders).
      const { patR, br: fallBreak } = sampleFallRibbons();
      const edgeJit = fallBreak.sub(0.5).mul(0.32);
      const lateralFade = float(1.0).sub(smoothstep(mix(float(0.46), float(0.66), farK), 0.98, fx.abs().add(edgeJit)));
      const endFade = smoothstep(0.05, 0.52, fade.add(edgeJit.mul(0.5)));
      const veilA = smoothstep(0.28, 0.78, patR)
        .mul(lateralFade)
        .mul(endFade)
        .mul(mix(float(0.9), float(0.97), farK))
        .mul(uFoamAmt);

      // Plunge-pool radial boiling foam: dense frothy impact core dissolving into lacy bubble trails & aqua rings.
      const radQ = clamp(fx, 0.0, 1.0);
      const pN1 = foamNode.sample(vec2(fy.mul(3.2), radQ.mul(2.0).sub(t.mul(0.58)))).level(z0).r;
      const pN2 = foamNode.sample(P.xz.mul(0.82).sub(dir.mul(t.mul(0.38)))).level(z0).g;
      const pBub = foamNode.sample(P.xz.mul(2.2).add(vec2(t.mul(-0.18), t.mul(0.24)))).level(z0).a;
      const pRings = smoothstep(0.32, 0.84, fract(radQ.mul(2.4).sub(t.mul(0.62)).add(pN2.mul(0.45))));
      const pCore = float(1.0).sub(smoothstep(0.04, 0.42, radQ));
      const pEnv = float(1.0).sub(smoothstep(0.18, 0.98, radQ.add(pN2.sub(0.5).mul(0.34))));
      const pLace = clamp(pN1.mul(0.5).add(pBub.mul(0.42)).add(pRings.mul(0.36)).add(farK.mul(0.18)), 0.0, 1.0);
      const plungeCov = clamp(pCore.mul(0.92).add(pEnv.mul(mix(float(0.58), float(0.9), farK))).mul(fade), 0.0, 1.0).mul(uFoamAmt);
      const plungeA = smoothstep(float(1.0).sub(plungeCov), float(1.0).sub(plungeCov).add(0.32), pLace)
        .mul(smoothstep(0.0, 0.1, plungeCov))
        .mul(pEnv)
        .mul(mix(float(0.92), float(1.0), farK));

      // Dimensional waterfall & plunge foam shading: warm sunlit ivory on dense crests,
      // cool translucent aqua-teal shadow undertone in thinner troughs so foam has crisp 3D depth.
      const foamDens = mix(
        smoothstep(0.26, 0.82, patR),
        smoothstep(0.18, 0.82, pLace.mul(0.68).add(pCore.mul(0.58))),
        isPlunge,
      );
      const foamShadowCol = vec3(0.44, 0.74, 0.84).mul(ambient.mul(1.1).add(sunIrr.mul(0.22)));
      const foamSunCol = vec3(1.07, 1.05, 1.0).mul(sunIrr.mul(float(0.66).add(NdLOverlay.mul(0.58))).add(ambient.mul(0.96)));
      const overlayFoamCol = mix(foamShadowCol, foamSunCol, smoothstep(0.14, 0.86, foamDens.mul(0.78).add(NdLOverlay.mul(0.32))));

      outCol.assign(overlayFoamCol);
      outAlpha.assign(clamp(mix(veilA, plungeA, isPlunge), 0.0, 1.0));
    }).Else(() => {
      // Heightfield water depth (fallback + deep carved channel floor).
      const hUv = P.xz.mul(uHf.x).add(0.5).div(uHf.y);
      const ground = heightTexNode.sample(hUv).level(z0).r;
      const depthTex = mix(depthBias, P.y.sub(ground), uUseHf);
      const depthHf = max(max(depthTex, depthBias), 0.0);

      // Variance-preserving 2-phase flow advection + velocity-stretched anisotropic ripples.
      const jit = foamNode.sample(P.xz.mul(0.043)).level(z0).b;
      const ph0 = fract(t.mul(0.18).add(jit));
      const ph1 = fract(ph0.add(0.5));
      const w0 = float(1.0).sub(ph0.mul(2.0).sub(1.0).abs());
      const w1 = float(1.0).sub(w0);
      // Compensate linear cross-fade variance drop (1 / sqrt(w0^2 + w1^2)) -> eliminates ~2.7 s pulse.
      const flowGain = float(1.0).div(sqrt(max(w0.mul(w0).add(w1.mul(w1)), 0.25)));
      const vel = dir.mul(min(sp, 3.0)).mul(1.9);
      const wind = vec2(t.mul(0.011), t.mul(0.007));
      const q0 = P.xz.add(wind).sub(vel.mul(ph0));
      const q1 = P.xz.add(wind).sub(vel.mul(ph1)).add(vec2(0.31, 0.57));

      // Anisotropic stretch along flow direction: round glassy ripples on lakes (1.0), sleek streaks in rapids/chutes.
      const stretch = float(1.0).add(clamp(sp.sub(0.2), 0.0, 2.5).mul(0.75)).add(steep.mul(1.0));
      const flowCoord = (q: Node<'vec2'>) => vec2(dot(q, acrossDir), dot(q, dir).div(stretch));
      const fq0 = flowCoord(q0);
      const fq1 = flowCoord(q1);

      const flowN = (sc: number, off: number) =>
        nrm0(fq0.mul(sc).add(off)).mul(w0).add(nrm0(fq1.mul(sc).add(off)).mul(w1)).mul(flowGain);
      const flowF = (sc: number, ch: 'r' | 'g' | 'a') => {
        const A = foamNode.sample(fq0.mul(sc)).level(z0);
        const B = foamNode.sample(fq1.mul(sc)).level(z0);
        const raw = A[ch].mul(w0).add(B[ch].mul(w1));
        return clamp(raw.sub(0.5).mul(flowGain).add(0.5), 0.0, 1.0);
      };
      const s1 = flowN(0.32, 0.0);
      const s2 = flowN(0.76, 0.37);
      const s3 = flowN(1.85, 0.71);
      // Crisp fine velocity-stretched streamline ripples for glistening liquid flow definition.
      const s4 = flowN(3.1, 0.19);
      const amp = mix(float(0.24).add(min(speed, 3.0).mul(0.11)).add(steep.mul(0.26)), float(0.125), isLake);
      const sRaw = s1.mul(0.45).add(s2.mul(0.32)).add(s3.mul(0.24)).add(s4.mul(0.16)).mul(amp);
      // Elongated streaks carry crisper cross-stream slopes so flowing water catches gleaming streamlines.
      const sT = vec2(sRaw.x.mul(mix(float(1.0), float(1.32), smoothstep(1.0, 2.4, stretch))), sRaw.y.div(sqrt(stretch)));
      const pw = acrossDir.mul(sT.x).add(dir.mul(sT.y));
      const N = normalize(Ng.add(vec3(pw.x, 0.0, pw.y)));

      const NdV = clamp(dot(N, V), 0.04, 1.0);
      // Physical water Schlick Fresnel (F0 = 0.022, power 4.8) so calm lakes stay clear blue-green at
      // mid camera angles while preserving crisp sky reflection at grazing angles (#133).
      const slopeMask = smoothstep(0.03, 0.24, steep);
      const fNdV = mix(NdV, max(NdV, clamp(V.y, 0.08, 1.0)), slopeMask.mul(0.78));
      const FBase = clamp(float(0.022).add(pow(float(1.0).sub(fNdV), 4.8).mul(0.92)), 0.022, 0.92);
      const F = FBase.mul(float(1.0).sub(smoothstep(0.06, 0.35, steep).mul(0.42)));

      // Glassy sky + sunlit drifting cloud reflections + bank-wall occlusion.
      const R = reflect(V.negate(), N);
      const reflSky = skyCloudRefl(P, R);
      const rA = P.add(R.mul(0.5));
      const rB = P.add(R.mul(1.4));
      const bankA = heightTexNode.sample(rA.xz.mul(uHf.x).add(0.5).div(uHf.y)).level(z0).r.sub(rA.y);
      const bankB = heightTexNode.sample(rB.xz.mul(uHf.x).add(0.5).div(uHf.y)).level(z0).r.sub(rB.y);
      const occl = smoothstep(-0.05, 0.22, max(bankA, bankB)).mul(uUseHf).mul(0.76);

      // Tight crisp GGX sun glints + subtle sheen lobe so flowing streamlines sparkle like liquid glass.
      const a2 = clamp(
        mix(float(0.002).add(min(speed, 3.0).mul(0.0022)).add(steep.mul(0.036)), float(0.0014), isLake),
        0.0014, 0.1,
      );
      const H = normalize(L.add(V));
      const NdL = max(dot(N, L), 0.0);
      const NdH = max(dot(N, H), 0.0);
      const dd = NdH.mul(NdH).mul(a2.sub(1.0)).add(1.0);
      const D = a2.div(float(3.14159).mul(dd).mul(dd));
      const a2Broad = min(a2.mul(7.0), float(0.24));
      const ddB = NdH.mul(NdH).mul(a2Broad.sub(1.0)).add(1.0);
      const DBroad = a2Broad.div(float(3.14159).mul(ddB).mul(ddB));
      const vis = float(0.5).div(
        NdL.mul(sqrt(NdV.mul(NdV).mul(float(1.0).sub(a2)).add(a2)))
          .add(NdV.mul(sqrt(NdL.mul(NdL).mul(float(1.0).sub(a2)).add(a2))))
          .add(1e-4),
      );
      const spec = min(uSunColor.mul(D.add(DBroad.mul(0.18))).mul(vis).mul(F.add(0.03)).mul(NdL).mul(sunUp), vec3(32.0));

      const light = sunIrr.mul(float(0.55).add(NdL.mul(0.45))).add(ambient);
      const refl = mix(reflSky, lin(vec3(0.16, 0.2, 0.11)).mul(ambient.add(sunIrr.mul(0.5))), occl);

      // ---- White water & aerated foam patterns ----------------------------------------------
      const lace = flowF(0.62, 'r');
      const lace2 = flowF(1.45, 'r');
      const bub = flowF(2.6, 'a');
      const brk = foamNode.sample(P.xz.mul(0.15).sub(dir.mul(t.mul(sp).mul(0.04)))).level(z0).g;
      // Fine lace averages to grey at the game camera: lift it so churn below falls stays a white boil.
      const pat = clamp(lace.mul(0.5).add(lace2.mul(0.35)).add(bub.mul(0.3)).add(farK.mul(foamAttr).mul(0.3)), 0.0, 1.0);

      const face = smoothstep(mix(float(0.18), float(0.12), farK), mix(float(0.52), float(0.4), farK), steep);
      // Distinct vertical whitewater streams with translucent dark-rock & turquoise gaps between ribbons (#132).
      const fallFoam = float(0.0).toVar();
      If(steep.greaterThan(0.14), () => {
        const { patR } = sampleFallRibbons();
        fallFoam.assign(face.mul(smoothstep(0.28, 0.76, patR).mul(0.92)).mul(uFoamAmt));
      });
      const rapid = smoothstep(1.3, 3.0, speed).mul(float(1.0).sub(face)).mul(0.48);
      // Terrace drop chutes: frothy whitewater ribbons breaking over 1-tile steps without muddying calm meanders (#132).
      const chuteFoam = smoothstep(0.13, 0.34, steep).mul(float(1.0).sub(face)).mul(mix(float(0.5), float(0.8), farK));
      const chuteThreads = float(0.0).toVar();
      If(steep.greaterThan(0.08), () => {
        const csA = foamNode.sample(vec2(fq0.x.mul(3.4), fq0.y.mul(0.42))).level(z0).r;
        const csB = foamNode.sample(vec2(fq1.x.mul(3.4), fq1.y.mul(0.42))).level(z0).r;
        const csMix = clamp(csA.mul(w0).add(csB.mul(w1)).sub(0.5).mul(flowGain).add(0.5), 0.0, 1.0);
        const threadMask = smoothstep(mix(float(0.46), float(0.3), farK), 0.8, csMix.mul(0.9).add(brk.mul(0.34)).add(farK.mul(0.12)));
        // Game camera: threads merge into a broken white band across each terrace step.
        const tm = mix(threadMask, clamp(threadMask.add(brk.mul(0.4)).add(0.42), 0.0, 1.0), farK);
        const stepRamp = smoothstep(mix(float(0.12), float(0.08), farK), mix(float(0.34), float(0.24), farK), steep);
        chuteThreads.assign(stepRamp.mul(float(1.0).sub(face.mul(0.48))).mul(tm).mul(mix(float(0.86), float(0.95), farK)).mul(uFoamAmt));
      });

      // Estuary: delicate wispy surf break-up where river meets ocean (zero milky blanket).
      const estShare = maskNode.sample(P.xz.div(uMaskSize)).level(z0).g;
      const estuaryFoam = estShare.mul(float(1.0).sub(estShare)).mul(4.0).mul(uUseMask)
        .mul(smoothstep(0.58, 0.9, brk.mul(0.5).add(lace.mul(0.6))))
        .mul(smoothstep(uSeaY.add(0.42), uSeaY.add(0.14), P.y))
        .mul(0.18);

      // Dimensional whitewater shading: cool aqua-blue shadow undertone in recessed foam,
      // warm sunlit ivory highlights on dense sun-facing crests.
      const foamShadow = vec3(0.62, 0.82, 0.86).mul(ambient.mul(1.1).add(sunIrr.mul(0.25)));
      const foamCrest = vec3(1.02, 1.0, 0.96).mul(sunIrr.mul(float(0.58).add(NdL.mul(0.48))).add(ambient.mul(0.95)));
      const foamCol = mix(foamShadow, foamCrest, smoothstep(0.15, 0.85, pat.mul(0.55).add(NdL.mul(0.55))));

      // Sea cross-fade at river mouths: organic ragged dissolve into the coastal bay.
      const seaMask = smoothstep(0.08, 0.72, estShare.add(brk.sub(0.5).mul(0.48)));
      const seaH = smoothstep(uSeaY.add(0.25), uSeaY.add(0.03), P.y);
      const sea = float(1.0).sub(mix(seaH, seaMask, uUseMask));

      const Tr = refract(V.negate(), N, 0.75);
      const cosT = max(Tr.y.negate(), 0.28);

      if (refractOn && opts.viewport) {
        // Screen-space refraction + true scene-depth optical thickness + 3D riverbed caustics.
        const fragZ = positionView.z.negate();
        const nView = cameraViewMatrix.mul(vec4(pw.x, 0.0, pw.y, 0.0)).xy;
        const refractOff = vec2(nView.x, nView.y.negate())
          .mul(float(0.044).mul(float(1.0).sub(F)).mul(float(1.0).sub(face.mul(0.75))).div(float(1.0).add(dist.mul(0.024))));
        const refr = sampleRefractedScene(opts.viewport, refractOff, fragZ, dispersionOn);
        const optDepth = refr.rayDepth;
        const vDepth = refr.vertDepth;
        const colorDepth = max(vDepth, depthBias.mul(0.35));
        const bodyBase = mix(
          mix(uShallowCol, uMidCol, smoothstep(0.05, 0.45, colorDepth)),
          uDeepCol,
          smoothstep(0.4, 1.3, colorDepth),
        );
        // Deep lake pools (> 1.0 depth) sink into richer sapphire-jade while shallow rims stay crystal-clear.
        const deepPool = smoothstep(1.0, 2.05, vDepth);
        const body = mix(bodyBase, uDeepCol.mul(vec3(0.76, 0.85, 0.94)), deepPool.mul(0.48));

        // Sun-projected 3D caustics onto actual riverbed pebbles, submerged boulders & cliff walls.
        const cauProj = refr.bedWorld.xz
          .sub(L.xz.div(max(L.y, 0.25)).mul(refr.bedWorld.y))
          .sub(dir.mul(t.mul(min(sp, 1.5)).mul(0.045)));
        const cau1 = foamNode.sample(cauProj.mul(0.58).add(vec2(t.mul(0.048), t.mul(0.028)))).level(z0).b;
        const cau2 = foamNode.sample(vec2(cauProj.y, cauProj.x.negate()).mul(0.48).add(vec2(t.mul(-0.038), t.mul(0.042))).add(0.41)).level(z0).b;
        const cau = cau1.mul(cau2).mul(3.0).add(cau1.add(cau2).mul(0.1))
          .mul(exp(vDepth.mul(-1.55)))
          .mul(smoothstep(0.02, 0.16, vDepth))
          .mul(sunUp).mul(smoothstep(0.06, 0.3, L.y))
          .mul(float(1.0).sub(face))
          .mul(select(refr.isBg, float(0.0), float(1.0)));

        // Apply caustics BEFORE Beer-Lambert absorption so they tint naturally with water depth.
        // Past 1.0 depth, gently accelerate optical thickness so deep lake pits read lush & deep.
        const litScene = refr.sceneCol.add(sunIrr.mul(cau).mul(refr.sceneCol.mul(0.82).add(0.16)).mul(1.05));
        const deepBoost = smoothstep(0.95, 2.0, vDepth).mul(0.68);
        const pathLen = max(optDepth, depthBias.mul(0.18)).add(deepBoost).mul(mix(float(0.84), float(1.0), cosT));
        const Tv = exp(uAbsorb.negate().mul(pathLen));
        const underwater = litScene.mul(Tv).add(body.mul(light).mul(float(1.0).sub(Tv)));

        // Organic, noise-broken scene-depth contact foam around bridge piers, boulders & rapids;
        // subdued & broken on calm vertical cliff walls so no uniform bright outline hugs meanders.
        const wallBreak = smoothstep(0.32, 0.8, brk.mul(0.6).add(lace.mul(0.55)));
        const contactFoam = float(1.0).sub(smoothstep(0.012, float(0.13).add(brk.mul(0.12)), refr.rayDepth0))
          .mul(wallBreak)
          .mul(float(1.0).sub(face))
          .mul(mix(float(0.34).add(smoothstep(0.45, 2.2, speed).mul(0.44)), float(0.18), isLake))
          .mul(select(refr.isBg, float(0.0), float(1.0)));
        const cov = clamp(
          max(max(max(foamAttr.mul(mix(float(0.95), float(1.6), farK)).mul(float(1.0).sub(face.mul(0.55))), max(rapid, chuteFoam).mul(brk.add(0.32))), contactFoam), estuaryFoam),
          0.0, 1.0,
        ).mul(uFoamAmt);
        const patFoam = smoothstep(float(1.0).sub(cov), float(1.0).sub(cov).add(0.3), pat).mul(smoothstep(0.0, 0.1, cov));
        const foam = clamp(max(max(patFoam, chuteThreads), fallFoam), 0.0, 1.0);

        const waterCol = mix(mix(underwater, refl, F).add(spec), foamCol, foam);
        // Soft feather over the very thin 0..4.5 cm contact edge; keep waterfall whitewater opaque at coastal lips (#132).
        const edgeAlpha = select(refr.isBg, float(1.0), smoothstep(0.0, 0.045, max(refr.rayDepth0, depthBias.mul(0.2))));
        const foamEdge = mix(edgeAlpha, float(1.0), foam.mul(0.85));
        const seaFade = mix(sea, float(1.0), face.mul(0.85));
        const waterAlpha = clamp(smoothstep(0.1, 0.75, fade).mul(foamEdge).mul(seaFade), 0.0, 1.0);

        outCol.assign(waterCol);
        outAlpha.assign(waterAlpha);
      } else {
        // Fast fallback (`low` preset): heightfield Beer-Lambert + scalar alpha (zero framebuffer copy).
        const body = mix(mix(uShallowCol, uMidCol, smoothstep(0.04, 0.4, depthHf)), uDeepCol, smoothstep(0.35, 1.3, depthHf));
        const Tv = exp(uAbsorb.negate().mul(depthHf.add(0.03)).div(max(NdV, 0.22)));
        const Tm = dot(Tv, vec3(0.25, 0.45, 0.3));
        const cover = float(1.0).sub(Tm);

        const bedP = P.xz.add(dir.mul(t.mul(min(sp, 1.5)).mul(0.04)));
        const cau1 = foamNode.sample(bedP.mul(0.62).add(vec2(t.mul(0.05), t.mul(0.03)))).level(z0).b;
        const cau2 = foamNode.sample(vec2(bedP.y, bedP.x.negate()).mul(0.5).add(vec2(t.mul(-0.04), t.mul(0.045))).add(0.41)).level(z0).b;
        const cau = cau1.mul(cau2).mul(2.4).mul(exp(depthHf.mul(-2.2))).mul(smoothstep(0.02, 0.15, depthHf)).mul(sunUp).mul(float(1.0).sub(steep));

        const shoreLine = float(1.0).sub(smoothstep(0.015, float(0.08).add(brk.mul(0.1)), depthTex)).mul(uUseHf)
          .mul(float(1.0).sub(smoothstep(0.25, 0.4, depthBias)))
          .mul(mix(float(0.5).add(min(speed, 3.0).mul(0.15)), float(0.3), isLake));
        const cov = clamp(
          max(max(max(foamAttr.mul(mix(float(0.95), float(1.6), farK)).mul(float(1.0).sub(face.mul(0.55))), max(rapid, chuteFoam).mul(brk.add(0.32))), shoreLine), estuaryFoam),
          0.0, 1.0,
        ).mul(uFoamAmt);
        const patFoam = smoothstep(float(1.0).sub(cov), float(1.0).sub(cov).add(0.3), pat).mul(smoothstep(0.0, 0.1, cov));
        const foam = clamp(max(max(patFoam, chuteThreads), fallFoam), 0.0, 1.0);

        const col = body.mul(light).mul(cover).mul(float(1.0).sub(F)).add(refl.mul(F)).add(spec).add(sunIrr.mul(cau).mul(0.22).mul(Tm)).toVar();
        const alpha = clamp(cover.mul(float(1.0).sub(F)).add(F), 0.0, 1.0).toVar();
        col.assign(mix(col, foamCol, foam));
        alpha.assign(mix(alpha, 1.0, foam));

        const shore = mix(float(1.0), smoothstep(0.0, 0.045, depthTex), uUseHf.mul(float(1.0).sub(smoothstep(0.25, 0.4, depthBias))));
        const k = clamp(smoothstep(0.1, 0.75, fade).mul(shore).mul(sea), 0.0, 1.0);
        outCol.assign(col.div(max(alpha, 0.02)));
        outAlpha.assign(alpha.mul(k));
      }
    });

    return vec4(outCol, outAlpha);
  })();

  const material = new MeshBasicNodeMaterial();
  material.transparent = true;
  material.premultipliedAlpha = false;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  material.fog = true;

  let curRefract = !!opts.viewport;
  let curDispersion = false;
  const applyShaderGraph = (refractOn: boolean, dispersionOn: boolean): void => {
    const shade = buildShade(refractOn, dispersionOn);
    material.colorNode = shade.rgb;
    material.opacityNode = shade.a;
  };
  applyShaderGraph(curRefract, curDispersion);

  return {
    material,
    uTime: uTimeObj,
    syncHeightTexture() {
      if (hasHf && heightTexNode.value !== hf0.uHeightTex.value) heightTexNode.value = hf0.uHeightTex.value;
    },
    setEstuaryMask(tex, size) {
      maskNode.value = tex;
      uMaskSize.value = size;
      uUseMask.value = 1;
    },
    applySettings(s) {
      const murk = THREE.MathUtils.lerp(1.8, 0.6, THREE.MathUtils.clamp(s.waterClarity, 0, 1));
      uAbsorb.value.set(2.6 * murk, 0.85 * murk, 0.7 * murk);
      uFoamAmt.value = THREE.MathUtils.clamp(s.foam, 0, 2);
      if (s.clouds !== undefined) uCloudsOn.value = s.clouds ? 1 : 0;

      const nextRefract = !!opts.viewport && (s.refraction ?? true);
      const nextDispersion = nextRefract && (s.dispersion ?? false);
      if (nextRefract !== curRefract || nextDispersion !== curDispersion) {
        curRefract = nextRefract;
        curDispersion = nextDispersion;
        applyShaderGraph(curRefract, curDispersion);
        material.needsUpdate = true;
      }
    },
    applyLook(look) {
      const pal = riverWaterPalette(look.riverWaterColor);
      uShallowCol.value.set(...pal.shallow);
      uMidCol.value.set(...pal.mid);
      uDeepCol.value.set(...pal.deep);
    },
    dispose() {
      material.dispose();
      normalMap.dispose();
      foamTex.dispose();
      emptyMask.dispose();
    },
  };
}
