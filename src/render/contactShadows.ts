import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, abs, attribute, clamp, float, max, mix, positionGeometry, positionLocal, pow, smoothstep, texture, uniform, varyingProperty, vec3,
} from 'three/tsl';
import { ChunkedInstances } from './instanceChunks';
import { overlayMRT } from './sceneNormals';

/**
 * Baked contact-shadow skirts (#103): a soft dark ground decal under every house, yard prop, tree, bush and walker,
 * so objects stay grounded on every quality preset (GTAO and screen-space contact shadows are off on Low and soften
 * fine seams at half resolution on High).
 *
 * One instanced, subdivided unit quad per object (x, z in [-1, 1]). The instance matrix carries the position, yaw and
 * the footprint half extents (scale x, z); `aSkirt` = [strength, roundness, softness, hollow] shapes the gradient:
 * - roundness 0 = rounded rectangle (superellipse exponent 8), 1 = circle;
 * - softness = fraction of the half extent taken by the outer falloff (the object's edge sits at 1 - softness);
 * - hollow 1 = ring: darkness also fades inward from the edge (castle courtyards, animal pens).
 * The vertex shader drapes the grid over the smoothed terrain height field and fades vertices that leave the
 * object's base height, so skirts soften on slopes and never paint a lower terrace or a cliff face far below.
 *
 * Blending is ordinary alpha blending of black (`dst × (1 − a)`): it only darkens. `overlayMRT()` writes zero to the
 * normal and velocity attachments with alpha 0, so those keep the ground's values and GTAO sees no box
 * (post-pipeline.md, #97). No depth write, no shadow casting, drawn before other transparent objects.
 *
 * Vertex buffers: position, normal, instanceMatrix, aSkirt (+ previous matrix for TRAA) = 5.
 */

/** Per-instance skirt shape: [strength 0..1, roundness 0..1, softness 0..1, hollow 0..1]. */
export type SkirtShape = readonly [number, number, number, number];

/** Skirt footprint of one object in its own frame (before yaw), world units. */
export interface SkirtFootprint {
  /** Centre offset in the object's local frame (x, z). */
  cx: number;
  cz: number;
  /** Half extents of the whole decal, including the soft falloff band. */
  hx: number;
  hz: number;
  shape: SkirtShape;
}

/** House skirt strength per tier 1..5 (tent .. castle). Bigger, heavier buildings ground harder. */
export const HOUSE_SKIRT_STRENGTH = [0.62, 0.85, 0.9, 0.92, 0.9];
/** Soft band outside the model's footprint per tier, world units. */
export const HOUSE_SKIRT_PAD = [0.32, 0.36, 0.42, 0.48, 0.56];

/**
 * Skirt for a house tier from its model's bounding box (local xz, yaw 0). Rectangular, centred on the box; the soft
 * band starts just inside the box edge (walls sit a little inside the roof overhang) and extends `HOUSE_SKIRT_PAD`.
 * The castle's skirt is a ring so the courtyard isn't blacked out.
 */
export function houseSkirtFootprint(level: number, box: { minX: number; maxX: number; minZ: number; maxZ: number }): SkirtFootprint {
  const li = Math.min(4, Math.max(0, Math.round(level) - 1));
  const pad = HOUSE_SKIRT_PAD[li];
  const bx = (box.maxX - box.minX) / 2, bz = (box.maxZ - box.minZ) / 2;
  const inset = 0.22;
  const hx = bx + pad, hz = bz + pad;
  const soft = Math.min(0.7, (pad + inset) / Math.min(hx, hz));
  const round = li === 0 ? 0.45 : 0.12;
  return {
    cx: (box.maxX + box.minX) / 2, cz: (box.maxZ + box.minZ) / 2, hx, hz,
    shape: [HOUSE_SKIRT_STRENGTH[li], round, soft, li === 4 ? 1 : 0],
  };
}

