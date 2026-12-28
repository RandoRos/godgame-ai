import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

/**
 * Procedural stylized-realistic entity models (houses for 5 tiers, walkers).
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
} as const;
type MatId = (typeof MAT)[keyof typeof MAT];

// Palette (sRGB hex).
const C = {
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
  thatch: '#c9a35c',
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
};

type Vec3 = [number, number, number];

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

  build(): THREE.BufferGeometry {
    const g = mergeGeometries(this.parts, false);
    if (!g) throw new Error('mergeGeometries failed');
    for (const p of this.parts) p.dispose();
    this.parts = [];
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
function gableRoof(
  k: Kit, x: number, y: number, z: number, span: number, len: number, rise: number,
  o: { color: string; mat: MatId; overhang?: number; thick?: number; ry?: number; trim?: boolean; fill?: string; fillMat?: MatId },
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
    k.boxAt(len + ov * 2 + 0.02, th * 1.4, th * 2.2, [x, y + rise + th * 0.9, z], [0, ry, 0], C.white, { tribe: true, mat: MAT.WOOD }, 0.008);
    for (const end of [1, -1]) {
      for (const side of [1, -1]) {
        const lx = end * (len / 2 + ov + 0.006);
        const lz = side * (half + ov) / 2;
        k.boxAt(0.014, 0.035, slopeLen + 0.01, [wx(lx, lz), y + rise / 2 - (ov * rise) / half / 2 + 0.02, wz(lx, lz)], [side * pitch, ry, 0], C.white, { tribe: true, mat: MAT.WOOD });
      }
    }
  }
}

/** Window: wooden frame, glowing pane with mullions (shader), sill. Facing +Z, rotated ry. */
function windowAt(k: Kit, x: number, y: number, z: number, ry: number, w = 0.07, h = 0.085, shutters = false): void {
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
function doorAt(k: Kit, x: number, z: number, ry: number, w = 0.1, h = 0.2, base = 0): void {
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

function barrel(k: Kit, x: number, y: number, z: number, r = 0.035, h = 0.08): void {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 8; i++) {
    const t = i / 8;
    pts.push(new THREE.Vector2(r * (0.82 + 0.18 * Math.sin(t * Math.PI)), t * h));
  }
  k.add(new THREE.LatheGeometry(pts, 10), C.timberLight, [x, y, z], [0, 0, 0], { mat: MAT.PLANK, pat: 'cyl' });
  k.cyl(r * 0.86, r * 0.86, 0.004, 10, x, y + h - 0.004, z, C.door, { mat: MAT.WOOD });
  for (const t of [0.2, 0.8]) k.cyl(r * 0.98, r * 0.98, 0.007, 10, x, y + h * t - 0.0035, z, C.iron, { mat: MAT.METAL });
}

function woodpile(k: Kit, x: number, y: number, z: number, ry: number, cols = 4, rows = 3): void {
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

function fence(k: Kit, x0: number, z0: number, x1: number, z1: number, y = 0, posts = 4): void {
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

function crate(k: Kit, x: number, y: number, z: number, s: number, ry: number): void {
  k.box(s, s, s, x, y, z, '#9a7448', { mat: MAT.PLANK }, ry, 0.004);
  k.boxAt(s * 1.02, s * 0.14, s * 1.02, [x, y + s * 0.5, z], [0, ry, 0], C.timber, { mat: MAT.WOOD });
}

/** Hanging banner: pole bar plus cloth with a tail notch, in tribe colour. Facing +Z. */
function banner(k: Kit, x: number, y: number, z: number, ry: number, w: number, h: number): void {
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
function flag(k: Kit, x: number, y: number, z: number, pole: number, w: number, h: number): void {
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
function timberFrame(k: Kit, cx: number, cz: number, ry: number, faceZ: number, w: number, y0: number, h: number, posts: number, braces: boolean): void {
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
// Tiers. Local origin at the tile centre on the ground, front (door) faces +Z.
// Scale: 1 world unit = 1 tile; a walker is ~0.3 tall.
// ---------------------------------------------------------------------------------------------

/** Tier 1: canvas A-frame tent, campfire, pennant and a crate. */
function tent(): THREE.BufferGeometry {
  const k = new Kit();
  const w = 0.36, len = 0.44, h = 0.3;
  const half = w / 2;
  const pitch = Math.atan2(h, half);
  const sl = Math.hypot(half, h) + 0.02;
  for (const side of [1, -1]) {
    const geo = new THREE.BoxGeometry(len, 0.008, sl);
    geo.rotateX(pitch);
    if (side < 0) geo.rotateY(Math.PI);
    k.add(geo, C.canvas, [-0.04, h / 2 - 0.004, side * half / 2 - 0.06], [0, Math.PI / 2, 0], { mat: MAT.CLOTH });
  }
  // Back wall and a dark open entrance at the front.
  k.prism(w - 0.01, h - 0.01, 0.006, -0.04, 0, -0.06 - len / 2 + 0.006, 0, C.canvasDark, { mat: MAT.CLOTH });
  k.prism(w * 0.45, h * 0.62, 0.006, -0.04, 0, -0.06 + len / 2 - 0.02, 0, '#2a2018', { mat: MAT.PLAIN });
  // Open flaps.
  for (const side of [-1, 1]) {
    k.boxAt(0.09, 0.2, 0.006, [-0.04 + side * 0.07, 0.1, -0.06 + len / 2 + 0.01], [0, side * 0.5, side * 0.38], C.canvasDark, { mat: MAT.CLOTH });
  }
  // Poles, ridge pole and guy ropes with pegs.
  for (const dz of [-len / 2 - 0.01, len / 2 + 0.01]) k.cyl(0.007, 0.007, h + 0.04, 6, -0.04, 0, -0.06 + dz, C.timber, { mat: MAT.WOOD });
  k.log(0.006, len + 0.06, -0.04, h + 0.004, -0.06, Math.PI / 2, C.timber);
  for (const dz of [-len / 2 - 0.01, len / 2 + 0.01]) {
    const sz = Math.sign(dz);
    const geo = new THREE.CylinderGeometry(0.002, 0.002, 0.24, 3);
    k.add(geo, C.rope, [-0.04, h / 2 + 0.02, -0.06 + dz + sz * 0.08], [sz * 0.75, 0, 0], { mat: MAT.PLAIN });
    k.box(0.01, 0.02, 0.01, -0.04, 0, -0.06 + dz + sz * 0.17, C.timber, { mat: MAT.WOOD });
  }
  // Campfire: stone ring, crossed logs and glowing embers.
  const fx = 0.2, fz = 0.22;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    const geo = new THREE.DodecahedronGeometry(0.018, 0);
    geo.scale(1, 0.65, 1);
    k.add(geo, i % 2 ? C.stone : C.stoneDark, [fx + Math.cos(a) * 0.05, 0.008, fz + Math.sin(a) * 0.05], [0, a, 0], { mat: MAT.STONE });
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI;
    const geo = new THREE.CylinderGeometry(0.008, 0.009, 0.09, 6);
    geo.rotateZ(Math.PI / 2 - 0.35);
    k.add(geo, '#3a2616', [fx, 0.02, fz], [0, a, 0], { mat: MAT.WOOD });
  }
  k.cone(0.03, 0.05, 7, fx, 0.0, fz, C.ember, { mat: MAT.EMBER });
  // Pennant and supplies.
  flag(k, 0.2, 0, -0.18, 0.42, 0.11, 0.07);
  crate(k, -0.25, 0, 0.16, 0.06, 0.4);
  k.add(new THREE.CylinderGeometry(0.022, 0.022, 0.09, 8).rotateZ(Math.PI / 2), '#8a6a48', [-0.26, 0.022, 0.25], [0, 0.3, 0], { mat: MAT.CLOTH });
  return k.build();
}

/** Tier 2: round wattle-and-daub hut, conical thatch, woodpile, water barrel. */
function hut(): THREE.BufferGeometry {
  const k = new Kit();
  const r = 0.22, wallH = 0.22;
  k.cyl(r + 0.025, r + 0.035, 0.045, 16, 0, 0, 0, C.stoneDark, { mat: MAT.STONE });
  k.cyl(r, r + 0.008, wallH, 16, 0, 0.04, 0, C.daub, { mat: MAT.PLASTER });
  // Vertical wattle posts showing through the daub.
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    if (Math.abs(Math.sin(a)) < 0.35 && Math.cos(a) > 0) continue; // leave room for the door
    k.box(0.016, wallH, 0.012, Math.sin(a) * (r + 0.004), 0.04, Math.cos(a) * (r + 0.004), C.timber, { mat: MAT.WOOD }, a, 0.004);
  }
  const roofY = 0.04 + wallH - 0.02;
  // Thatch: thick eave ring, two layered cones and a bound top knot.
  k.cyl(r + 0.09, r + 0.11, 0.04, 18, 0, roofY - 0.025, 0, C.thatch, { mat: MAT.THATCH });
  k.cone(r + 0.11, 0.26, 18, 0, roofY + 0.012, 0, C.thatch, { mat: MAT.THATCH });
  k.cone(r * 0.75, 0.2, 14, 0, roofY + 0.12, 0, '#b8924e', { mat: MAT.THATCH });
  k.cyl(0.03, 0.04, 0.035, 10, 0, roofY + 0.24, 0, '#8a6a3a', { mat: MAT.THATCH });
  // Tribe ribbon band around the top knot plus a finial pennant.
  k.cyl(0.042, 0.044, 0.014, 10, 0, roofY + 0.235, 0, C.white, { tribe: true, mat: MAT.CLOTH });
  flag(k, 0, roofY + 0.27, 0, 0.12, 0.07, 0.045);
  doorAt(k, 0, r + 0.002, 0, 0.09, 0.2, 0.04);
  windowAt(k, Math.sin(1.9) * (r + 0.002), 0.17, Math.cos(1.9) * (r + 0.002), 1.9, 0.05, 0.05, false);
  windowAt(k, Math.sin(-1.7) * (r + 0.002), 0.17, Math.cos(-1.7) * (r + 0.002), -1.7, 0.05, 0.05, false);
  woodpile(k, -0.27, 0, -0.08, Math.PI / 2 + 0.3, 4, 3);
  barrel(k, 0.2, 0, 0.2, 0.032, 0.075);
  k.box(0.12, 0.012, 0.035, -0.18, 0.04, 0.24, C.timberLight, { mat: MAT.PLANK }, 0.5, 0.004); // bench seat
  for (const s of [-1, 1]) k.box(0.014, 0.04, 0.03, -0.18 + Math.cos(0.5) * s * 0.045, 0, 0.24 - Math.sin(0.5) * s * 0.045, C.timber, { mat: MAT.WOOD }, 0.5);
  return k.build();
}

/** Tier 3: timber-framed cottage on a stone plinth, shingle roof, chimney, fence and barrel. */
function cottage(): THREE.BufferGeometry {
  const k = new Kit();
  const W = 0.54, D = 0.4, plinth = 0.06, wallH = 0.3;
  k.box(W + 0.05, plinth, D + 0.05, 0, 0, -0.03, C.stone, { mat: MAT.STONE }, 0, 0.012);
  k.box(W, wallH, D, 0, plinth, -0.03, C.plaster, { mat: MAT.PLASTER }, 0, 0.006);
  const fz = -0.03 + D / 2;
  timberFrame(k, 0, -0.03, 0, D / 2, W, plinth, wallH, 4, true);
  timberFrame(k, 0, -0.03, Math.PI, D / 2, W, plinth, wallH, 4, true);
  timberFrame(k, 0, -0.03, Math.PI / 2, W / 2, D, plinth, wallH, 3, false);
  timberFrame(k, 0, -0.03, -Math.PI / 2, W / 2, D, plinth, wallH, 3, false);
  gableRoof(k, 0, plinth + wallH, -0.03, D, W, 0.24, { color: C.shingle, mat: MAT.SHINGLE, overhang: 0.055, fill: C.plaster });
  // Chimney through the roof at the right gable.
  k.box(0.085, 0.5, 0.085, W / 2 - 0.08, plinth + 0.05, -0.12, C.stoneWarm, { mat: MAT.STONE }, 0, 0.008);
  k.box(0.105, 0.025, 0.105, W / 2 - 0.08, plinth + 0.55, -0.12, C.stoneDark, { mat: MAT.STONE }, 0, 0.006);
  doorAt(k, -0.07, fz + 0.005, 0, 0.1, 0.235, plinth);
  windowAt(k, 0.13, plinth + 0.16, fz + 0.005, 0, 0.075, 0.085, true);
  // Flower box under the window.
  k.box(0.1, 0.022, 0.026, 0.13, plinth + 0.085, fz + 0.022, '#7a5434', { mat: MAT.PLANK });
  for (let i = 0; i < 5; i++) k.sphere(0.011, 0.093 + i * 0.019, plinth + 0.112, fz + 0.024, i % 2 ? '#e04848' : '#f0c040', { mat: MAT.PLAIN }, 6, 4);
  windowAt(k, W / 2 + 0.005, plinth + 0.16, -0.03, Math.PI / 2, 0.07, 0.08, true);
  windowAt(k, -W / 2 - 0.005, plinth + 0.16, -0.03, -Math.PI / 2, 0.07, 0.08, true);
  // Gable-end loft window.
  windowAt(k, W / 2 + 0.006, plinth + wallH + 0.08, -0.03, Math.PI / 2, 0.05, 0.055);
  // Props: barrel, woodpile against the back wall, fence along the left side.
  barrel(k, 0.31, 0, 0.2);
  woodpile(k, -0.12, plinth * 0, -0.03 - D / 2 - 0.05, 0, 5, 3);
  fence(k, -0.42, 0.34, -0.42, -0.3, 0, 5);
  fence(k, -0.42, 0.34, -0.2, 0.34, 0, 3);
  return k.build();
}

/** Tier 4: two-storey manor: stone ground floor, jettied timber upper floor, cross wing, banners, yard. */
function manor(): THREE.BufferGeometry {
  const k = new Kit();
  const W = 0.74, D = 0.44, cz = -0.08;
  const g = 0.26, up = 0.24, jet = 0.025;
  // Main block.
  k.box(W + 0.04, 0.04, D + 0.04, 0, 0, cz, C.stoneDark, { mat: MAT.STONE }, 0, 0.01);
  k.box(W, g, D, 0, 0.04, cz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.008);
  k.box(W + jet * 2 + 0.01, 0.025, D + jet * 2 + 0.01, 0, 0.04 + g, cz, C.timber, { mat: MAT.WOOD }, 0, 0.005);
  const y1 = 0.04 + g + 0.025;
  k.box(W + jet * 2, up, D + jet * 2, 0, y1, cz, C.plasterWarm, { mat: MAT.PLASTER }, 0, 0.006);
  const Dj = D + jet * 2, Wj = W + jet * 2;
  timberFrame(k, 0, cz, 0, Dj / 2, Wj, y1, up, 6, true);
  timberFrame(k, 0, cz, Math.PI, Dj / 2, Wj, y1, up, 6, true);
  timberFrame(k, 0, cz, Math.PI / 2, Wj / 2, Dj, y1, up, 4, true);
  timberFrame(k, 0, cz, -Math.PI / 2, Wj / 2, Dj, y1, up, 4, true);
  gableRoof(k, 0, y1 + up, cz, Dj, Wj, 0.3, { color: C.clay, mat: MAT.TILE, overhang: 0.06, fill: C.plasterWarm });
  // Cross wing on the right, ridge along Z, projecting to the front.
  const wx = 0.24, wW = 0.3, wD = 0.36, wz = cz + D / 2 + wD / 2 - 0.06;
  k.box(wW, g, wD, wx, 0.04, wz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.008);
  k.box(wW + 0.04, 0.025, wD + 0.02, wx, 0.04 + g, wz + 0.01, C.timber, { mat: MAT.WOOD }, 0, 0.005);
  k.box(wW + 0.03, up, wD + 0.01, wx, y1, wz + 0.005, C.plasterWarm, { mat: MAT.PLASTER }, 0, 0.006);
  timberFrame(k, wx, wz + 0.005, 0, (wD + 0.01) / 2, wW + 0.03, y1, up, 3, true);
  gableRoof(k, wx, y1 + up, wz + 0.005, wW + 0.03, wD + 0.01, 0.26, { color: C.clay, mat: MAT.TILE, overhang: 0.05, ry: Math.PI / 2, fill: C.plasterWarm });
  // Chimneys.
  for (const [x, z, h] of [[-W / 2 + 0.08, cz - 0.08, 0.78], [0.05, cz - 0.1, 0.84]] as const) {
    k.box(0.08, h, 0.08, x, 0.04, z, C.stone, { mat: MAT.STONE }, 0, 0.008);
    k.box(0.1, 0.025, 0.1, x, 0.04 + h, z, C.stoneDark, { mat: MAT.STONE }, 0, 0.005);
    k.cyl(0.012, 0.012, 0.03, 6, x - 0.015, 0.065 + h, z, '#8a5a3a', { mat: MAT.PLAIN });
  }
  // Openings.
  const fz = cz + D / 2;
  doorAt(k, -0.14, fz + 0.002, 0, 0.11, 0.235, 0.04);
  // Porch hood over the door.
  k.boxAt(0.17, 0.014, 0.08, [-0.14, 0.04 + 0.255, fz + 0.04], [0.35, 0, 0], C.clay, { mat: MAT.TILE }, 0.004);
  for (const x of [-0.31, 0.035]) windowAt(k, x, 0.16, fz + 0.002, 0, 0.07, 0.09, true);
  for (const x of [-0.3, -0.16, -0.02]) windowAt(k, x, y1 + 0.12, cz + Dj / 2 + 0.002, 0, 0.065, 0.085);
  windowAt(k, wx, 0.16, wz + wD / 2 + 0.002, 0, 0.08, 0.09, true);
  windowAt(k, wx, y1 + 0.12, wz + wD / 2 + 0.008, 0, 0.08, 0.09);
  windowAt(k, wx, y1 + up + 0.1, wz + wD / 2 + 0.008, 0, 0.05, 0.06);
  for (const z of [cz - 0.1, cz + 0.1]) windowAt(k, -W / 2 - 0.002, 0.16, z, -Math.PI / 2, 0.065, 0.085);
  windowAt(k, -Wj / 2 - 0.002, y1 + 0.12, cz, -Math.PI / 2, 0.065, 0.085);
  windowAt(k, -Wj / 2 - 0.004, y1 + up + 0.1, cz, -Math.PI / 2, 0.06, 0.07);
  for (const x of [-0.2, 0.1]) windowAt(k, x, y1 + 0.12, cz - Dj / 2 - 0.002, Math.PI, 0.065, 0.085);
  // Tribe banners hanging from the jetty beam.
  banner(k, -0.235, 0.04 + g + 0.01, fz + 0.012, 0, 0.065, 0.15);
  banner(k, -0.045, 0.04 + g + 0.01, fz + 0.012, 0, 0.065, 0.15);
  // Yard: fence, barrels, woodpile, crates, cart.
  fence(k, -0.5, 0.45, -0.5, -0.36, 0, 6);
  fence(k, -0.5, 0.45, -0.22, 0.45, 0, 4);
  barrel(k, 0.45, 0, 0.18);
  barrel(k, 0.46, 0, 0.27, 0.03, 0.07);
  crate(k, 0.44, 0, 0.36, 0.055, 0.3);
  woodpile(k, -0.15, 0, cz - D / 2 - 0.05, 0, 6, 3);
  // Hand cart.
  k.box(0.16, 0.02, 0.09, -0.36, 0.05, 0.3, '#8a6440', { mat: MAT.PLANK }, 0.4, 0.004);
  for (const s of [-1, 1]) {
    const geo = new THREE.CylinderGeometry(0.04, 0.04, 0.012, 12).rotateX(Math.PI / 2);
    k.add(geo, C.timber, [-0.36 + Math.sin(0.4) * s * 0.055, 0.04, 0.3 + Math.cos(0.4) * s * 0.055], [0, 0.4, 0], { mat: MAT.WOOD });
  }
  k.boxAt(0.15, 0.01, 0.01, [-0.25, 0.04, 0.24], [0, 0.4, 0.3], C.timber, { mat: MAT.WOOD });
  k.box(0.08, 0.04, 0.06, -0.36, 0.07, 0.3, C.hay, { mat: MAT.THATCH }, 0.4, 0.015);
  return k.build();
}

/** Tier 5: stone castle: curtain walls, four round towers with slate cones, keep with turret, gatehouse, banners. */
function castle(): THREE.BufferGeometry {
  const k = new Kit();
  const half = 0.5; // tower centres at +-half
  const wallH = 0.36, wallT = 0.075;
  k.box(half * 2 + 0.26, 0.05, half * 2 + 0.26, 0, 0, 0, C.stoneDark, { mat: MAT.COBBLE }, 0, 0.02);
  // Curtain walls with merlons and a wall-walk, gap in front for the gatehouse.
  const merlons = (x0: number, z0: number, x1: number, z1: number, y: number, outward: [number, number]): void => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(2, Math.round(len / 0.065));
    const ry = Math.atan2(-(z1 - z0), x1 - x0);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      k.box(0.036, 0.045, 0.025, x0 + (x1 - x0) * t + outward[0] * 0.025, y, z0 + (z1 - z0) * t + outward[1] * 0.025, C.stone, { mat: MAT.STONE }, ry);
    }
  };
  const walls: [number, number, number, number, [number, number]][] = [
    [-half, -half, half, -half, [0, -1]],
    [-half, -half, -half, half, [-1, 0]],
    [half, -half, half, half, [1, 0]],
    [-half, half, -0.16, half, [0, 1]],
    [0.16, half, half, half, [0, 1]],
  ];
  for (const [x0, z0, x1, z1, out] of walls) {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const ry = Math.atan2(-(z1 - z0), x1 - x0);
    k.box(len, wallH, wallT, (x0 + x1) / 2, 0.05, (z0 + z1) / 2, C.stone, { mat: MAT.STONE }, ry, 0.006);
    // Corbelled parapet.
    k.box(len, 0.03, wallT + 0.03, (x0 + x1) / 2 + out[0] * 0.012, 0.05 + wallH, (z0 + z1) / 2 + out[1] * 0.012, C.stoneDark, { mat: MAT.STONE }, ry, 0.005);
    merlons(x0, z0, x1, z1, 0.05 + wallH + 0.03, out);
  }
  // Corner towers.
  for (const [tx, tz] of [[-half, -half], [half, -half], [-half, half], [half, half]] as const) {
    const r = 0.12, th = 0.62;
    k.cyl(r, r + 0.015, th, 16, tx, 0.05, tz, C.stone, { mat: MAT.STONE });
    k.cyl(r + 0.03, r + 0.012, 0.05, 16, tx, 0.05 + th, tz, C.stoneDark, { mat: MAT.STONE });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      k.box(0.035, 0.04, 0.024, tx + Math.sin(a) * (r + 0.02), 0.05 + th + 0.05, tz + Math.cos(a) * (r + 0.02), C.stone, { mat: MAT.STONE }, a);
    }
    k.cyl(r + 0.02, r + 0.04, 0.025, 16, tx, 0.05 + th + 0.07, tz, C.white, { tribe: true, mat: MAT.WOOD });
    k.cone(r + 0.045, 0.3, 16, tx, 0.05 + th + 0.09, tz, C.slate, { mat: MAT.SHINGLE });
    flag(k, tx, 0.05 + th + 0.38, tz, 0.12, 0.09, 0.055);
    // Arrow slits facing outward.
    const ang = Math.atan2(tx, tz);
    for (const dy of [0.22, 0.44]) {
      k.boxAt(0.016, 0.06, 0.01, [tx + Math.sin(ang) * (r + 0.008), 0.05 + dy, tz + Math.cos(ang) * (r + 0.008)], [0, ang, 0], C.glass, { mat: MAT.GLASS });
    }
  }
  // Keep with a tall turret.
  const kw = 0.44, kh = 0.68, kz = -0.06;
  k.box(kw, kh, kw, 0, 0.05, kz, C.stoneWarm, { mat: MAT.STONE }, 0, 0.01);
  k.box(kw + 0.04, 0.035, kw + 0.04, 0, 0.05 + kh, kz, C.stoneDark, { mat: MAT.STONE }, 0, 0.006);
  for (const [x0, z0, x1, z1, o] of [
    [-kw / 2, kz - kw / 2, kw / 2, kz - kw / 2, [0, -1]],
    [-kw / 2, kz + kw / 2, kw / 2, kz + kw / 2, [0, 1]],
    [-kw / 2, kz - kw / 2, -kw / 2, kz + kw / 2, [-1, 0]],
    [kw / 2, kz - kw / 2, kw / 2, kz + kw / 2, [1, 0]],
  ] as [number, number, number, number, [number, number]][]) {
    merlons(x0, z0, x1, z1, 0.05 + kh + 0.035, o);
  }
  // Slate pyramid roof inside the keep battlements.
  const roof = new THREE.ConeGeometry(kw * 0.62, 0.22, 4, 1, true);
  roof.rotateY(Math.PI / 4);
  roof.translate(0, 0.11, 0);
  k.add(roof, C.slate, [0, 0.05 + kh + 0.03, kz], [0, 0, 0], { mat: MAT.SHINGLE, pat: 'cyl' });
  const tx = kw / 2 - 0.04, tz = kz - kw / 2 + 0.04;
  k.cyl(0.075, 0.08, 0.36, 14, tx, 0.05 + kh, tz, C.stone, { mat: MAT.STONE });
  k.cyl(0.095, 0.08, 0.035, 14, tx, 0.05 + kh + 0.36, tz, C.stoneDark, { mat: MAT.STONE });
  k.cyl(0.092, 0.1, 0.02, 14, tx, 0.05 + kh + 0.395, tz, C.white, { tribe: true, mat: MAT.WOOD });
  k.cone(0.105, 0.26, 14, tx, 0.05 + kh + 0.41, tz, C.slate, { mat: MAT.SHINGLE });
  flag(k, tx, 0.05 + kh + 0.66, tz, 0.2, 0.16, 0.1);
  // Keep windows (tall, glowing) and big tribe banners on the front.
  for (const x of [-0.12, 0.12]) {
    windowAt(k, x, 0.05 + 0.48, kz + kw / 2 + 0.002, 0, 0.04, 0.09);
    banner(k, x, 0.05 + 0.38, kz + kw / 2 + 0.004, 0, 0.09, 0.24);
  }
  for (const s of [-1, 1]) windowAt(k, s * (kw / 2 + 0.002), 0.05 + 0.48, kz, (s * Math.PI) / 2, 0.04, 0.09);
  windowAt(k, 0, 0.05 + 0.48, kz - kw / 2 - 0.002, Math.PI, 0.04, 0.09);
  // Gatehouse: two square towers, arch, portcullis and door.
  for (const s of [-1, 1]) {
    k.box(0.12, 0.5, 0.14, s * 0.13, 0.05, half + 0.01, C.stone, { mat: MAT.STONE }, 0, 0.008);
    k.box(0.14, 0.03, 0.16, s * 0.13, 0.55, half + 0.01, C.stoneDark, { mat: MAT.STONE }, 0, 0.005);
    for (const dx of [-0.04, 0.04]) for (const dz of [-0.055, 0.055]) k.box(0.035, 0.04, 0.035, s * 0.13 + dx, 0.58, half + 0.01 + dz, C.stone, { mat: MAT.STONE });
    k.boxAt(0.016, 0.05, 0.01, [s * 0.13, 0.4, half + 0.083], [0, 0, 0], C.glass, { mat: MAT.GLASS });
  }
  k.box(0.16, 0.12, 0.12, 0, 0.3, half + 0.01, C.stone, { mat: MAT.STONE }, 0, 0.006);
  k.boxAt(0.15, 0.26, 0.01, [0, 0.05 + 0.13, half + 0.02], [0, 0, 0], '#2a1e16', { mat: MAT.PLANK });
  for (let i = 0; i < 5; i++) k.boxAt(0.008, 0.24, 0.008, [-0.06 + i * 0.03, 0.05 + 0.13, half + 0.03], [0, 0, 0], C.iron, { mat: MAT.METAL });
  for (let i = 0; i < 4; i++) k.boxAt(0.14, 0.008, 0.008, [0, 0.1 + i * 0.06, half + 0.03], [0, 0, 0], C.iron, { mat: MAT.METAL });
  banner(k, 0, 0.42, half + 0.08, 0, 0.1, 0.12);
  // Courtyard well and supplies.
  k.cyl(0.05, 0.055, 0.05, 12, -0.25, 0.05, 0.25, C.stone, { mat: MAT.STONE });
  barrel(k, 0.3, 0.05, 0.3);
  barrel(k, 0.33, 0.05, 0.22, 0.03, 0.07);
  crate(k, -0.3, 0.05, -0.33, 0.06, 0.2);
  return k.build();
}

/** House geometries indexed by level - 1 (1 tent, 2 hut, 3 cottage, 4 manor, 5 castle). */
export function makeHouseGeometries(): THREE.BufferGeometry[] {
  return [tent(), hut(), cottage(), manor(), castle()];
}

/**
 * Walker: boots, trousers, tunic (tribe colour), belt, sleeves (tribe), hands, head, hair.
 * Origin at the feet, facing +Z, ~0.27 tall. Legs/arms carry aSwing for the walk cycle.
 */
export function makeWalkerGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const hip = 0.105, shoulder = 0.19;
  for (const s of [-1, 1]) {
    const legSwing: [number, number] = [s, hip];
    k.add(new THREE.CapsuleGeometry(0.017, 0.07, 2, 6), C.trousers, [s * 0.022, 0.058, 0], [0, 0, 0], { mat: MAT.CLOTH, swing: legSwing });
    k.box(0.03, 0.022, 0.045, s * 0.022, 0, 0.007, C.boots, { mat: MAT.PLAIN, swing: legSwing }, 0, 0.008);
    const armSwing: [number, number] = [-s, shoulder];
    const arm = new THREE.CapsuleGeometry(0.014, 0.065, 2, 6);
    k.add(arm, C.white, [s * 0.058, shoulder - 0.048, 0], [0, 0, s * 0.12], { mat: MAT.CLOTH, tribe: true, swing: armSwing });
    k.sphere(0.014, s * 0.064, shoulder - 0.096, 0, C.skin, { mat: MAT.PLAIN, swing: armSwing }, 6, 4);
  }
  // Tunic: flared lathe from hips to shoulders, in tribe colour.
  const prof = [
    [0.0, 0.088], [0.05, 0.085], [0.052, 0.1], [0.044, 0.15], [0.048, 0.185], [0.036, 0.205], [0.0, 0.21],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const tunic = new THREE.LatheGeometry(prof, 9);
  tunic.scale(1, 1, 0.78);
  k.add(tunic, C.white, [0, 0, 0], [0, 0, 0], { mat: MAT.CLOTH, tribe: true });
  k.cyl(0.047, 0.049, 0.012, 9, 0, 0.122, 0, C.leather, { mat: MAT.PLAIN });
  k.box(0.014, 0.014, 0.004, 0, 0.121, 0.04, '#d8b050', { mat: MAT.METAL });
  k.cyl(0.012, 0.014, 0.02, 6, 0, 0.2, 0, C.skin, { mat: MAT.PLAIN });
  k.sphere(0.034, 0, 0.243, 0.002, C.skin, { mat: MAT.PLAIN }, 10, 7, 1.05);
  const hair = new THREE.SphereGeometry(0.037, 10, 4, 0, Math.PI * 2, 0, Math.PI * 0.55);
  k.add(hair, C.hair, [0, 0.247, -0.004], [-0.25, 0, 0], { mat: MAT.PLAIN });
  k.sphere(0.006, 0, 0.243, 0.035, '#d89a78', { mat: MAT.PLAIN }, 4, 3); // nose
  return k.build();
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
      // Stone courses (12 = cobbles: smaller, squarer).
      float rh = m == 2 ? 0.042 : 0.03;
      float bw = m == 2 ? 0.07 : 0.035;
      float row = floor(p.y / rh);
      float bx = p.x / bw + row * 0.5 + eHash(vec2(row, 3.1)) * 0.4;
      float cell = floor(bx);
      vec2 f = vec2(fract(bx) * bw, fract(p.y / rh) * rh);
      float e = min(min(f.x, bw - f.x), min(f.y, rh - f.y));
      float mortar = 1.0 - smoothstep(0.0015, 0.005, e);
      float rnd = eHash(vec2(cell, row));
      float pit = eNoise(p * 160.0);
      eH = ((1.0 - mortar) * (0.6 + 0.4 * rnd) + pit * 0.15) * 0.004;
      shade = mix(0.78 + 0.4 * rnd + 0.08 * pit, 0.55, mortar);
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
      // Thatch: straw streaks running down the roof, in layered courses.
      float streak = eNoise(vec2(p.x * 220.0, p.y * 9.0));
      float fine = eNoise(vec2(p.x * 600.0, p.y * 30.0));
      float course = fract(p.y / 0.05);
      eH = (streak * 0.6 + fine * 0.3 + course * 0.4) * 0.004;
      shade = (0.7 + 0.45 * streak) * mix(0.7, 1.0, smoothstep(0.0, 0.4, course));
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

function makeEntityMaterial(walker: boolean): THREE.MeshStandardMaterial {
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
  mat.customProgramCacheKey = () => (walker ? 'godgame-entity-walker-v2' : 'godgame-entity-v2');
  return mat;
}

// ---------------------------------------------------------------------------------------------
// Instanced entity layer (houses + walkers). worldView calls update() once per frame.
// ---------------------------------------------------------------------------------------------

export const TRIBE_COLORS: Record<0 | 1, THREE.Color> = {
  0: new THREE.Color('#2f6fe8'),
  1: new THREE.Color('#d8332c'),
};

interface WalkerVis {
  x: number;
  z: number;
  yaw: number;
  phase: number;
  bob: number;
  seen: number;
}

/** Minimal shapes of the sim state this layer reads. */
interface EntityWorld {
  terrain: { heightAt(x: number, z: number): number };
  houses: readonly { id: number; tribe: 0 | 1; x: number; z: number; level: number }[];
  walkers: readonly { id: number; tribe: 0 | 1; x: number; z: number; strength: number }[];
}

export interface EntityLayer {
  update(world: EntityWorld, dt: number, ground: (x: number, z: number) => number): void;
  dispose(): void;
}

export function createEntityLayer(scene: THREE.Scene, maxHouses: number, maxWalkers: number): EntityLayer {
  const houseMat = makeEntityMaterial(false);
  const walkerMat = makeEntityMaterial(true);
  const mk = (geo: THREE.BufferGeometry, mat: THREE.Material, cap: number): THREE.InstancedMesh => {
    const m = new THREE.InstancedMesh(geo, mat, cap);
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.count = 0;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.setColorAt(0, TRIBE_COLORS[0]);
    m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
    scene.add(m);
    return m;
  };
  const houseMeshes = makeHouseGeometries().map((g, i) => {
    const m = mk(g, houseMat, maxHouses);
    m.name = `houses-${i + 1}`;
    return m;
  });
  const walkerGeo = makeWalkerGeometry();
  const walkAttr = new THREE.InstancedBufferAttribute(new Float32Array(maxWalkers * 2), 2);
  walkAttr.setUsage(THREE.DynamicDrawUsage);
  walkerGeo.setAttribute('aWalk', walkAttr);
  const walkers = mk(walkerGeo, walkerMat, maxWalkers);
  walkers.name = 'walkers';

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const s = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const perLevel = new Int32Array(houseMeshes.length);
  const vis = new Map<number, WalkerVis>();
  let frame = 0;
  const warned = { houses: false, walkers: false };

  function update(world: EntityWorld, dt: number, ground: (x: number, z: number) => number): void {
    frame++;
    const t = world.terrain;
    if (world.houses.length > maxHouses && !warned.houses) {
      warned.houses = true;
      console.warn(`[render] ${world.houses.length} houses exceeds render cap ${maxHouses}; extra houses are not drawn.`);
    }
    perLevel.fill(0);
    const hc = Math.min(world.houses.length, maxHouses);
    for (let i = 0; i < hc; i++) {
      const h = world.houses[i];
      const li = Math.min(houseMeshes.length - 1, Math.max(0, Math.round(h.level) - 1));
      const mesh = houseMeshes[li];
      const k = perLevel[li]++;
      const tx = Math.floor(h.x), tz = Math.floor(h.z);
      // Sit on the lowest corner so nothing floats if the tile is no longer flat.
      const y = Math.min(t.heightAt(tx, tz), t.heightAt(tx + 1, tz), t.heightAt(tx, tz + 1), t.heightAt(tx + 1, tz + 1));
      p.set(h.x, y, h.z);
      q.setFromAxisAngle(up, ((h.id * 7) % 4) * (Math.PI / 2));
      s.set(1, 1, 1);
      m4.compose(p, q, s);
      mesh.setMatrixAt(k, m4);
      mesh.setColorAt(k, TRIBE_COLORS[h.tribe]);
    }
    for (let li = 0; li < houseMeshes.length; li++) {
      const mesh = houseMeshes[li];
      mesh.count = perLevel[li];
      mesh.instanceMatrix.needsUpdate = true;
      mesh.instanceColor!.needsUpdate = true;
    }

    if (world.walkers.length > maxWalkers && !warned.walkers) {
      warned.walkers = true;
      console.warn(`[render] ${world.walkers.length} walkers exceeds render cap ${maxWalkers}; extra walkers are not drawn.`);
    }
    // Ease the drawn position toward the sim position (the sim moves in tick-sized steps),
    // face the direction of travel, and drive the limb swing from distance walked.
    const wc = Math.min(world.walkers.length, maxWalkers);
    const follow = 1 - Math.exp(-dt * 9);
    const wa = walkAttr.array as Float32Array;
    for (let i = 0; i < wc; i++) {
      const w = world.walkers[i];
      let v = vis.get(w.id);
      if (!v) {
        v = { x: w.x, z: w.z, yaw: (w.id * 2.39996) % (Math.PI * 2), phase: w.id * 1.7, bob: 0, seen: frame };
        vis.set(w.id, v);
      }
      v.seen = frame;
      const dx = w.x - v.x, dz = w.z - v.z;
      const dist = Math.hypot(dx, dz);
      let step = 0;
      if (dist > 3) {
        v.x = w.x;
        v.z = w.z;
      } else {
        v.x += dx * follow;
        v.z += dz * follow;
        step = dist * follow;
      }
      const moving = dist > 0.02;
      if (moving) {
        const target = Math.atan2(dx, dz);
        let d = target - v.yaw;
        d = Math.atan2(Math.sin(d), Math.cos(d));
        v.yaw += d * Math.min(1, dt * 10);
      }
      // ~1 stride per 0.16 world units, with a minimum cadence while moving.
      v.phase += Math.max(step * 40, moving ? dt * 9 : 0);
      v.bob += ((moving ? 1 : 0) - v.bob) * Math.min(1, dt * 6);
      const sc = 1.0 + Math.min(0.15, Math.max(0, w.strength) * 0.002);
      const bobY = Math.abs(Math.sin(v.phase)) * 0.012 * v.bob;
      p.set(v.x, ground(v.x, v.z) + bobY, v.z);
      q.setFromAxisAngle(up, v.yaw);
      s.set(sc, sc, sc);
      m4.compose(p, q, s);
      walkers.setMatrixAt(i, m4);
      walkers.setColorAt(i, TRIBE_COLORS[w.tribe]);
      wa[i * 2] = v.phase;
      wa[i * 2 + 1] = v.bob;
    }
    walkers.count = wc;
    walkers.instanceMatrix.needsUpdate = true;
    walkers.instanceColor!.needsUpdate = true;
    walkAttr.needsUpdate = true;
    if (vis.size > wc) for (const [id, v] of vis) if (v.seen !== frame) vis.delete(id);
  }

  function dispose(): void {
    for (const m of [...houseMeshes, walkers]) {
      scene.remove(m);
      m.geometry.dispose();
      m.dispose();
    }
    houseMat.dispose();
    walkerMat.dispose();
  }

  return { update, dispose };
}

// ---------------------------------------------------------------------------------------------
// Legacy API (kept so older wiring still compiles; prefer createEntityLayer).
// ---------------------------------------------------------------------------------------------

/** @deprecated two-geometry model; use makeHouseGeometries / createEntityLayer. */
export interface Model {
  neutral: THREE.BufferGeometry;
  tribe: THREE.BufferGeometry;
}

/** @deprecated returns the new tier geometries in the old shape (tribe parts are inside `neutral`). */
export function makeHouseModels(): Model[] {
  return makeHouseGeometries().map((g) => ({ neutral: g, tribe: new THREE.BufferGeometry() }));
}

/** @deprecated see makeHouseModels. */
export function makeWalkerModel(): Model {
  return { neutral: makeWalkerGeometry(), tribe: new THREE.BufferGeometry() };
}
