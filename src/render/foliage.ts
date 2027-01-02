import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Node, UniformNode } from 'three/webgpu';
import {
  Fn, abs, attribute, cameraPosition, cameraViewMatrix, clamp, cos, dot, float, fract, max, mix, modelWorldMatrix, normalWorldGeometry,
  normalViewGeometry, normalize, pow, positionLocal, positionWorld, select, sin, texture, uniform, uv, varyingProperty, vec2, vec3, vec4,
} from 'three/tsl';
import { instanceOrigin } from './propsKit';

/**
 * Foliage materials (#104): leaf-cluster detail, crevice AO, warm/cool cluster tint and backlit translucency on the
 * vegetation canopies, with the same vertex-shader wind sway as before.
 *
 * Canopies have no UVs and the vegetation meshes are at the WebGPU vertex-buffer budget (position, normal, color, aWind,
 * instanceMatrix, instanceColor, previous instanceMatrix = 7 of 8), so the detail map is projected triplanar from the
 * plant's rest-pose position relative to its own origin (a varying written in the vertex stage: no new attribute, no
 * texture swimming when the canopy sways). Each plant gets a hash offset so neighbours never share a pattern.
 *
 * Detail maps (`public/textures/foliage/<name>-detail.webp`, scripts/textures/prepare-foliage.mjs): R, G = Sobel
 * normal XY, B = leaf-cluster height. One fetch per triplanar plane drives the normal perturbation (whiteout blend),
 * the crevice AO (indirect light), the colour tint (warm golden-olive on raised sunlit clusters, cool deep green in
 * the gaps) and the translucency mask.
 */

export type FoliageDetail = 'broadleaf' | 'conifer';

export interface FoliageLook {
  /** Detail map repeats per world unit. */
  scale: number;
  /** Tangent-normal strength of the detail map. */
  normal: number;
  /** Colour multiplier in deep crevices (h = 0) and on raised clusters (h = 1), linear RGB. */
  crevice: [number, number, number];
  crest: [number, number, number];
  /** AO (indirect light) in the crevices, 0..1 (1 = none). */
  ao: number;
  /** Backlit translucency gain. */
  translucency: number;
}

export const FOLIAGE_LOOKS: Record<'broadleaf' | 'bush' | 'conifer', FoliageLook & { map: FoliageDetail }> = {
  broadleaf: { map: 'broadleaf', scale: 0.75, normal: 1.2, crevice: [0.46, 0.6, 0.4], crest: [1.34, 1.38, 0.72], ao: 0.48, translucency: 0.9 },
  bush: { map: 'broadleaf', scale: 2.8, normal: 1.15, crevice: [0.48, 0.62, 0.42], crest: [1.28, 1.32, 0.78], ao: 0.5, translucency: 0.6 },
  conifer: { map: 'conifer', scale: 1.3, normal: 1.1, crevice: [0.48, 0.6, 0.5], crest: [1.32, 1.4, 1.0], ao: 0.45, translucency: 0.4 },
};

/** URL of a foliage detail map under the app's base path. */
export function foliageTextureUrl(name: FoliageDetail | 'leaf-cards', base: string = import.meta.env?.BASE_URL ?? '/'): string {
  const ext = name === 'leaf-cards' ? 'leaf-cards.webp' : `${name}-detail.webp`;
  return `${base.endsWith('/') ? base : `${base}/`}textures/foliage/${ext}`;
}

/** Sun uniforms shared by every foliage material of a vegetation layer (world direction toward the sun, radiance). */
export interface FoliageSun {
  dir: UniformNode<'vec3'>;
  color: UniformNode<'color'>;
}

export function createFoliageSun(): FoliageSun {
  return {
    dir: uniform(new THREE.Vector3(0.5, 0.6, 0.5).normalize()),
    color: uniform(new THREE.Color(3, 2.7, 2.3)),
  };
}

interface DetailTex {
  tex: THREE.Texture;
  on: UniformNode<'float'>;
  ready: Promise<void>;
}

/** Leaf-card atlas texture with a readiness uniform (0 until decoded so uninitialized texels are masked out). */
export interface LeafCardAtlas {
  tex: THREE.Texture;
  on: UniformNode<'float'>;
  ready: Promise<void>;
}

