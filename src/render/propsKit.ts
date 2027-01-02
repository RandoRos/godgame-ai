import * as THREE from 'three';
import { MeshStandardNodeMaterial, BufferAttributeNode } from 'three/webgpu';
import type { Node, NodeBuilder } from 'three/webgpu';
import {
  Fn, struct, attribute, vec2, vec3, float, int, floor, fract, dot, cross, mix, smoothstep, min, max,
  abs, sign, sin, cos, length, normalize, dFdx, dFdy, fwidth, select, If, texture, inverseSqrt, clamp,
  positionLocal, positionPrevious, positionView, normalLocal, normalView, normalWorld, faceDirection,
  instanceColor, batchColor,
} from 'three/tsl';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import {
  BUILDING_ALBEDO_MEAN, BUILDING_LAYERS, BUILDING_TILE, WOOD_TILE,
  acquireBuildingTextures, releaseBuildingTextures,
} from './texturesBuildings';

/**
 * Shared kit for procedural entity models (houses, props, animals, villagers): the part merger,
 * reusable building pieces and the entity material.
 *
 * Each model is ONE merged BufferGeometry with exactly four vertex attributes (= four vertex buffers):
 * - position, normal
 * - color   vec4: rgb = base albedo (sRGB values converted to linear), a = walker limb pivot height (walkers) or,
 *           on static models, the weathering height (#105): > 0 = roof eave above a wall part, < 0 = -top of a
 *           chimney stack (soot), 0 = none. Both in model units (see `Kit.build`).
 * - aMat    vec4: x = surface id (MAT.*) that selects a procedural pattern in the entity shader
 *           (stone courses, shingles, thatch, planks, window panes...) with bump + roughness,
 *           y = packed flags (`packEntityFlags`: tribe tint + walker limb swing sign),
 *           zw = 2D pattern coordinates in world-sized units (from the part's local geometry)
 *
 * WebGPU allows 8 vertex buffers per pipeline. An instanced entity adds instanceMatrix, instanceColor
 * and (with the TRAA velocity MRT) the previous instanceMatrix, so 4 geometry buffers leave 7 in use.
 * Walkers drop instanceColor (tribe comes from `aWalk.z`) to fit their per-instance `aWalk`.
 *
 * Materials are TSL `MeshStandardNodeMaterial`s (WebGPU + WebGL2 fallback), so standard lighting,
 * shadows, fog and IBL apply. Everything is instanced per tier: one draw call per tier (plus shadow pass).
 */

export const MAT = {
  PLASTER: 0,
  WOOD: 1,
  STONE: 2,
  SHINGLE: 3,
  THATCH: 4,
  GLASS: 5,
  CLOTH: 6,
  METAL: 7,
  PLAIN: 8,
  EMBER: 9,
  PLANK: 10,
  TILE: 11,
  COBBLE: 12,
  WATTLE: 13,
  WOOL: 14,
  SOIL: 15,
} as const;
export type MatId = (typeof MAT)[keyof typeof MAT];

// Palette (sRGB hex).
export const C = {
  // Lime plaster slightly weathered and warm (#105): the clean cream read as painted plastic in close views.
  plaster: '#e2d4b6',
  plasterWarm: '#dcc8a0',
  daub: '#cdb48a',
  timber: '#5a3a24',
  timberLight: '#7a5434',
  door: '#6b4527',
  stone: '#aca291',
  stoneWarm: '#b5a68c',
  stoneDark: '#7d766b',
  slate: '#5b5f66',
  shingle: '#6e5444',
  clay: '#a65a3a',
  thatch: '#cfa255',
  canvas: '#e6dbbf',
  canvasDark: '#8a7a5c',
  glass: '#ffcf86',
  iron: '#3a3a3e',
  rope: '#b49a6a',
  skin: '#e7b48e',
  hair: '#4a2f1c',
  trousers: '#5a4a3a',
  boots: '#3a2a1e',
  leather: '#6a4426',
  ember: '#ff7a2a',
  hay: '#d8b860',
  green: '#4f6b48',
  white: '#ffffff',
  roofShingle: '#8a5f3b',
  roofSlate: '#566270',
  roofSlateWarm: '#655a50',
  wattle: '#8a6a44',
  wool: '#efe8d8',
  soil: '#6b4a30',
  cropGreen: '#4f8a2e',
  cropGold: '#d9b24a',
};

export type Vec3 = [number, number, number];

interface PartOpts {
  mat?: MatId;
  tribe?: boolean;
  /** 'auto': planar by dominant normal axis; 'cyl': around the Y axis. */
  pat?: 'auto' | 'cyl';
  swing?: [number, number];
  /** Chimney stack: the shader blackens its top with soot (see `build`, color.a < 0). */
  soot?: boolean;
}

/**
 * ROOF ALBEDO SWITCH (#105, #143). Enabled: thatch, wooden shingles (MAT.SHINGLE) and slate (MAT.TILE)
 * use their natural photo-derived albedo/normal/roughness maps, while tribe identity lives on banners,
 * flags, shields, units and trim (owner decision on #143).
 */
const ROOF_TEXTURE_ALBEDO = true as boolean;

/** Roof surfaces: the eave bake in `Kit.build` looks for these above wall vertices. */
const ROOF_MATS: ReadonlySet<number> = new Set([MAT.THATCH, MAT.SHINGLE, MAT.TILE]);
/** Wall-like surfaces that get eave grime when a roof hangs over them. */
const EAVE_MATS: ReadonlySet<number> = new Set([MAT.PLASTER, MAT.STONE, MAT.WATTLE, MAT.WOOD, MAT.PLANK, MAT.GLASS]);

/**
 * Eave height per part (#105), in the parts' frame: for every wall-like part (EAVE_MATS, not soot), the lowest roof
 * surface found straight above any of its vertices, or 0 when no roof covers it. The shader darkens the band just
 * below it (grime and soft occlusion under the eaves). Exported for tests.
 */
export function bakeEaveHeights(parts: readonly THREE.BufferGeometry[]): number[] {
  const roofs: { tri: Float32Array; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
  for (const g of parts) {
    const mat = g.getAttribute('aMat');
    if (!ROOF_MATS.has(mat.getX(0))) continue;
    const pos = g.getAttribute('position');
    const tri = new Float32Array(pos.count * 3);
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      tri[i * 3] = x; tri[i * 3 + 1] = pos.getY(i); tri[i * 3 + 2] = z;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    roofs.push({ tri, minX, maxX, minZ, maxZ });
  }
  return parts.map((g) => {
    if (!roofs.length) return 0;
    const mat = g.getAttribute('aMat');
    const col = g.getAttribute('color');
    if (!EAVE_MATS.has(mat.getX(0)) || col.getW(0) !== 0) return 0;
    const pos = g.getAttribute('position');
    let eave = Infinity;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i) - 1e-4, pz = pos.getZ(i);
      for (const r of roofs) {
        if (px < r.minX || px > r.maxX || pz < r.minZ || pz > r.maxZ) continue;
        const t = r.tri;
        for (let k = 0; k < t.length; k += 9) {
          const ax = t[k]!, az = t[k + 2]!, bx = t[k + 3]!, bz = t[k + 5]!, cx = t[k + 6]!, cz = t[k + 8]!;
          const d = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
          if (Math.abs(d) < 1e-12) continue;
          const w0 = ((bz - cz) * (px - cx) + (cx - bx) * (pz - cz)) / d;
          const w1 = ((cz - az) * (px - cx) + (ax - cx) * (pz - cz)) / d;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          const y = w0 * t[k + 1]! + w1 * t[k + 4]! + w2 * t[k + 7]!;
          if (y >= py && y < eave) eave = y;
        }
      }
    }
    return Number.isFinite(eave) ? eave : 0;
  });
}

