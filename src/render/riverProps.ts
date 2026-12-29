import * as THREE from 'three';
import {
  Kit, MAT, C, gableRoof, windowAt, timberFrame, makeEntityMaterial, TRIBE_COLORS,
} from './propsKit';

/**
 * Procedural riverside landmarks & flora built with `Kit` (concept-art features 01, 03, 04, 05):
 * - Mountain springhead stone shrine & mossy boulder grotto
 * - Arched wooden footbridges where roads/villages cross flat river tiers
 * - Medieval riverside watermills with separately animated spinning wooden waterwheels
 * - Mossy river boulders flanking waterfalls & curves
 * - Cattail reed clumps along plateau meanders & estuary sandbars
 * - Floating emerald lily pads with lotus blossoms on calm river pools
 */

const WHITE = new THREE.Color('#ffffff');

/** 01: Mountain springhead — carved stone shrine arch flanked by mossy grotto boulders. */
function makeSpringShrineGeo(): THREE.BufferGeometry {
  const k = new Kit();
  // Stepped stone foundation & mossy rock surround.
  k.box(0.46, 0.06, 0.42, 0, 0, -0.08, C.stoneDark, { mat: MAT.STONE }, 0, 0.014);
  k.box(0.36, 0.05, 0.32, 0, 0.06, -0.08, C.stone, { mat: MAT.STONE }, 0, 0.01);
  // Two carved pillars + back alcove wall.
  for (const sx of [-1, 1]) {
    k.cyl(0.036, 0.042, 0.34, 8, sx * 0.12, 0.11, -0.02, C.stoneWarm, { mat: MAT.STONE });
    k.box(0.095, 0.035, 0.095, sx * 0.12, 0.44, -0.02, C.stone, { mat: MAT.STONE }, 0, 0.008);
  }
  k.box(0.28, 0.34, 0.08, 0, 0.11, -0.15, C.stoneDark, { mat: MAT.STONE }, 0, 0.01);
  // Entablature & small pediment roof with moss cap.
  k.box(0.38, 0.06, 0.24, 0, 0.475, -0.06, C.stoneWarm, { mat: MAT.STONE }, 0, 0.012);
  k.prism(0.36, 0.11, 0.22, 0, 0.53, -0.06, 0, C.stone, { mat: MAT.STONE });
  k.box(0.3, 0.022, 0.14, 0, 0.59, -0.06, '#5f8a42', { mat: MAT.PLAIN }, 0, 0.01);
  // Flanking mossy boulders hugging the springhead.
  const rocks: [number, number, number, number][] = [
    [-0.28, 0.08, -0.12, 0.14], [0.28, 0.07, -0.1, 0.13],
    [-0.22, 0.04, 0.12, 0.09], [0.24, 0.05, 0.1, 0.1],
  ];
  for (const [rx, ry, rz, rad] of rocks) {
    const g = new THREE.DodecahedronGeometry(rad, 1);
    g.scale(1.15, 0.78, 1.0);
    k.add(g, C.stone, [rx, ry, rz], [0.2, rx * 5, 0.1], { mat: MAT.STONE });
    const m = new THREE.SphereGeometry(rad * 0.65, 7, 5);
    m.scale(1.1, 0.35, 0.95);
    k.add(m, '#5a8e3d', [rx, ry + rad * 0.52, rz], [0, 0, 0], { mat: MAT.PLAIN });
  }
  return k.build(1.35, 0.1);
}