/** Loads a detail map (data texture, repeat wrap, mipmapped). `on` flips to 1 once the image is in. */
function loadDetail(name: FoliageDetail): DetailTex {
  const on = uniform(0);
  if (typeof document === 'undefined') {
    // Headless (Vitest): a neutral 1×1 placeholder keeps the node graph valid.
    const t = new THREE.DataTexture(new Uint8Array([128, 128, 150, 255]), 1, 1);
    t.needsUpdate = true;
    return { tex: t, on, ready: Promise.resolve() };
  }
  const url = foliageTextureUrl(name);
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
  const t = new THREE.TextureLoader().load(
    url,
    () => { on.value = 1; resolveReady(); },
    undefined,
    (err) => {
      console.warn(`[foliage] detail "${name}" failed to load (${err instanceof Error ? err.message : String(err)})`);
      resolveReady();
    },
  );
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  return { tex: t, on, ready };
}

/** Leaf-card atlas (albedo in sRGB, alpha = sprig matte). Headless: a 1×1 opaque green placeholder. */
export function loadLeafCards(): LeafCardAtlas {
  const on = uniform(0);
  if (typeof document === 'undefined') {
    const t = new THREE.DataTexture(new Uint8Array([90, 130, 50, 255]), 1, 1);
    t.needsUpdate = true;
    on.value = 1;
    return { tex: t, on, ready: Promise.resolve() };
  }
  const url = foliageTextureUrl('leaf-cards');
  let resolveReady!: () => void;
  const ready = new Promise<void>((resolve) => { resolveReady = resolve; });
  const t = new THREE.TextureLoader().load(
    url,
    () => { on.value = 1; resolveReady(); },
    undefined,
    (err) => {
      console.warn(`[foliage] leaf-cards failed to load (${err instanceof Error ? err.message : String(err)})`);
      resolveReady();
    },
  );
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 4;
  return { tex: t, on, ready };
}

/** Texture cache per detail map, shared by the materials of one layer. */
export class FoliageTextures {
  private maps = new Map<FoliageDetail, DetailTex>();
  get(name: FoliageDetail): DetailTex {
    let d = this.maps.get(name);
    if (!d) this.maps.set(name, (d = loadDetail(name)));
    return d;
  }
  ready(): Promise<void> {
    return Promise.all([...this.maps.values()].map((d) => d.ready)).then(() => {});
  }
  dispose(): void {
    for (const d of this.maps.values()) d.tex.dispose();
    this.maps.clear();
  }
}

export interface WindParams {
  amp: number;
  flutter: number;
}

/** Vertex-shader wind sway (per-plant phase from the instance origin). Returns the displaced positionLocal. */
export function windPosition(uTime: UniformNode<'float'>, { amp, flutter }: WindParams): Node<'vec3'> {
  const aWind = attribute('aWind', 'float');
  // positionNode runs after three applies the instance matrix, so read the instance's own origin for a
  // per-plant phase (the mesh origin is (0,0,0) for every chunk, which made all plants sway in lockstep).
  return Fn(() => {
    const ip = modelWorldMatrix.mul(vec4(instanceOrigin(), 1.0)).xyz;
    const ph = ip.x.mul(0.37).add(ip.z.mul(0.61));
    const gust = float(0.55).add(sin(uTime.mul(0.4).add(ip.x.mul(0.07)).add(ip.z.mul(0.05))).mul(0.45));
    const w = aWind.mul(aWind);
    const sway1 = vec2(sin(uTime.mul(1.3).add(ph)), cos(uTime.mul(1.05).add(ph.mul(1.3)))).mul(amp).mul(gust).mul(w);
    const sway2 = vec2(
      sin(uTime.mul(5.3).add(ph.mul(3.0)).add(positionLocal.y.mul(23.0))),
      cos(uTime.mul(4.7).add(ph.mul(2.0)).add(positionLocal.x.mul(19.0))),
    ).mul(flutter).mul(aWind);
    const sway = sway1.add(sway2);
    return positionLocal.add(vec3(sway.x, 0.0, sway.y));
  })() as unknown as Node<'vec3'>;
}

/** Plain wind-sway material. */
export function windMaterial(
  uTime: UniformNode<'float'>,
  wind: WindParams,
  opts: { side?: THREE.Side; flatShading?: boolean } = {},
): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.85, metalness: 0, ...opts });
  mat.positionNode = windPosition(uTime, wind);
  return mat;
}