/** Packs the per-vertex tribe-tint flag and walker swing sign (-1, 0, 1) into one exact small integer. */
export function packEntityFlags(tribe: boolean, swingSign: number): number {
  const s = Math.sign(swingSign);
  return (tribe ? 1 : 0) + 2 * (s + 1);
}

export function unpackEntityFlags(flags: number): { tribe: boolean; swingSign: number } {
  const f = Math.round(flags);
  return { tribe: f % 2 === 1, swingSign: Math.floor(f / 2) - 1 };
}

/** Peak limb swing (radians) at full walk amount. */
export const WALK_SWING = 0.75;

/**
 * Walker limb swing in the MODEL's local frame (before the instance transform): rotates `p` about the
 * local X axis through (0, pivot, 0) by sin(phase) * WALK_SWING * amount * swingSign.
 * CPU mirror of the vertex shader in `makeEntityMaterial('walker')`, used by tests.
 */
export function walkerSwingLocal(p: THREE.Vector3, swingSign: number, pivot: number, phase: number, amount: number, out = new THREE.Vector3()): THREE.Vector3 {
  const a = Math.sin(phase) * WALK_SWING * amount * swingSign;
  const c = Math.cos(a), s = Math.sin(a);
  const qy = p.y - pivot, qz = p.z;
  return out.set(p.x, qy * c - qz * s + pivot, qy * s + qz * c);
}

/** Max WebGPU vertex buffers per render pipeline (spec default `maxVertexBuffers`). */
export const WEBGPU_MAX_VERTEX_BUFFERS = 8;

/**
 * Upper bound of WebGPU vertex buffers a mesh binds: geometry attributes (interleaved attributes
 * sharing an InterleavedBuffer count once), plus instanceMatrix, instanceColor and, with the
 * velocity MRT used by TRAA, the previous instanceMatrix. BatchedMesh reads matrices/colours from
 * textures and the draw id from a builtin, so it adds none. Counts every attribute on the geometry,
 * even ones the shader may not read (three's `canReferenceInstanceData` does the same).
 */
