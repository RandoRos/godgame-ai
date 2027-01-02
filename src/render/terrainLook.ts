import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, struct, uniform, attribute, reference, texture, vec2, vec3, float, int, floor, fract, dot, mix, smoothstep,
  max, abs, pow, sin, cos, exp, step, length, normalize, select, positionWorld, normalWorld, cameraPosition,
  transformNormalToView, dFdx, dFdy,
} from 'three/tsl';
import type { TerrainMeshUniforms } from './terrainMesh';
import type { TerrainTextures } from './texturesTerrain';
import { NO_PHOTO, type PhotoFlags } from './terrainPhoto';
import { DEFAULT_LOOK, terrainLookPalette, type LookSettings, type TerrainLookKey } from './look';

/** Terrain material with a switchable photo/procedural graph for the grass and dirt layers. */
export interface TerrainSurfaceMaterial extends MeshStandardNodeMaterial {
  /** Rebuilds the node graph (one shader recompile) for the layers that now hold photo data. */
  setPhotoLayers(p: PhotoFlags): void;
  /** Toggle refractive-water seabed mode (disables legacy fake teal bed darkening to avoid double-absorption). */
  setWaterRefraction(on: boolean): void;
  /** Live-update terrain grass, cliff strata, rock peak, pebble and silt tints without recompiling (#85). */
  applyLook(look: Pick<LookSettings, TerrainLookKey>): void;
}

/** World-space texture frequency of the photo layers (repeats per world unit = per tile). */
export const PHOTO_SCALE = { grass: 1.05, dirt: 0.6 } as const;

export interface TerrainUniforms {
  uHeightTex: { value: THREE.Texture };
  uHf: { value: THREE.Vector2 };
  uWaterY: { value: number };
}

export interface TerrainSurfaceUniforms extends TerrainMeshUniforms {
  uWaterY: { value: number };
}

