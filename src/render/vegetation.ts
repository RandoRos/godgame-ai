import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { uniform } from 'three/tsl';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { FOREST_TREE_THRESHOLD, ROAD_CLEAR_THRESHOLD, ROAD_THRESHOLD } from '../sim/ecology';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState } from '../sim/types';
import { surfaceHeight } from './terrainMesh';
import { layoutSettlements, isClaimed, CLAIM_RES } from './props';
import type { SettlementLayout } from './props';
import { ChunkedInstances } from './instanceChunks';
import { foliageLookPalette, type FoliageLookKey, type LookSettings } from './look';
import { FOLIAGE_LOOKS, FoliageTextures, createFoliageSun, foliageMaterial, leafCardMaterial, loadLeafCards, tuftMaterial } from './foliage';
import { geometricNormalMRT } from './sceneNormals';
import { ContactSkirts, SkirtCells, createContactShadowMaterial, PLANT_SKIRTS, PLANT_SKIRT_SOFT } from './contactShadows';
import type { ContactShadowMaterial, SkirtPlantKind, SkirtShape } from './contactShadows';

/**
 * Instanced vegetation: conifers (higher up), oaks and birches (lower), bushes, rocks and grass tufts.
 * Placement is deterministic per tile (hash of tile coords), on land only, never on house tiles or
 * close to a house (clearance grows with the house tier), never on swamps or below the waterline.
 * When terrain, houses, swamps or ecology change, only the 16x16-tile chunks whose scatter inputs
 * changed are re-scattered, spread over frames within a ~1 ms budget. Foliage sways in the vertex
 * shader (per-instance phase from the instance position), so no per-frame CPU work.
 */

// ---------------------------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------------------------

const col = new THREE.Color();

function hash3(x: number, y: number, z: number): number {
  let h = Math.imul(Math.round(x * 1000), 374761393) ^ Math.imul(Math.round(y * 1000), 668265263) ^ Math.imul(Math.round(z * 1000), 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function hashTile(x: number, z: number, k: number): number {
  let h = Math.imul(x, 73856093) ^ Math.imul(z, 19349663) ^ Math.imul(k + 17, 83492791);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function vnoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const sx = fx * fx * (3 - 2 * fx), sz = fz * fz * (3 - 2 * fz);
  const a = hashTile(x0, z0, seed), b = hashTile(x0 + 1, z0, seed);
  const c = hashTile(x0, z0 + 1, seed), d = hashTile(x0 + 1, z0 + 1, seed);
  return (a + (b - a) * sx) * (1 - sz) + (c + (d - c) * sx) * sz;
}

const sstep = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Prepares a part: non-indexed, with color (function of position/normal) and aWind (function of height). */
function finish(
  geo: THREE.BufferGeometry,
  colorAt: (p: THREE.Vector3, n: THREE.Vector3, out: THREE.Color) => void,
  windAt: (p: THREE.Vector3) => number,
): THREE.BufferGeometry {
  let g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  const pos = g.getAttribute('position'), nrm = g.getAttribute('normal');
  const c = new Float32Array(pos.count * 3);
  const w = new Float32Array(pos.count);
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nrm, i);
    colorAt(p, n, col);
    c[i * 3] = col.r;
    c[i * 3 + 1] = col.g;
    c[i * 3 + 2] = col.b;
    w[i] = windAt(p);
  }
  g.setAttribute('color', new THREE.BufferAttribute(c, 3));
  g.setAttribute('aWind', new THREE.BufferAttribute(w, 1));
  return g;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const g = mergeGeometries(parts, false);
  if (!g) throw new Error('mergeGeometries failed');
  for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  return g;
}

// THREE.Color parses hex as sRGB and stores linear (ColorManagement), so no extra conversion.
const lin = (hex: string): THREE.Color => new THREE.Color(hex);

/**
 * Lumpy foliage blob: displaced icosphere whose normals blend toward the canopy centre,
 * which gives soft, stylized volume shading instead of faceted leaves.
 */
function blob(r: number, at: THREE.Vector3, canopyC: THREE.Vector3, seed: number, sy = 1, detail = 2): THREE.BufferGeometry {
  // Indexed sphere so the displacement and normals are smooth (rounded, painterly canopy volumes).
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(r, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g);
  const pos = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const n = v.clone().normalize();
    // Low-frequency lumps (leaf clusters) rather than per-vertex noise.
    const d = 0.86 + 0.2 * Math.sin(n.x * 5.1 + seed) * Math.sin(n.y * 4.3 + seed * 0.7) * Math.sin(n.z * 4.7 + seed * 1.3) + 0.06 * hash3(n.x + seed, n.y, n.z);
    v.multiplyScalar(d);
    v.y *= sy;
    if (v.y < -r * 0.45) v.y = -r * 0.45 + (v.y + r * 0.45) * 0.35; // flatter underside
    pos.setXYZ(i, v.x + at.x, v.y + at.y, v.z + at.z);
  }
  g.computeVertexNormals();
  const nrm = g.getAttribute('normal');
  const n = new THREE.Vector3(), radial = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    n.fromBufferAttribute(nrm, i);
    radial.copy(v).sub(canopyC).normalize();
    n.lerp(radial, 0.45).normalize();
    n.y += 0.2; // bias up: brighter, softer canopies
    n.normalize();
    nrm.setXYZ(i, n.x, n.y, n.z);
  }
  return g;
}

/** Canopy lobe in plant space: centre x, y, z and radius. */
type Lobe = readonly [number, number, number, number];

/**
 * Leaf vertex colour: canopy-height gradient (deep forest underside to golden-olive crown), each lobe's own
 * top-to-bottom cluster gradient, and baked lobe-crease AO (#104): vertices close to a neighbouring lobe's surface
 * sit in the crevice between clusters and darken, which gives the canopy its cauliflower value structure.
 */
function leafColor(dark: THREE.Color, mid: THREE.Color, light: THREE.Color, yLo: number, yHi: number, lobes: readonly Lobe[] = [], self = -1, occK = 0.6) {
  const own = lobes[self];
  return (p: THREE.Vector3, n: THREE.Vector3, out: THREE.Color): void => {
    const t = sstep(yLo, yHi, p.y);
    const up = Math.max(0, n.y);
    const side = Math.max(0, Math.hypot(n.x, n.z));
    const lobeUp = own ? Math.max(-1, Math.min(1, (p.y - own[1]) / own[3])) : 0;
    out.copy(dark).lerp(mid, Math.min(1, t * 0.65 + side * 0.2 + (lobeUp * 0.5 + 0.5) * 0.3)).lerp(light, up * up * (0.3 + 0.7 * t) * (0.55 + 0.45 * Math.max(0, lobeUp)));
    let occ = 0;
    for (let j = 0; j < lobes.length; j++) {
      if (j === self) continue;
      const l = lobes[j]!;
      const d = Math.hypot(p.x - l[0], p.y - l[1], p.z - l[2]) / l[3];
      occ += 1 - sstep(0.9, 1.45, d);
    }
    // Undersides of the lobe stay in the crevice longer than tops.
    occ = Math.min(1, occ * (0.75 - 0.35 * lobeUp));
    const j = (vnoise(p.x * 30 + 7, p.z * 30 + p.y * 20, 5) - 0.5) * 0.22;
    out.multiplyScalar((1 + j) * (1 - occK * occ));
  };
}

