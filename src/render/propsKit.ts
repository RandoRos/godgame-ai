import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/**
 * Shared kit for procedural entity models (houses, props, animals, villagers): the part merger,
 * reusable building pieces and the entity material.
 *
 * Each model is ONE merged, non-indexed BufferGeometry with per-vertex attributes:
 * - color   base albedo (sRGB values converted to linear)
 * - aMat    surface id (MAT.*) that selects a procedural pattern in the entity shader
 *           (stone courses, shingles, thatch, planks, window panes...) with bump + roughness
 * - aTribe  1 where the instance (tribe) colour replaces the albedo (banners, roof trim, tunics)
 * - aPat    2D pattern coordinates in world-sized units (from the part's local geometry)
 * - aSwing  walkers only: [swing sign, pivot height] for the vertex-shader walk cycle
 *
 * Materials are MeshStandardMaterial with onBeforeCompile, so standard lighting, shadows, fog and
 * IBL apply. Everything is instanced per tier: one draw call per tier (plus shadow pass).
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
  plaster: '#e8dcc0',
  plasterWarm: '#e2cfa6',
  daub: '#cdb48a',
  timber: '#5a3a24',
  timberLight: '#7a5434',
  door: '#6b4527',
  stone: '#a8a093',
  stoneWarm: '#b3a58e',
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
  roofBlue: '#4d6e9c',
  roofRed: '#b8452e',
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
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      if (o.pat === 'cyl') {
        const r = Math.hypot(x, z);
        pat[i * 2] = Math.atan2(x, z) * Math.max(r, 0.02);
        pat[i * 2 + 1] = y;
      } else {
        const ax = Math.abs(nrm.getX(i)), ay = Math.abs(nrm.getY(i)), az = Math.abs(nrm.getZ(i));
        if (ay >= ax && ay >= az) {
          pat[i * 2] = x;
          pat[i * 2 + 1] = z;
        } else if (ax >= az) {
          pat[i * 2] = z;
          pat[i * 2 + 1] = y;
        } else {
          pat[i * 2] = x;
          pat[i * 2 + 1] = y;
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
    const col = new Float32Array(count * 3);
    const mat = new Float32Array(count);
    const tribe = new Float32Array(count);
    const swing = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      col[i * 3] = tmpColor.r;
      col[i * 3 + 1] = tmpColor.g;
      col[i * 3 + 2] = tmpColor.b;
      mat[i] = o.mat ?? MAT.PLAIN;
      tribe[i] = o.tribe ? 1 : 0;
      if (o.swing) {
        swing[i * 2] = o.swing[0];
        swing[i * 2 + 1] = o.swing[1];
      }
    }
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setAttribute('aMat', new THREE.BufferAttribute(mat, 1));
    g.setAttribute('aTribe', new THREE.BufferAttribute(tribe, 1));
    g.setAttribute('aPat', new THREE.BufferAttribute(pat, 2));
    g.setAttribute('aSwing', new THREE.BufferAttribute(swing, 2));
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
    if (scale !== 1) merged.scale(scale, scale, scale);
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
    // Local +z of the slab points down-slope (shader rows depend on it).
    geo.rotateX(pitch);
    if (side < 0) geo.rotateY(Math.PI);
    k.add(geo, o.color, [wx(0, lz), y + rise + dy + ny, wz(0, lz)], [0, ry, 0], { mat: o.mat });
  }
  // Gable walls under the roof.
  k.prism(span, rise, len, x, y, z, ry + Math.PI / 2, o.fill ?? C.plaster, { mat: o.fillMat ?? MAT.PLASTER });
  if (o.trim !== false) {
    // Ridge cap and bargeboards in tribe colour.
    const tc = o.trimColor ?? C.white;
    const tt = !o.trimColor;
    k.boxAt(len + ov * 2 + 0.02, th * 1.4, th * 2.2, [x, y + rise + th * 0.9, z], [0, ry, 0], tc, { tribe: tt, mat: MAT.WOOD }, 0.008);
    for (const end of [1, -1]) {
      for (const side of [1, -1]) {
        const lx = end * (len / 2 + ov + 0.006);
        const lz = side * (half + ov) / 2;
        k.boxAt(0.014, 0.035, slopeLen + 0.01, [wx(lx, lz), y + rise / 2 - (ov * rise) / half / 2 + 0.02, wz(lx, lz)], [side * pitch, ry, 0], tc, { tribe: tt, mat: MAT.WOOD });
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

const ENTITY_PARS_VERT = /* glsl */ `
  attribute float aMat;
  attribute float aTribe;
  attribute vec2 aPat;
  attribute vec2 aSwing;
  varying float vMat;
  varying vec2 vPat;
  #ifdef WALKER
    attribute vec2 aWalk; // per instance: phase, amount
  #endif
`;