export function countVertexBuffers(mesh: THREE.Mesh, velocity = true): number {
  const bufs = new Set<unknown>();
  for (const a of Object.values(mesh.geometry.attributes)) {
    bufs.add((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? (a as THREE.InterleavedBufferAttribute).data : a);
  }
  let n = bufs.size;
  const im = mesh as THREE.InstancedMesh;
  if (im.isInstancedMesh) {
    n += 1;
    if (im.instanceColor) n += 1;
    if (velocity) n += 1;
  }
  return n;
}

const tmpColor = new THREE.Color();
const tmpM = new THREE.Matrix4();
const tmpE = new THREE.Euler();
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const ONE = new THREE.Vector3(1, 1, 1);

/** Collects parts, tags them with attributes and merges into one geometry. */
export class Kit {
  private parts: THREE.BufferGeometry[] = [];

  /**
   * Adds a geometry. Pattern coords are computed in its local frame, then it is rotated (XYZ euler)
   * and translated. Returns the transformed geometry so callers can further edit it.
   */
  add(geo: THREE.BufferGeometry, color: string, at: Vec3, rot: Vec3 = [0, 0, 0], o: PartOpts = {}): THREE.BufferGeometry {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (g !== geo) geo.dispose();
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    const pos = g.getAttribute('position');
    const nrm = g.getAttribute('normal');
    const count = pos.count;
    const pat = new Float32Array(count * 2);
    // Beams and posts (MAT.WOOD): run the pattern's v axis (the timber grain) along the part's longest local axis.
    let longAxis = -1;
    if ((o.mat ?? MAT.PLAIN) === MAT.WOOD && o.pat !== 'cyl') {
      if (!g.boundingBox) g.computeBoundingBox();
      const b = g.boundingBox!;
      const ex = b.max.x - b.min.x, ey = b.max.y - b.min.y, ez = b.max.z - b.min.z;
      longAxis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    }
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (o.pat === 'cyl') {
        const r = Math.hypot(x, z);
        pat[i * 2] = Math.atan2(x, z) * Math.max(r, 0.02);
        pat[i * 2 + 1] = y;
      } else {
        const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
        if (ay >= ax && ay >= az) {
          pat[i * 2] = longAxis === 0 ? z : x;
          pat[i * 2 + 1] = longAxis === 0 ? x : z;
        } else if (ax >= az) {
          pat[i * 2] = longAxis === 2 ? y : z;
          pat[i * 2 + 1] = longAxis === 2 ? z : y;
        } else {
          pat[i * 2] = longAxis === 0 ? y : x;
          pat[i * 2 + 1] = longAxis === 0 ? x : y;
        }
      }
    }
    // Fix the cylinder seam: atan2 wraps at -PI/PI, so unwrap triangles that straddle it.
    if (o.pat === 'cyl') {
      for (let t = 0; t < count; t += 3) {
        let mx = -Infinity, mn = Infinity;
        for (let k = 0; k < 3; k++) {
          const a = Math.atan2(pos.getX(t + k), pos.getZ(t + k));
          mx = Math.max(mx, a);
          mn = Math.min(mn, a);
        }
        if (mx - mn <= Math.PI) continue;
        for (let k = 0; k < 3; k++) {
          const i = t + k;
          const a = Math.atan2(pos.getX(i), pos.getZ(i));
          if (a < 0) pat[i * 2] = (a + Math.PI * 2) * Math.max(Math.hypot(pos.getX(i), pos.getZ(i)), 0.02);
        }
      }
    }
    tmpE.set(rot[0], rot[1], rot[2], 'YXZ');
    tmpQ.setFromEuler(tmpE);
    tmpM.compose(tmpV.set(at[0], at[1], at[2]), tmpQ, ONE);
    g.applyMatrix4(tmpM);
    tmpColor.set(color); // sRGB hex -> linear working space (ColorManagement)
    const col = new Float32Array(count * 4);
    const mat = new Float32Array(count * 4);
    const matId = o.mat ?? MAT.PLAIN;
    const flags = packEntityFlags(!!o.tribe, o.swing ? o.swing[0] : 0);
    let pivot = o.swing ? o.swing[1] : 0;
    if (o.soot) {
      // Soot marker: color.a = -(top of the stack); `build` scales it with the model.
      g.computeBoundingBox();
      pivot = -Math.max(1e-3, g.boundingBox!.max.y);
    }
    for (let i = 0; i < count; i++) {
      col[i * 4] = tmpColor.r;
      col[i * 4 + 1] = tmpColor.g;
      col[i * 4 + 2] = tmpColor.b;
      col[i * 4 + 3] = pivot;
      mat[i * 4] = matId;
      mat[i * 4 + 1] = flags;
      mat[i * 4 + 2] = pat[i * 2];
      mat[i * 4 + 3] = pat[i * 2 + 1];
    }
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    g.setAttribute('color', new THREE.BufferAttribute(col, 4));
    g.setAttribute('aMat', new THREE.BufferAttribute(mat, 4));
    this.parts.push(g);
    return g;
  }

  /** Box with its base at y (centre x,z). r > 0 chamfers the edges. */
  box(w: number, h: number, d: number, x: number, y: number, z: number, color: string, o: PartOpts = {}, ry = 0, r = 0): THREE.BufferGeometry {
    const geo = r > 0 ? new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 2, h / 2, d / 2)) : new THREE.BoxGeometry(w, h, d);
    geo.translate(0, h / 2, 0);
    return this.add(geo, color, [x, y, z], [0, ry, 0], o);
  }

  /** Box centred at (x,y,z) with arbitrary rotation. */
  boxAt(w: number, h: number, d: number, at: Vec3, rot: Vec3, color: string, o: PartOpts = {}, r = 0): THREE.BufferGeometry {
    const geo = r > 0 ? new RoundedBoxGeometry(w, h, d, 1, Math.min(r, w / 2, h / 2, d / 2)) : new THREE.BoxGeometry(w, h, d);
    return this.add(geo, color, at, rot, o);
  }

  /** Cylinder with its base at y. */
  cyl(rTop: number, rBot: number, h: number, seg: number, x: number, y: number, z: number, color: string, o: PartOpts = {}, rot: Vec3 = [0, 0, 0]): THREE.BufferGeometry {
    const geo = new THREE.CylinderGeometry(rTop, rBot, h, seg);
    geo.translate(0, h / 2, 0);
    return this.add(geo, color, [x, y, z], rot, { pat: 'cyl', ...o });
  }

  /** Horizontal log/pole centred at (x,y,z) along X (rotate with ry). */
  log(r: number, len: number, x: number, y: number, z: number, ry: number, color: string, o: PartOpts = {}): THREE.BufferGeometry {
    const geo = new THREE.CylinderGeometry(r, r, len, 7);
    geo.rotateZ(Math.PI / 2);
    return this.add(geo, color, [x, y, z], [0, ry, 0], { mat: MAT.WOOD, ...o });
  }

  cone(r: number, h: number, seg: number, x: number, y: number, z: number, color: string, o: PartOpts = {}): THREE.BufferGeometry {
    const geo = new THREE.ConeGeometry(r, h, seg, 1, true);
    geo.translate(0, h / 2, 0);
    return this.add(geo, color, [x, y, z], [0, 0, 0], { pat: 'cyl', ...o });
  }

  sphere(r: number, x: number, y: number, z: number, color: string, o: PartOpts = {}, ws = 10, hs = 7, sy = 1): THREE.BufferGeometry {
    const geo = new THREE.SphereGeometry(r, ws, hs);
    geo.scale(1, sy, 1);
    return this.add(geo, color, [x, y, z], [0, 0, 0], o);
  }

  /** Triangular prism (gable wall): base width w at y, apex at y+h, extruded along Z by len, then rotated ry. */
  prism(w: number, h: number, len: number, x: number, y: number, z: number, ry: number, color: string, o: PartOpts = {}): THREE.BufferGeometry {
    const s = new THREE.Shape();
    s.moveTo(-w / 2, 0);
    s.lineTo(w / 2, 0);
    s.lineTo(0, h);
    s.closePath();
    const geo = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: false });
    geo.translate(0, 0, -len / 2);
    return this.add(geo, color, [x, y, z], [0, ry, 0], o);
  }

  /**
   * Merges all parts. `ao` darkens vertices near the ground (contact occlusion and grime, design units),
   * `scale` uniformly scales the finished model (pattern coordinates keep design units).
   */
  build(scale = 1, ao = 0.09): THREE.BufferGeometry {
    // Eave grime (#105): color.a of wall-like parts = height of the roof above them (0 = none). Walker limbs keep
    // their pivot there (bakeEaveHeights skips parts with a non-zero color.a); chimneys carry -top (soot).
    const eaves = bakeEaveHeights(this.parts);
    this.parts.forEach((p, i) => {
      if (!eaves[i]) return;
      const col = p.getAttribute('color');
      for (let v = 0; v < col.count; v++) col.setW(v, eaves[i]!);
    });
    const merged = mergeGeometries(this.parts, false);
    if (!merged) throw new Error('mergeGeometries failed');
    for (const p of this.parts) p.dispose();
    this.parts = [];
    if (ao > 0) {
      const pos = merged.getAttribute('position'), col = merged.getAttribute('color'), mat = merged.getAttribute('aMat');
      for (let i = 0; i < pos.count; i++) {
        const m = mat.getX(i);
        if (m === MAT.GLASS || m === MAT.EMBER) continue;
        const t = Math.min(1, Math.max(0, pos.getY(i) / ao));
        const f = 0.55 + 0.45 * t * t * (3 - 2 * t);
        col.setXYZ(i, col.getX(i) * f, col.getY(i) * f, col.getZ(i) * f);
      }
    }
    if (scale !== 1) {
      merged.scale(scale, scale, scale);
      // Eave / soot heights are model-space heights too. (Walker models are built at scale 1, so pivots are untouched.)
      const col = merged.getAttribute('color');
      for (let i = 0; i < col.count; i++) col.setW(i, col.getW(i) * scale);
    }
    const g = mergeVertices(merged, 1e-4);
    merged.dispose();
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

// ---------------------------------------------------------------------------------------------
// Reusable building pieces
// ---------------------------------------------------------------------------------------------

/**
 * Gable roof centred at (x, z), eaves at height y. Ridge along X when ry = 0.
 * span = wall depth across the ridge, len = wall length along the ridge.
 */
export function gableRoof(
  k: Kit, x: number, y: number, z: number, span: number, len: number, rise: number,
  o: { color: string; mat: MatId; overhang?: number; thick?: number; ry?: number; trim?: boolean; trimColor?: string; fill?: string; fillMat?: MatId },
): void {
  const ov = o.overhang ?? 0.05;
  const th = o.thick ?? 0.025;
  const ry = o.ry ?? 0;
  const half = span / 2;
  const pitch = Math.atan2(rise, half);
  const slopeLen = (half + ov) / Math.cos(pitch);
  const c = Math.cos(ry), s = Math.sin(ry);
  // Local (lx, lz) -> world, ridge along local X.
  const wx = (lx: number, lz: number): number => x + lx * c + lz * s;
  const wz = (lx: number, lz: number): number => z - lx * s + lz * c;
  for (const side of [1, -1]) {
    // Slab centre: half way down the slope from the ridge, lifted by half thickness along the normal.
    const dz = (slopeLen / 2) * Math.cos(pitch);
    const dy = -(slopeLen / 2) * Math.sin(pitch);
    const ny = Math.cos(pitch) * th / 2, nz = Math.sin(pitch) * th / 2;
    const lz = side * (dz + nz);
    const geo = new RoundedBoxGeometry(len + ov * 2, th, slopeLen, 1, th * 0.45);
    // Keep the slab flat when Kit.add computes pattern coords so every roof pitch (main hall and
    // cross-gable) gets exact 1:1 un-foreshortened UVs down-slope (+z -> down-slope on both sides).
    const added = k.add(geo, o.color, [wx(0, lz), y + rise + dy + ny, wz(0, lz)], [pitch, ry + (side < 0 ? Math.PI : 0), 0], { mat: o.mat });
    // Subtle ridge-to-eave AO shading on top/bottom roof faces only (side/end faces have |ny| ~ 0, #143 review).
    const col = added.getAttribute('color');
    const aMat = added.getAttribute('aMat');
    const nrm = added.getAttribute('normal');
    const halfSlope = Math.max(1e-3, slopeLen * 0.5);
    for (let i = 0; i < col.count; i++) {
      const downZ = aMat.getW(i); // -halfSlope at ridge .. +halfSlope at eave
      aMat.setW(i, -downZ); // match wall convention (+v = up-slope so shader -v runs down-slope)
      if (Math.abs(nrm.getY(i)) < 0.25) continue;
      const s01 = Math.min(1, Math.max(0, (downZ + halfSlope) / (2 * halfSlope))); // 0 = ridge, 1 = eave
      const ridgeDip = 1 - 0.1 * Math.pow(1 - s01, 3);
      const eaveDip = 1 - 0.14 * Math.pow(s01, 3);
      const f = ridgeDip * eaveDip;
      col.setXYZ(i, col.getX(i) * f, col.getY(i) * f, col.getZ(i) * f);
    }
  }
  // Gable walls under the roof.
  k.prism(span, rise, len, x, y, z, ry + Math.PI / 2, o.fill ?? C.plaster, { mat: o.fillMat ?? MAT.PLASTER });
  if (o.trim !== false) {
    // Ridge cap and bargeboards (painted tribe timber when trimColor is omitted, #143).
    const tc = o.trimColor ?? '#d4d0c8';
    const tt = !o.trimColor;
    k.boxAt(len + ov * 2 + 0.02, th * 1.5, th * 2.2, [x, y + rise + th * 0.9, z], [0, ry, 0], tc, { tribe: tt, mat: MAT.WOOD }, 0.008);
    for (const end of [1, -1]) {
      for (const side of [1, -1]) {
        const lx = end * (len / 2 + ov + 0.006);
        const lz = side * (half + ov) / 2;
        k.boxAt(0.015, 0.036, slopeLen + 0.01, [wx(lx, lz), y + rise / 2 - (ov * rise) / half / 2 + 0.02, wz(lx, lz)], [side * pitch, ry, 0], tc, { tribe: tt, mat: MAT.WOOD });
      }
    }
  }
}

/** Window: wooden frame, glowing pane with mullions (shader), sill. Facing +Z, rotated ry. */
export function windowAt(k: Kit, x: number, y: number, z: number, ry: number, w = 0.07, h = 0.085, shutters = false): void {
  const c = Math.cos(ry), s = Math.sin(ry);
  const off = (d: number): [number, number] => [x + s * d, z + c * d];
  const [fx, fz] = off(0.004);
  k.boxAt(w + 0.022, h + 0.022, 0.012, [fx, y, fz], [0, ry, 0], C.timber, { mat: MAT.WOOD });
  const [gx, gz] = off(0.009);
  k.boxAt(w, h, 0.006, [gx, y, gz], [0, ry, 0], C.glass, { mat: MAT.GLASS });
  const [sx, sz] = off(0.014);
  k.boxAt(w + 0.034, 0.012, 0.022, [sx, y - h / 2 - 0.012, sz], [0, ry, 0], C.timberLight, { mat: MAT.WOOD });
  if (shutters) {
    for (const side of [-1, 1]) {
      const lx = side * (w / 2 + 0.024);
      const [hx, hz] = off(0.012);
      k.boxAt(0.032, h + 0.01, 0.008, [hx + c * lx, y, hz - s * lx], [0, ry, 0], C.green, { mat: MAT.PLANK });
    }
  }
}

/** Door with frame and stone step. Facing +Z at the wall plane z. */
export function doorAt(k: Kit, x: number, z: number, ry: number, w = 0.1, h = 0.2, base = 0): void {
  const c = Math.cos(ry), s = Math.sin(ry);
  const at = (d: number, lx = 0): [number, number] => [x + s * d + c * lx, z + c * d - s * lx];
  const [dx, dz] = at(0.004);
  k.boxAt(w, h, 0.012, [dx, base + h / 2, dz], [0, ry, 0], C.door, { mat: MAT.PLANK });
  for (const side of [-1, 1]) {
    const [px, pz] = at(0.008, side * (w / 2 + 0.01));
    k.boxAt(0.02, h + 0.02, 0.02, [px, base + (h + 0.02) / 2, pz], [0, ry, 0], C.timber, { mat: MAT.WOOD });
  }
  const [lx, lz] = at(0.01);
  k.boxAt(w + 0.05, 0.026, 0.026, [lx, base + h + 0.02, lz], [0, ry, 0], C.timber, { mat: MAT.WOOD });
  const [ix, iz] = at(0.012);
  k.boxAt(0.012, 0.012, 0.006, [ix + c * w * 0.3, base + h * 0.5, iz - s * w * 0.3], [0, ry, 0], C.iron, { mat: MAT.METAL });
  const [sx, sz] = at(0.04);
  k.boxAt(w + 0.05, 0.025, 0.06, [sx, base + 0.0125, sz], [0, ry, 0], C.stoneDark, { mat: MAT.STONE }, 0.006);
}

export function barrel(k: Kit, x: number, y: number, z: number, r = 0.035, h = 0.08): void {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    pts.push(new THREE.Vector2(r * (0.82 + 0.18 * Math.sin(t * Math.PI)), t * h));
  }
  k.add(new THREE.LatheGeometry(pts, 10), C.timberLight, [x, y, z], [0, 0, 0], { mat: MAT.PLANK, pat: 'cyl' });
  k.cyl(r * 0.86, r * 0.86, 0.004, 10, x, y + h - 0.004, z, C.door, { mat: MAT.WOOD });
  for (const t of [0.2, 0.8]) k.cyl(r * 0.98, r * 0.98, 0.007, 10, x, y + h * t - 0.0035, z, C.iron, { mat: MAT.METAL });
}

