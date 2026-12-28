import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Low-poly entity models. Each model is two merged geometries with vertex colours:
 * `neutral` (walls, stone, doors, skin) drawn as-is, and `tribe` (roofs, flags, tunics)
 * drawn with white vertex colour so the instance colour supplies the tribe colour.
 */
export interface Model {
  neutral: THREE.BufferGeometry;
  tribe: THREE.BufferGeometry;
}

const WALL = '#efe2c4';
const TIMBER = '#7a5236';
const DOOR = '#4e321e';
const STONE = '#b8b0a2';
const STONE_DARK = '#8f877a';
const WINDOW = '#2a2c36';
const SKIN = '#f0c39a';
const HAIR = '#4a3220';
const LEGS = '#4b3b2c';
const WHITE = '#ffffff';

type Part = THREE.BufferGeometry;

function part(geo: THREE.BufferGeometry, color: string, x: number, y: number, z: number, ry = 0): Part {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  const c = new THREE.Color(color);
  const count = g.getAttribute('position').count;
  const arr = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) arr.set([c.r, c.g, c.b], i * 3);
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

const box = (w: number, h: number, d: number, color: string, x: number, y: number, z: number, ry = 0): Part =>
  part(new THREE.BoxGeometry(w, h, d), color, x, y + h / 2, z, ry);

/** Gable roof: triangular prism with its base at y and ridge along Z (or X if ry = PI/2). */
function gable(w: number, h: number, len: number, color: string, x: number, y: number, z: number, ry = 0): Part {
  const s = new THREE.Shape();
  s.moveTo(-w / 2, 0);
  s.lineTo(w / 2, 0);
  s.lineTo(0, h);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: len, bevelEnabled: false });
  g.translate(0, 0, -len / 2);
  g.deleteAttribute('uv');
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count * 2), 2));
  return part(g, color, x, y, z, ry);
}

function merge(parts: Part[]): THREE.BufferGeometry {
  for (const p of parts) {
    if (!p.getAttribute('uv')) p.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(p.getAttribute('position').count * 2), 2));
  }
  const g = mergeGeometries(parts, false);
  if (!g) throw new Error('mergeGeometries failed');
  for (const p of parts) p.dispose();
  g.computeBoundingSphere();
  return g;
}

/** Level 1: small cottage with a gable roof, door and chimney. Footprint ~0.6 tile. */
function cottage(): Model {
  return {
    neutral: merge([
      box(0.62, 0.05, 0.52, STONE_DARK, 0, 0, 0),
      box(0.54, 0.36, 0.44, WALL, 0, 0.05, 0),
      box(0.14, 0.24, 0.02, DOOR, 0.08, 0.05, 0.225),
      box(0.1, 0.1, 0.02, WINDOW, -0.15, 0.2, 0.225),
      box(0.02, 0.1, 0.1, WINDOW, 0.275, 0.2, 0),
      box(0.08, 0.24, 0.08, STONE, -0.14, 0.42, -0.08),
    ]),
    tribe: merge([gable(0.66, 0.3, 0.54, WHITE, 0, 0.41, 0)]),
  };
}

/** Level 2: two-storey timber house, ridge along X, chimney and side shed. Footprint ~0.85 tile. */
function house(): Model {
  const front = 0.29;
  return {
    neutral: merge([
      box(0.84, 0.07, 0.64, STONE_DARK, 0, 0, 0),
      box(0.72, 0.62, 0.56, WALL, 0, 0.07, 0),
      box(0.74, 0.04, 0.58, TIMBER, 0, 0.36, 0),
      box(0.04, 0.62, 0.04, TIMBER, 0.36, 0.07, front - 0.01),
      box(0.04, 0.62, 0.04, TIMBER, -0.36, 0.07, front - 0.01),
      box(0.16, 0.28, 0.02, DOOR, 0, 0.07, front),
      box(0.11, 0.11, 0.02, WINDOW, -0.22, 0.17, front),
      box(0.11, 0.11, 0.02, WINDOW, 0.22, 0.17, front),
      box(0.11, 0.11, 0.02, WINDOW, -0.18, 0.47, front),
      box(0.11, 0.11, 0.02, WINDOW, 0.18, 0.47, front),
      box(0.02, 0.11, 0.11, WINDOW, 0.365, 0.47, 0),
      box(0.02, 0.11, 0.11, WINDOW, -0.365, 0.47, 0),
      box(0.1, 0.34, 0.1, STONE, 0.22, 0.75, -0.12),
    ]),
    tribe: merge([gable(0.68, 0.38, 0.86, WHITE, 0, 0.69, 0, Math.PI / 2)]),
  };
}