const ENTITY_PARS_FRAG = /* glsl */ `
  varying float vMat;
  varying vec2 vPat;
  float eHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float eNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(eHash(i), eHash(i + vec2(1.0, 0.0)), u.x),
               mix(eHash(i + vec2(0.0, 1.0)), eHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  // Screen-space bump from a scalar height (same idea as three's perturbNormalArb).
  vec3 eBump(vec3 pos, vec3 n, float h) {
    vec3 sx = dFdx(pos), sy = dFdy(pos);
    vec3 r1 = cross(sy, n), r2 = cross(n, sx);
    float det = dot(sx, r1);
    vec2 dh = vec2(dFdx(h), dFdy(h));
    vec3 g = sign(det) * (dh.x * r1 + dh.y * r2);
    return normalize(abs(det) * n - g);
  }
`;

/**
 * Procedural surface detail per material id. Writes albedo multiplier, height (world units),
 * roughness, metalness and emissive. `fade` (0..1) reduces detail where it would alias.
 */
const ENTITY_SURFACE_FRAG = /* glsl */ `
  float eH = 0.0;
  float eRough = 0.85;
  float eMetal = 0.0;
  vec3 eEmit = vec3(0.0);
  {
    int m = int(vMat + 0.5);
    vec2 p = vPat;
    float fw = length(fwidth(p));
    float fade = 1.0 - smoothstep(0.004, 0.03, fw);
    float shade = 1.0;
    if (m == 2 || m == 12) {
      // Stone courses (12 = cobbles: smaller, squarer). Irregular course heights, chipped edges,
      // per-stone value/hue shifts and dark mortar crevices.
      float rh = m == 2 ? 0.046 : 0.03;
      float bw = m == 2 ? 0.075 : 0.035;
      float row = floor(p.y / rh);
      float bx = p.x / (bw * (0.8 + 0.4 * eHash(vec2(row, 7.7)))) + row * 0.5 + eHash(vec2(row, 3.1)) * 0.4;
      float cell = floor(bx);
      vec2 f = vec2(fract(bx) * bw, fract(p.y / rh) * rh);
      float chip = (eNoise(p * 90.0) - 0.5) * 0.006;
      float e = min(min(f.x, bw - f.x), min(f.y, rh - f.y)) + chip;
      float mortar = 1.0 - smoothstep(0.001, 0.0055, e);
      float rnd = eHash(vec2(cell, row));
      float pit = eNoise(p * 160.0);
      float dome = smoothstep(0.0, 0.014, e);
      eH = ((1.0 - mortar) * (0.45 + 0.35 * dome + 0.2 * rnd) + pit * 0.15) * 0.0045;
      shade = mix(0.74 + 0.42 * rnd + 0.1 * pit, 0.42, mortar);
      diffuseColor.rgb *= mix(vec3(1.0), vec3(1.06, 1.0, 0.9), eHash(vec2(row, cell * 1.7)) * fade);
      // Weathering streaks and lichen blotches.
      float stain = eNoise(vec2(p.x * 14.0, p.y * 3.0));
      shade *= 0.88 + 0.16 * stain;
      eRough = 0.9;
    } else if (m == 3 || m == 11) {
      // Shingles / clay tiles in staggered rows; aPat.y runs down-slope (cones: up the roof).
      float rh = m == 3 ? 0.028 : 0.034;
      float cw = m == 3 ? 0.036 : 0.03;
      float row = floor(p.y / rh);
      float fy = fract(p.y / rh);
      float cx = p.x / cw + row * 0.5;
      float cell = floor(cx);
      float fx = fract(cx);
      float rnd = eHash(vec2(cell, row));
      float edgeX = smoothstep(0.0, 0.08, fx) * smoothstep(1.0, 0.92, fx);
      float ridge = m == 11 ? 0.6 + 0.4 * sin(fx * 3.14159) : 1.0;
      eH = (fy * 0.7 + 0.3) * edgeX * ridge * 0.004;
      shade = (0.7 + 0.45 * rnd) * mix(0.55, 1.0, smoothstep(0.0, 0.25, fy)) * mix(0.75, 1.0, edgeX);
      eRough = m == 3 ? 0.75 : 0.65;
    } else if (m == 4) {
      // Thatch: clumped straw bundles running down the roof in layered courses, with weathered patches.
      float clump = eNoise(vec2(p.x * 70.0, p.y * 5.0));
      float streak = eNoise(vec2(p.x * 260.0, p.y * 14.0));
      float course = fract(p.y / 0.06 + clump * 0.25);
      float lip = smoothstep(0.0, 0.18, course);
      float weather = eNoise(p * 9.0);
      eH = (clump * 0.45 + streak * 0.35 + course * 0.5) * 0.005;
      shade = (0.62 + 0.3 * clump + 0.25 * streak) * mix(0.55, 1.0, lip);
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.78, 0.74, 0.7), smoothstep(0.45, 0.8, weather) * fade);
      eRough = 0.95;
    } else if (m == 10) {
      // Vertical planks.
      float px = p.x / 0.028;
      float cell = floor(px);
      float fx = fract(px);
      float seam = 1.0 - smoothstep(0.0, 0.1, min(fx, 1.0 - fx));
      float grain = eNoise(vec2(p.x * 300.0, p.y * 20.0 + cell * 7.0));
      eH = (1.0 - seam) * 0.0025 + grain * 0.0006;
      shade = (0.8 + 0.3 * eHash(vec2(cell, 1.7))) * mix(1.0, 0.5, seam) * (0.9 + 0.2 * grain);
      eRough = 0.8;
    } else if (m == 1) {
      float grain = eNoise(vec2(p.x * 25.0, p.y * 240.0)) * 0.5 + eNoise(vec2(p.x * 240.0, p.y * 25.0)) * 0.5;
      eH = grain * 0.0008;
      shade = 0.85 + 0.3 * grain;
      eRough = 0.75;
    } else if (m == 0) {
      // Lime plaster: soft blotches and fine trowel grain.
      float b = eNoise(p * 18.0) * 0.6 + eNoise(p * 60.0) * 0.4;
      eH = eNoise(p * 220.0) * 0.0006 + b * 0.0008;
      shade = 0.9 + 0.16 * b;
      eRough = 0.92;
    } else if (m == 5) {
      // Window pane: warm interior light behind leaded muntins.
      vec2 q = fract(p / vec2(0.035, 0.042) + 0.5);
      float bar = 1.0 - smoothstep(0.06, 0.12, min(min(q.x, 1.0 - q.x), min(q.y, 1.0 - q.y)));
      float flick = 0.85 + 0.15 * eNoise(p * 30.0);
      eEmit = vec3(1.0, 0.58, 0.22) * 1.8 * flick * (1.0 - bar * 0.85);
      shade = mix(0.35, 0.15, bar);
      eRough = 0.2;
    } else if (m == 6) {
      float weave = eNoise(p * 500.0) * 0.5 + eNoise(p * 40.0) * 0.5;
      eH = weave * 0.0006;
      shade = 0.88 + 0.18 * weave;
      eRough = 0.95;
    } else if (m == 7) {
      eRough = 0.4;
      eMetal = 0.75;
    } else if (m == 13) {
      // Wattle: horizontal woven withies between stakes.
      float rowW = 0.018;
      float r = p.y / rowW;
      float fr = fract(r);
      float weave = sin(p.x * 120.0 + floor(r) * 3.14159) * 0.5 + 0.5;
      eH = (sin(fr * 3.14159) * 0.7 + weave * 0.3) * 0.003;
      shade = (0.6 + 0.5 * sin(fr * 3.14159)) * (0.85 + 0.25 * eHash(vec2(floor(r), 2.0)));
      eRough = 0.9;
    } else if (m == 14) {
      // Wool: soft curly bumps.
      float b = eNoise(p * 140.0) * 0.6 + eNoise(p * 380.0) * 0.4;
      eH = b * 0.003;
      shade = 0.82 + 0.22 * b;
      eRough = 1.0;
    } else if (m == 15) {
      // Tilled soil: clods and furrow grain.
      float b = eNoise(p * 70.0) * 0.6 + eNoise(p * 260.0) * 0.4;
      eH = b * 0.004;
      shade = 0.7 + 0.4 * b;
      eRough = 1.0;
    } else if (m == 9) {
      eEmit = vec3(1.0, 0.38, 0.08) * 3.0;
      eRough = 1.0;
    }
    eH *= fade;
    diffuseColor.rgb *= mix(0.92, shade, fade);
  }
`;