function trunkColor(base: THREE.Color) {
  return (p: THREE.Vector3, _n: THREE.Vector3, out: THREE.Color): void => {
    out.copy(base).multiplyScalar(0.75 + 0.35 * hash3(p.x * 9, p.y * 9, p.z * 9));
  };
}

/** Spruce: tapering trunk and six jagged, slightly rotated dark cone tiers. ~1.3 tall. `lo`: distance LOD. */
function conifer(lo = false): THREE.BufferGeometry {
  const H = 1.3;
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.022, 0.04, 0.36, lo ? 4 : 7);
  trunk.translate(0, 0.18, 0);
  parts.push(finish(trunk, trunkColor(lin('#4a3020')), (p) => (p.y / H) * 0.3));
  const dark = lin('#132a18'), mid = lin('#24492a'), light = lin('#4f7c40');
  const TIERS = lo ? 3 : 6;
  for (let i0 = 0; i0 < TIERS; i0++) {
    // The LOD keeps every other tier, a little taller so the silhouette matches.
    const i = lo ? i0 * 2 : i0;
    const r = 0.29 * (1 - i * 0.145);
    const h = 0.33 * (1 - i * 0.07) * (lo ? 1.45 : 1);
    const y = 0.15 + i * 0.165;
    const cone = new THREE.ConeGeometry(r, h, lo ? 7 : 11, lo ? 1 : 2, true);
    const pos = cone.getAttribute('position');
    for (let k = 0; k < pos.count; k++) {
      const x = pos.getX(k), yy = pos.getY(k), z = pos.getZ(k);
      if (yy < -h / 2 + 1e-4) {
        // Jagged hanging tips on the lower rim.
        const a = Math.atan2(x, z);
        const j = hash3(Math.round(a * 100) / 100, i, 3);
        pos.setXYZ(k, x * (0.82 + 0.36 * j), yy - 0.035 * j, z * (0.82 + 0.36 * j));
      }
    }
    cone.computeVertexNormals();
    cone.rotateY(i * 1.3);
    cone.translate(0, y + h / 2, 0);
    // Normals lean outward/upward so tiers read as soft needle masses.
    const nrm = cone.getAttribute('normal');
    const n = new THREE.Vector3();
    for (let k = 0; k < nrm.count; k++) {
      n.fromBufferAttribute(nrm, k);
      n.y += 0.35;
      n.normalize();
      nrm.setXYZ(k, n.x, n.y, n.z);
    }
    const cone2 = finish(cone, (p, nn, out) => {
      const rr = Math.hypot(p.x, p.z) / r; // 0 at the axis, 1 at the rim
      out.copy(dark).lerp(mid, Math.min(1, rr * 1.1)).lerp(light, sstep(0.75, 1.05, rr) * 0.5 * Math.max(0, nn.y) + (i / 6) * 0.15);
      out.multiplyScalar(0.9 + 0.2 * hash3(p.x * 5, p.y * 5, p.z * 5) + Math.max(0, nn.y) * 0.05);
    }, (p) => Math.min(1, p.y / H));
    parts.push(cone2);
  }
  return merge(parts);
}

/** Oak canopy lobes (x, y, z, r), their vertical stretch and the canopy centre the lobe normals lean away from. */
const OAK_LOBES: readonly Lobe[] = [
  [0, 0.9, 0, 0.24], [0.21, 0.76, 0.05, 0.19], [-0.2, 0.78, 0.08, 0.19], [0.05, 0.74, 0.21, 0.18],
  [-0.04, 0.76, -0.21, 0.19], [0.15, 0.62, -0.13, 0.15], [-0.15, 0.62, -0.1, 0.15], [0.1, 1.04, 0.06, 0.14],
];
const OAK_SY = 0.92;
const OAK_CENTRE = new THREE.Vector3(0, 0.76, 0);
const BIRCH_LOBES: readonly Lobe[] = [
  [0, 0.82, 0, 0.11], [0.07, 0.68, 0.03, 0.1], [-0.07, 0.66, -0.02, 0.1], [0.01, 0.56, 0.06, 0.09], [-0.02, 0.6, -0.07, 0.09],
];
const BIRCH_SY = 1.35;
const BIRCH_CENTRE = new THREE.Vector3(0, 0.68, 0);

/**
 * Outer leaf-tuft cards (#104): alpha-tested quads half sunk into the canopy lobes' upper and outer surface, so leaf
 * sprigs break the smooth lobe silhouette. Each card picks one of the four sprigs in the atlas (2×2 cells), with its
 * own size, tilt and in-plane rotation. Normals lean out from the canopy centre like the lobes', so cards shade with
 * the volume instead of as flat paper. Attributes: position, normal, uv, aWind (no colour: instance tint only).
 * Cards inside a neighbouring lobe are dropped.
 */
function leafCards(lobes: readonly Lobe[], sy: number, centre: THREE.Vector3, H: number, perR: number, size: number, seed: number): THREE.BufferGeometry {
  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], wind: number[] = [];
  const d = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), t = new THREE.Vector3(), b = new THREE.Vector3();
  const q = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), corner = new THREE.Vector3();
  let k = 0;
  lobes.forEach(([lx, ly, lz, r], li) => {
    const count = Math.max(2, Math.round(perR * r));
    for (let i = 0; i < count; i++, k++) {
      // Fibonacci directions over the upper ~70 % of the lobe, jittered.
      const f = (i + 0.5) / count;
      const y = 1 - f * 1.35 + (hash3(li, i, seed) - 0.5) * 0.2;
      const a = i * 2.39996 + li * 1.7 + seed;
      const rr = Math.sqrt(Math.max(0, 1 - Math.min(1, y * y)));
      d.set(Math.cos(a) * rr, Math.max(-0.35, y), Math.sin(a) * rr).normalize();
      c.set(lx + d.x * r * 0.84, ly + d.y * r * 0.84 * sy, lz + d.z * r * 0.84);
      let inside = false;
      for (let j = 0; j < lobes.length && !inside; j++) {
        if (j === li) continue;
        const o = lobes[j]!;
        if (Math.hypot(c.x - o[0], (c.y - o[1]) / sy, c.z - o[2]) < o[3] * 0.85) inside = true;
      }
      if (inside) continue;
      // Card plane faces out (tilted up a little); random in-plane rotation.
      n.copy(d).addScaledVector(up, 0.35).normalize();
      t.crossVectors(Math.abs(n.y) > 0.95 ? q.set(1, 0, 0) : up, n).normalize();
      b.crossVectors(n, t);
      const rot = hash3(li, i, seed + 1) * Math.PI * 2;
      const cs = Math.cos(rot), sn = Math.sin(rot);
      const s = size * r * (0.8 + 0.45 * hash3(li, i, seed + 2));
      const cell = Math.floor(hash3(li, i, seed + 3) * 4) % 4;
      const u0 = (cell % 2) * 0.5, v0 = Math.floor(cell / 2) * 0.5;
      // Shading normal: blend of the card's outward direction and the radial from the canopy centre, biased up.
      q.copy(c).sub(centre).normalize().lerp(d, 0.5).normalize();
      q.y += 0.25;
      q.normalize();
      const quad: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      const vs = quad.map(([x, z]) => {
        const px = x * cs - z * sn, pz = x * sn + z * cs;
        corner.copy(c).addScaledVector(t, px * s * 0.5).addScaledVector(b, pz * s * 0.5);
        return [corner.x, corner.y, corner.z, u0 + (x * 0.5 + 0.5) * 0.5, v0 + (z * 0.5 + 0.5) * 0.5] as const;
      });
      for (const vi of [0, 1, 2, 0, 2, 3]) {
        const v = vs[vi]!;
        pos.push(v[0], v[1], v[2]);
        nrm.push(q.x, q.y, q.z);
        uv.push(v[3], v[4]);
        wind.push(Math.min(1, v[1] / H));
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nrm), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(uv), 2));
  g.setAttribute('aWind', new THREE.BufferAttribute(new Float32Array(wind), 1));
  g.computeBoundingSphere();
  return g;
}