/**
 * Grass-tuft material (#104): double-sided blades shaded with the world up normal on both faces, so they light like
 * the turf they stand in. (With plain DoubleSide three flips the normal on back faces, which pointed half the blades'
 * normals into the ground and drew them as near-black pins.) Rough and fully matte like the terrain grass.
 */
export function tuftMaterial(uTime: UniformNode<'float'>, wind: WindParams): MeshStandardNodeMaterial {
  const mat = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  mat.positionNode = windPosition(uTime, wind);
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(0, 1, 0, 0)).xyz);
  return mat;
}

export interface FoliageTintedMaterial extends MeshStandardNodeMaterial {
  /** Live-update linear RGB multipliers for leaf and trunk/bark vertices without rebuilding geometry (#85). */
  setTint(leaf: readonly [number, number, number], trunk?: readonly [number, number, number]): void;
}

/**
 * Canopy material: wind sway + triplanar leaf-cluster detail + backlit translucency.
 * Trunks and branches share the mesh; they are told apart by their vertex colour (bark is dark and red-brown, leaves
 * green-dominant), so the detail fades out on bark without an extra attribute.
 */
export function foliageMaterial(
  uTime: UniformNode<'float'>,
  wind: WindParams,
  look: FoliageLook,
  detail: DetailTex,
  sun: FoliageSun,
): FoliageTintedMaterial {
  const mat = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.82, metalness: 0 }) as FoliageTintedMaterial;
  const vRest = varyingProperty('vec3', 'vFolRest');
  const vSeed = varyingProperty('vec2', 'vFolSeed');
  const sway = windPosition(uTime, wind);
  mat.positionNode = Fn(() => {
    // Rest pose relative to the plant origin (mesh space = world space: chunk meshes sit at the origin).
    const o = instanceOrigin();
    vRest.assign(positionLocal.sub(o));
    vSeed.assign(fract(vec2(o.x.mul(0.3183).add(o.z.mul(0.1731)), o.z.mul(0.2719).sub(o.x.mul(0.1337))).mul(7.31)));
    return sway;
  })();

  const tex = texture(detail.tex);
  const uScale = uniform(look.scale);
  const uNormal = uniform(look.normal);
  const on = detail.on;
  const leaf = attribute('color', 'vec3');
  // Leaf mask: green-dominant vertex colour (bark is red-brown, birch bark near-neutral white/black).
  const isLeaf = clamp(leaf.g.sub(max(leaf.r, leaf.b)).mul(80), 0, 1);
  const leafMask = isLeaf.mul(on);

  // Triplanar weights from the geometric world normal (sharpened so most texels come from one or two planes).
  const nG = normalWorldGeometry;
  const wRaw = pow(abs(nG), vec3(4));
  const w = wRaw.div(wRaw.x.add(wRaw.y).add(wRaw.z).add(1e-4));
  const p = vRest.mul(uScale).add(vec3(vSeed.x, vSeed.y, vSeed.x.add(vSeed.y)).mul(3.0));
  const sx = tex.sample(p.zy);
  const sy = tex.sample(p.xz);
  const sz = tex.sample(p.xy);
  const h = sx.b.mul(w.x).add(sy.b.mul(w.y)).add(sz.b.mul(w.z));
  const hm = mix(float(0.55), h, leafMask);

  // Whiteout-style blend of the three tangent normals into world space (flip tangent u on negative faces).
  const tX = sx.rg.mul(2).sub(1).mul(uNormal).mul(leafMask);
  const tY = sy.rg.mul(2).sub(1).mul(uNormal).mul(leafMask);
  const tZ = sz.rg.mul(2).sub(1).mul(uNormal).mul(leafMask);
  const sxS = select(nG.x.lessThan(0), float(-1), float(1));
  const syS = select(nG.y.lessThan(0), float(-1), float(1));
  const szS = select(nG.z.lessThan(0), float(-1), float(1));
  const nX = vec3(nG.x, tX.y.add(nG.y), tX.x.mul(sxS).add(nG.z));
  const nY = vec3(tY.x.mul(syS).add(nG.x), nG.y, tY.y.add(nG.z));
  const nZ = vec3(tZ.x.mul(szS).add(nG.x), tZ.y.add(nG.y), nG.z);
  const nW = normalize(nX.mul(w.x).add(nY.mul(w.y)).add(nZ.mul(w.z)));
  mat.normalNode = normalize(cameraViewMatrix.mul(vec4(nW, 0)).xyz);

  const crevice = uniform(new THREE.Color().setRGB(...look.crevice));
  const crest = uniform(new THREE.Color().setRGB(...look.crest));
  const uLeafTint = uniform(new THREE.Vector3(1, 1, 1));
  const uTrunkTint = uniform(new THREE.Vector3(1, 1, 1));
  const lookTint = mix(uTrunkTint, uLeafTint, isLeaf);
  const tint = mix(vec3(1), mix(crevice, crest, hm), leafMask).mul(lookTint);
  mat.colorNode = vec4(tint, 1);
  mat.aoNode = mix(float(1), mix(float(look.ao), float(1), hm), leafMask);

  // Backlit translucency: sun seen through the canopy (forward scatter toward the viewer) plus light bleeding to the
  // shadowed side, strongest on thin silhouette edges and raised outer leaves. Emissive, so it ignores shadow maps;
  // the gain stays low so trees in a cliff's shadow only pick up a faint rim.
  const L = sun.dir;
  const V = normalize(cameraPosition.sub(positionWorld));
  const fwd = pow(clamp(dot(V.negate(), L), 0, 1), float(3));
  const wrap = clamp(float(0.35).sub(dot(nW, L)), 0, 1).mul(0.6);
  const edge = pow(float(1).sub(clamp(abs(dot(nW, V)), 0, 1)), float(2)).mul(0.7).add(0.3);
  const thin = hm.mul(hm);
  const trans = fwd.add(wrap).mul(edge).mul(thin).mul(leafMask).mul(look.translucency);
  const sunRgb = sun.color as unknown as Node<'vec3'>;
  mat.emissiveNode = sunRgb.mul(leaf).mul(tint).mul(vec3(1.0, 0.92, 0.55)).mul(trans);
  mat.setTint = (leafRgb, trunkRgb) => {
    uLeafTint.value.set(leafRgb[0], leafRgb[1], leafRgb[2]);
    if (trunkRgb) uTrunkTint.value.set(trunkRgb[0], trunkRgb[1], trunkRgb[2]);
  };
  return mat;
}