export function woodpile(k: Kit, x: number, y: number, z: number, ry: number, cols = 4, rows = 3): void {
  const r = 0.016;
  const c = Math.cos(ry), s = Math.sin(ry);
  for (let row = 0; row < rows; row++) {
    const n = cols - row;
    for (let i = 0; i < n; i++) {
      const lx = (i - (n - 1) / 2) * r * 2.05;
      const ly = y + r + row * r * 1.75;
      const len = 0.1 + ((i * 7 + row * 3) % 3) * 0.008;
      k.log(r, len, x + c * lx, ly, z - s * lx, ry + Math.PI / 2, (i + row) % 2 ? C.timberLight : '#8a6440');
    }
  }
}

export function fence(k: Kit, x0: number, z0: number, x1: number, z1: number, y = 0, posts = 4): void {
  const len = Math.hypot(x1 - x0, z1 - z0);
  const ry = Math.atan2(-(z1 - z0), x1 - x0);
  for (let i = 0; i < posts; i++) {
    const t = i / (posts - 1);
    k.box(0.016, 0.085, 0.016, x0 + (x1 - x0) * t, y, z0 + (z1 - z0) * t, C.timberLight, { mat: MAT.WOOD }, ry, 0.003);
  }
  for (const h of [0.035, 0.068]) {
    k.boxAt(len, 0.012, 0.008, [(x0 + x1) / 2, y + h, (z0 + z1) / 2], [0, ry, 0], '#8a6440', { mat: MAT.WOOD });
  }
}