/** Broadleaf (oak): stout trunk with branches and a big rounded canopy of clustered clumps. ~1.15 tall. */
function oak(lo = false): THREE.BufferGeometry {
  const H = 1.15;
  const parts: THREE.BufferGeometry[] = [];
  const bark = lin('#4e3626');
  const trunk = new THREE.CylinderGeometry(0.036, 0.062, 0.52, lo ? 5 : 8, lo ? 1 : 3);
  trunk.translate(0, 0.26, 0);
  parts.push(finish(trunk, trunkColor(bark), (p) => (p.y / H) * 0.4));
  // Root flare.
  if (!lo) {
    const flare = new THREE.CylinderGeometry(0.06, 0.09, 0.05, 8);
    flare.translate(0, 0.025, 0);
    parts.push(finish(flare, trunkColor(bark), () => 0));
  }
  for (let i = 0; i < (lo ? 0 : 4); i++) {
    const br = new THREE.CylinderGeometry(0.012, 0.022, 0.24, 5);
    br.translate(0, 0.12, 0);
    br.rotateZ(0.75);
    br.rotateY(i * 1.7 + 0.4);
    br.translate(0, 0.36 + i * 0.04, 0);
    parts.push(finish(br, trunkColor(bark), (p) => (p.y / H) * 0.6));
  }
  const cc = OAK_CENTRE;
  const oakDark = lin('#1a3a14'), oakMid = lin('#3a7020'), oakLight = lin('#8ab83e');
  const spots = OAK_LOBES;
  // LOD: the five biggest clumps, one subdivision level lower.
  const oakLobes: Lobe[] = (lo ? spots.filter(([, , , r]) => r >= 0.18) : spots).map(([x, y, z, r]) => [x, y, z, lo ? r * 1.08 : r]);
  oakLobes.forEach(([x, y, z, r], i) => {
    const detail = r > 0.17 ? 2 : 1;
    const leafC = leafColor(oakDark, oakMid, oakLight, 0.5, 1.12, oakLobes, i);
    parts.push(finish(blob(r, new THREE.Vector3(x, y, z), cc, i * 3.1, OAK_SY, lo ? detail - 1 : detail), leafC, (p) => Math.min(1, p.y / H)));
  });
  return merge(parts);
}

/** Birch: slender pale trunk with dark marks, narrow light-green canopy. ~0.95 tall. */
function birch(lo = false): THREE.BufferGeometry {
  const H = 0.95;
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.014, 0.024, 0.62, lo ? 4 : 7, lo ? 3 : 8);
  trunk.translate(0, 0.31, 0);
  const pale = lin('#e6e1d4'), mark = lin('#2e2a26');
  parts.push(finish(trunk, (p, _n, out) => {
    const m = hash3(Math.round(p.y * 40) / 40, Math.round(Math.atan2(p.x, p.z) * 2), 7);
    out.copy(pale).lerp(mark, m > 0.78 ? 0.85 : 0);
  }, (p) => (p.y / H) * 0.5));
  const cc = BIRCH_CENTRE;
  const bDark = lin('#2e541a'), bMid = lin('#62a034'), bLight = lin('#b4d462');
  const spots = BIRCH_LOBES;
  const birchLobes: Lobe[] = (lo ? spots.slice(0, 3) : spots).map(([x, y, z, r]) => [x, y, z, lo ? r * 1.15 : r]);
  birchLobes.forEach(([x, y, z, r], i) => {
    const leafC = leafColor(bDark, bMid, bLight, 0.45, 0.95, birchLobes, i);
    parts.push(finish(blob(r, new THREE.Vector3(x, y, z), cc, i * 5.7 + 2, BIRCH_SY, lo ? 0 : 1), leafC, (p) => Math.min(1, p.y / H)));
  });
  return merge(parts);
}

/** Bush: three or four low blobs, a few with blossoms. ~0.16 tall. */
function bush(lo = false): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const cc = new THREE.Vector3(0, 0.05, 0);
  const spots: [number, number, number, number][] = [[0, 0.07, 0, 0.085], [0.07, 0.05, 0.03, 0.068], [-0.05, 0.05, -0.04, 0.066]];
  const bushLobes: Lobe[] = spots.map(([x, y, z, r]) => [x * 1.35, y * 1.2, z * 1.35, r * 1.35]);
  const bushDark = lin('#22441a'), bushMid = lin('#3f7428'), bushLight = lin('#86b448');
  bushLobes.forEach(([x, y, z, r], i) => parts.push(finish(blob(r, new THREE.Vector3(x, y, z), cc, i * 7.7 + 9, 0.85, lo ? 0 : 1),
    leafColor(bushDark, bushMid, bushLight, 0.0, 0.18, bushLobes, i, 0.3), (p) => Math.min(1, p.y / 0.16) * 0.6)));
  const petal = lin('#f2eee4'), pink = lin('#e89ab8');
  for (let i = 0; i < (lo ? 0 : 5); i++) {
    const a = i * 2.4, rr = 0.06 + (i % 3) * 0.015;
    const s = new THREE.IcosahedronGeometry(0.012, 0);
    s.translate(Math.cos(a) * rr, 0.1 + (i % 2) * 0.03, Math.sin(a) * rr);
    parts.push(finish(s, (_p, _n, out) => out.copy(i % 3 ? petal : pink), () => 0.6));
  }
  return merge(parts);
}

/** Boulder: noisy flattened icosahedron, moss on the upward faces (flat shaded). */
function rock(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.1, 1);
  const pos = g.getAttribute('position');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    v.multiplyScalar(0.72 + 0.5 * hash3(v.x * 3, v.y * 3, v.z * 3));
    v.y = v.y * 0.62 + 0.035;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  g.computeVertexNormals();
  const grey = lin('#8d877c'), dark = lin('#5e5a54'), moss = lin('#5c7034');
  return finish(g, (p, n, out) => {
    out.copy(dark).lerp(grey, sstep(-0.02, 0.08, p.y));
    out.lerp(moss, sstep(0.55, 0.9, n.y) * 0.75);
    out.multiplyScalar(0.85 + 0.3 * hash3(p.x * 20, p.y * 20, p.z * 20));
  }, () => 0);
}