/** Tint (linear RGB multiplier) of the leaf-card atlas so the sprigs sit in the canopy's golden-olive range. */
export const LEAF_CARD_TINT: [number, number, number] = [0.72, 0.74, 0.42];

/**
 * Leaf-tuft card material (#104): alpha-tested, double-sided, wind sway like the canopy, shading normal from the
 * card's baked outward normal on both faces (no back-face flip), and the same backlit translucency as the canopy
 * (cards are the thinnest leaves on the tree, so they glow most). No shadow casting: they only fringe the silhouette.
 */
export function leafCardMaterial(
  uTime: UniformNode<'float'>,
  wind: WindParams,
  atlas: THREE.Texture | LeafCardAtlas,
  sun: FoliageSun,
  translucency: number,
): FoliageTintedMaterial {
  const mat = new MeshStandardNodeMaterial({ roughness: 0.8, metalness: 0, side: THREE.DoubleSide, alphaTest: 0.45 }) as FoliageTintedMaterial;
  mat.positionNode = windPosition(uTime, wind);
  const tex = 'tex' in atlas ? atlas.tex : atlas;
  const on = 'on' in atlas ? atlas.on : float(1);
  const s = texture(tex, uv());
  const tint = uniform(new THREE.Color().setRGB(...LEAF_CARD_TINT));
  mat.colorNode = vec4(s.rgb.mul(tint), s.a.mul(on));
  mat.normalNode = normalViewGeometry;
  const nW = normalWorldGeometry;
  const L = sun.dir;
  const V = normalize(cameraPosition.sub(positionWorld));
  const fwd = pow(clamp(dot(V.negate(), L), 0, 1), float(3));
  const wrap = clamp(float(0.35).sub(dot(nW, L)), 0, 1).mul(0.6);
  const sunRgb = sun.color as unknown as Node<'vec3'>;
  mat.emissiveNode = sunRgb.mul(s.rgb).mul(tint).mul(vec3(1.0, 0.92, 0.55)).mul(fwd.add(wrap).mul(translucency * 0.5));
  mat.setTint = (leafRgb) => {
    tint.value.setRGB(LEAF_CARD_TINT[0] * leafRgb[0], LEAF_CARD_TINT[1] * leafRgb[1], LEAF_CARD_TINT[2] * leafRgb[2]);
  };
  return mat;
}