export function crate(k: Kit, x: number, y: number, z: number, s: number, ry: number): void {
  k.box(s, s, s, x, y, z, '#9a7448', { mat: MAT.PLANK }, ry, 0.004);
  k.boxAt(s * 1.02, s * 0.14, s * 1.02, [x, y + s * 0.5, z], [0, ry, 0], C.timber, { mat: MAT.WOOD });
}

/** Hanging banner: pole bar plus cloth with a tail notch, in tribe colour. Facing +Z. */
export function banner(k: Kit, x: number, y: number, z: number, ry: number, w: number, h: number): void {
  const c = Math.cos(ry), s = Math.sin(ry);
  k.boxAt(w + 0.03, 0.01, 0.01, [x + s * 0.01, y, z + c * 0.01], [0, ry, 0], C.timber, { mat: MAT.WOOD });
  const shape = new THREE.Shape();
  shape.moveTo(-w / 2, 0);
  shape.lineTo(w / 2, 0);
  shape.lineTo(w / 2, -h);
  shape.lineTo(0, -h * 0.82);
  shape.lineTo(-w / 2, -h);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.004, bevelEnabled: false });
  k.add(geo, C.white, [x + s * 0.008, y - 0.005, z + c * 0.008], [0, ry, 0], { tribe: true, mat: MAT.CLOTH });
  // Golden emblem disc.
  k.add(new THREE.CylinderGeometry(w * 0.22, w * 0.22, 0.004, 12).rotateX(Math.PI / 2), '#e8c060', [x + s * 0.0145, y - h * 0.42, z + c * 0.0145], [0, ry, 0], { mat: MAT.METAL });
}

/** Flag on a pole, base at (x,y,z). Cloth faces +X. */
export function flag(k: Kit, x: number, y: number, z: number, pole: number, w: number, h: number): void {
  k.cyl(0.006, 0.008, pole, 6, x, y, z, C.timber, { mat: MAT.WOOD });
  k.sphere(0.012, x, y + pole + 0.008, z, '#e8c060', { mat: MAT.METAL }, 8, 6);
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.lineTo(w, -h * 0.12);
  shape.lineTo(w * 0.82, -h * 0.5);
  shape.lineTo(w, -h * 0.9);
  shape.lineTo(0, -h);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.004, bevelEnabled: false });
  k.add(geo, C.white, [x + 0.006, y + pole - 0.01, z], [0, 0, 0], { tribe: true, mat: MAT.CLOTH });
}

/** Timber frame on a wall face: posts, rails and optional braces. Face at z (normal +Z), rotated ry around (cx, cz). */
export function timberFrame(k: Kit, cx: number, cz: number, ry: number, faceZ: number, w: number, y0: number, h: number, posts: number, braces: boolean): void {
  const c = Math.cos(ry), s = Math.sin(ry);
  const at = (lx: number, lz: number): [number, number] => [cx + lx * c + lz * s, cz - lx * s + lz * c];
  const t = 0.018;
  const z = faceZ + 0.006;
  for (const ly of [y0 + t / 2, y0 + h - t / 2]) {
    const [x, zz] = at(0, z);
    k.boxAt(w + 0.012, t, 0.014, [x, ly, zz], [0, ry, 0], C.timber, { mat: MAT.WOOD });
  }
  for (let i = 0; i < posts; i++) {
    const lx = -w / 2 + (w * i) / (posts - 1);
    const [x, zz] = at(lx, z);
    k.boxAt(t, h, 0.014, [x, y0 + h / 2, zz], [0, ry, 0], C.timber, { mat: MAT.WOOD });
  }
  if (braces) {
    const bayW = w / (posts - 1);
    for (const i of [0, posts - 2]) {
      const lx = -w / 2 + bayW * (i + 0.5);
      const [x, zz] = at(lx, z + 0.001);
      const ang = Math.atan2(h - t, bayW) * (i === 0 ? 1 : -1);
      k.boxAt(Math.hypot(bayW, h - t) - 0.01, t * 0.8, 0.012, [x, y0 + h / 2, zz], [0, ry, ang], C.timber, { mat: MAT.WOOD });
    }
  }
}


// ---------------------------------------------------------------------------------------------
// Entity material
// ---------------------------------------------------------------------------------------------

