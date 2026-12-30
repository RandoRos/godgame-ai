import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, uniform, attribute, reference, texture, uv, vec2, vec3, vec4, float, dot, mix, smoothstep, clamp, max, min,
  pow, exp, sqrt, normalize, reflect, length, step, fract, positionWorld, cameraPosition, normalWorld,
} from 'three/tsl';
import { makeFoamTexture, makeWaterNormalTexture } from './oceanTextures';
import type { TerrainUniforms } from './terrainLook';
import { DEFAULT_LOOK, riverWaterPalette, type LookSettings } from './look';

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
  applySettings(s: { waterClarity: number; foam: number }): void;
  /** Dev-only Look freshwater colour override (shallow/mid/deep body ramp, #83). */
  applyLook(look: Pick<LookSettings, 'riverWaterColor'>): void;
  dispose(): void;
}

export function createFreshwater(hf?: TerrainUniforms, light?: FreshwaterLightUniforms): Freshwater {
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
  const uUseHf = uniform(hasHf ? 1 : 0);
  const uUseMask = uniform(0);
  const uMaskSize = uniform(1);
  const emptyMask = new THREE.DataTexture(new Uint16Array([0, 0]), 1, 1, THREE.RGFormat, THREE.HalfFloatType);
  emptyMask.needsUpdate = true;
  const maskNode = texture(emptyMask);

  const heightTexNode = texture(hf0.uHeightTex.value);
  const normalNode = texture(normalMap);
  const foamNode = texture(foamTex);

  const aWater = attribute('aWater', 'vec4');
  const aInfo = attribute('aInfo', 'vec4');
  const lin = (c: Node<'vec3'>) => pow(c, vec3(2.2));
  const nrm = (p: Node<'vec2'>) => {
    const n = normalNode.sample(p).xyz.mul(2.0).sub(1.0);
    return n.xy.div(max(n.z, 0.25));
  };

  const shade = Fn(() => {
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
    const isVeil = step(1.5, kind);
    const dir = normalize(vec2(aInfo.z, aInfo.w).add(vec2(1e-4, 0.0)));
    const acrossDir = vec2(dir.y.negate(), dir.x);

    // Water depth under this pixel from the smoothed terrain height field.
    const hUv = P.xz.mul(uHf.x).add(0.5).div(uHf.y);
    const ground = heightTexNode.sample(hUv).r;
    const depthTex = mix(depthBias, P.y.sub(ground), uUseHf);
    const depth = max(max(depthTex, depthBias), 0.0);

    // Flow map (world space): two phases of the ripple textures advected downstream by dir * speed and
    // cross-faded, so meanders, junctions and lakes share one continuous pattern. Lakes drift with the wind.
    const fx = fuv.x;
    const fy = fuv.y;
    const sp = speed.mul(float(1.0).sub(isLake));
    const jit = foamNode.sample(P.xz.mul(0.043)).b;
    const ph0 = fract(t.mul(0.18).add(jit));
    const ph1 = fract(ph0.add(0.5));
    const w0 = float(1.0).sub(ph0.mul(2.0).sub(1.0).abs());
    const w1 = float(1.0).sub(w0);
    const vel = dir.mul(min(sp, 3.0)).mul(1.9);
    const wind = vec2(t.mul(0.011), t.mul(0.007));
    const q0 = P.xz.add(wind).sub(vel.mul(ph0));
    const q1 = P.xz.add(wind).sub(vel.mul(ph1)).add(vec2(0.31, 0.57));
    const flowN = (sc: number, off: number) =>
      nrm(q0.mul(sc).add(off)).mul(w0).add(nrm(q1.mul(sc).add(off)).mul(w1));
    const flowF = (sc: number, ch: 'r' | 'g' | 'a') => {
      const A = foamNode.sample(q0.mul(sc));
      const B = foamNode.sample(q1.mul(sc));
      return A[ch].mul(w0).add(B[ch].mul(w1));
    };
    const s1 = flowN(0.3, 0.0);
    const s2 = flowN(0.71, 0.37);
    const s3 = flowN(1.7, 0.71);
    const amp = mix(float(0.16).add(min(speed, 3.0).mul(0.07)).add(steep.mul(0.25)), float(0.11), isLake);
    const sT = s1.mul(0.5).add(s2.mul(0.35)).add(s3.mul(0.25)).mul(amp);
    // Tangent (across, along) -> world xz. Lakes: dir = +z so across = -x.
    const pw = acrossDir.mul(sT.x).add(dir.mul(sT.y));
    const Ng = normalize(normalWorld);
    const N = normalize(Ng.add(vec3(pw.x, 0.0, pw.y))).toVar();

    const NdV = clamp(dot(N, V), 0.04, 1.0);
    const F = float(0.02).add(pow(float(1.0).sub(NdV), 5.0).mul(0.98));
    const L = normalize(uSunDir);
    const sunUp = smoothstep(-0.02, 0.1, L.y);

    // Sky reflection (analytic gradient, same palette as the ocean's fallback reflection).
    const R = reflect(V.negate(), N);
    const reflSky = mix(uHorizon.mul(1.05), uZenith, smoothstep(0.0, 0.6, max(R.y, 0.0)));
    // Bank occlusion: two steps along the reflected ray over the height field; where a bank or wall
    // rises above the ray, the surface mirrors dark wet earth and grass instead of the pale sky.
    const rA = P.add(R.mul(0.5));
    const rB = P.add(R.mul(1.4));
    const bankA = heightTexNode.sample(rA.xz.mul(uHf.x).add(0.5).div(uHf.y)).r.sub(rA.y);
    const bankB = heightTexNode.sample(rB.xz.mul(uHf.x).add(0.5).div(uHf.y)).r.sub(rB.y);
    const occl = smoothstep(-0.05, 0.2, max(bankA, bankB)).mul(uUseHf).mul(0.85);

    // GGX sun glints; rougher on fast water.
    const a2 = clamp(float(0.004).add(min(speed, 3.0).mul(0.004)).add(steep.mul(0.05)), 0.003, 0.12);
    const H = normalize(L.add(V));
    const NdL = max(dot(N, L), 0.0);
    const NdH = max(dot(N, H), 0.0);
    const dd = NdH.mul(NdH).mul(a2.sub(1.0)).add(1.0);
    const D = a2.div(float(3.14159).mul(dd).mul(dd));
    const vis = float(0.5).div(
      NdL.mul(sqrt(NdV.mul(NdV).mul(float(1.0).sub(a2)).add(a2)))
        .add(NdV.mul(sqrt(NdL.mul(NdL).mul(float(1.0).sub(a2)).add(a2))))
        .add(1e-4),
    );
    const spec = min(uSunColor.mul(D).mul(vis).mul(F.add(0.02)).mul(NdL).mul(sunUp), vec3(24.0));

    // Body colour: pale teal shallows over the bed -> blue-green pools (Beer-Lambert path length).
    const sunIrr = uSunColor.mul(max(L.y, 0.0)).mul(0.3183);
    const ambient = mix(uZenith, uHorizon, 0.45).mul(0.85);
    const light = sunIrr.mul(float(0.55).add(NdL.mul(0.45))).add(ambient);
    const refl = mix(reflSky, lin(vec3(0.17, 0.21, 0.11)).mul(ambient.add(sunIrr.mul(0.5))), occl);
    const body = mix(mix(uShallowCol, uMidCol, smoothstep(0.04, 0.4, depth)), uDeepCol, smoothstep(0.35, 1.3, depth));
    const cosT = max(NdV, 0.22);
    const Tv = exp(uAbsorb.negate().mul(depth.add(0.03)).div(cosT));
    const Tm = dot(Tv, vec3(0.25, 0.45, 0.3));
    const cover = float(1.0).sub(Tm);

    // Caustics dancing on the visible bed in the shallows.
    const bedP = P.xz.add(dir.mul(t.mul(min(sp, 1.5)).mul(0.04)));
    const cau1 = foamNode.sample(bedP.mul(0.62).add(vec2(t.mul(0.05), t.mul(0.03)))).b;
    const cau2 = foamNode.sample(vec2(bedP.y, bedP.x.negate()).mul(0.5).add(vec2(t.mul(-0.04), t.mul(0.045))).add(0.41)).b;
    const cau = cau1.mul(cau2).mul(2.4).mul(exp(depth.mul(-2.2))).mul(smoothstep(0.02, 0.15, depth)).mul(sunUp).mul(float(1.0).sub(steep));

    const col = body.mul(light).mul(cover).mul(float(1.0).sub(F)).add(refl.mul(F)).add(spec).add(sunIrr.mul(cau).mul(0.22).mul(Tm)).toVar();
    const alpha = clamp(cover.mul(float(1.0).sub(F)).add(F), 0.0, 1.0).toVar();

    // ---- White water ------------------------------------------------------------------------
    const lace = flowF(0.62, 'r');
    const lace2 = flowF(1.45, 'r');
    const bub = flowF(2.6, 'a');
    const brk = foamNode.sample(P.xz.mul(0.15).sub(dir.mul(t.mul(sp).mul(0.04)))).g;
    const pat = clamp(lace.mul(0.5).add(lace2.mul(0.35)).add(bub.mul(0.3)), 0.0, 1.0);
    // Waterfall faces: fast vertical streaks (veil sheets use their own uv; surface faces use world
    // across-flow position and height).
    const fAcross = mix(dot(P.xz, acrossDir), fx, isVeil);
    const fAlong = mix(P.y.negate().mul(1.6), fy, isVeil);
    const fallStreak = foamNode.sample(vec2(fAcross.mul(1.4), fAlong.mul(0.22).sub(t.mul(0.85)))).g;
    const fallFine = foamNode.sample(vec2(fAcross.mul(3.2).add(0.5), fAlong.mul(0.5).sub(t.mul(1.25)))).r;
    const face = smoothstep(0.2, 0.55, steep);
    const fallFoam = face.mul(smoothstep(0.3, 0.7, fallStreak.mul(0.6).add(fallFine.mul(0.55)))).mul(0.9).add(face.mul(0.08));
    // Rapids: streaky patches where the reach is fast; lip and plunge churn from the attribute.
    const rapid = smoothstep(1.4, 3.2, speed).mul(float(1.0).sub(face)).mul(0.6);
    // Shore foam where water thins out against the ground (real depth only).
    const shoreLine = float(1.0).sub(smoothstep(0.015, float(0.08).add(brk.mul(0.1)), depthTex)).mul(uUseHf)
      .mul(float(1.0).sub(smoothstep(0.25, 0.4, depthBias)))
      .mul(mix(float(0.55).add(min(speed, 3.0).mul(0.15)), float(0.35), isLake));
    // Chutes: sloped reaches below waterfall steepness break into flow-aligned white streaks
    // instead of reading as smooth glass ramps.
    const chute = smoothstep(0.06, 0.25, steep).mul(float(1.0).sub(face)).mul(0.6);
    // Estuary: a ragged churn band where river water meets the sea (mid sea share of the estuary mask).
    const estShare = maskNode.sample(P.xz.div(uMaskSize)).g;
    const estuaryFoam = estShare.mul(float(1.0).sub(estShare)).mul(4.0).mul(uUseMask)
      .mul(smoothstep(0.35, 0.75, brk.add(lace.mul(0.35)))).mul(smoothstep(uSeaY.add(0.55), uSeaY.add(0.2), P.y)).mul(0.85);
    const cov = clamp(max(max(max(foamAttr.mul(float(1.0).sub(face.mul(0.75))), max(rapid, chute).mul(brk.add(0.3))), shoreLine), estuaryFoam), 0.0, 1.0).mul(uFoamAmt);
    const patFoam = smoothstep(float(1.0).sub(cov), float(1.0).sub(cov).add(0.3), pat).mul(smoothstep(0.0, 0.1, cov));
    const foam = clamp(max(patFoam, fallFoam), 0.0, 1.0);
    const foamCol = vec3(0.93, 0.97, 0.98).mul(sunIrr.mul(float(0.6).add(NdL.mul(0.4))).add(ambient));
    col.assign(mix(col, foamCol, foam));
    alpha.assign(mix(alpha, 1.0, foam));

    // Waterfall veil sheets: aerated curtain with gaps, fading at the sheet edges (uv.x in -1..1 there).
    const veilA = smoothstep(0.2, 0.7, fallStreak.mul(0.7).add(fallFine.mul(0.5))).mul(float(1.0).sub(smoothstep(0.55, 1.0, fx.abs())));
    col.assign(mix(col, foamCol.mul(veilA.mul(0.85)), isVeil));
    alpha.assign(mix(alpha, veilA.mul(0.85), isVeil));

    // Soft shoreline (real depth) and ribbon end / bank fades.
    // Deep carved channels (large depth floor) meet walls, not beaches: no contact fade there.
    const shore = mix(float(1.0), smoothstep(0.0, 0.045, depthTex), uUseHf.mul(float(1.0).sub(smoothstep(0.25, 0.4, depthBias))).mul(float(1.0).sub(isVeil)));
    // Sea: the estuary mask's sea share (ragged by the break noise so mouths don't end on a straight seam),
    // else a fade just above sea level.
    const seaShare = estShare;
    const seaMask = smoothstep(0.15, 0.85, seaShare.add(brk.sub(0.5).mul(0.5)));
    const seaH = smoothstep(uSeaY.add(0.25), uSeaY.add(0.03), P.y);
    const sea = float(1.0).sub(mix(seaH, seaMask, uUseMask).mul(float(1.0).sub(isVeil)));
    // Sharpened so draped ribbons get a crisp bank edge instead of a wide milky fringe over grass.
    const k = clamp(smoothstep(0.1, 0.75, fade).mul(shore).mul(sea), 0.0, 1.0);
    // `col` is premultiplied (emitted light; the bed shows through with 1 - alpha). three multiplies
    // rgb by alpha again for premultipliedAlpha materials, so divide it back out here.
    return vec4(col.div(max(alpha, 0.02)), alpha.mul(k));
  })();

  const material = new MeshBasicNodeMaterial();
  material.transparent = true;
  material.premultipliedAlpha = true;
  material.depthWrite = false;
  material.side = THREE.DoubleSide;
  material.fog = true;
  material.colorNode = shade.rgb;
  material.opacityNode = shade.a;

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