/** 04: Arched wooden footbridge spanning along local X (~1.18 world units long). */
function makeArchedBridgeGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const span = 0.86;
  const width = 0.3;
  const archH = 0.12;
  const planks = 11;
  // Stone abutments at both riverbanks.
  for (const sx of [-1, 1]) {
    k.box(0.14, 0.1, width + 0.08, sx * (span / 2 + 0.04), -0.04, 0, C.stoneDark, { mat: MAT.STONE }, 0, 0.015);
  }
  // Curved plank deck & arched side beams.
  for (let i = 0; i < planks; i++) {
    const t = (i + 0.5) / planks;
    const x = (t - 0.5) * span;
    const y = Math.sin(t * Math.PI) * archH;
    const slope = Math.cos(t * Math.PI) * archH * (Math.PI / span);
    const rz = Math.atan(slope);
    k.boxAt(span / planks - 0.008, 0.022, width, [x, y + 0.04, 0], [0, 0, rz], i % 2 ? '#987248' : '#8a643d', { mat: MAT.PLANK }, 0.004);
  }
  for (const sz of [-1, 1]) {
    const z = sz * (width / 2 - 0.012);
    // 5 vertical railing posts + curved handrail segments.
    const posts = 5;
    for (let i = 0; i < posts; i++) {
      const t = i / (posts - 1);
      const x = (t - 0.5) * span;
      const y = Math.sin(t * Math.PI) * archH;
      k.box(0.024, 0.16, 0.024, x, y + 0.03, z, C.timber, { mat: MAT.WOOD }, 0, 0.004);
      if (i < posts - 1) {
        const t2 = (i + 1) / (posts - 1);
        const x2 = (t2 - 0.5) * span;
        const y2 = Math.sin(t2 * Math.PI) * archH;
        const segLen = Math.hypot(x2 - x, y2 - y) + 0.01;
        const ang = Math.atan2(y2 - y, x2 - x);
        k.boxAt(segLen, 0.022, 0.024, [(x + x2) / 2, (y + y2) / 2 + 0.175, z], [0, 0, ang], C.timberLight, { mat: MAT.WOOD }, 0.004);
        k.boxAt(segLen, 0.03, 0.026, [(x + x2) / 2, (y + y2) / 2 + 0.02, z], [0, 0, ang], C.timber, { mat: MAT.WOOD }, 0.004);
      }
    }
  }
  return k.build(1.38, 0.08);
}

/** 04: Medieval riverside watermill house (wheel attaches at local +X = 0.27, Y = 0.16 in world units). */
function makeWatermillHouseGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const W = 0.34, D = 0.36, baseH = 0.12, wallH = 0.22;
  // Stone mill basement & sluice raceway.
  k.box(W + 0.04, baseH, D + 0.04, -0.02, -0.03, 0, C.stoneDark, { mat: MAT.STONE }, 0, 0.012);
  // Timber-framed upper millhouse.
  k.box(W, wallH, D, -0.02, baseH - 0.03, 0, C.plasterWarm, { mat: MAT.PLASTER }, 0, 0.006);
  timberFrame(k, -0.02, 0, 0, D / 2, W, baseH - 0.03, wallH, 3, true);
  timberFrame(k, -0.02, 0, Math.PI, D / 2, W, baseH - 0.03, wallH, 3, true);
  timberFrame(k, -0.02, 0, -Math.PI / 2, W / 2, D, baseH - 0.03, wallH, 3, true);
  timberFrame(k, -0.02, 0, Math.PI / 2, W / 2, D, baseH - 0.03, wallH, 3, false);
  // Warm shingle gable roof + tribe-accent ridge trim.
  gableRoof(k, -0.02, baseH + wallH - 0.03, 0, W, D, 0.22, {
    color: '#8c5a36', mat: MAT.SHINGLE, overhang: 0.055, thick: 0.03, ry: Math.PI / 2,
    trim: true, fill: C.plasterWarm, fillMat: MAT.PLASTER,
  });
  // Glowing mill windows + wooden water trough projecting toward the wheel (+X).
  windowAt(k, -0.02, baseH + 0.08, D / 2 + 0.004, 0, 0.07, 0.075, true);
  windowAt(k, -0.02, baseH + 0.08, -D / 2 - 0.004, Math.PI, 0.07, 0.075, true);
  k.box(0.14, 0.022, 0.08, W / 2 + 0.03, baseH + 0.14, 0, C.timber, { mat: MAT.PLANK }, 0, 0.004);
  // Wooden axle stub supporting the wheel.
  k.log(0.022, 0.14, W / 2 + 0.04, baseH + 0.01, 0, 0, C.timber);
  return k.build(1.35, 0.08);
}