/** Shared uniforms for animated entity/vegetation shaders. */
export interface AnimUniforms {
  uTime: { value: number };
}

export function makeEntityMaterial(walker: boolean): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  if (walker) mat.defines = { WALKER: '' };
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${ENTITY_PARS_VERT}`)
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        #ifdef WALKER
          float swingA = sin(aWalk.x) * 0.75 * aWalk.y * aSwing.x;
          float sc = cos(swingA), ss = sin(swingA);
          objectNormal = vec3(objectNormal.x, objectNormal.y * sc - objectNormal.z * ss, objectNormal.y * ss + objectNormal.z * sc);
        #endif`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vMat = aMat;
        vPat = aPat;
        #ifdef WALKER
          if (aSwing.x != 0.0) {
            vec3 q = transformed - vec3(0.0, aSwing.y, 0.0);
            transformed = vec3(q.x, q.y * sc - q.z * ss, q.y * ss + q.z * sc) + vec3(0.0, aSwing.y, 0.0);
          }
        #endif`,
      )
      .replace(
        '#include <color_vertex>',
        `#include <color_vertex>
        #ifdef USE_INSTANCING_COLOR
          // Only tribe-tagged vertices take the instance colour.
          vColor.rgb = color.rgb * mix(vec3(1.0), instanceColor.rgb, aTribe);
        #endif
        #ifdef USE_BATCHING_COLOR
          vColor.rgb = color.rgb * mix(vec3(1.0), getBatchingColor(getIndirectIndex(gl_DrawID)).rgb, aTribe);
        #endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${ENTITY_PARS_FRAG}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${ENTITY_SURFACE_FRAG}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = eRough;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = eMetal;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = eBump(-vViewPosition, normal, eH);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += eEmit;`,
      );
  };
  mat.customProgramCacheKey = () => (walker ? 'godgame-entity-walker-v3' : 'godgame-entity-v3');
  return mat;
}


export const TRIBE_COLORS: Record<0 | 1, THREE.Color> = {
  0: new THREE.Color('#2f6fe8'),
  1: new THREE.Color('#d8332c'),
};