const tHash = Fn(([p]: [Node<'vec2'>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
});

const tNoise = Fn(([p]: [Node<'vec2'>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(tHash(i), tHash(i.add(vec2(1.0, 0.0))), u.x),
    mix(tHash(i.add(vec2(0.0, 1.0))), tHash(i.add(vec2(1.0, 1.0))), u.x),
    u.y,
  );
});

const tHb = Fn(([w, ha, hb]: [Node<'float'>, Node<'float'>, Node<'float'>]) =>
  select(w.lessThanEqual(0.001), float(0.0), smoothstep(-0.3, 0.3, w.sub(0.5).mul(4.0).add(hb.sub(ha).mul(1.2)))),
);

const TerrainSurf = struct(
  { color: 'vec3', normal: 'vec3', roughness: 'float', ao: 'float' },
  'TerrainSurf',
);

/**
 * TSL `MeshStandardNodeMaterial` with height-blended grass, wildflowers, settlement dirt, golden wet sand,
 * layered sedimentary cliff strata, overhanging grass lips, rocky peaks, and underwater seabed.
 * Compiles natively to both WGSL (WebGPU) and GLSL (WebGL2 fallback); all `textureSample` calls stay
 * in uniform control flow for strict WGSL compliance.
 */
export function makeTerrainSurfaceMaterial(
  u: TerrainSurfaceUniforms, tex: TerrainTextures, photo: PhotoFlags = NO_PHOTO,
): TerrainSurfaceMaterial {
  const mat = new MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 }) as TerrainSurfaceMaterial;

  const uSize = reference('value', 'float', u.uSize);
  const uWaterY = reference('value', 'float', u.uWaterY);
  const uRefractActive = uniform(1);

  // Live-tunable terrain Look uniforms (#85): updated in place by `applyLook` with zero shader recompile.
  const pal0 = terrainLookPalette(DEFAULT_LOOK);
  const mkU = (v: readonly [number, number, number]) => uniform(new THREE.Vector3(v[0], v[1], v[2]));
  const uProcBase = mkU(pal0.procBase);
  const uProcMeadow = mkU(pal0.procMeadow);
  const uProcMoist = mkU(pal0.procMoist);
  const uProcDry = mkU(pal0.procDry);
  const uProcHigh = mkU(pal0.procHigh);
  const uPhotoBase = mkU(pal0.photoBase);
  const uPhotoMeadow = mkU(pal0.photoMeadow);
  const uPhotoMoist = mkU(pal0.photoMoist);
  const uPhotoDry = mkU(pal0.photoDry);
  const uPhotoHigh = mkU(pal0.photoHigh);
  const uCliffDark = mkU(pal0.cliffDark);
  const uCliffShadow = mkU(pal0.cliffShadow);
  const uCliffWarm = mkU(pal0.cliffWarm);
  const uCliffPale = mkU(pal0.cliffPale);
  const uPeakLight = mkU(pal0.peakLight);
  const uPeakDark = mkU(pal0.peakDark);
  const uPebbleLight = mkU(pal0.pebbleLight);
  const uPebbleDark = mkU(pal0.pebbleDark);
  const uSiltLight = mkU(pal0.siltLight);
  const uSiltDark = mkU(pal0.siltDark);
  const settleNode = texture(u.uSettle.value);
  // Keep settleNode.value in sync whenever terrainMesh allocates a new DataTexture on map-size change.
  let curSettle = u.uSettle.value;
  Object.defineProperty(u.uSettle, 'value', {
    get: () => curSettle,
    set: (v: THREE.DataTexture) => {
      curSettle = v;
      settleNode.value = v;
    },
    configurable: true,
    enumerable: true,
  });

  // Optional so hand-built uniform sets (tests) still work: default = no freshwater anywhere.
  const uFresh = u.uFresh ?? { value: new THREE.DataTexture(new Uint16Array([THREE.DataUtils.toHalfFloat(-50), 0, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.HalfFloatType) };
  const freshNode = texture(uFresh.value);
  let curFresh = uFresh.value;
  Object.defineProperty(uFresh, 'value', {
    get: () => curFresh,
    set: (v: THREE.Texture) => {
      curFresh = v;
      freshNode.value = v;
    },
    configurable: true,
    enumerable: true,
  });

  const aAo = attribute('aAo', 'float');

  const sampleLayer = (uvCoord: Node<'vec2'>, layerIdx: number) => {
    const layer = int(layerIdx);
    const a = texture(tex.albedo, uvCoord).depth(layer);
    const d = texture(tex.detail, uvCoord).depth(layer);
    return { c: a.rgb, h: a.a, n: d.xy.mul(2.0).sub(1.0), r: d.z, ao: d.w };
  };

  const sample2 = (xz: Node<'vec2'>, scale: number, layerIdx: number, detailMix: number) => {
    const a = sampleLayer(xz.mul(scale), layerIdx);
    const rotUv = vec2(xz.x.mul(0.8).add(xz.y.mul(0.6)), xz.x.mul(-0.6).add(xz.y.mul(0.8)));
    const b = sampleLayer(rotUv.mul(scale * 2.7).add(0.31), layerIdx);
    return {
      c: mix(a.c, b.c, detailMix),
      h: max(a.h, b.h.mul(0.9)),
      n: a.n.add(b.n.mul(0.6)),
      r: mix(a.r, b.r, detailMix),
      ao: mix(a.ao, b.ao, detailMix),
    };
  };

  /**
   * Anti-tiling for photo layers (after Quilez's "texture variation"): a low-frequency value noise picks one of
   * 8 rotated + offset variants per patch; two neighbouring variants are fetched with explicit gradients (no mip
   * seams at the variant borders) and blended with a height-aware ramp, so blades/pebbles overlap instead of
   * cross-fading.
   * Same fetch count as sample2 (2 albedo + 2 detail).
   */
  const sampleAT = (xz: Node<'vec2'>, scale: number, layerIdx: number, patch: number) => {
    const layer = int(layerIdx);
    const uvc = xz.mul(scale);
    const gx = dFdx(uvc), gy = dFdy(uvc);
    const k = tNoise(xz.mul(patch)).mul(8.0);
    const i = floor(k);
    const f = fract(k);
    // Variant v: rotate by v * 2.4 rad (golden angle) and offset; gradients rotate with the uv, the tangent-space
    // normal is rotated back to world xz.
    const variant = (v: Node<'float'>) => {
      const ang = v.mul(2.4);
      const cs = cos(ang), sn = sin(ang);
      const rot = (q: Node<'vec2'>) => vec2(q.x.mul(cs).sub(q.y.mul(sn)), q.x.mul(sn).add(q.y.mul(cs)));
      const uvv = rot(uvc).add(sin(vec2(3.0, 7.0).mul(v)).mul(0.5).add(0.5));
      const a = texture(tex.albedo, uvv).depth(layer).grad(rot(gx), rot(gy));
      const d = texture(tex.detail, uvv).depth(layer).grad(rot(gx), rot(gy));
      const nt = d.xy.mul(2.0).sub(1.0);
      const n = vec2(nt.x.mul(cs).add(nt.y.mul(sn)), nt.y.mul(cs).sub(nt.x.mul(sn)));
      return { a, d, n };
    };
    const A = variant(i);
    const B = variant(i.add(1.0));
    const t = smoothstep(0.25, 0.75, f.add(B.a.a.sub(A.a.a).mul(0.5)));
    return {
      c: mix(A.a.rgb, B.a.rgb, t),
      h: mix(A.a.a, B.a.a, t),
      n: mix(A.n, B.n, t),
      r: mix(A.d.z, B.d.z, t),
      ao: mix(A.d.w, B.d.w, t),
    };
  };

  const build = (photo: PhotoFlags): void => {
    // Single-pass struct evaluation so all channels (color, normal, roughness, ao) share one shader computation.
    const surfaceEval = Fn(() => {
      const P = positionWorld;
      const Ng = normalize(normalWorld);
      const slope = float(1.0).sub(Ng.y);
      const m1 = tNoise(P.xz.mul(0.11));
      const m2 = tNoise(P.xz.mul(0.37).add(7.3));
      const m3 = tNoise(P.xz.mul(1.9).sub(3.1));
      const macro = m1.mul(0.65).add(m2.mul(0.35));
      const n1 = macro.sub(0.5);

      // Ecology & settlement map: R = trample dirt, G = soil moisture, B = worn dirt roads, A = wet riverbanks.
      const ecoSample = settleNode.sample(P.xz.div(uSize));
      const moist = ecoSample.g;
      const roadRaw = ecoSample.b;
      const riverWet = ecoSample.a;
      // Freshwater splat (freshwaterField.ts): R = water surface height, G = wet mask, B = sandbar, A = flow speed.
      const fresh = freshNode.sample(P.xz.div(uSize));
      const fDepth = fresh.r.sub(P.y);
      // Bed edge sits near the wet/dry tile border (g ~ 0.5 there), with an irregular noisy outline.
      const fNear = smoothstep(0.3, 0.62, fresh.g.add(m3.sub(0.5).mul(0.25)));
      const fUnder = smoothstep(-0.01, 0.04, fDepth).mul(fNear);

      // Grass base + meadow warmth + moisture biome modulation (emerald river valleys vs sun-dried ridges).
      const G = photo.grass ? sampleAT(P.xz, PHOTO_SCALE.grass, 0, 0.19) : sample2(P.xz, 0.34, 0, 0.45);
      const meadow = smoothstep(0.45, 0.82, macro);
      const tint = mix(uProcBase, uProcMeadow, meadow.mul(0.7)).toVar();
      tint.assign(mix(tint, vec3(0.72, 0.95, 0.62), smoothstep(0.62, 0.2, m2).mul(0.35)));
      // Lush emerald tint in moist river valleys; warmer dry grass on arid highlands.
      tint.assign(mix(tint, uProcMoist, smoothstep(0.45, 0.92, moist).mul(0.55)));
      tint.assign(mix(tint, uProcDry, smoothstep(0.28, 0.1, moist).mul(0.38)));
      tint.assign(mix(tint, uProcHigh, smoothstep(6.0, 10.0, P.y).mul(0.6)));
      tint.mulAssign(float(0.9).add(m3.mul(0.28)));
      // Photo grass is pre-graded to a natural meadow green, so it uses a clean macro variation tint (sunlit
      // warm-green meadow patches, deep emerald valleys, subtle high-ground shift) plus a gentle distance lift
      // so wide/high mipmaps stay lush instead of darkening to olive (#89).
      const camDist = length(cameraPosition.sub(P));
      const distFade = smoothstep(18.0, 52.0, camDist);
      const photoTint = mix(uPhotoBase, uPhotoMeadow, meadow.mul(0.72)).toVar();
      photoTint.assign(mix(photoTint, vec3(0.82, 1.02, 0.84), smoothstep(0.64, 0.2, m2).mul(0.4)));
      photoTint.assign(mix(photoTint, uPhotoMoist, smoothstep(0.45, 0.92, moist).mul(0.52)));
      photoTint.assign(mix(photoTint, uPhotoDry, smoothstep(0.28, 0.1, moist).mul(0.32)));
      photoTint.assign(mix(photoTint, uPhotoHigh, smoothstep(6.0, 10.0, P.y).mul(0.45)));
      photoTint.mulAssign(float(0.93).add(m3.mul(0.2)));
      photoTint.mulAssign(mix(vec3(1.0), vec3(1.06, 1.1, 1.03), distFade));
      const grassTint = photo.grass ? photoTint : tint;

      const Lc = G.c.mul(grassTint).toVar();
      const Lh = G.h.toVar();
      const Ln = (photo.grass ? G.n.mul(mix(1.0, 0.55, distFade)) : G.n).toVar();
      const Lr = G.r.toVar();
      const Lao = G.ao.toVar();

      // Sparse wildflowers on open grass.
      const fc = floor(P.xz.mul(7.0));
      const fh = tHash(fc.add(13.7));
      const fp = fract(P.xz.mul(7.0)).sub(0.5).sub(vec2(tHash(fc.add(1.3)), tHash(fc.add(5.1))).sub(0.5).mul(0.6));
      const fl = float(1.0).sub(smoothstep(0.05, 0.12, length(fp))).mul(step(float(0.93).sub(meadow.mul(0.05)), fh));
      const fcol = select(fh.greaterThan(0.985), vec3(0.9, 0.45, 0.6), select(fh.greaterThan(0.965), vec3(0.98, 0.85, 0.25), vec3(0.95, 0.95, 0.88)));
      Lc.assign(mix(Lc, fcol, fl.mul(0.85)));

      // Uniform-control-flow texture fetches (required by WGSL `textureSample` rules).
      const D = photo.dirt ? sampleAT(P.xz, PHOTO_SCALE.dirt, 1, 0.23) : sample2(P.xz, 0.4, 1, 0.35);
      const S = sampleLayer(P.xz.mul(0.45), 2);
      const Sc = S.c.mul(vec3(1.04, 1.0, 0.92)).mul(vec3(1.0, 0.92, 0.76));
      const rx = sampleLayer(P.zy.mul(0.3), 3);
      const ry = sampleLayer(P.xz.mul(0.3), 3);
      const rz = sampleLayer(P.xy.mul(0.3), 3);

      // Weights.
      const hc = select(abs(Ng.x.add(Ng.z)).greaterThan(abs(Ng.x.sub(Ng.z))), P.x.sub(P.z), P.x.add(P.z));
      const W = uWaterY;
      const lvl = P.y.sub(floor(P.y.sub(1e-4)));
      const cliff = smoothstep(0.36, 0.56, slope.add(n1.mul(0.08)));
      const settleRaw = ecoSample.r;
      const settle = smoothstep(0.3, 0.7, settleRaw.add(m3.sub(0.5).mul(0.45)).add(Lh.sub(0.5).mul(0.3)));
      const roadMask = smoothstep(0.18, 0.55, roadRaw.add(m3.sub(0.5).mul(0.22))).mul(float(1.0).sub(cliff));
      const wDirt = max(max(settle, roadMask.mul(0.92)), smoothstep(0.25, 0.4, slope).mul(float(1.0).sub(cliff)).mul(0.6));
      // Restrict sand to flat/gentle beaches so steep coastal cliffs show layered rock strata instead of stretched sand.
      const wSand = float(1.0).sub(smoothstep(W.add(0.45), W.add(0.7), P.y.add(n1.mul(0.3))))
        .mul(float(1.0).sub(smoothstep(0.22, 0.42, slope)));
      const wPeak = smoothstep(8.5, 10.0, P.y.add(n1.mul(1.6))).mul(smoothstep(0.35, 0.6, m2.mul(0.7).add(m3.mul(0.3))));
      const lip = smoothstep(0.8, 0.9, lvl.add(m3.sub(0.5).mul(0.12)).add(tNoise(vec2(hc.mul(4.0), 1.0)).sub(0.5).mul(0.1)));
      const under = smoothstep(0.55, 0.8, lvl).mul(float(1.0).sub(lip));
      const foot = float(1.0).sub(smoothstep(0.0, 0.16, lvl));
      const wRock = cliff.mul(float(1.0).sub(lip.mul(step(W.add(0.3), P.y))));

      // Dirt blend.
      const td = tHb(wDirt, Lh, D.h);
      Lc.assign(mix(Lc, D.c.mul(photo.dirt ? vec3(1.0, 0.97, 0.92) : vec3(1.08, 0.98, 0.86)), td));
      Lh.assign(mix(Lh, D.h, td));
      Ln.assign(mix(Ln, D.n, td));
      Lr.assign(mix(Lr, D.r, td));
      Lao.assign(mix(Lao, D.ao, td));

      // Sand blend (wet shoreline darkening & gloss are applied after cliff strata so coastal rocks get wet too).
      const ts = tHb(wSand, Lh, S.h);
      Lc.assign(mix(Lc, Sc, ts));
      Lh.assign(mix(Lh, S.h, ts));
      Ln.assign(mix(Ln, S.n, ts));
      Lr.assign(mix(Lr, S.r, ts));
      Lao.assign(mix(Lao, S.ao, ts));
      // Damp soil along riverbanks (A channel), subtle; tight soaked collar is applied below.
      const rBank = smoothstep(0.12, 0.7, riverWet).mul(float(1.0).sub(fUnder));
      Lc.mulAssign(mix(1.0, 0.76, rBank));
      Lr.assign(mix(Lr, 0.3, rBank));
      // Sandbars: inside of bends, delta bars and pool shores (B of the freshwater splat).
      // Soaked darkening & gloss right near the waterline are applied once by `band` below (no double-darkening).
      const bar = smoothstep(0.25, 0.6, fresh.b.add(m3.sub(0.5).mul(0.35)).add(Lh.sub(0.5).mul(0.2)))
        .mul(float(1.0).sub(smoothstep(0.22, 0.42, slope))).mul(float(1.0).sub(smoothstep(0.35, 0.6, fDepth)));
      const barC = Sc.mul(vec3(1.0, 0.96, 0.88));
      Lc.assign(mix(Lc, barC, bar));
      Lh.assign(mix(Lh, S.h, bar));
      Ln.assign(mix(Ln, S.n, bar));
      Lr.assign(mix(Lr, S.r, bar));

      const topN = normalize(vec3(Ln.x.add(Ng.x), Ng.y, Ln.y.add(Ng.z))).toVar();
      const lipN = normalize(Ng.add(vec3(0.0, 1.6, 0.0)));
      topN.assign(normalize(mix(topN, lipN, cliff.mul(lip))));

      // Rock & layered sedimentary cliff strata (triplanar).
      const bwRaw = pow(abs(Ng), vec3(4.0));
      const bw = bwRaw.div(dot(bwRaw, vec3(1.0)));
      const rxh = mix(mix(rx.h, rz.h, bw.z.div(max(bw.x.add(bw.z), 1e-4))), ry.h, bw.y);
      const rao = mix(mix(rx.ao, rz.ao, bw.z.div(max(bw.x.add(bw.z), 1e-4))), ry.ao, bw.y);
      const tX = vec3(rx.n.x.mul(0.5).add(Ng.z), rx.n.y.mul(0.5).add(Ng.y), Ng.x);
      const tY = vec3(ry.n.x.mul(0.5).add(Ng.x), ry.n.y.mul(0.5).add(Ng.z), Ng.y);
      const tZ = vec3(rz.n.x.mul(0.5).add(Ng.x), rz.n.y.mul(0.5).add(Ng.y), Ng.z);
      const triN = normalize(tX.zyx.mul(bw.x).add(tY.xzy.mul(bw.y)).add(tZ.mul(bw.z)));
      const rockN = normalize(mix(Ng, triN, 0.15)).toVar();

      const yy = P.y.add(tNoise(vec2(hc.mul(0.6), 3.0)).sub(0.5).mul(0.14)).add(tNoise(vec2(hc.mul(2.3), 9.0)).sub(0.5).mul(0.05));
      const fb = yy.mul(4.5).add(tNoise(vec2(yy.mul(1.7), hc.mul(0.05).add(2.0))).mul(1.2));
      const bid = floor(fb);
      const bf = fract(fb);
      const bh = tHash(vec2(bid, 7.31));
      const strata = select(
        bh.lessThan(0.35), uCliffDark,
        select(bh.lessThan(0.68), uCliffWarm, select(bh.lessThan(0.82), uCliffPale, uCliffShadow)),
      ).toVar();
      const streak = tNoise(vec2(hc.mul(1.5), yy.mul(22.0))).mul(0.5)
        .add(tNoise(vec2(hc.mul(4.0), yy.mul(45.0))).mul(0.3))
        .add(tNoise(vec2(hc.mul(9.0), yy.mul(9.0))).mul(0.2));
      strata.mulAssign(float(0.72).add(streak.mul(0.5)));
      strata.mulAssign(float(0.85).add(smoothstep(0.2, 0.8, tNoise(vec2(hc.mul(0.7), yy.mul(3.0)))).mul(0.3)));
      const groove = smoothstep(0.0, 0.1, bf).mul(smoothstep(1.0, 0.88, bf));
      const crack = smoothstep(0.8, 0.92, tNoise(vec2(hc.mul(4.0), yy.mul(0.9).add(4.0))));
      strata.mulAssign(mix(0.45, 1.0, groove).mul(float(1.0).sub(crack.mul(0.6))));
      strata.mulAssign(float(0.88).add(sin(yy.mul(95.0).add(streak.mul(4.0))).mul(0.12)));
      const rh = float(0.4).add(groove.mul(0.4)).add(rxh.mul(0.2));
      rockN.assign(normalize(rockN.mul(vec3(0.6, 1.0, 0.6)).add(Ng.mul(0.4)).add(vec3(0.0, groove.sub(0.6).mul(0.8).sub(crack.mul(0.2)), 0.0))));

      const tr = tHb(wRock, Lh, rh);
      Lc.assign(mix(Lc, strata, tr));
      Lh.assign(mix(Lh, rh, tr));
      Lr.assign(mix(Lr, 0.9, tr));
      Lao.assign(mix(Lao, rao, tr));
      const Nw = normalize(mix(topN, rockN, tr));

      const tp = tHb(wPeak.mul(float(1.0).sub(wSand)), Lh, rh).mul(float(1.0).sub(cliff));
      const peakC = mix(uPeakLight, uPeakDark, m3).mul(float(0.7).add(dot(ry.c, vec3(0.333)).mul(0.6)));
      Lc.assign(mix(Lc, peakC, tp));
      Lr.assign(mix(Lr, 0.9, tp));

      // Freshwater beds: natural wet pebbles & warm silt under rivers/lakes, plus a rich dark glossy wet
      // riverbank collar (on cliffs & sandbars too). Legacy teal `bedTint` only runs when refraction is off
      // (`low` preset), preventing double-absorption when the water shader applies true RGB Beer-Lambert.
      const pc = floor(P.xz.mul(6.5));
      const pf = fract(P.xz.mul(6.5)).sub(0.5).sub(vec2(tHash(pc.add(2.7)), tHash(pc.add(8.1))).sub(0.5).mul(0.45));
      const ph = tHash(pc.add(4.4));
      const peb = float(1.0).sub(smoothstep(0.24, 0.4, length(pf))).mul(step(0.25, ph));
      const pebC = mix(uPebbleLight, uPebbleDark, tHash(pc.add(9.9))).mul(float(0.85).add(ph.mul(0.3)));
      const silt = mix(uSiltLight, uSiltDark, m2);
      const pebAmt = smoothstep(0.0, 0.5, fresh.a).mul(0.55).add(0.35).mul(float(1.0).sub(bar.mul(0.65)));
      const bedEdge = mix(0.62, 1.0, smoothstep(0.45, 0.88, fresh.g));
      const bedC = mix(mix(silt, Sc.mul(0.82), bar), pebC, peb.mul(pebAmt)).mul(bedEdge);
      const legacyBedTint = exp(vec3(2.4, 0.75, 0.6).mul(max(fDepth, 0.0).mul(-1.5).sub(0.04)));
      const bedTint = mix(legacyBedTint, vec3(0.84, 0.83, 0.8), uRefractActive);
      Lc.assign(mix(Lc, mix(bedC, Lc.mul(0.64), max(cliff, tr).mul(0.85)).mul(bedTint), fUnder));
      Lr.assign(mix(Lr, 0.24, fUnder));

      // Wet riverbank & lake-shore soaking collar: noisy dark glossy band (~0.40..0.56 vertical reach
      // on banks, cliffs & sandy lake rims, fading naturally before dry upland grass).
      const riverSwash = n1.mul(0.18).add(m3.sub(0.5).mul(0.1));
      const nearFreshShore = max(smoothstep(0.02, 0.28, fresh.g), bar.mul(0.85));
      const band = smoothstep(float(-0.56).add(riverSwash), 0.04, fDepth)
        .mul(float(1.0).sub(fUnder))
        .mul(nearFreshShore);
      Lc.mulAssign(mix(1.0, 0.52, band));
      Lr.assign(mix(Lr, 0.14, band));

      // Dark wet cliff rock directly behind waterfalls so white foam ribbons pop cleanly (#132).
      const wetFallCliff = max(cliff, tr)
        .mul(smoothstep(0.08, 0.45, fresh.a))
        .mul(smoothstep(-1.1, 0.18, fDepth));
      Lc.mulAssign(mix(1.0, 0.42, wetFallCliff));
      Lr.assign(mix(Lr, 0.15, wetFallCliff));

      // Cliff under-lip shadow & foot crevice.
      Lc.mulAssign(float(1.0).sub(cliff.mul(under.mul(0.35).add(foot.mul(0.3)))));

      // Coastal wet shoreline swash collar (applies to sandy beaches AND coastal cliff bases alike!)
      // + underwater seabed (natural warm wet sand when refractive ocean is active; legacy teal dye on `low`).
      const depth = W.sub(P.y);
      const coastSwashNoise = n1.mul(0.18).add(m3.sub(0.5).mul(0.1));
      const wCoastSwash = float(1.0).sub(smoothstep(W.sub(0.04), W.add(0.48).add(coastSwashNoise), P.y))
        .mul(smoothstep(W.sub(0.45), W.sub(0.02), P.y));
      Lc.mulAssign(mix(1.0, 0.5, wCoastSwash));
      Lr.assign(mix(Lr, 0.14, wCoastSwash));

      const subMask = smoothstep(0.0, 0.3, depth);
      // Refractive mode: warm sunlit wet golden sand transitioning into coastal silt/rock so natural
      // red-first Beer-Lambert absorption turns shallow sandbars into crystal sunlit aqua-jade.
      const bedSandTint = mix(vec3(0.76, 0.72, 0.62), vec3(0.5, 0.54, 0.48), smoothstep(0.15, 1.4, depth));
      const wetBed = mix(Lc.mul(0.66), Sc.mul(bedSandTint), float(1.0).sub(cliff.mul(0.6)));
      Lc.assign(mix(Lc, wetBed, subMask.mul(uRefractActive)));
      Lr.assign(mix(Lr, 0.22, subMask.mul(uRefractActive)));
      // Legacy scalar-alpha mode (`low` preset): fake seabed teal falloff.
      const legacyOn = float(1.0).sub(uRefractActive);
      Lc.assign(mix(Lc, Sc.mul(vec3(0.72, 0.86, 0.8)), smoothstep(0.1, 0.8, depth).mul(float(1.0).sub(cliff.mul(0.5))).mul(legacyOn)));
      Lc.assign(mix(Lc, vec3(0.1, 0.2, 0.2), smoothstep(0.5, 4.0, depth).mul(0.45).mul(legacyOn)));

      return TerrainSurf(Lc.mul(mix(1.0, aAo, 0.5)), Nw, Lr, Lao.mul(aAo));
    }).once();

    const surf = surfaceEval();
    mat.colorNode = surf.get('color') as Node<'vec3'>;
    mat.normalNode = transformNormalToView(surf.get('normal') as Node<'vec3'>);
    mat.roughnessNode = surf.get('roughness') as Node<'float'>;
    mat.aoNode = surf.get('ao') as Node<'float'>;
  };

  let cur: PhotoFlags = { ...photo };
  build(cur);
  mat.setPhotoLayers = (p: PhotoFlags) => {
    if (p.grass === cur.grass && p.dirt === cur.dirt) return;
    cur = { ...p };
    build(cur);
    mat.needsUpdate = true;
  };
  mat.setWaterRefraction = (on: boolean) => {
    uRefractActive.value = on ? 1 : 0;
  };
  mat.applyLook = (look) => {
    const p = terrainLookPalette(look);
    uProcBase.value.set(...p.procBase);
    uProcMeadow.value.set(...p.procMeadow);
    uProcMoist.value.set(...p.procMoist);
    uProcDry.value.set(...p.procDry);
    uProcHigh.value.set(...p.procHigh);
    uPhotoBase.value.set(...p.photoBase);
    uPhotoMeadow.value.set(...p.photoMeadow);
    uPhotoMoist.value.set(...p.photoMoist);
    uPhotoDry.value.set(...p.photoDry);
    uPhotoHigh.value.set(...p.photoHigh);
    uCliffDark.value.set(...p.cliffDark);
    uCliffShadow.value.set(...p.cliffShadow);
    uCliffWarm.value.set(...p.cliffWarm);
    uCliffPale.value.set(...p.cliffPale);
    uPeakLight.value.set(...p.peakLight);
    uPeakDark.value.set(...p.peakDark);
    uPebbleLight.value.set(...p.pebbleLight);
    uPebbleDark.value.set(...p.pebbleDark);
    uSiltLight.value.set(...p.siltLight);
    uSiltDark.value.set(...p.siltDark);
  };
  return mat;
}