/** Separate spinning wooden waterwheel centred at origin, spinning around local X axis. */
function makeWatermillWheelGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const r = 0.16;
  const w = 0.09;
  const paddles = 10;
  // Iron axle hub.
  k.log(0.026, w + 0.04, 0, 0, 0, 0, C.iron, { mat: MAT.METAL });
  // Twin octagonal wooden wheel rims + radial spokes + paddles.
  for (let i = 0; i < paddles; i++) {
    const a = (i / paddles) * Math.PI * 2;
    const a2 = ((i + 1) / paddles) * Math.PI * 2;
    const cy = Math.cos(a) * r, cz = Math.sin(a) * r;
    // Paddle blade.
    k.boxAt(w, 0.014, 0.055, [0, cy, cz], [a, 0, 0], '#7a5634', { mat: MAT.PLANK }, 0.002);
    // Radial spoke (every other paddle).
    if (i % 2 === 0) {
      k.boxAt(0.016, r * 1.9, 0.018, [0, 0, 0], [a, 0, 0], C.timber, { mat: MAT.WOOD });
    }
    // Rim chords on both sides of the wheel.
    const yMid = (Math.cos(a) + Math.cos(a2)) * r * 0.48;
    const zMid = (Math.sin(a) + Math.sin(a2)) * r * 0.48;
    const chord = 2 * r * Math.sin(Math.PI / paddles) * 1.02;
    const ang = Math.atan2(Math.sin(a2) - Math.sin(a), Math.cos(a2) - Math.cos(a));
    for (const sx of [-1, 1]) {
      k.boxAt(0.016, chord, 0.022, [sx * (w / 2 - 0.008), yMid, zMid], [ang, 0, 0], C.timberLight, { mat: MAT.WOOD });
    }
  }
  return k.build(1.35, 0);
}

/** 02/03: Mossy river boulder cluster flanking cascades and river bends. */
function makeRiverBoulderGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const g1 = new THREE.DodecahedronGeometry(0.14, 1);
  g1.scale(1.25, 0.72, 1.05);
  k.add(g1, '#7a756c', [0, 0.055, 0], [0.15, 0.4, 0.1], { mat: MAT.STONE });
  const m1 = new THREE.SphereGeometry(0.11, 7, 5);
  m1.scale(1.15, 0.34, 0.95);
  k.add(m1, '#588c3c', [0.01, 0.135, 0.0], [0, 0.2, 0], { mat: MAT.PLAIN });
  const g2 = new THREE.DodecahedronGeometry(0.085, 0);
  g2.scale(1.1, 0.65, 0.95);
  k.add(g2, '#6c6860', [0.13, 0.03, 0.07], [0.2, 1.2, 0], { mat: MAT.STONE });
  return k.build(1.2, 0.06);
}

/**
 * Bank rocks: three low-poly wet stones (no moss) for steep reaches and plunge pools. Cheap enough to
 * instance by the hundred; per-instance squash and rotation hide the shared shape.
 */
function makeBankRockGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const stones: [number, number, number, number, number, string][] = [
    [0, 0.035, 0, 0.1, 0.3, '#6f6a62'],
    [0.1, 0.02, 0.05, 0.065, 1.4, '#7c766b'],
    [-0.07, 0.015, 0.07, 0.05, 2.3, '#625e57'],
  ];
  for (const [x, y, z, r, ry, col] of stones) {
    const g = new THREE.DodecahedronGeometry(r, 0);
    g.scale(1.2, 0.62, 1.0);
    k.add(g, col, [x, y, z], [0.18, ry, 0.08], { mat: MAT.STONE });
  }
  return k.build(1, 0.05);
}