/** Settlement prop kinds that get a skirt (fields are flat and get none). */
export type SkirtPropKind = 'haystack' | 'woodpile' | 'barrels' | 'well' | 'cart' | 'pen' | 'watchtower' | 'windmill' | 'bannerPole';

/** Prop skirts: [half x, half z, strength, roundness, softness, hollow]; half extents include the soft band. */
export const PROP_SKIRTS: Record<SkirtPropKind, readonly [number, number, number, number, number, number]> = {
  haystack: [0.36, 0.36, 0.85, 1, 0.7, 0],
  woodpile: [0.36, 0.27, 0.8, 0.2, 0.7, 0],
  barrels: [0.32, 0.32, 0.8, 0.85, 0.7, 0],
  well: [0.4, 0.4, 0.85, 1, 0.65, 0],
  cart: [0.44, 0.32, 0.7, 0.3, 0.65, 0],
  // Fence ring: dark along the rails, clear in the middle.
  pen: [0.6, 0.6, 0.6, 0.1, 0.22, 1],
  watchtower: [0.5, 0.5, 0.8, 0.2, 0.65, 0],
  windmill: [0.6, 0.6, 0.9, 0.5, 0.6, 0],
  bannerPole: [0.14, 0.14, 0.6, 1, 0.8, 0],
};

/** Vegetation kinds that get a skirt, with the skirt radius as a fraction of the plant's canopy radius. */
export type SkirtPlantKind = 'conifer' | 'oak' | 'birch' | 'bush';
export const PLANT_SKIRTS: Record<SkirtPlantKind, readonly [radiusFrac: number, strength: number]> = {
  conifer: [1.0, 0.75],
  oak: [0.9, 0.7],
  birch: [0.85, 0.6],
  bush: [1.15, 0.7],
};
export const PLANT_SKIRT_SOFT = 0.75;

/** Walker blob: radius (world units at scale 1) and strength. */
export const WALKER_SKIRT: readonly [radius: number, strength: number] = [0.13, 0.75];

/** Global strength until `setStrength` is called (setting `contactSkirts`; presets lower it where GTAO is on). */
export const SKIRT_STRENGTH_DEFAULT = 1;

/** Shared skirt material: one per world view, shared by every skirt layer. */
export interface ContactShadowMaterial {
  readonly material: MeshBasicNodeMaterial;
  /** Height field (heightField.ts) the skirts drape over; until set they lie flat at the instance's y. */
  setHeightField(tex: THREE.Texture, width: number, texelsPerUnit: number): void;
  /** Global strength (setting `contactSkirts`); 0 hides every skirt. */
  setStrength(s: number): void;
  readonly strength: number;
  /**
   * A variant that darkens toward `color` (linear RGB) instead of black, sharing this material's height field,
   * profile and strength (#104: mossy shade under groves). Disposed with this material.
   */
  tinted(color: THREE.Color): MeshBasicNodeMaterial;
  dispose(): void;
}

/** Lift above the draped surface (world units); with polygon offset this keeps the decal off the terrain's depth. */
const LIFT = 0.025;
/** Alpha at full strength 1 where the profile is 1 (clamped to 0.92). */
const SKIRT_GAIN = 1.3;