const eHash = Fn(([p]: [Node<'vec2'>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
});

const eNoise = Fn(([p]: [Node<'vec2'>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(eHash(i), eHash(i.add(vec2(1.0, 0.0))), u.x),
    mix(eHash(i.add(vec2(0.0, 1.0))), eHash(i.add(vec2(1.0, 1.0))), u.x),
    u.y,
  );
});

/** Shared uniforms for animated entity/vegetation shaders. */
export interface AnimUniforms {
  uTime: { value: number };
}

export type EntityMaterialMode = 'instanced' | 'batched' | 'walker';

const EntitySurf = struct(
  { color: 'vec3', height: 'float', roughness: 'float', metalness: 'float', emissive: 'vec3', tuv: 'vec2', tn: 'vec3' },
  'EntitySurf',
);

/**
 * Morten Mikkelsen's screen-space bump perturbation (`perturbNormalArb`) operating directly on a
 * procedural height scalar node via `dFdx`/`dFdy` (Three's built-in `bumpMap()` only works on
 * UV-sampled TextureNodes, not procedural height expressions).
 */
const perturbProceduralBump = Fn(([h, scale]: [Node<'float'>, Node<'float'>]) => {
  const surfPos = positionView.negate();
  const vSigmaX = dFdx(surfPos);
  const vSigmaY = dFdy(surfPos);
  const vN = normalView;
  const R1 = cross(vSigmaY, vN);
  const R2 = cross(vN, vSigmaX);
  const fDet = dot(vSigmaX, R1).mul(faceDirection);
  const dHdx = dFdx(h).mul(scale);
  const dHdy = dFdy(h).mul(scale);
  const vGrad = sign(fDet).mul(dHdx.mul(R1).add(dHdy.mul(R2)));
  return normalize(abs(fDet).mul(vN).sub(vGrad).add(vN.mul(1e-5)));
});

/**
 * Applies a tangent-space normal `tn` (z up) around the base view-space normal `n`, with the tangent frame taken
 * from screen-space derivatives of the pattern UV (Schüler's cotangent frame): no tangent attribute, so no extra
 * vertex buffer, and mirrored / rotated UVs are handled for free. `tn = (0, 0, 1)` returns `n` unchanged.
 */
const perturbTextureNormal = Fn(([uv, tn, n]: [Node<'vec2'>, Node<'vec3'>, Node<'vec3'>]) => {
  const p = positionView;
  const dp1 = dFdx(p);
  const dp2 = dFdy(p);
  const duv1 = dFdx(uv);
  const duv2 = dFdy(uv);
  const dp2perp = cross(dp2, n);
  const dp1perp = cross(n, dp1);
  const t = dp2perp.mul(duv1.x).add(dp1perp.mul(duv2.x));
  const b = dp2perp.mul(duv1.y).add(dp1perp.mul(duv2.y));
  const invMax = inverseSqrt(max(max(dot(t, t), dot(b, b)), 1e-24));
  return normalize(t.mul(invMax.mul(tn.x)).add(b.mul(invMax.mul(tn.y))).add(n.mul(tn.z)));
});

/**
 * Height-based weathering of static models (#105), in the entity shader's surface pass. `col`/`rough` are vars.
 * - Damp and dirt creeping up the bottom of walls, plinths, posts and planks (model-space height above the base,
 *   ragged top edge), with moss in the low parts (mortar) of stone, and on up-facing stone (wall tops, merlons).
 * - Grime and soft occlusion in the band under roof eaves (color.a > 0, baked in `Kit.build`).
 * - Soot on the top of chimney stacks (color.a < 0).
 * Roofs keep their colour: only thatch gets a little moss near its lower courses; tribe-tinted parts are skipped so
 * blue and red stay clean and readable.
 */
function weatherSurface(
  col: Node<'vec3'>, rough: Node<'float'>, m: Node<'int'>, p: Node<'vec2'>, seed: Node<'vec2'>, hT: Node<'float'>,
  tribe: Node<'float'>,
): void {
  const y = attribute('position', 'vec3').y; // model space: 0 = ground, world units
  const wA = attribute('color', 'vec4').w;
  const isStone = m.equal(MAT.STONE);
  const wall = isStone.or(m.equal(MAT.PLASTER)).or(m.equal(MAT.WATTLE)).or(m.equal(MAT.WOOD)).or(m.equal(MAT.PLANK))
    .and(tribe.lessThan(0.5));
  const n1 = eNoise(vec2(p.x.mul(9.0), p.y.mul(2.5)).add(seed));
  const n2 = eNoise(p.mul(23.0).add(seed.yx));
  // Damp band: about 0.1–0.18 tall, ragged top.
  const top = float(0.1).add(n1.mul(0.09));
  const damp = float(1.0).sub(smoothstep(top.mul(0.35), top, y)).mul(select(wall, float(1.0), float(0.0))).toVar();
  const strength = select(isStone, float(1.0), select(m.equal(MAT.PLASTER), float(0.85), float(0.7)));
  const grime = vec3(0.6, 0.56, 0.5);
  col.mulAssign(mix(vec3(1.0), grime, damp.mul(strength)));
  // Moss: olive green in mortar and low stones near the ground, and on up-facing stone anywhere.
  const mossCol = vec3(0.075, 0.095, 0.03);
  const lowStone = damp.mul(smoothstep(0.35, 0.75, n2.add(float(0.5).sub(hT).mul(0.8))));
  const up = smoothstep(0.55, 0.95, normalWorld.y).mul(smoothstep(0.45, 0.75, n2.add(n1.mul(0.3))));
  const moss = select(isStone.and(tribe.lessThan(0.5)), lowStone.mul(0.75).add(up.mul(0.55)), float(0.0));
  col.assign(mix(col, mossCol.mul(float(0.8).add(n2.mul(0.5))), clamp(moss, 0.0, 0.85)));
  rough.assign(mix(rough, float(0.98), clamp(moss, 0.0, 1.0)));
  rough.mulAssign(float(1.0).sub(damp.mul(0.12)));
  // Eaves: the last ~0.18 below the roof line, stronger right under it, broken up a little.
  const eave = select(wA.greaterThan(0.0).and(wall), smoothstep(wA.sub(0.2), wA.sub(0.005), y).mul(float(1.0).sub(smoothstep(wA, wA.add(0.01), y))), float(0.0));
  col.mulAssign(float(1.0).sub(eave.mul(eave).mul(float(0.4).add(n1.mul(0.15)))));
  // Chimney soot: top ~0.14 of the stack darkens to sooty charcoal.
  const sootTop = wA.negate();
  const soot = select(wA.lessThan(0.0), smoothstep(sootTop.sub(0.16), sootTop.sub(0.01), y).mul(float(0.55).add(n2.mul(0.25))), float(0.0));
  col.assign(mix(col, vec3(0.03, 0.028, 0.026), soot));
  // Thatch: a little moss creeping over the lowest courses and in the course gaps.
  const nm = eNoise(p.mul(4.0).add(seed.yx.mul(0.7))).mul(0.7).add(n2.mul(0.3));
  const thatchMoss = select(m.equal(MAT.THATCH), smoothstep(0.6, 0.84, nm.add(float(0.5).sub(hT).mul(0.35))).mul(0.45), float(0.0));
  col.assign(mix(col, mossCol.mul(float(1.5).add(n2)), thatchMoss));
}

/**
 * Walker material: the limb swing runs in the model's local space BEFORE three applies the instance
 * transform. (`positionNode` would run after instancing in r188, i.e. in mesh space, rotating limbs
 * about the world X axis through a pivot at world height ~0.1 and flinging them off far walkers.)
 * Previous-frame position (velocity MRT) gets the same swing so TRAA sees only the instance motion.
 */
class WalkerNodeMaterial extends MeshStandardNodeMaterial {
  override setupPosition(builder: NodeBuilder): Node {
    const aWalk = attribute('aWalk', 'vec4');
    const sw = unpackSwingNode(attribute('aMat', 'vec4').y);
    const pivot = attribute('color', 'vec4').w;
    const angle = sin(aWalk.x).mul(WALK_SWING).mul(aWalk.y).mul(sw);
    const sc = cos(angle);
    const ss = sin(angle);
    const rot = (v: Node<'vec3'>, piv: Node<'float'> | number) => {
      const qy = v.y.sub(piv), qz = v.z;
      return vec3(v.x, qy.mul(sc).sub(qz.mul(ss)).add(piv), qy.mul(ss).add(qz.mul(sc)));
    };
    // Unconditional (no branch): rigid parts have swing sign 0, so angle 0 is an exact identity.
    // Branch-free also keeps the first use of normalLocal/positionLocal outside a nested scope.
    positionLocal.assign(rot(positionLocal, pivot));
    if ((builder as NodeBuilder & { needsPreviousData(): boolean }).needsPreviousData()) positionPrevious.assign(rot(positionPrevious, pivot));
    normalLocal.assign(rot(normalLocal, 0.0));
    return super.setupPosition(builder);
  }
}

/** Swing sign (-1, 0, 1) from the packed `aMat.y` flags (see `packEntityFlags`). */
function unpackSwingNode(flagsRaw: Node<'float'>): Node<'float'> {
  return floor(floor(flagsRaw.add(0.5)).mul(0.5)).sub(1.0);
}

/**
 * Mesh-space origin (instance translation) of the instance being drawn, read from column 3 of the
 * object's own `instanceMatrix`. It views the same GPU buffer three already binds for instancing,
 * so it costs one extra vertex attribute location and no extra vertex buffer.
 * Only valid on `InstancedMesh` objects.
 */
class InstanceOriginNode extends (BufferAttributeNode as unknown as new (value: null, type: string, stride: number, offset: number) => InstanceType<typeof BufferAttributeNode<'vec4'>>) {
  private static columns = new WeakMap<THREE.BufferAttribute, THREE.InterleavedBufferAttribute>();
  constructor() {
    super(null, 'vec4', 16, 12);
    this.instanced = true;
  }
  override getObjectAttribute(object: THREE.Object3D): THREE.InterleavedBufferAttribute | null {
    const im = (object as THREE.InstancedMesh).instanceMatrix;
    if (!im) return null;
    let col = InstanceOriginNode.columns.get(im);
    if (!col) {
      // Same trick three uses for its own instanceMatrix columns: an interleaved view of the attribute.
      col = new THREE.InterleavedBufferAttribute(im as unknown as THREE.InterleavedBuffer, 4, 12);
      InstanceOriginNode.columns.set(im, col);
    }
    return col;
  }
  override setup(builder: NodeBuilder): undefined {
    this.attribute = this.getObjectAttribute(builder.object);
    return undefined;
  }
}

/** TSL vec3: the current instance's translation in mesh space (InstancedMesh only). */
export function instanceOrigin(): Node<'vec3'> {
  return (new InstanceOriginNode() as unknown as Node<'vec4'>).xyz;
}

/**
 * TSL `MeshStandardNodeMaterial` for houses, settlement props, animals, and animated villagers.
 * Supports `InstancedMesh`, `BatchedMesh`, and vertex-shader limb swing (`walker`).
 * Compiles natively to both WGSL (WebGPU) and GLSL (WebGL2 fallback).
 */
export function makeEntityMaterial(mode: EntityMaterialMode | boolean): MeshStandardNodeMaterial {
  const resolved: EntityMaterialMode = mode === true ? 'walker' : mode === false ? 'instanced' : mode;
  const mat = resolved === 'walker'
    ? new WalkerNodeMaterial({ vertexColors: false, roughness: 0.85, metalness: 0 })
    : new MeshStandardNodeMaterial({ vertexColors: false, roughness: 0.85, metalness: 0 });

  const baseColor = attribute('color', 'vec4').rgb;
  const aMatV = attribute('aMat', 'vec4');
  const aMat = aMatV.x;
  const flags = floor(aMatV.y.add(0.5));
  const aTribe = flags.sub(floor(flags.mul(0.5)).mul(2.0));
  const aPat = aMatV.zw;

  // Walkers carry the tribe in aWalk.z instead of an instanceColor buffer (vertex-buffer budget).
  const walkerTint = mix(vec3(TRIBE_COLORS[0].r, TRIBE_COLORS[0].g, TRIBE_COLORS[0].b), vec3(TRIBE_COLORS[1].r, TRIBE_COLORS[1].g, TRIBE_COLORS[1].b), attribute('aWalk', 'vec4').z);
  const instTint = resolved === 'batched' ? batchColor.rgb : resolved === 'walker' ? walkerTint : instanceColor;

  const bTex = acquireBuildingTextures();
  let released = false;
  mat.addEventListener('dispose', () => {
    if (released) return;
    released = true;
    releaseBuildingTextures();
  });
  // Instance translation for per-building texture offsets (InstancedMesh only; BatchedMesh gets none).
  const instOrigin = resolved === 'batched' ? null : instanceOrigin();
  // Walkers keep their limb pivot in color.a and are not buildings: no height weathering.
  const weather = resolved !== 'walker';

  const surfaceEval = Fn(() => {
    const col = baseColor.mul(mix(vec3(1.0), instTint, aTribe)).toVar();
    const m = int(aMat.add(0.5));
    const p = aPat;
    const fw = length(fwidth(p));
    const fade = float(1.0).sub(smoothstep(0.004, 0.03, fw));
    const shade = float(1.0).toVar();
    const eH = float(0.0).toVar();
    const eRough = float(0.85).toVar();
    const eMetal = float(0.0).toVar();
    const eEmit = vec3(0.0).toVar();

    // --- Photo-derived surface detail (#105, #143): stone, thatch, plaster, timber, shingle, slate. -------------
    // One albedo + one detail sample from the shared building arrays (texturesBuildings.ts), taken before any branch
    // so the samples stay in uniform control flow (WGSL) and keep their derivatives.
    const isStone = m.equal(MAT.STONE);
    const isThatch = m.equal(MAT.THATCH);
    const isPlaster = m.equal(MAT.PLASTER);
    const isWood = m.equal(MAT.WOOD);
    const isTimber = isWood.or(m.equal(MAT.PLANK));
    const isShingle = m.equal(MAT.SHINGLE);
    const isSlate = m.equal(MAT.TILE);
    const texOn = isStone.or(isThatch).or(isPlaster).or(isTimber).or(isShingle).or(isSlate);
    const layer = select(isStone, int(BUILDING_LAYERS.stone), select(isThatch, int(BUILDING_LAYERS.thatch),
      select(isPlaster, int(BUILDING_LAYERS.plaster), select(isTimber, int(BUILDING_LAYERS.timber),
        select(isShingle, int(BUILDING_LAYERS.shingle), int(BUILDING_LAYERS.slate))))));
    const tileV = (t: readonly [number, number]) => vec2(t[0], t[1]);
    const tile = select(isStone, tileV(BUILDING_TILE.stone), select(isThatch, tileV(BUILDING_TILE.thatch),
      select(isPlaster, tileV(BUILDING_TILE.plaster), select(isWood, tileV(WOOD_TILE),
        select(isTimber, tileV(BUILDING_TILE.timber),
          select(isShingle, tileV(BUILDING_TILE.shingle), tileV(BUILDING_TILE.slate)))))));
    // Per-building offset and mirror (hash of the instance origin) so neighbours never repeat the same stains.
    // v = -p.y: image rows run down walls and down roof slopes (thatch course lips hang the right way).
    const seed = instOrigin ? fract(instOrigin.xz.mul(vec2(0.1373, 0.2719))).mul(97.0) : vec2(0.0);
    const mirror = select(eHash(seed.add(5.3)).greaterThan(0.5), float(-1.0), float(1.0));
    const tuv = p.mul(vec2(mirror, -1.0)).div(tile).add(vec2(eHash(seed), eHash(seed.add(1.7)))).toVar();
    const tA = texture(bTex.albedo, tuv).depth(layer).toVar();
    const tD = texture(bTex.detail, tuv).depth(layer).toVar();
    const tn = vec3(0.0, 0.0, 1.0).toVar();
    const hT = tA.a.toVar(); // baked height: 0 = mortar, gaps, cracks
    // Low-frequency tone drift across a wall (stains, sun bleaching) on top of the tile.
    const macro = eNoise(p.mul(3.0).add(seed));

    If(texOn, () => {
      const ratio = min(tA.rgb.div(BUILDING_ALBEDO_MEAN), vec3(3.0));
      // Roofs keep today's colouring: thatch takes luminance-only detail (hue and mean stay the vertex colour).
      // ROOF ALBEDO SWITCH: see ROOF_TEXTURE_ALBEDO at the top of this file.
      const chroma = select(isPlaster, float(0.55), select(isThatch, float(ROOF_TEXTURE_ALBEDO ? 0.45 : 0.0),
        select(isShingle, float(0.58), select(isSlate, float(0.48), float(0.85)))));
      const rl = dot(ratio, vec3(0.2126, 0.7152, 0.0722));
      col.mulAssign(mix(vec3(rl), ratio, chroma).mul(tD.a));
      col.mulAssign(float(0.9).add(macro.mul(0.2)));
      // Sun-bleached thatch, subtly weathered grey-olive in patches without washing out.
      if (ROOF_TEXTURE_ALBEDO) If(isThatch, () => {
        const old = smoothstep(0.48, 0.86, eNoise(p.mul(3.1).add(seed.yx.mul(1.3))));
        col.assign(mix(col, vec3(dot(col, vec3(0.33))).mul(vec3(0.92, 0.94, 0.82)), old.mul(0.28)));
      });
      eRough.assign(tD.b);
      const nStrength = select(isStone, float(1.35), select(isThatch, float(1.05), select(isPlaster, float(0.65),
        select(isShingle, float(1.3), select(isSlate, float(1.15), float(1.0))))));
      const nFade = float(1.0).sub(smoothstep(0.012, 0.08, fw));
      tn.assign(vec3(tD.rg.mul(2.0).sub(1.0).mul(nStrength.mul(nFade)), 1.0));
    }).ElseIf(m.equal(MAT.COBBLE), () => {
      const rh = float(0.03);
      const bw = float(0.035);
      const row = floor(p.y.div(rh));
      const bx = p.x.div(bw.mul(float(0.8).add(eHash(vec2(row, 7.7)).mul(0.4)))).add(row.mul(0.5)).add(eHash(vec2(row, 3.1)).mul(0.4));
      const cell = floor(bx);
      const f = vec2(fract(bx).mul(bw), fract(p.y.div(rh)).mul(rh));
      const chip = eNoise(p.mul(90.0)).sub(0.5).mul(0.006);
      const e = min(min(f.x, bw.sub(f.x)), min(f.y, rh.sub(f.y))).add(chip);
      const mortar = float(1.0).sub(smoothstep(0.001, 0.0055, e));
      const rnd = eHash(vec2(cell, row));
      const pit = eNoise(p.mul(160.0));
      const dome = smoothstep(0.0, 0.014, e);
      eH.assign(float(1.0).sub(mortar).mul(float(0.45).add(dome.mul(0.35)).add(rnd.mul(0.2))).add(pit.mul(0.15)).mul(0.0045));
      shade.assign(mix(float(0.74).add(rnd.mul(0.42)).add(pit.mul(0.1)), 0.42, mortar));
      col.mulAssign(mix(vec3(1.0), vec3(1.06, 1.0, 0.9), eHash(vec2(row, cell.mul(1.7))).mul(fade)));
      shade.mulAssign(float(0.88).add(eNoise(vec2(p.x.mul(14.0), p.y.mul(3.0))).mul(0.16)));
      eRough.assign(0.9);
    }).ElseIf(m.equal(3).or(m.equal(11)), () => {
      const rh = select(m.equal(3), float(0.028), float(0.034));
      const cw = select(m.equal(3), float(0.036), float(0.03));
      const row = floor(p.y.div(rh));
      const fy = fract(p.y.div(rh));
      const cx = p.x.div(cw).add(row.mul(0.5));
      const cell = floor(cx);
      const fx = fract(cx);
      const rnd = eHash(vec2(cell, row));
      const edgeX = smoothstep(0.0, 0.08, fx).mul(smoothstep(1.0, 0.92, fx));
      const ridge = select(m.equal(11), float(0.6).add(sin(fx.mul(3.14159)).mul(0.4)), float(1.0));
      eH.assign(fy.mul(0.7).add(0.3).mul(edgeX).mul(ridge).mul(0.004));
      shade.assign(float(0.7).add(rnd.mul(0.45)).mul(mix(0.55, 1.0, smoothstep(0.0, 0.25, fy))).mul(mix(0.75, 1.0, edgeX)));
      eRough.assign(select(m.equal(3), float(0.75), float(0.65)));

    }).ElseIf(m.equal(5), () => {
      const q = fract(p.div(vec2(0.035, 0.042)).add(0.5));
      const bar = float(1.0).sub(smoothstep(0.06, 0.12, min(min(q.x, float(1.0).sub(q.x)), min(q.y, float(1.0).sub(q.y)))));
      const flick = float(0.85).add(eNoise(p.mul(30.0)).mul(0.15));
      eEmit.assign(vec3(1.0, 0.58, 0.22).mul(1.8).mul(flick).mul(float(1.0).sub(bar.mul(0.85))));
      shade.assign(mix(0.35, 0.15, bar));
      eRough.assign(0.2);
    }).ElseIf(m.equal(6), () => {
      const weave = eNoise(p.mul(500.0)).mul(0.5).add(eNoise(p.mul(40.0)).mul(0.5));
      eH.assign(weave.mul(0.0006));
      shade.assign(float(0.88).add(weave.mul(0.18)));
      eRough.assign(0.95);
    }).ElseIf(m.equal(7), () => {
      eRough.assign(0.4);
      eMetal.assign(0.75);
    }).ElseIf(m.equal(13), () => {
      const r = p.y.div(0.018);
      const fr = fract(r);
      const weave = sin(p.x.mul(120.0).add(floor(r).mul(3.14159))).mul(0.5).add(0.5);
      eH.assign(sin(fr.mul(3.14159)).mul(0.7).add(weave.mul(0.3)).mul(0.003));
      shade.assign(float(0.6).add(sin(fr.mul(3.14159)).mul(0.5)).mul(float(0.85).add(eHash(vec2(floor(r), 2.0)).mul(0.25))));
      eRough.assign(0.9);
    }).ElseIf(m.equal(14), () => {
      const b = eNoise(p.mul(140.0)).mul(0.6).add(eNoise(p.mul(380.0)).mul(0.4));
      eH.assign(b.mul(0.003));
      shade.assign(float(0.82).add(b.mul(0.22)));
      eRough.assign(1.0);
    }).ElseIf(m.equal(15), () => {
      const b = eNoise(p.mul(70.0)).mul(0.6).add(eNoise(p.mul(260.0)).mul(0.4));
      eH.assign(b.mul(0.004));
      shade.assign(float(0.7).add(b.mul(0.4)));
      eRough.assign(1.0);
    }).ElseIf(m.equal(9), () => {
      eEmit.assign(vec3(1.0, 0.38, 0.08).mul(3.0));
      eRough.assign(1.0);
    });

    col.mulAssign(mix(0.92, shade, fade));
    if (weather) weatherSurface(col, eRough, m, p, seed, hT, aTribe);
    return EntitySurf(col, eH.mul(fade), eRough, eMetal, eEmit, tuv, tn);
  }).once();

  const surf = surfaceEval();
  // `NodeMaterial.setupDiffuseColor()` unconditionally multiplies `colorNode` by `instanceColor` /
  // `batchColor`. Since `surfaceEval` already applies `instTint` selectively where `aTribe > 0`,
  // divide out `instTint` here so plaster, thatch, wood, and crop fields keep their true colours.
  if (resolved === 'walker') {
    // Walker meshes have no instanceColor, so nothing is multiplied in afterwards.
    mat.colorNode = surf.get('color') as Node<'vec3'>;
  } else {
    const safeTint = select(dot(instTint, vec3(1.0)).greaterThan(1e-4), max(instTint, vec3(1e-4)), vec3(1.0));
    mat.colorNode = (surf.get('color') as Node<'vec3'>).div(safeTint);
  }
  mat.roughnessNode = surf.get('roughness') as Node<'float'>;
  mat.metalnessNode = surf.get('metalness') as Node<'float'>;
  mat.emissiveNode = surf.get('emissive') as Node<'vec3'>;
  // Walkers too: their swung normal now flows in through normalLocal (WalkerNodeMaterial), so the
  // normalNode slot is free for the pattern bump (which fades out with distance via `fade`).
  mat.normalNode = perturbTextureNormal(
    surf.get('tuv') as Node<'vec2'>, surf.get('tn') as Node<'vec3'>,
    perturbProceduralBump(surf.get('height') as Node<'float'>, float(4.0)),
  );
  return mat;
}


export const TRIBE_COLORS: Record<0 | 1, THREE.Color> = {
  0: new THREE.Color('#2f6fe8'),
  1: new THREE.Color('#eb3b32'),
};