/** 03/05: Clump of riverside cattail reeds swaying along meanders and estuary sandbars. */
function makeReedClumpGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const stalks: [number, number, number, number, number, boolean][] = [
    [0, 0, 0.34, 0.08, 0.05, true],
    [0.05, 0.03, 0.29, -0.14, 0.1, false],
    [-0.05, 0.04, 0.31, 0.12, -0.14, true],
    [0.03, -0.05, 0.26, -0.1, -0.12, false],
    [-0.04, -0.04, 0.36, -0.08, 0.14, true],
    [0.08, -0.01, 0.22, 0.18, 0.06, false],
    [-0.07, 0.01, 0.24, -0.16, -0.08, false],
  ];
  for (const [x, z, h, rx, rz, cattail] of stalks) {
    k.cyl(0.005, 0.011, h, 4, x, -0.02, z, cattail ? '#5e8f38' : '#76a444', { mat: MAT.PLAIN }, [rx, 0, rz]);
    if (cattail) {
      const tipX = x - Math.sin(rz) * h * 0.85;
      const tipZ = z + Math.sin(rx) * h * 0.85;
      k.cyl(0.013, 0.013, 0.055, 5, tipX, h * 0.78, tipZ, '#5d3b22', { mat: MAT.PLAIN }, [rx, 0, rz]);
    }
  }
  return k.build(1.25, 0.05);
}

/** 03: Floating emerald lily pad cluster with a small lotus blossom for calm plateau eddies. */
function makeLilyPadClusterGeo(): THREE.BufferGeometry {
  const k = new Kit();
  const pads: [number, number, number, number][] = [
    [0, 0, 0.085, 0.2],
    [0.11, 0.07, 0.068, 2.1],
    [-0.09, 0.09, 0.06, 4.3],
    [0.04, -0.1, 0.055, 1.0],
  ];
  for (let i = 0; i < pads.length; i++) {
    const [x, z, r, rot] = pads[i]!;
    const g = new THREE.CylinderGeometry(r, r, 0.008, 10, 1, false, 0.25, Math.PI * 2 - 0.5);
    k.add(g, i % 2 ? '#4d923c' : '#3d8034', [x, 0.01, z], [0, rot, 0], { mat: MAT.PLAIN });
  }
  // Small pale-pink lotus flower on the main pad.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    k.boxAt(0.016, 0.012, 0.032, [Math.cos(a) * 0.014, 0.022, Math.sin(a) * 0.014], [-0.45, -a + Math.PI / 2, 0], '#f8dbe4', { mat: MAT.PLAIN });
  }
  k.sphere(0.011, 0, 0.024, 0, '#f5d24a', { mat: MAT.PLAIN }, 6, 4);
  return k.build(1.15, 0);
}

export type RiverPropKind = 'shrine' | 'bridge' | 'watermill' | 'boulder' | 'reeds' | 'lilies';

export interface RiverPropPlacement {
  kind: RiverPropKind;
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  tribe?: 0 | 1;
}

export interface WaterwheelSlot {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  speed: number;
  phase: number;
}

/** One instanced bank-rock cluster: position, yaw, uniform scale and vertical squash. */
export interface BankRock {
  x: number;
  y: number;
  z: number;
  rotY: number;
  scale: number;
  squash: number;
}

export interface RiverPropsLayer {
  setPlacements(props: readonly RiverPropPlacement[], wheels: readonly WaterwheelSlot[], rocks?: readonly BankRock[]): void;
  animate(timeSec: number): void;
  dispose(): void;
}

const PROP_CAPS: Record<RiverPropKind, number> = {
  shrine: 16,
  bridge: 64,
  watermill: 32,
  boulder: 192,
  reeds: 256,
  lilies: 192,
};
const MAX_WHEELS = 32;
export const MAX_BANK_ROCKS = 768;