export function createContactShadowMaterial(): ContactShadowMaterial {
  const placeholder = new THREE.DataTexture(new Uint16Array(2), 1, 1, THREE.RGFormat, THREE.HalfFloatType);
  placeholder.needsUpdate = true;
  const uHf = uniform(new THREE.Vector2(1, 1));
  const uHfOn = uniform(0);
  const uStrength = uniform(SKIRT_STRENGTH_DEFAULT);
  const hfNode = texture(placeholder);
  const vFade = varyingProperty('float', 'vSkirtFade');

  const mat = new MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, depthTest: true, fog: true,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
  });
  mat.name = 'contact-skirt';

  // positionLocal already includes the instance matrix here (three r188 applies it before positionNode).
  mat.positionNode = Fn(() => {
    const p = positionLocal;
    const base = p.y;
    const uv = p.xz.mul(uHf.x).add(0.5).div(uHf.y);
    const h = (hfNode.sample(uv) as unknown as { level(l: number): Node<'vec4'> }).level(0).r;
    const y = mix(base, h, uHfOn);
    // Fade vertices that leave the object's base level (slopes, terrace edges): softer on slopes.
    vFade.assign(float(1).sub(smoothstep(0.08, 0.5, abs(y.sub(base)))));
    return vec3(p.x, y.add(LIFT), p.z);
  })();

  const sk = attribute('aSkirt', 'vec4');
  const q = abs(positionGeometry.xz);
  const e = mix(float(8), float(2), sk.y);
  const d = pow(pow(max(q.x, 1e-4), e).add(pow(max(q.y, 1e-4), e)), float(1).div(e));
  const soft = max(sk.z, 0.02);
  const edge = float(1).sub(soft);
  const t = clamp(float(1).sub(d).div(soft), 0, 1);
  // Contact profile: darkest at the object's edge, falling off faster than linear into the open ground.
  const outer = pow(t, float(1.5));
  const inner = smoothstep(edge.sub(soft.mul(1.3)), edge, d);
  const a = outer.mul(mix(float(1), inner, sk.w)).mul(sk.x).mul(uStrength).mul(SKIRT_GAIN).mul(clamp(vFade, 0, 1));
  mat.colorNode = vec3(0);
  mat.opacityNode = clamp(a, 0, 0.92);
  // Keep the ground's view normal and velocity (alpha 0 -> dst unchanged): no GTAO box, no TRAA smear.
  mat.mrtNode = overlayMRT();

  let strength = SKIRT_STRENGTH_DEFAULT;
  const variants: MeshBasicNodeMaterial[] = [];
  return {
    material: mat,
    setHeightField(tex, width, texelsPerUnit) {
      hfNode.value = tex;
      uHf.value.set(texelsPerUnit, width);
      uHfOn.value = 1;
    },
    setStrength(s) {
      strength = Math.max(0, Math.min(1.5, s));
      uStrength.value = strength;
      mat.visible = strength > 0;
      for (const v of variants) v.visible = mat.visible;
    },
    get strength() { return strength; },
    tinted(color) {
      const v = new MeshBasicNodeMaterial({
        transparent: true, depthWrite: false, depthTest: true, fog: true,
        polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
      });
      v.name = 'contact-skirt-tinted';
      v.positionNode = mat.positionNode;
      v.colorNode = uniform(color.clone());
      v.opacityNode = mat.opacityNode;
      v.mrtNode = mat.mrtNode;
      v.visible = mat.visible;
      variants.push(v);
      return v;
    },
    dispose() {
      for (const v of variants) v.dispose();
      mat.dispose();
      placeholder.dispose();
    },
  };
}

/** Unit quad [-1, 1]² on y = 0, facing up, `seg` × `seg` cells (so it can drape over the terrain). */
export function makeSkirtGeometry(seg: number): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(2, 2, seg, seg);
  g.rotateX(-Math.PI / 2);
  g.deleteAttribute('uv');
  g.computeBoundingSphere();
  return g;
}

export interface ContactSkirtsOptions {
  name: string;
  material: ContactShadowMaterial | { material: MeshBasicNodeMaterial };
  /** Grid cells per side of the decal quad. */
  segments: number;
  chunk: number;
  maxDistance?: number;
  /** Re-filled every frame (walkers). */
  dynamic?: boolean;
}

/** One chunked, instanced skirt layer. Use like ChunkedInstances: begin(), add() per object, end(). */
export class ContactSkirts {
  readonly layer: ChunkedInstances;
  private readonly geo: THREE.BufferGeometry;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly ext = new Float32Array(4);