/** Grass tuft: tapered, curved blades; normals point up so tufts shade like the ground below. */
function tuft(flowers: boolean): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const base = lin('#557a2a'), tip = lin('#a8c85c');
  const BL = 9;
  for (let i = 0; i < BL; i++) {
    const a = (i / BL) * Math.PI * 2 + hash3(i, 1, 2) * 0.7;
    const h = 0.06 + 0.06 * hash3(i, 2, 3);
    const lean = 0.25 + 0.35 * hash3(i, 3, 4);
    const w = 0.009;
    const ox = Math.cos(a) * 0.012, oz = Math.sin(a) * 0.012;
    const dx = Math.cos(a), dz = Math.sin(a);
    const px = -dz, pz = dx; // blade width direction
    const p: number[] = [];
    const seg = 3;
    const pts: [number, number, number][] = [];
    for (let s = 0; s <= seg; s++) {
      const t = s / seg;
      const off = lean * h * t * t;
      const ww = w * (1 - t);
      pts.push([ox + dx * off - px * ww, h * t, oz + dz * off - pz * ww]);
      pts.push([ox + dx * off + px * ww, h * t, oz + dz * off + pz * ww]);
    }
    for (let s = 0; s < seg; s++) {
      const [a0, a1, b0, b1] = [pts[s * 2], pts[s * 2 + 1], pts[s * 2 + 2], pts[s * 2 + 3]];
      p.push(...a0, ...a1, ...b1, ...a0, ...b1, ...b0);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(p), 3));
    const n = new Float32Array(p.length);
    for (let k = 0; k < n.length; k += 3) n[k + 1] = 1;
    g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
    parts.push(finish(g, (pp, _n, out) => out.copy(base).lerp(tip, sstep(0, 0.12, pp.y) * (0.7 + 0.3 * hash3(i, 5, 6))), (pp) => Math.min(1, pp.y / 0.1)));
  }
  if (flowers) {
    const colors = [lin('#f4f0e0'), lin('#f2c83a'), lin('#c78ae0')];
    for (let i = 0; i < 3; i++) {
      const s = new THREE.IcosahedronGeometry(0.01, 0);
      const a = i * 2.1;
      s.translate(Math.cos(a) * 0.025, 0.1 + i * 0.012, Math.sin(a) * 0.025);
      const c = colors[i % 3];
      parts.push(finish(s, (_p, _n, out) => out.copy(c), () => 1));
    }
  }
  return merge(parts);
}

// ---------------------------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------------------------

type Kind = 'conifer' | 'oak' | 'birch' | 'bush' | 'rock' | 'tuft' | 'flower';

/** Placement record, also used by tests. */
export interface Placement {
  kind: Kind;
  x: number;
  y: number;
  z: number;
  rot: number;
  scale: number;
}

/** Clearance radius (world units) around a house centre for big plants, by level 1..5. */
const CLEAR_BIG = [0.75, 0.8, 0.95, 1.15, 1.35];
const CLEAR_SMALL = [0.35, 0.38, 0.5, 0.65, 0.8];

/** Minimum raw forest byte aligned with the sim's 32-wide density bands (`forest >> 5 >= 1`). */
const FOREST_TREE_MIN_RAW = FOREST_TREE_THRESHOLD;

/** Tile rectangle [x0, x1) x [z0, z1). */
export interface TileRect { x0: number; z0: number; x1: number; z1: number }

type ScatterWorld = Pick<WorldState, 'terrain' | 'houses' | 'swamps' | 'ecology'>;

/**
 * Deterministic scatter for the given world. Pure function of terrain heights, houses and swamps.
 * Calls `emit` for every placed object. `region` limits the scatter to those tiles (same
 * placements as a full scatter there); `layout` reuses a precomputed layoutSettlements(world).
 */