/** Level 3: small stone castle: crenellated keep, two round towers with cones, gate and flag. */
function castle(): Model {
  const keepH = 0.78;
  const k = 0.31; // keep half-width
  const neutral: Part[] = [
    box(0.98, 0.08, 0.98, STONE_DARK, 0, 0, 0),
    box(k * 2, keepH, k * 2, STONE, 0, 0.08, 0),
    box(k * 2 + 0.04, 0.04, k * 2 + 0.04, STONE_DARK, 0, 0.08 + keepH, 0),
    box(0.2, 0.3, 0.03, DOOR, 0, 0.08, k + 0.005),
    box(0.26, 0.05, 0.04, STONE_DARK, 0, 0.38, k + 0.01),
    box(0.05, 0.13, 0.02, WINDOW, -0.16, 0.5, k + 0.005),
    box(0.05, 0.13, 0.02, WINDOW, 0.16, 0.5, k + 0.005),
    box(0.02, 0.13, 0.05, WINDOW, k + 0.005, 0.5, 0),
    box(0.02, 0.13, 0.05, WINDOW, -k - 0.005, 0.5, 0),
    // low curtain wall at the front corners
    box(0.06, 0.22, 0.3, STONE_DARK, 0.44, 0.08, 0.28),
    box(0.3, 0.22, 0.06, STONE_DARK, -0.28, 0.08, 0.44),
  ];
  // merlons around the keep top
  const top = 0.12 + keepH;
  for (const t of [-0.25, 0, 0.25]) {
    neutral.push(box(0.09, 0.09, 0.09, STONE, t, top, k - 0.02));
    neutral.push(box(0.09, 0.09, 0.09, STONE, t, top, -k + 0.02));
    neutral.push(box(0.09, 0.09, 0.09, STONE, k - 0.02, top, t));
    neutral.push(box(0.09, 0.09, 0.09, STONE, -k + 0.02, top, t));
  }
  const tribe: Part[] = [box(0.12, 0.22, 0.012, WHITE, 0, 0.58, k + 0.012)];
  const towers: [number, number, number, number][] = [
    [0.32, -0.32, 1.3, 0.17],
    [-0.34, 0.3, 1.02, 0.14],
  ];
  for (const [tx, tz, th, tr] of towers) {
    neutral.push(part(new THREE.CylinderGeometry(tr, tr * 1.12, th, 10), STONE, tx, th / 2 + 0.08, tz));
    neutral.push(part(new THREE.CylinderGeometry(tr * 1.18, tr * 1.18, 0.05, 10), STONE_DARK, tx, th + 0.105, tz));
    neutral.push(box(0.025, 0.07, 0.03, WINDOW, tx + tr * 0.72, th * 0.62, tz + tr * 0.72, Math.PI / 4));
    tribe.push(part(new THREE.ConeGeometry(tr * 1.3, tr * 2.6, 10), WHITE, tx, th + 0.13 + tr * 1.3, tz));
  }
  // flag on the tall tower
  const [fx, fz, fh, fr] = towers[0];
  const poleBase = fh + 0.13 + fr * 2.4;
  neutral.push(box(0.018, 0.28, 0.018, TIMBER, fx, poleBase, fz));
  tribe.push(box(0.18, 0.1, 0.012, WHITE, fx + 0.09, poleBase + 0.16, fz));
  return { neutral: merge(neutral), tribe: merge(tribe) };
}

/** House models indexed by level - 1 (levels 1..3; anything else is clamped). */
export function makeHouseModels(): Model[] {
  return [cottage(), house(), castle()];
}

/** Tiny person: tunic in tribe colour, legs, head with hair. Origin at the feet, facing +Z. */
export function makeWalkerModel(): Model {
  return {
    neutral: merge([
      box(0.045, 0.1, 0.05, LEGS, -0.032, 0, 0),
      box(0.045, 0.1, 0.05, LEGS, 0.032, 0, 0),
      part(new THREE.SphereGeometry(0.062, 8, 6), SKIN, 0, 0.32, 0),
      part(new THREE.SphereGeometry(0.064, 8, 4, 0, Math.PI * 2, 0, Math.PI * 0.45), HAIR, 0, 0.33, -0.006),
      box(0.03, 0.12, 0.035, SKIN, -0.09, 0.13, 0),
      box(0.03, 0.12, 0.035, SKIN, 0.09, 0.13, 0),
    ]),
    tribe: merge([
      part(new THREE.CylinderGeometry(0.06, 0.09, 0.2, 7), WHITE, 0, 0.18, 0),
      part(new THREE.CylinderGeometry(0.075, 0.075, 0.04, 7), WHITE, 0, 0.27, 0),
    ]),
  };
}