  constructor(parent: THREE.Object3D, o: ContactSkirtsOptions) {
    this.geo = makeSkirtGeometry(o.segments);
    this.layer = new ChunkedInstances(parent, {
      name: o.name, geometry: this.geo, material: o.material.material, chunk: o.chunk,
      maxDistance: o.maxDistance ?? Infinity, castShadow: false, receiveShadow: false, color: false,
      extras: { aSkirt: 4 }, dynamic: o.dynamic ?? false,
    });
    // Ground decals draw before the other transparent objects (water, smoke, overlays).
    // A Group's renderOrder becomes the groupOrder of every mesh under it, and three sorts transparent items by
    // groupOrder first (StandardDrawingPipeline.project, RenderList reversePainterSortStable), so -1 draws the
    // skirts before water, smoke and other overlays at group order 0.
    this.layer.group.renderOrder = -1;
  }

  /** Instances pushed in the current pass. */
  get total(): number { return this.layer.total; }
  get group(): THREE.Group { return this.layer.group; }

  setMapSize(size: number): void { this.layer.setMapSize(size); }
  begin(only?: readonly number[]): void { this.layer.begin(only); }
  end(): void { this.layer.end(); }
  updateView(cam: THREE.Vector3): void { this.layer.updateView(cam); }
  setEnabled(on: boolean): void { this.layer.setEnabled(on); }
  stats(): [number, number, number] { return this.layer.stats(); }
  chunkIndexAt(x: number, z: number): number { return this.layer.chunkIndexAt(x, z); }

  /** Adds one skirt at (x, y, z) with yaw, half extents and shape. Allocation-free. */
  add(x: number, y: number, z: number, yaw: number, hx: number, hz: number, shape: SkirtShape, strengthMul = 1): void {
    this.p.set(x, y, z);
    this.q.setFromAxisAngle(this.up, yaw);
    this.s.set(hx, 1, hz);
    this.m4.compose(this.p, this.q, this.s);
    this.ext[0] = shape[0] * strengthMul;
    this.ext[1] = shape[1];
    this.ext[2] = shape[2];
    this.ext[3] = shape[3];
    this.layer.push(this.m4.elements, undefined, this.ext, Math.max(hx, hz));
  }

  /** Adds a footprint defined in an object's local frame, placed at (x, y, z) with yaw. */
  addFootprint(x: number, y: number, z: number, yaw: number, f: SkirtFootprint, strengthMul = 1): void {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    // Object3D yaw about +Y: local (x, z) -> (x c + z s, -x s + z c).
    this.add(x + f.cx * c + f.cz * s, y, z - f.cx * s + f.cz * c, yaw, f.hx, f.hz, f.shape, strengthMul);
  }

  dispose(): void {
    this.layer.dispose();
    this.geo.dispose();
  }
}

/** Floats per cached skirt record: x, y, z, yaw, hx, hz, strength, roundness, softness, hollow. */
export const SKIRT_RECORD = 10;

/**
 * CPU cache of skirt records per source cell (vegetation's 16-tile re-scatter chunks), so a skirt layer with bigger
 * chunks (fewer draw calls) can be rebuilt for just the skirt chunks that cover the changed cells.
 */
export class SkirtCells {
  private data: Float32Array[] = [];
  private counts: Int32Array = new Int32Array(0);
  private perSide = 0;
  private size = 0;
  readonly cell: number;

  constructor(cell: number) {
    this.cell = cell;
  }

  setMapSize(size: number): void {
    const n = Math.max(1, Math.ceil(size / this.cell));
    this.size = size;
    if (n === this.perSide) return;
    this.perSide = n;
    this.data = Array.from({ length: n * n }, () => new Float32Array(0));
    this.counts = new Int32Array(n * n);
  }

  get cellsPerSide(): number { return this.perSide; }

  cellAt(x: number, z: number): number {
    const n = this.perSide, c = this.cell;
    const cx = Math.min(n - 1, Math.max(0, Math.floor(x / c)));
    const cz = Math.min(n - 1, Math.max(0, Math.floor(z / c)));
    return cz * n + cx;
  }