export function scatterVegetation(
  world: ScatterWorld,
  emit: (p: Placement) => void,
  region?: TileRect,
  layout?: SettlementLayout,
): void {
  const t = world.terrain;
  const size = t.size;
  const h = t.heights;
  const n = size + 1;
  const eco = world.ecology;
  const occ = new Int8Array(size * size);
  for (const hs of world.houses) {
    const x = Math.floor(hs.x), z = Math.floor(hs.z);
    if (x >= 0 && z >= 0 && x < size && z < size) occ[z * size + x] = Math.max(occ[z * size + x], Math.max(1, Math.min(5, Math.round(hs.level))));
  }
  const swamp = new Uint8Array(size * size);
  for (const s of world.swamps) if (s.x >= 0 && s.z >= 0 && s.x < size && s.z < size) swamp[s.z * size + s.x] = 1;

  // Settlement props (fields, pens, wells...) and house cores claim their ground.
  layout ??= layoutSettlements(world);
  const claims = layout;
  const clear = (px: number, pz: number, big: boolean): boolean => {
    if (isClaimed(claims, px, pz, big ? 0.3 : 0.05)) return false;
    const tx = Math.floor(px), tz = Math.floor(pz);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const x = tx + dx, z = tz + dz;
        if (x < 0 || z < 0 || x >= size || z >= size) continue;
        const lv = occ[z * size + x];
        if (!lv) continue;
        const r = (big ? CLEAR_BIG : CLEAR_SMALL)[lv - 1];
        if (Math.hypot(px - (x + 0.5), pz - (z + 0.5)) < r) return false;
      }
    }
    return true;
  };

  const W = WATER_LEVEL;
  const p: Placement = { kind: 'oak', x: 0, y: 0, z: 0, rot: 0, scale: 1 };
  const put = (kind: Kind, x: number, z: number, scale: number, rot: number, sink = 0.01): void => {
    p.kind = kind;
    p.x = x;
    p.z = z;
    p.y = surfaceHeight(h, size, x, z) - sink;
    p.scale = scale;
    p.rot = rot;
    emit(p);
  };

  const rx0 = Math.max(0, region?.x0 ?? 0), rx1 = Math.min(size, region?.x1 ?? size);
  const rz0 = Math.max(0, region?.z0 ?? 0), rz1 = Math.min(size, region?.z1 ?? size);
  for (let tz = rz0; tz < rz1; tz++) {
    for (let tx = rx0; tx < rx1; tx++) {
      const k = tz * n + tx;
      const c0 = h[k], c1 = h[k + 1], c2 = h[k + n], c3 = h[k + n + 1];
      const hmax = Math.max(c0, c1, c2, c3), hmin = Math.min(c0, c1, c2, c3);
      if (hmax <= W) continue;
      if (occ[tz * size + tx] || swamp[tz * size + tx]) continue;
      const ti = tz * size + tx;
      const isRiver = eco ? eco.flow[ti]! > 0 : false;
      const roadWear = eco ? eco.roads[ti]! : 0;
      const moist = eco ? eco.moisture[ti]! : 0.35;
      const havg = (c0 + c1 + c2 + c3) / 4;
      const steep = hmax - hmin;
      const flat = steep === 0;
      const forestNoise = vnoise(tx * 0.09, tz * 0.09, 1) * 0.7 + vnoise(tx * 0.23, tz * 0.23, 2) * 0.3;
      const ecoForestRaw = eco ? eco.forest[ti]! : -1;
      const ecoForest = ecoForestRaw >= 0 ? ecoForestRaw / 255 : -1;
      const kindNoise = vnoise(tx * 0.15, tz * 0.15, 3);

      // Trees: driven by living `world.ecology.forest` (aligned with sim's 32-wide bands & ROAD_THRESHOLD).
      const treeP = isRiver || roadWear >= ROAD_THRESHOLD
        ? 0
        : ecoForestRaw >= 0
          ? (ecoForestRaw >= FOREST_TREE_MIN_RAW ? 0.22 + ecoForest * 0.65 : 0) * (havg > 10.2 ? 0 : 1)
          : (sstep(0.5, 0.72, forestNoise) * 0.7 + 0.03) * (flat ? 0.3 : 1) * (havg > 10.2 ? 0 : 1);
      const treeMaturity = ecoForest >= 0 ? 0.55 + ecoForest * 0.55 : 1;
      for (let c = 0; c < 2; c++) {
        if (hashTile(tx, tz, c) >= treeP) continue;
        const x = tx + 0.2 + 0.6 * hashTile(tx, tz, 10 + c), z = tz + 0.2 + 0.6 * hashTile(tx, tz, 20 + c);
        const y = surfaceHeight(h, size, x, z);
        if (y < W + 0.7 || !clear(x, z, true)) continue;
        const conif = sstep(3, 6.5, y + (kindNoise - 0.5) * 3);
        const r = hashTile(tx, tz, 30 + c);
        const kind: Kind = r < conif ? 'conifer' : hashTile(tx, tz, 40 + c) < 0.35 + (kindNoise - 0.5) ? 'birch' : 'oak';
        put(kind, x, z, (0.78 + 0.5 * hashTile(tx, tz, 50 + c)) * treeMaturity, hashTile(tx, tz, 60 + c) * Math.PI * 2, 0.02);
      }
      // Bushes, mostly at forest edges & moist banks (cleared on footpath band ROAD_CLEAR_THRESHOLD and rivers).
      const bushP = isRiver || roadWear >= ROAD_CLEAR_THRESHOLD
        ? 0
        : (0.1 + 0.35 * sstep(0.35, 0.55, ecoForest >= 0 ? ecoForest : forestNoise) * (1 - sstep(0.62, 0.75, forestNoise)))
          * (0.8 + moist * 0.45);
      if (hashTile(tx, tz, 70) < bushP && havg < 8.5) {
        const x = tx + 0.15 + 0.7 * hashTile(tx, tz, 71), z = tz + 0.15 + 0.7 * hashTile(tx, tz, 72);
        const y = surfaceHeight(h, size, x, z);
        if (y > W + 0.45 && clear(x, z, true)) put('bush', x, z, 0.7 + 0.7 * hashTile(tx, tz, 73), hashTile(tx, tz, 74) * 6.28);
      }
      // Rocks: on steep tiles, at altitude, along the shore, and a few river stones.
      const rockP = 0.05 + 0.25 * sstep(5, 9, havg) + (steep >= 1 ? 0.12 : 0) + (hmin <= W ? 0.1 : 0) + (isRiver ? 0.18 : 0);
      for (let c = 0; c < 2; c++) {
        if (hashTile(tx, tz, 80 + c) >= rockP) continue;
        const x = tx + 0.1 + 0.8 * hashTile(tx, tz, 82 + c), z = tz + 0.1 + 0.8 * hashTile(tx, tz, 84 + c);
        const y = surfaceHeight(h, size, x, z);
        if (y > W + 0.05 && clear(x, z, false)) put('rock', x, z, 0.5 + 1.1 * hashTile(tx, tz, 86 + c) ** 2, hashTile(tx, tz, 88 + c) * 6.28, 0.025);
      }
      // Grass tufts & wildflowers: suppressed on worn dirt roads/rivers, lusher along moist riverbanks.
      if (havg < 8.5 && !isRiver && roadWear < ROAD_CLEAR_THRESHOLD) {
        let drop = false;
        for (let dz = -1; dz <= 2 && !drop; dz++) {
          for (let dx = -1; dx <= 2; dx++) {
            const vx = tx + dx, vz = tz + dz;
            if (vx < 0 || vz < 0 || vx > size || vz > size) continue;
            if (h[vz * n + vx] < hmin) { drop = true; break; }
          }
        }
        const moistBank = moist > 0.65;
        const nT = drop ? 3 + Math.floor(3 * hashTile(tx, tz, 90)) : moistBank ? 2 + Math.floor(2 * hashTile(tx, tz, 90)) : hashTile(tx, tz, 90) < 0.3 ? 1 : 0;
        for (let c = 0; c < nT; c++) {
          const x = tx + hashTile(tx, tz, 100 + c), z = tz + hashTile(tx, tz, 120 + c);
          const y = surfaceHeight(h, size, x, z);
          if (y < W + 0.6 || !clear(x, z, false)) continue;
          const sc = drop ? 1.1 + 0.7 * hashTile(tx, tz, 160 + c) : 0.8 + 0.5 * hashTile(tx, tz, 160 + c);
          put(hashTile(tx, tz, 140 + c) < (moistBank ? 0.3 : 0.15) ? 'flower' : 'tuft', x, z, sc, hashTile(tx, tz, 180 + c) * 6.28, 0.005);
        }
      }
    }
  }
}

/**
 * Per-tile hash of every input scatterVegetation reads for that tile: corner heights, house level,
 * swamp, settlement claims (its CLAIM_RES^2 cells) and ecology (river, road bands, moisture
 * quantised to 1/64, forest density band). Forest uses the sim's visible band (forest >> 5, see
 * WorldEcology.ecoVersion) plus the tree threshold, so slow in-band growth doesn't re-scatter;
 * a chunk picks up in-band growth the next time anything in it changes. A tile's scatter also
 * reads its 8 neighbours' inputs (surface gradients, house clearance, claim margins), so callers
 * dilate changes by one tile.
 */
export function vegetationTileSignatures(world: ScatterWorld, layout: SettlementLayout, out?: Uint32Array): Uint32Array {
  const t = world.terrain;
  const size = t.size, n = size + 1, h = t.heights;
  const sig = out && out.length === size * size ? out : new Uint32Array(size * size);
  const occ = new Uint8Array(size * size);
  for (const hs of world.houses) {
    const x = Math.floor(hs.x), z = Math.floor(hs.z);
    if (x >= 0 && z >= 0 && x < size && z < size) occ[z * size + x] = Math.max(occ[z * size + x]!, Math.max(1, Math.min(5, Math.round(hs.level))));
  }
  for (const s of world.swamps) if (s.x >= 0 && s.z >= 0 && s.x < size && s.z < size) occ[s.z * size + s.x]! |= 8;
  const eco = world.ecology;
  const R = CLAIM_RES, G = layout.size === size ? size * R : 0;
  const mix = (k: number, v: number): number => Math.imul(k ^ v, 16777619);
  for (let tz = 0; tz < size; tz++) {
    for (let tx = 0; tx < size; tx++) {
      const ti = tz * size + tx;
      const k0 = tz * n + tx;
      let k = 2166136261;
      k = mix(k, Math.round(h[k0]! * 256));
      k = mix(k, Math.round(h[k0 + 1]! * 256));
      k = mix(k, Math.round(h[k0 + n]! * 256));
      k = mix(k, Math.round(h[k0 + n + 1]! * 256));
      k = mix(k, occ[ti]!);
      if (eco) {
        const r = eco.roads[ti]!;
        const f = eco.forest[ti]!;
        k = mix(k, f >> 5);
        k = mix(k, (eco.flow[ti]! > 0 ? 1 : 0) | (r >= ROAD_CLEAR_THRESHOLD ? 2 : 0) | (r >= ROAD_THRESHOLD ? 4 : 0));
        k = mix(k, Math.round(eco.moisture[ti]! * 64));
      }
      if (G) {
        let bits = 0;
        for (let j = 0; j < R; j++) {
          const row = (tz * R + j) * G + tx * R;
          for (let i = 0; i < R; i++) if (layout.claimed[row + i]) bits |= 1 << (j * R + i);
        }
        k = mix(k, bits);
      }
      sig[ti] = k >>> 0;
    }
  }
  return sig;
}