/** Deterministic subtle natural tint for river bank rocks so clusters don't read as uniform flat grey. */
function bankRockTint(r: BankRock, out: THREE.Color): THREE.Color {
  const h = Math.sin(r.x * 12.9898 + r.z * 78.233 + r.rotY * 37.719) * 43758.5453;
  const f = h - Math.floor(h);
  const h2 = Math.sin(r.x * 39.346 + r.z * 11.135 + r.scale * 53.1) * 24634.6345;
  const f2 = h2 - Math.floor(h2);
  const lum = 0.78 + f * 0.3;
  // Blend between cool wet slate, warm river stone, and mossy olive-grey.
  if (f2 < 0.35) out.setRGB(lum * 0.94, lum * 0.97, lum * 1.03);
  else if (f2 < 0.7) out.setRGB(lum * 1.04, lum * 0.99, lum * 0.91);
  else out.setRGB(lum * 0.93, lum * 1.02, lum * 0.9);
  return out;
}

/**
 * Renders riverside architecture & flora as per-kind frustum-culled `InstancedMesh`es (<= 6 draws
 * under `'river-props'`, avoiding `BatchedMesh` draw-call expansion on WebGPU), plus
 * 1 `InstancedMesh` for spinning wooden watermill wheels and 1 for bank rocks.
 */