  clear(cell?: number): void {
    if (cell === undefined) this.counts.fill(0);
    else if (cell >= 0 && cell < this.counts.length) this.counts[cell] = 0;
  }

  count(cell?: number): number {
    if (cell !== undefined) return this.counts[cell] ?? 0;
    let n = 0;
    for (let i = 0; i < this.counts.length; i++) n += this.counts[i];
    return n;
  }

  /** Adds a record to the cell containing (x, z). `only`: drop records outside these cells (partial re-scatter). */
  add(x: number, y: number, z: number, yaw: number, hx: number, hz: number, shape: SkirtShape, only?: ReadonlySet<number>): void {
    if (!this.perSide) return;
    const ci = this.cellAt(x, z);
    if (only && !only.has(ci)) return;
    const i = this.counts[ci];
    let d = this.data[ci];
    if ((i + 1) * SKIRT_RECORD > d.length) {
      const g = new Float32Array(Math.max(16 * SKIRT_RECORD, d.length * 2));
      g.set(d);
      this.data[ci] = d = g;
    }
    const o = i * SKIRT_RECORD;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = yaw; d[o + 4] = hx; d[o + 5] = hz;
    d[o + 6] = shape[0]; d[o + 7] = shape[1]; d[o + 8] = shape[2]; d[o + 9] = shape[3];
    this.counts[ci] = i + 1;
  }

  /** Skirt-layer chunks that cover the given cells (or every chunk when `cells` is undefined). */
  targetChunks(skirts: { chunkIndexAt(x: number, z: number): number }, cells?: Iterable<number>): number[] {
    const out = new Set<number>();
    const n = this.perSide, c = this.cell;
    const list = cells ?? Array.from({ length: n * n }, (_, i) => i);
    for (const ci of list) {
      const x0 = (ci % n) * c, z0 = Math.floor(ci / n) * c;
      const x1 = Math.min(this.size, x0 + c) - 1e-3, z1 = Math.min(this.size, z0 + c) - 1e-3;
      // A cell may straddle skirt chunks when the sizes don't nest; take every corner.
      out.add(skirts.chunkIndexAt(x0, z0)).add(skirts.chunkIndexAt(x1, z0)).add(skirts.chunkIndexAt(x0, z1)).add(skirts.chunkIndexAt(x1, z1));
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * Rebuilds the skirt chunks covering `cells` (all when undefined) from the cached records. Records whose position
   * falls outside the rebuilt chunks are dropped by the layer, so every cell can simply be re-pushed.
   */
  flush(skirts: ContactSkirts, cells?: Iterable<number>): void {
    const targets = cells === undefined ? undefined : this.targetChunks(skirts, cells);
    skirts.begin(targets);
    const tmp: [number, number, number, number] = [0, 0, 0, 0];
    const tset = targets ? new Set(targets) : null;
    const n = this.perSide, c = this.cell;
    for (let ci = 0; ci < this.counts.length; ci++) {
      const cnt = this.counts[ci];
      if (!cnt) continue;
      if (tset) {
        const x0 = (ci % n) * c, z0 = Math.floor(ci / n) * c;
        const x1 = Math.min(this.size, x0 + c) - 1e-3, z1 = Math.min(this.size, z0 + c) - 1e-3;
        if (!tset.has(skirts.chunkIndexAt(x0, z0)) && !tset.has(skirts.chunkIndexAt(x1, z0))
          && !tset.has(skirts.chunkIndexAt(x0, z1)) && !tset.has(skirts.chunkIndexAt(x1, z1))) continue;
      }
      const d = this.data[ci];
      for (let i = 0; i < cnt; i++) {
        const o = i * SKIRT_RECORD;
        tmp[0] = d[o + 6]; tmp[1] = d[o + 7]; tmp[2] = d[o + 8]; tmp[3] = d[o + 9];
        skirts.add(d[o], d[o + 1], d[o + 2], d[o + 3], d[o + 4], d[o + 5], tmp);
      }
    }
    skirts.end();
  }
}