/**
 * Chunks (row-major, `chunk` tiles per side) holding a tile whose signature changed or a
 * neighbour of one. Returns ascending chunk indices. Size mismatch = every chunk.
 */
export function dirtyVegetationChunks(prev: Uint32Array | null, next: Uint32Array, size: number, chunk: number): number[] {
  const per = Math.max(1, Math.ceil(size / chunk));
  const mark = new Uint8Array(per * per);
  if (!prev || prev.length !== next.length) {
    mark.fill(1);
  } else {
    for (let tz = 0; tz < size; tz++) {
      for (let tx = 0; tx < size; tx++) {
        const ti = tz * size + tx;
        if (prev[ti] === next[ti]) continue;
        const cx0 = Math.floor(Math.max(0, tx - 1) / chunk), cx1 = Math.floor(Math.min(size - 1, tx + 1) / chunk);
        const cz0 = Math.floor(Math.max(0, tz - 1) / chunk), cz1 = Math.floor(Math.min(size - 1, tz + 1) / chunk);
        for (let cz = cz0; cz <= cz1; cz++) for (let cx = cx0; cx <= cx1; cx++) mark[cz * per + cx] = 1;
      }
    }
  }
  const out: number[] = [];
  for (let i = 0; i < mark.length; i++) if (mark[i]) out.push(i);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Layer
// ---------------------------------------------------------------------------------------------

export interface VegetationLayer {
  /**
   * Re-scatters when terrain, houses, swamps, ecology or density changed. `time` (seconds) drives
   * wind. Pass `stateChanged` when driven by sim events to skip per-frame house/swamp hashing.
   * Changes queue the affected chunks; queued chunks are re-scattered within ~1 ms per call.
   */
  update(world: WorldState, terrainChanged: boolean, time: number, stateChanged?: boolean): void;
  /** Per frame: chunk LOD and distance culling. Returns true if shadow casters changed. */
  updateView(cameraPos: THREE.Vector3): boolean;
  /** Force all visible trees/bushes to their low-poly LOD (used by the ocean reflection pass). */
  setForceLod(forceLo: boolean): void;
  /** 0..1.5; below 1 drops a stable hash-selected fraction, above 1 adds extra grass and bushes. */
  setDensity(d: number): void;
  /** Grass tufts, flowers and the leaf-tuft cards (#104) on or off (off on the Low preset). */
  setGrass(on: boolean): void;
  /** Per frame: world direction toward the sun and its colour × intensity (foliage translucency). */
  setSun(dir: THREE.Vector3, color: THREE.Color, intensity: number): void;
  /** Live-update foliage leaf & trunk tint multipliers from the Look panel without rebuilding geometry (#85). */
  applyLook(look: Pick<LookSettings, FoliageLookKey>): void;
  /** Resolves once the foliage detail maps and leaf-card atlas have loaded (or failed cleanly). */
  ready(): Promise<void>;
  /** Bumped when shadow-casting instances change. */
  readonly version: number;
  /** Debug: instances per kind as [near, far LOD, hidden]. */
  stats(): Record<string, [number, number, number]>;
  dispose(): void;
}

/** Tree/bush LOD switch distance and grass draw radius (world units from the chunk bounds). */
const VEG_LOD_DISTANCE = 26;
const GRASS_RADIUS = 34;
/** Tiles per instancing chunk; also the unit of incremental re-scatter. */
const VEG_CHUNK = 16;
/** Per-frame CPU budget (ms) for scans + incremental chunk re-scatter. */
const VEG_BUDGET_MS = 1;
/** Min interval (ms) between change scans (whole-map signature diff, ~0.3 ms at 64x64). */
const VEG_SCAN_INTERVAL_MS = 100;
/** Tree and bush contact skirts are not drawn beyond this (world units). */
const VEG_SKIRT_DISTANCE = 140;
/** Leaf cards per world unit of lobe radius (a 0.24 oak lobe gets ~7). */
export const LEAF_CARDS_PER_R = { oak: 40, birch: 44 };
/** Colour (linear RGB) the tree and bush contact skirts darken toward: deep moss green. */
export const GROVE_SHADE: [number, number, number] = [0.018, 0.04, 0.008];

/**
 * `skirtMaterial`: shared contact-shadow material (worldView's drapes over the height field); without it the layer
 * makes its own, lying flat at each plant's base.
 */
export function createVegetationLayer(scene: THREE.Scene, skirtMaterial?: ContactShadowMaterial): VegetationLayer {
  const time = uniform(0);
  // Canopies (#104): triplanar leaf-cluster detail, crevice AO and backlit translucency; broadleaf map for oaks,
  // birches and bushes (bushes at a finer scale), needle map for conifers.
  const sun = createFoliageSun();
  const foliageTex = new FoliageTextures();
  const treeWind = { amp: 0.03, flutter: 0.004 };
  const broadleafMat = foliageMaterial(time, treeWind, FOLIAGE_LOOKS.broadleaf, foliageTex.get('broadleaf'), sun);
  const bushMat = foliageMaterial(time, treeWind, FOLIAGE_LOOKS.bush, foliageTex.get('broadleaf'), sun);
  const coniferMat = foliageMaterial(time, treeWind, FOLIAGE_LOOKS.conifer, foliageTex.get('conifer'), sun);
  const treeMats: Partial<Record<Kind, MeshStandardNodeMaterial>> = { oak: broadleafMat, birch: broadleafMat, bush: bushMat, conifer: coniferMat };
  const cardAtlas = loadLeafCards();
  const cardMat = leafCardMaterial(time, treeWind, cardAtlas, sun, FOLIAGE_LOOKS.broadleaf.translucency);
  const tuftMat = tuftMaterial(time, { amp: 0.022, flutter: 0.003 });
  // Tuft normals point up (ground shading); GTAO gets the blades' real facet normals instead.
  tuftMat.mrtNode = geometricNormalMRT();
  const rockMat = new MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.88, metalness: 0, flatShading: true });
  const geos: Record<Kind, THREE.BufferGeometry> = {
    conifer: conifer(),
    oak: oak(),
    birch: birch(),
    bush: bush(),
    rock: rock(),
    tuft: tuft(false),
    flower: tuft(true),
  };
  const loGeos: Partial<Record<Kind, THREE.BufferGeometry>> = { conifer: conifer(true), oak: oak(true), birch: birch(true), bush: bush(true) };
  const kinds = Object.keys(geos) as Kind[];
  // Outer leaf-tuft cards on near oaks and birches (#104): their own layers, drawn only within VEG_LOD_DISTANCE.
  const cardGeos: Partial<Record<Kind, THREE.BufferGeometry>> = {
    oak: leafCards(OAK_LOBES, OAK_SY, OAK_CENTRE, 1.15, LEAF_CARDS_PER_R.oak, 0.72, 3),
    birch: leafCards(BIRCH_LOBES, BIRCH_SY, BIRCH_CENTRE, 0.95, LEAF_CARDS_PER_R.birch, 0.9, 11),
  };
  const cardLayers: Partial<Record<Kind, ChunkedInstances>> = {};
  let cardsOn = true;
  const grassKinds = new Set<Kind>(['tuft', 'flower']);
  const layers = {} as Record<Kind, ChunkedInstances>;
  for (const k of kinds) {
    const grass = grassKinds.has(k);
    layers[k] = new ChunkedInstances(scene, {
      name: `veg-${k}`,
      geometry: geos[k],
      lodGeometry: loGeos[k],
      lodDistance: VEG_LOD_DISTANCE,
      maxDistance: grass ? GRASS_RADIUS : Infinity,
      material: k === 'rock' ? rockMat : grass ? tuftMat : treeMats[k]!,
      // Grass is too small to cast useful shadows; rocks and bushes are tiny too but sit on slopes.
      castShadow: !grass,
      chunk: VEG_CHUNK,
    });
  }

  for (const k of Object.keys(cardGeos) as Kind[]) {
    cardLayers[k] = new ChunkedInstances(scene, {
      name: `veg-${k}-cards`, geometry: cardGeos[k]!, material: cardMat, maxDistance: VEG_LOD_DISTANCE, castShadow: false, chunk: VEG_CHUNK,
    });
  }
  const cardList = Object.values(cardLayers) as ChunkedInstances[];

  // Contact-shadow skirts (#103) under trees and bushes: records are cached per 16-tile re-scatter chunk and the
  // skirt layer (32-tile chunks, a quarter of the draws) is rebuilt for the chunks a re-scatter touched.
  const ownSkirtMat = skirtMaterial ? null : createContactShadowMaterial();
  // Mossy shade (#104): tree and bush skirts darken toward a deep moss green, so overlapping skirts under a grove build
  // a dark green forest floor instead of grey-black.
  const groveSkirtMat = (skirtMaterial ?? ownSkirtMat!).tinted(new THREE.Color().setRGB(...GROVE_SHADE));
  const skirts = new ContactSkirts(scene, {
    name: 'skirts-trees', material: { material: groveSkirtMat }, segments: 2, chunk: 32, maxDistance: VEG_SKIRT_DISTANCE,
  });
  const skirtCells = new SkirtCells(VEG_CHUNK);
  /** Canopy (xz) radius per skirted kind at scale 1, from the near geometry's bounds. */
  const canopyR = {} as Record<SkirtPlantKind, number>;
  const plantShape = {} as Record<SkirtPlantKind, SkirtShape>;
  for (const k of Object.keys(PLANT_SKIRTS) as SkirtPlantKind[]) {
    const g = geos[k];
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!;
    canopyR[k] = Math.max(-b.min.x, b.max.x, -b.min.z, b.max.z) * PLANT_SKIRTS[k][0];
    plantShape[k] = [PLANT_SKIRTS[k][1], 1, PLANT_SKIRT_SOFT, 0];
  }
  let skirtOnly: Set<number> | undefined;

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const pv = new THREE.Vector3();
  const sv = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const tint = new THREE.Color();
  let key = -1;
  let lastEcoVer = -1;
  let lastHydroVer = -1;
  let size = -1;
  let density = 1;
  let dirty = false;
  let grassOn = true;
  let version = 0;

  function put(kind: Kind, x: number, y: number, z: number, rot: number, scale: number): void {
    q.setFromAxisAngle(up, rot);
    pv.set(x, y, z);
    // Slight non-uniform scale for variety.
    const v = hash3(x, z, 1);
    sv.set(scale * (0.92 + 0.16 * v), scale * (0.9 + 0.2 * hash3(x, z, 2)), scale * (0.92 + 0.16 * (1 - v)));
    m4.compose(pv, q, sv);
    const b = 0.86 + 0.28 * hash3(x, z, 3);
    const warm = hash3(x, z, 4) - 0.5;
    tint.setRGB(b * (1 + warm * 0.12), b, b * (1 - warm * 0.12));
    layers[kind].push(m4.elements, tint, undefined, scale * 1.1);
    cardLayers[kind]?.push(m4.elements, tint, undefined, scale * 1.1);
    const r = canopyR[kind as SkirtPlantKind];
    if (r !== undefined) skirtCells.add(x, y, z, rot, r * sv.x, r * sv.z, plantShape[kind as SkirtPlantKind], skirtOnly);
  }

  /** Scatters `region` (or the whole map) into the layers. With `chunk`, only that chunk is replaced. */
  function scatterInto(world: WorldState, layout: SettlementLayout, chunk?: number): void {
    const only = chunk === undefined ? undefined : [chunk];
    for (const k of kinds) layers[k].begin(only);
    for (const c of cardList) c.begin(only);
    skirtCells.clear(chunk);
    skirtOnly = chunk === undefined ? undefined : new Set(only);
    const h = world.terrain.heights;
    let region: TileRect | undefined;
    if (chunk !== undefined) {
      const per = layers.oak.chunksPerSide;
      const cx = chunk % per, cz = Math.floor(chunk / per);
      // One tile of border: placements near a chunk edge may land across it (density extras).
      region = { x0: cx * VEG_CHUNK - 1, z0: cz * VEG_CHUNK - 1, x1: (cx + 1) * VEG_CHUNK + 1, z1: (cz + 1) * VEG_CHUNK + 1 };
    }
    scatterVegetation(world, (p) => {
      // Density < 1 keeps a stable, hash-selected subset.
      if (density < 1 && hash3(p.x, p.z, 9) >= density) return;
      put(p.kind, p.x, p.y, p.z, p.rot, p.scale);
      // Density > 1: an extra, slightly offset grass tuft or bush next to some of them.
      if (density > 1 && (p.kind === 'tuft' || p.kind === 'flower' || p.kind === 'bush') && hash3(p.x, p.z, 10) < density - 1) {
        const a = hash3(p.x, p.z, 11) * Math.PI * 2, r = p.kind === 'bush' ? 0.22 : 0.18;
        const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
        const y = surfaceHeight(h, size, x, z) - (p.kind === 'bush' ? 0.01 : 0.005);
        if (y > WATER_LEVEL + 0.5) put(p.kind, x, y, z, p.rot + 2.1, p.scale * 0.85);
      }
    }, region, layout);
    for (const k of kinds) layers[k].end();
    for (const c of cardList) c.end();
    skirtCells.flush(skirts, only);
    skirtOnly = undefined;
    version++;
  }

  // Incremental re-scatter state: per-tile input signatures of the last scan, the layout they were
  // computed with, and chunks still waiting to be re-scattered (nearest to the camera first).
  let sig: Uint32Array | null = null;
  let layout: SettlementLayout | null = null;
  const pending = new Set<number>();
  const camAt = new THREE.Vector3();
  let chunkMs = 0.3;
  let rebuiltChunks = 0;
  let fullRebuilds = 0;
  let scans = 0;
  let scanWanted = false;
  let lastScanAt = -Infinity;
  /** Debug timing (ms): total in update(), worst single update(). */
  let updMs = 0, updMax = 0, updOver = 0, updN = 0;

  /** Synchronous full rebuild (first build, map size or density change). */
  function rebuild(world: WorldState): void {
    if (world.terrain.size !== size) {
      size = world.terrain.size;
      for (const k of kinds) layers[k].setMapSize(size);
      for (const c of cardList) c.setMapSize(size);
      skirts.setMapSize(size);
      skirtCells.setMapSize(size);
    }
    layout = layoutSettlements(world);
    sig = vegetationTileSignatures(world, layout, sig ?? undefined);
    pending.clear();
    scatterInto(world, layout);
    fullRebuilds++;
  }

  /** Diffs tile inputs against the last scan and queues the chunks that changed. */
  function scan(world: WorldState): void {
    layout = layoutSettlements(world);
    const next = vegetationTileSignatures(world, layout);
    for (const c of dirtyVegetationChunks(sig, next, size, VEG_CHUNK)) pending.add(c);
    sig = next;
  }

  /**
   * Re-scatters queued chunks within `budgetMs`. With the full budget available, at least one
   * chunk runs even if its estimated cost exceeds it, so the queue always drains.
   */
  function drain(world: WorldState, budgetMs: number): void {
    if (!pending.size || !layout) return;
    const per = layers.oak.chunksPerSide;
    const t0 = performance.now();
    let done = 0;
    while (pending.size) {
      const over = performance.now() - t0 + chunkMs > budgetMs;
      if (over && (done > 0 || budgetMs < VEG_BUDGET_MS)) break;
      let best = -1, bestD = Infinity;
      for (const c of pending) {
        const dx = ((c % per) + 0.5) * VEG_CHUNK - camAt.x, dz = (Math.floor(c / per) + 0.5) * VEG_CHUNK - camAt.z;
        const d = dx * dx + dz * dz;
        if (d < bestD) { bestD = d; best = c; }
      }
      pending.delete(best);
      const c0 = performance.now();
      scatterInto(world, layout, best);
      chunkMs = chunkMs * 0.7 + (performance.now() - c0) * 0.3;
      done++;
      rebuiltChunks++;
    }
  }

  function stateKey(world: WorldState): number {
    let k = Math.imul(world.houses.length + 1, 2654435761) ^ Math.imul(world.swamps.length + 7, 40503);
    for (const hs of world.houses) k = Math.imul(k ^ (Math.floor(hs.x) * 73856093 + Math.floor(hs.z) * 19349663 + hs.level * 83492791), 16777619);
    for (const s of world.swamps) k = Math.imul(k ^ (s.x * 2654435761 + s.z * 97), 16777619);
    return k >>> 0;
  }

  return {
    update(world, terrainChanged, t, stateChanged) {
      time.value = t;
      const eco = world.ecology;
      const ecoChanged = eco !== undefined && (eco.ecoVersion !== lastEcoVer || eco.hydroVersion !== lastHydroVer);
      let changed: boolean;
      if (stateChanged !== undefined) {
        changed = terrainChanged || stateChanged || ecoChanged;
      } else {
        const k = stateKey(world);
        changed = terrainChanged || ecoChanged || k !== key;
        key = k;
      }
      if (eco) { lastEcoVer = eco.ecoVersion; lastHydroVer = eco.hydroVersion; }
      const u0 = performance.now();
      let full = false;
      if (changed) scanWanted = true;
      let budget = VEG_BUDGET_MS;
      if (dirty || world.terrain.size !== size || !sig) {
        dirty = false;
        full = true;
        scanWanted = false;
        rebuild(world);
      } else if (scanWanted && (terrainChanged || u0 - lastScanAt >= VEG_SCAN_INTERVAL_MS)) {
        // Rate-limited (terrain edits excepted, so plants never float over a lowered tile for long):
        // at 20x sim speed houses/ecology change nearly every frame.
        scanWanted = false;
        lastScanAt = u0;
        scan(world);
        scans++;
        budget -= performance.now() - u0;
      }
      if (!full) drain(world, budget);
      const du = performance.now() - u0;
      if (!full) {
        updMs += du;
        updN++;
        if (du > 1.2) updOver++;
        if (du > updMax) updMax = du;
      }
    },
    updateView(cam) {
      camAt.copy(cam);
      let changed = false;
      for (const k of kinds) if (layers[k].updateView(cam)) changed = true;
      if (cardsOn) for (const c of cardList) c.updateView(cam);
      skirts.updateView(cam);
      return changed;
    },
    setForceLod(forceLo) {
      for (const k of kinds) layers[k].setForceLod(forceLo);
      // The reflection pass draws far LODs only: no cards there.
      for (const c of cardList) c.group.visible = cardsOn && !forceLo;
    },
    setDensity(d) {
      const v = Math.min(1.5, Math.max(0, d));
      if (v === density) return;
      density = v;
      dirty = true;
    },
    setGrass(on) {
      grassOn = on;
      for (const k of grassKinds) layers[k].setEnabled(grassOn);
      // Leaf cards are fine detail like grass: the Low preset (grass off) drops them too.
      cardsOn = on;
      for (const c of cardList) c.setEnabled(on);
    },
    setSun(dir, color, intensity) {
      sun.dir.value.copy(dir);
      sun.color.value.copy(color).multiplyScalar(intensity);
    },
    applyLook(look) {
      const p = foliageLookPalette(look);
      broadleafMat.setTint(p.broadleaf, p.trunk);
      cardMat.setTint(p.broadleaf);
      bushMat.setTint(p.bush, p.trunk);
      coniferMat.setTint(p.conifer, p.trunk);
    },
    ready() {
      return Promise.all([foliageTex.ready(), cardAtlas.ready]).then(() => {});
    },
    get version() { return version; },
    stats() {
      const out: Record<string, [number, number, number]> = {};
      for (const k of kinds) out[k] = layers[k].stats();
      for (const [k, c] of Object.entries(cardLayers)) out[`${k}Cards`] = c!.stats();
      // [full rebuilds, chunk re-scatters, chunks pending]
      out.skirts = skirts.stats();
      out.rescatter = [fullRebuilds, rebuiltChunks, pending.size];
      // [scans, mean update ms, worst update ms] and [updates, updates over 1.2 ms, ms per chunk]
      out.rescatterCpu = [scans, Math.round((updMs / Math.max(1, updN)) * 1000) / 1000, Math.round(updMax * 100) / 100];
      out.rescatterSlow = [updN, updOver, Math.round(chunkMs * 1000) / 1000];
      return out;
    },
    dispose() {
      for (const k of kinds) {
        layers[k].dispose();
        geos[k].dispose();
        loGeos[k]?.dispose();
      }
      for (const c of cardList) c.dispose();
      for (const g of Object.values(cardGeos)) g!.dispose();
      cardMat.dispose();
      cardAtlas.tex.dispose();
      skirts.dispose();
      ownSkirtMat?.dispose();
      broadleafMat.dispose();
      bushMat.dispose();
      coniferMat.dispose();
      foliageTex.dispose();
      tuftMat.dispose();
      rockMat.dispose();
    },
  };
}