export function createRiverPropsLayer(scene: THREE.Scene): RiverPropsLayer {
  const instMat = makeEntityMaterial('instanced');

  const built: [RiverPropKind, THREE.BufferGeometry][] = [
    ['shrine', makeSpringShrineGeo()],
    ['bridge', makeArchedBridgeGeo()],
    ['watermill', makeWatermillHouseGeo()],
    ['boulder', makeRiverBoulderGeo()],
    ['reeds', makeReedClumpGeo()],
    ['lilies', makeLilyPadClusterGeo()],
  ];

  const propsGroup = new THREE.Group();
  propsGroup.name = 'river-props';
  scene.add(propsGroup);

  const propGeos: THREE.BufferGeometry[] = [];
  const propMeshes = {} as Record<RiverPropKind, THREE.InstancedMesh>;
  const propCaps = {} as Record<RiverPropKind, number>;
  const propCounts = {} as Record<RiverPropKind, number>;
  for (const [kind, g] of built) {
    propGeos.push(g);
    const cap = PROP_CAPS[kind];
    const m = new THREE.InstancedMesh(g, instMat, cap);
    m.name = `river-${kind}`;
    m.castShadow = kind !== 'lilies';
    m.receiveShadow = true;
    m.frustumCulled = true;
    m.count = 0;
    m.visible = false;
    m.setColorAt(0, WHITE);
    propsGroup.add(m);
    propMeshes[kind] = m;
    propCaps[kind] = cap;
    propCounts[kind] = 0;
  }

  const wheelGeo = makeWatermillWheelGeo();
  const wheelMesh = new THREE.InstancedMesh(wheelGeo, instMat, MAX_WHEELS);
  wheelMesh.name = 'river-wheels';
  wheelMesh.castShadow = true;
  wheelMesh.receiveShadow = true;
  wheelMesh.frustumCulled = true;
  wheelMesh.count = 0;
  wheelMesh.visible = false;
  wheelMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  wheelMesh.setColorAt(0, WHITE);
  scene.add(wheelMesh);

  const rockGeo = makeBankRockGeo();
  const rockMesh = new THREE.InstancedMesh(rockGeo, instMat, MAX_BANK_ROCKS);
  rockMesh.name = 'river-rocks';
  rockMesh.castShadow = true;
  rockMesh.receiveShadow = true;
  rockMesh.frustumCulled = true;
  rockMesh.count = 0;
  rockMesh.visible = false;
  rockMesh.setColorAt(0, WHITE);
  scene.add(rockMesh);

  let wheelSlots: WaterwheelSlot[] = [];

  const m4 = new THREE.Matrix4();
  const qY = new THREE.Quaternion();
  const qSpin = new THREE.Quaternion();
  const qFinal = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const xAxis = new THREE.Vector3(1, 0, 0);
  const rockCol = new THREE.Color();

  return {
    setPlacements(props, wheels, rocks = []) {
      const kinds = Object.keys(propMeshes) as RiverPropKind[];
      for (const k of kinds) propCounts[k] = 0;

      for (let i = 0; i < props.length; i++) {
        const p = props[i]!;
        const idx = propCounts[p.kind];
        if (idx >= propCaps[p.kind]) continue;
        const m = propMeshes[p.kind];
        pos.set(p.x, p.y, p.z);
        qY.setFromAxisAngle(up, p.rotY);
        scl.setScalar(p.scale);
        m4.compose(pos, qY, scl);
        m.setMatrixAt(idx, m4);
        m.setColorAt(idx, p.tribe !== undefined ? TRIBE_COLORS[p.tribe] : WHITE);
        propCounts[p.kind] = idx + 1;
      }
      for (const k of kinds) {
        const m = propMeshes[k];
        const n = propCounts[k];
        m.count = n;
        m.visible = n > 0;
        if (n > 0) {
          m.instanceMatrix.needsUpdate = true;
          if (m.instanceColor) m.instanceColor.needsUpdate = true;
          m.computeBoundingSphere();
        }
      }

      const nr = Math.min(rocks.length, MAX_BANK_ROCKS);
      for (let i = 0; i < nr; i++) {
        const r = rocks[i]!;
        pos.set(r.x, r.y, r.z);
        qY.setFromAxisAngle(up, r.rotY);
        scl.set(r.scale, r.scale * r.squash, r.scale);
        m4.compose(pos, qY, scl);
        rockMesh.setMatrixAt(i, m4);
        rockMesh.setColorAt(i, bankRockTint(r, rockCol));
      }
      rockMesh.count = nr;
      rockMesh.visible = nr > 0;
      rockMesh.instanceMatrix.needsUpdate = true;
      if (rockMesh.instanceColor) rockMesh.instanceColor.needsUpdate = true;
      if (nr > 0) rockMesh.computeBoundingSphere();

      wheelSlots = wheels.slice(0, MAX_WHEELS);
      wheelMesh.count = wheelSlots.length;
      wheelMesh.visible = wheelSlots.length > 0;
      for (let i = 0; i < wheelSlots.length; i++) {
        const w = wheelSlots[i]!;
        pos.set(w.x, w.y, w.z);
        qY.setFromAxisAngle(up, w.rotY);
        scl.setScalar(w.scale);
        m4.compose(pos, qY, scl);
        wheelMesh.setMatrixAt(i, m4);
        wheelMesh.setColorAt(i, WHITE);
      }
      if (wheelSlots.length > 0) {
        wheelMesh.instanceMatrix.needsUpdate = true;
        if (wheelMesh.instanceColor) wheelMesh.instanceColor.needsUpdate = true;
        wheelMesh.computeBoundingSphere();
      }
    },
    animate(timeSec) {
      if (wheelSlots.length === 0) return;
      for (let i = 0; i < wheelSlots.length; i++) {
        const w = wheelSlots[i]!;
        pos.set(w.x, w.y, w.z);
        qY.setFromAxisAngle(up, w.rotY);
        qSpin.setFromAxisAngle(xAxis, timeSec * w.speed + w.phase);
        qFinal.copy(qY).multiply(qSpin);
        scl.setScalar(w.scale);
        m4.compose(pos, qFinal, scl);
        wheelMesh.setMatrixAt(i, m4);
      }
      wheelMesh.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      scene.remove(propsGroup);
      for (const m of Object.values(propMeshes)) m.dispose();
      for (const g of propGeos) g.dispose();
      scene.remove(wheelMesh);
      wheelMesh.dispose();
      wheelGeo.dispose();
      scene.remove(rockMesh);
      rockMesh.dispose();
      rockGeo.dispose();
      instMat.dispose();
    },
  };
}
