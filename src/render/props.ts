import * as THREE from 'three';
import { ChunkedInstances } from './instanceChunks';
import { Kit, MAT, C, barrel, woodpile, fence, crate, banner, flag, gableRoof, TRIBE_COLORS } from './propsKit';

/**
 * Settlement life around houses: crop fields, haystacks, woodpiles, barrels, wells, carts, animal pens with
 * grazing sheep and cows, windmills (turning sails), watchtowers, banner poles and chore-walking villagers.
 *
 * Layout is a pure, deterministic function of the houses and terrain (`layoutSettlements`): every house gets
 * tier-dependent slots in its own rotated frame; a slot is used only where the land under it is flat at the
 * house's level, dry, not a swamp, not another house's tile and not already claimed (bigger houses claim
 * first). The same claim grid tells the vegetation scatter where not to grow.
 *
 * Rendering: one InstancedMesh per prop kind, all sharing the entity material. Static props are rebuilt only
 * when houses, terrain or swamps change; animals and windmill sails update their matrices each frame
 * (capped counts, no allocations).
 */

/** Design units -> world tiles for prop models (matches the house tiers). */
const PS = 1.6;

export type StaticKind =
  | 'fieldGreen' | 'fieldGold' | 'haystack' | 'woodpile' | 'barrels' | 'well' | 'cart' | 'pen'
  | 'watchtower' | 'windmill' | 'bannerPole';

/** Half extents (world) of each kind's footprint before rotation. */
const FOOT: Record<StaticKind, [number, number]> = {
  fieldGreen: [0.45, 0.45],
  fieldGold: [0.45, 0.45],
  haystack: [0.15, 0.15],
  woodpile: [0.16, 0.1],
  barrels: [0.13, 0.13],
  well: [0.17, 0.17],
  cart: [0.22, 0.14],
  pen: [0.45, 0.45],
  watchtower: [0.22, 0.22],
  windmill: [0.27, 0.27],
  bannerPole: [0.06, 0.06],
};

/** House core half-extent (world) per level 1..5: the model's own footprint. */
const CORE = [0.4, 0.45, 0.62, 0.9, 1.22];

export interface PropPlacement { kind: StaticKind; x: number; z: number; rot: number; tribe: 0 | 1 }
export interface AnimalSlot { kind: 'sheep' | 'cow'; cx: number; cz: number; rx: number; rz: number; phase: number }
export interface VillagerSlot {
  ax: number; az: number; bx: number; bz: number;
  /** Where the villager faces while pausing. */
  lookX: number; lookZ: number;
  speed: number; pause: number; phase: number; tribe: 0 | 1; variant: number;
}
export interface SettlementLayout {
  props: PropPlacement[];
  animals: AnimalSlot[];
  villagers: VillagerSlot[];
  /** Claimed cells, CLAIM_RES per tile, row-major (size * CLAIM_RES)^2. 1 = house core or prop. */
  claimed: Uint8Array;
  size: number;
}
export const CLAIM_RES = 4;

interface LayoutTerrain { readonly size: number; readonly heights: Float32Array; isFlat(x: number, z: number): boolean }
interface LayoutWorld {
  terrain: LayoutTerrain;
  houses: readonly { id: number; tribe: 0 | 1; x: number; z: number; level: number }[];
  swamps?: readonly { x: number; z: number }[];
}

function hashI(a: number, b: number): number {
  let h = Math.imul(a + 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x27d4eb2f, 0xc2b2ae35);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** House yaw (same as models.houseYaw; duplicated to keep this module free of a models import). */
const yawOf = (id: number): number => ((id * 7) % 4) * (Math.PI / 2);

type Slot = { kind: StaticKind | 'penSheep' | 'penCow' | 'landmark' | 'field'; at: [number, number][]; rot?: number; max?: number };

/** Slots per level (index level-1), local coordinates in tiles, door faces +Z. Candidates tried in order. */
const SLOTS: Slot[][] = [
  [{ kind: 'woodpile', at: [[-0.62, -0.25], [0.62, -0.25]], rot: Math.PI / 2 }],
  [
    { kind: 'field', at: [[0, -1.0], [-1.0, 0], [1.0, 0]], max: 1 },
    { kind: 'haystack', at: [[-0.68, -0.3], [0.68, -0.3], [0, -0.7]] },
    { kind: 'woodpile', at: [[0.66, 0.4], [-0.66, 0.4]], rot: Math.PI / 2 },
  ],
  [
    { kind: 'field', at: [[-1.2, -0.05], [1.2, -0.05], [0, -1.15]], max: 2 },
    { kind: 'penSheep', at: [[0, -1.15], [1.2, -0.05], [-1.2, -0.05]] },
    { kind: 'haystack', at: [[0.78, -0.75], [-0.78, -0.75]] },
    { kind: 'barrels', at: [[0.75, 0.72], [-0.75, 0.72]] },
  ],
  [
    { kind: 'field', at: [[1.5, -0.45], [1.5, 0.55], [0.5, -1.5], [-0.5, -1.5], [-1.5, -0.5]], max: 2 },
    { kind: 'penCow', at: [[-1.5, 0.5], [-0.5, -1.5], [-1.5, -0.5], [1.5, 0.55]] },
    { kind: 'landmark', at: [[-1.55, -1.55], [1.55, -1.55], [1.55, 1.55], [-1.55, 1.55]] },
    { kind: 'haystack', at: [[1.12, 1.15], [-1.15, 1.15]] },
    { kind: 'well', at: [[0.3, 1.2], [-0.3, 1.2]] },
    { kind: 'cart', at: [[-0.85, 1.2], [0.95, 1.2]], rot: 0.4 },
    { kind: 'woodpile', at: [[-1.05, -1.0], [1.05, -1.0]], rot: Math.PI / 2 },
  ],
  [
    { kind: 'field', at: [[-1.78, -0.5], [-1.78, 0.5], [1.78, -0.5], [1.78, 0.5], [-0.5, -1.78], [0.5, -1.78]], max: 3 },
    { kind: 'penSheep', at: [[1.78, -0.5], [1.78, 0.5], [0.5, -1.78], [-0.5, -1.78]] },
    { kind: 'watchtower', at: [[1.75, 1.75], [-1.75, 1.75], [1.75, -1.75], [-1.75, -1.75]] },
    { kind: 'windmill', at: [[-1.75, -1.75], [1.75, -1.75], [-1.75, 1.75]] },
    { kind: 'bannerPole', at: [[-0.42, 1.45]] },
    { kind: 'bannerPole', at: [[0.42, 1.45]] },
    { kind: 'well', at: [[-1.0, 1.55], [1.0, 1.55]] },
    { kind: 'cart', at: [[0.95, 1.6], [-0.95, 1.6]], rot: -0.3 },
    { kind: 'haystack', at: [[1.45, 1.05], [-1.45, 1.05]] },
    { kind: 'barrels', at: [[-1.45, 1.05], [1.45, -1.25]] },
  ],
];

/** Villager chore paths per level (local tiles): [ax, az, bx, bz]. */
const CHORES: [number, number, number, number][][] = [
  [[0.42, 0.42, 0.1, 0.62]],
  [[0.35, 0.55, -0.4, 0.5]],
  [[-0.1, 0.62, -0.75, 0.3], [0.62, 0.62, 0.7, -0.4]],
  [[-0.2, 0.85, 0.9, 0.8], [-1.2, 0.2, -1.1, -0.9], [1.1, 0.0, 1.0, -1.0]],
  [[0, 1.4, 0.9, 1.8], [-0.6, 1.35, -1.4, 1.6], [1.4, 1.25, 1.5, -0.6], [-1.4, -1.3, -1.4, 0.3]],
];

/**
 * Deterministic settlement layout. Pure function of houses, terrain levels and swamps.
 */
export function layoutSettlements(world: LayoutWorld): SettlementLayout {
  const t = world.terrain;
  const size = t.size, n = size + 1, h = t.heights;
  const R = CLAIM_RES, G = size * R;
  const claimed = new Uint8Array(G * G);
  const out: SettlementLayout = { props: [], animals: [], villagers: [], claimed, size };
  const houseTile = new Set<number>();
  for (const hs of world.houses) houseTile.add(Math.floor(hs.z) * size + Math.floor(hs.x));
  const swamp = new Set<number>();
  for (const s of world.swamps ?? []) swamp.add(s.z * size + s.x);

  const cells = (x0: number, z0: number, x1: number, z1: number, fn: (i: number) => boolean): boolean => {
    // Cells whose centre lies inside the rect (so abutting footprints do not overlap after quantisation).
    const i0 = Math.max(0, Math.ceil(x0 * R - 0.5)), i1 = Math.min(G - 1, Math.floor(x1 * R - 0.5));
    const j0 = Math.max(0, Math.ceil(z0 * R - 0.5)), j1 = Math.min(G - 1, Math.floor(z1 * R - 0.5));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (!fn(j * G + i)) return false;
    return true;
  };
  const claim = (x0: number, z0: number, x1: number, z1: number): void => {
    cells(x0, z0, x1, z1, (i) => { claimed[i] = 1; return true; });
  };

  // Biggest houses claim first; ties keep array order (deterministic).
  const order = world.houses.map((_, i) => i).sort((a, b) => world.houses[b].level - world.houses[a].level || a - b);
  for (const i of order) {
    const hs = world.houses[i];
    const c = CORE[Math.min(4, Math.max(0, Math.round(hs.level) - 1))];
    claim(hs.x - c, hs.z - c, hs.x + c, hs.z + c);
  }

  for (const i of order) {
    const hs = world.houses[i];
    const lv = Math.min(5, Math.max(1, Math.round(hs.level)));
    const tx0 = Math.floor(hs.x), tz0 = Math.floor(hs.z);
    if (tx0 < 0 || tz0 < 0 || tx0 >= size || tz0 >= size) continue;
    const level = h[tz0 * n + tx0];
    const own = tz0 * size + tx0;
    const yaw = yawOf(hs.id);
    const cs = Math.round(Math.cos(yaw)), sn = Math.round(Math.sin(yaw));
    const toW = (lx: number, lz: number): [number, number] => [hs.x + lx * cs + lz * sn, hs.z - lx * sn + lz * cs];
    const swap = sn !== 0;

    const landOk = (x0: number, z0: number, x1: number, z1: number): boolean => {
      for (let tz = Math.floor(z0); tz <= Math.floor(z1 - 1e-6); tz++) {
        for (let tx = Math.floor(x0); tx <= Math.floor(x1 - 1e-6); tx++) {
          if (tx < 0 || tz < 0 || tx >= size || tz >= size) return false;
          const k = tz * size + tx;
          if (k !== own && houseTile.has(k)) return false;
          if (swamp.has(k) || !t.isFlat(tx, tz) || h[tz * n + tx] !== level) return false;
        }
      }
      return true;
    };
    const tryPlace = (kind: StaticKind, lx: number, lz: number, rot: number): [number, number] | null => {
      const [wx, wz] = toW(lx, lz);
      let [hx, hz] = FOOT[kind];
      if (swap) [hx, hz] = [hz, hx];
      const x0 = wx - hx, x1 = wx + hx, z0 = wz - hz, z1 = wz + hz;
      if (!landOk(x0, z0, x1, z1)) return null;
      if (!cells(x0, z0, x1, z1, (c) => claimed[c] === 0)) return null;
      claim(x0, z0, x1, z1);
      out.props.push({ kind, x: wx, z: wz, rot: yaw + rot, tribe: hs.tribe });
      return [wx, wz];
    };

    let slotN = 0;
    for (const slot of SLOTS[lv - 1]) {
      slotN++;
      let placed = 0;
      const max = slot.max ?? 1;
      for (const [lx, lz] of slot.at) {
        if (placed >= max) break;
        const r = hashI(hs.id, slotN * 31 + placed);
        let kind: StaticKind;
        if (slot.kind === 'field') kind = r < 0.5 ? 'fieldGreen' : 'fieldGold';
        else if (slot.kind === 'penSheep' || slot.kind === 'penCow') kind = 'pen';
        else if (slot.kind === 'landmark') kind = r < 0.55 ? 'windmill' : 'watchtower';
        else kind = slot.kind;
        // Small props get a little jitter in rotation; big ones stay grid-aligned.
        const rot = (slot.rot ?? 0) + (FOOT[kind][0] < 0.2 ? (r - 0.5) * 0.8 : 0);
        const at = tryPlace(kind, lx, lz, rot);
        if (!at) continue;
        placed++;
        if (slot.kind === 'penSheep' || slot.kind === 'penCow') {
          const cow = slot.kind === 'penCow';
          const num = cow ? 2 : 3;
          for (let a = 0; a < num; a++) {
            const ph = hashI(hs.id * 13 + a, slotN);
            out.animals.push({ kind: cow ? 'cow' : 'sheep', cx: at[0], cz: at[1], rx: 0.24, rz: 0.24, phase: ph * 100 });
          }
          if (cow) out.animals.push({ kind: 'sheep', cx: at[0], cz: at[1], rx: 0.26, rz: 0.26, phase: hashI(hs.id, 99) * 100 });
        }
      }
    }

    // Chore-walking villagers: each path end must be on the house's flat land.
    CHORES[lv - 1].forEach(([ax, az, bx, bz], ci) => {
      const [wax, waz] = toW(ax, az), [wbx, wbz] = toW(bx, bz);
      const okAt = (x: number, z: number): boolean => landOk(x - 0.01, z - 0.01, x + 0.01, z + 0.01);
      if (!okAt(wax, waz) || !okAt(wbx, wbz)) return;
      const r = hashI(hs.id, 500 + ci);
      out.villagers.push({
        ax: wax, az: waz, bx: wbx, bz: wbz, lookX: hs.x, lookZ: hs.z,
        speed: 0.22 + 0.1 * r, pause: 1.5 + 3 * hashI(hs.id, 600 + ci), phase: r, tribe: hs.tribe, variant: (hs.id + ci) % 2,
      });
    });
  }
  return out;
}

/** True if the world point lies in (or within `margin` tiles of) a claimed settlement cell. */
export function isClaimed(layout: SettlementLayout, x: number, z: number, margin = 0): boolean {
  const R = CLAIM_RES, G = layout.size * R;
  const m = Math.ceil(margin * R);
  const ci = Math.floor(x * R), cj = Math.floor(z * R);
  for (let j = cj - m; j <= cj + m; j++) {
    if (j < 0 || j >= G) continue;
    for (let i = ci - m; i <= ci + m; i++) {
      if (i < 0 || i >= G) continue;
      if (layout.claimed[j * G + i]) return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Prop models (design units; built with scale PS). Origin on the ground at the footprint centre.
// ---------------------------------------------------------------------------------------------

function field(gold: boolean): THREE.BufferGeometry {
  const k = new Kit();
  const S = 0.54; // 0.86 world
  k.box(S, 0.014, S, 0, -0.004, 0, C.soil, { mat: MAT.SOIL }, 0, 0.006);
  const rows = 6;
  for (let r = 0; r < rows; r++) {
    const z = -S / 2 + 0.045 + (r * (S - 0.09)) / (rows - 1);
    // Furrow ridge of darker earth under each row.
    k.box(S - 0.04, 0.012, 0.04, 0, 0.006, z, '#5a3c26', { mat: MAT.SOIL }, 0, 0.005);
    if (gold) {
      // Wheat: a dense golden hedge per row with seed-head bumps on top.
      k.box(S - 0.05, 0.075, 0.05, 0, 0.012, z, (r % 2 ? '#d8b048' : '#e2c05a'), { mat: MAT.THATCH }, 0, 0.018);
      for (let i = 0; i < 10; i++) {
        const x = -S / 2 + 0.04 + (i * (S - 0.08)) / 9;
        k.sphere(0.017, x, 0.086, z + ((i % 2) - 0.5) * 0.012, '#eccb6a', { mat: MAT.THATCH }, 5, 3, 0.8);
      }
    } else {
      // Leafy crops (cabbages, beans) as rounded plants along the row.
      const cnt = 9;
      for (let i = 0; i < cnt; i++) {
        const x = -S / 2 + 0.035 + (i * (S - 0.07)) / (cnt - 1);
        const v = (i * 7 + r * 3) % 5;
        const g = new THREE.IcosahedronGeometry(0.022 + v * 0.0015, 1);
        g.scale(1, 0.75, 1);
        k.add(g, v < 2 ? '#2f6420' : v < 4 ? '#3f7a2a' : '#5a923a', [x, 0.026, z], [0, i, 0], { mat: MAT.PLAIN });
      }
    }
  }
  return k.build(PS, 0.05);
}

function haystack(): THREE.BufferGeometry {
  const k = new Kit();
  const prof = [[0.0, 0], [0.085, 0], [0.09, 0.04], [0.08, 0.09], [0.055, 0.135], [0.02, 0.16], [0, 0.165]].map(([r, y]) => new THREE.Vector2(r, y));
  k.add(new THREE.LatheGeometry(prof, 14), C.hay, [0, 0, 0], [0, 0, 0], { mat: MAT.THATCH, pat: 'cyl' });
  k.cyl(0.008, 0.008, 0.06, 5, 0, 0.14, 0, C.timber, { mat: MAT.WOOD });
  k.cyl(0.092, 0.092, 0.01, 14, 0, 0.05, 0, '#b08a40', { mat: MAT.THATCH });
  // A loose bale and a pitchfork.
  k.box(0.06, 0.035, 0.04, 0.08, 0, 0.07, '#cfa850', { mat: MAT.THATCH }, 0.5, 0.01);
  k.boxAt(0.005, 0.15, 0.005, [-0.085, 0.07, 0.03], [0, 0, 0.35], C.timberLight, { mat: MAT.WOOD });
  return k.build(PS, 0.04);
}

function woodpileProp(): THREE.BufferGeometry {
  const k = new Kit();
  woodpile(k, 0, 0, 0, Math.PI / 2, 6, 4);
  k.cyl(0.024, 0.028, 0.035, 9, 0.1, 0, 0.02, '#8a6440', { mat: MAT.WOOD });
  return k.build(PS, 0.03);
}

function barrels(): THREE.BufferGeometry {
  const k = new Kit();
  barrel(k, -0.03, 0, -0.02);
  barrel(k, 0.04, 0, -0.03, 0.032, 0.075);
  barrel(k, 0.0, 0, 0.05, 0.03, 0.07);
  crate(k, 0.055, 0, 0.05, 0.05, 0.3);
  k.box(0.04, 0.025, 0.03, -0.06, 0, 0.05, '#c8b08a', { mat: MAT.CLOTH }, 0.2, 0.01); // sack
  return k.build(PS, 0.03);
}

function well(): THREE.BufferGeometry {
  const k = new Kit();
  k.cyl(0.07, 0.075, 0.07, 14, 0, 0, 0, C.stone, { mat: MAT.STONE });
  k.cyl(0.078, 0.078, 0.014, 14, 0, 0.07, 0, C.stoneDark, { mat: MAT.STONE });
  k.cyl(0.056, 0.056, 0.004, 14, 0, 0.066, 0, '#2a4a58', { mat: MAT.GLASS });
  for (const s of [-1, 1]) k.box(0.014, 0.17, 0.014, s * 0.065, 0.06, 0, C.timber, { mat: MAT.WOOD });
  k.log(0.006, 0.15, 0, 0.18, 0, 0, C.timberLight);
  gableRoof(k, 0, 0.22, 0, 0.13, 0.17, 0.07, { color: C.shingle, mat: MAT.SHINGLE, overhang: 0.02, thick: 0.014, trimColor: C.timber, fill: C.timber, fillMat: MAT.WOOD });
  k.cyl(0.016, 0.014, 0.025, 8, 0, 0.11, 0, C.timberLight, { mat: MAT.PLANK });
  k.cyl(0.001, 0.001, 0.06, 3, 0, 0.13, 0, C.rope, { mat: MAT.PLAIN });
  return k.build(PS, 0.04);
}

function cart(): THREE.BufferGeometry {
  const k = new Kit();
  k.box(0.18, 0.018, 0.1, 0, 0.055, 0, '#8a6440', { mat: MAT.PLANK }, 0, 0.004);
  for (const s of [-1, 1]) {
    k.box(0.18, 0.035, 0.008, 0, 0.073, s * 0.05, '#7a5636', { mat: MAT.PLANK });
    const wheel = new THREE.CylinderGeometry(0.048, 0.048, 0.012, 14).rotateX(Math.PI / 2);
    k.add(wheel, C.timber, [0.01, 0.048, s * 0.062], [0, 0, 0], { mat: MAT.WOOD });
    const tire = new THREE.TorusGeometry(0.047, 0.005, 4, 16);
    k.add(tire, C.iron, [0.01, 0.048, s * 0.069], [0, 0, 0], { mat: MAT.METAL });
  }
  for (const s of [-1, 1]) k.boxAt(0.14, 0.01, 0.01, [0.15, 0.04, s * 0.035], [0, 0, 0.25], C.timber, { mat: MAT.WOOD });
  k.box(0.15, 0.05, 0.085, -0.005, 0.072, 0, C.hay, { mat: MAT.THATCH }, 0, 0.02);
  k.box(0.05, 0.035, 0.04, 0.03, 0.115, 0.01, '#c8b08a', { mat: MAT.CLOTH }, 0.3, 0.012);
  return k.build(PS, 0.03);
}

function pen(): THREE.BufferGeometry {
  const k = new Kit();
  const S = 0.27; // half side, 0.86 world full side
  fence(k, -S, -S, S, -S, 0, 6);
  fence(k, -S, S, -0.07, S, 0, 3);
  fence(k, 0.07, S, S, S, 0, 3);
  fence(k, -S, -S, -S, S, 0, 6);
  fence(k, S, -S, S, S, 0, 6);
  // Trough and trampled straw.
  k.box(0.1, 0.03, 0.035, 0.15, 0, -0.2, '#7a5636', { mat: MAT.PLANK }, 0, 0.005);
  k.box(0.085, 0.004, 0.024, 0.15, 0.028, -0.2, '#5a7a88', { mat: MAT.GLASS });
  k.box(0.08, 0.04, 0.06, -0.18, 0, -0.18, C.hay, { mat: MAT.THATCH }, 0.3, 0.018);
  return k.build(PS, 0.03);
}

function watchtower(): THREE.BufferGeometry {
  const k = new Kit();
  const H = 0.52, b = 0.085, tp = 0.065;
  k.box(b * 2 + 0.04, 0.02, b * 2 + 0.04, 0, 0, 0, C.stoneDark, { mat: MAT.STONE }, 0, 0.008);
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const lean = Math.atan2(b - tp, H);
    k.boxAt(0.02, H + 0.02, 0.02, [sx * (b + tp) / 2, H / 2, sz * (b + tp) / 2], [-sz * lean, 0, sx * lean], C.timber, { mat: MAT.WOOD });
  }
  // Cross braces on each face.
  for (let f = 0; f < 4; f++) {
    const a = (f / 4) * Math.PI * 2;
    for (const [y, w] of [[0.14, 0.15], [0.34, 0.13]] as const) {
      for (const s of [-1, 1]) {
        k.boxAt(w * 1.25, 0.01, 0.008, [Math.sin(a) * (b * 0.92), y, Math.cos(a) * (b * 0.92)], [0, a, s * 0.75], '#6a4a2e', { mat: MAT.WOOD });
      }
    }
  }
  // Platform, railing, roof, ladder and flag.
  k.box(0.2, 0.018, 0.2, 0, H, 0, '#8a6440', { mat: MAT.PLANK }, 0, 0.004);
  for (let f = 0; f < 4; f++) {
    const a = (f / 4) * Math.PI * 2;
    k.boxAt(0.2, 0.05, 0.01, [Math.sin(a) * 0.095, H + 0.045, Math.cos(a) * 0.095], [0, a, 0], '#7a5636', { mat: MAT.PLANK });
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) k.box(0.012, 0.13, 0.012, sx * 0.09, H, sz * 0.09, C.timber, { mat: MAT.WOOD });
  const roof = new THREE.ConeGeometry(0.16, 0.12, 4, 1, true).rotateY(Math.PI / 4);
  roof.translate(0, 0.06, 0);
  k.add(roof, C.shingle, [0, H + 0.13, 0], [0, 0, 0], { mat: MAT.SHINGLE, pat: 'cyl' });
  flag(k, 0, H + 0.24, 0, 0.12, 0.09, 0.055);
  for (const s of [-1, 1]) k.boxAt(0.008, H + 0.04, 0.008, [s * 0.025, H / 2, b + 0.04], [-0.1, 0, 0], C.timberLight, { mat: MAT.WOOD });
  for (let i = 0; i < 8; i++) k.boxAt(0.05, 0.006, 0.006, [0, 0.05 + i * 0.065, b + 0.045 - i * 0.0065], [0, 0, 0], C.timberLight, { mat: MAT.WOOD });
  return k.build(PS, 0.04);
}

function windmill(): THREE.BufferGeometry {
  const k = new Kit();
  k.cyl(0.1, 0.12, 0.05, 14, 0, 0, 0, C.stoneDark, { mat: MAT.STONE });
  k.cyl(0.085, 0.105, 0.34, 14, 0, 0.05, 0, C.plaster, { mat: MAT.PLASTER });
  // Timber bands and a door.
  for (const y of [0.16, 0.3]) k.cyl(0.098 - (y - 0.05) * 0.06, 0.1 - (y - 0.05) * 0.06, 0.012, 14, 0, y, 0, C.timber, { mat: MAT.WOOD });
  k.box(0.05, 0.1, 0.01, 0, 0.05, 0.1, C.door, { mat: MAT.PLANK });
  k.box(0.07, 0.012, 0.03, 0, 0.15, 0.105, C.timber, { mat: MAT.WOOD });
  // Cap: thatched cone with a hub housing at the front.
  k.cyl(0.1, 0.095, 0.02, 14, 0, 0.39, 0, C.timber, { mat: MAT.WOOD });
  k.cone(0.11, 0.14, 14, 0, 0.405, 0, C.thatch, { mat: MAT.THATCH });
  k.box(0.04, 0.05, 0.06, 0, 0.4, 0.09, C.timber, { mat: MAT.WOOD }, 0, 0.006);
  k.cyl(0.016, 0.016, 0.03, 8, 0, 0.43, 0.13, C.iron, { mat: MAT.METAL }, [Math.PI / 2, 0, 0]);
  windowAt(k, 0.0, 0.27, 0.098);
  flag(k, 0, 0.54, 0, 0.08, 0.06, 0.04);
  // Sacks by the door.
  k.box(0.035, 0.04, 0.03, 0.06, 0, 0.12, '#c8b08a', { mat: MAT.CLOTH }, 0.3, 0.012);
  k.box(0.035, 0.035, 0.03, 0.1, 0, 0.1, '#bca27a', { mat: MAT.CLOTH }, 0.8, 0.012);
  return k.build(PS, 0.04);
}
function windowAt(k: Kit, x: number, y: number, z: number): void {
  k.boxAt(0.03, 0.035, 0.01, [x, y, z], [0, 0, 0], C.timber, { mat: MAT.WOOD });
  k.boxAt(0.022, 0.027, 0.004, [x, y, z + 0.006], [0, 0, 0], C.glass, { mat: MAT.GLASS });
}

/** Windmill hub height and forward offset (world units), sails rotate about local Z there. */
const MILL_HUB: [number, number] = [0.43 * PS, 0.15 * PS];

function sails(): THREE.BufferGeometry {
  const k = new Kit();
  const L = 0.26;
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const ca = Math.cos(a), sa = Math.sin(a);
    const rz = a - Math.PI / 2; // local +Y of a part points along the arm
    k.boxAt(0.012, L, 0.01, [ca * L / 2, sa * L / 2, 0], [0, 0, rz], C.timber, { mat: MAT.WOOD });
    // Lattice frame + cloth on one side of the stock.
    const ox = -sa * 0.028, oy = ca * 0.028;
    k.boxAt(0.05, L * 0.72, 0.004, [ca * L * 0.6 + ox, sa * L * 0.6 + oy, -0.006], [0, 0, rz], C.canvas, { mat: MAT.CLOTH });
    for (let j = 0; j < 5; j++) {
      const d = L * (0.26 + j * 0.17);
      k.boxAt(0.058, 0.005, 0.006, [ca * d + ox, sa * d + oy, 0.002], [0, 0, rz], C.timberLight, { mat: MAT.WOOD });
    }
  }
  k.cyl(0.02, 0.02, 0.02, 8, 0, 0, -0.01, C.timber, { mat: MAT.WOOD }, [Math.PI / 2, 0, 0]);
  return k.build(PS, 0);
}

function bannerPole(): THREE.BufferGeometry {
  const k = new Kit();
  k.cyl(0.008, 0.01, 0.42, 6, 0, 0, 0, C.timber, { mat: MAT.WOOD });
  k.sphere(0.013, 0, 0.43, 0, '#e8c060', { mat: MAT.METAL }, 8, 6);
  k.boxAt(0.1, 0.01, 0.01, [0, 0.39, 0.016], [0, 0, 0], C.timber, { mat: MAT.WOOD });
  banner(k, 0, 0.39, 0.016, 0, 0.08, 0.2);
  k.cyl(0.02, 0.025, 0.02, 8, 0, 0, 0, C.stoneDark, { mat: MAT.STONE });
  return k.build(PS, 0.03);
}

function sheep(): THREE.BufferGeometry {
  const k = new Kit();
  for (const [x, z] of [[-0.022, -0.016], [0.022, -0.016], [-0.022, 0.018], [0.022, 0.018]]) k.box(0.01, 0.04, 0.01, x * 0.9, 0, z * 1.4, '#2a2420', { mat: MAT.PLAIN });
  for (const [x, y, z, r] of [[0, 0.06, 0, 0.042], [0, 0.065, 0.025, 0.033], [0, 0.064, -0.026, 0.034], [0.018, 0.07, 0, 0.03], [-0.018, 0.07, 0, 0.03]] as const) {
    k.sphere(r, x, y, z, C.wool, { mat: MAT.WOOL }, 10, 7, 0.9);
  }
  k.sphere(0.02, 0, 0.068, 0.062, '#2e2622', { mat: MAT.PLAIN }, 8, 6, 1.1);
  for (const s of [-1, 1]) k.boxAt(0.016, 0.007, 0.01, [s * 0.02, 0.075, 0.058], [0, 0, s * 0.4], '#2e2622', { mat: MAT.PLAIN });
  return k.build(PS, 0.02);
}

function cow(): THREE.BufferGeometry {
  const k = new Kit();
  const body = '#8a5432', patch = '#efe6d8';
  for (const [x, z] of [[-0.026, -0.045], [0.026, -0.045], [-0.026, 0.045], [0.026, 0.045]]) k.box(0.016, 0.06, 0.016, x, 0, z, '#5a3820', { mat: MAT.PLAIN }, 0, 0.004);
  k.box(0.07, 0.06, 0.13, 0, 0.055, 0, body, { mat: MAT.PLAIN }, 0, 0.022);
  k.box(0.072, 0.04, 0.04, 0, 0.07, -0.02, patch, { mat: MAT.PLAIN }, 0, 0.014);
  k.box(0.04, 0.045, 0.05, 0, 0.075, 0.075, body, { mat: MAT.PLAIN }, 0.2, 0.012);
  k.box(0.034, 0.024, 0.02, 0, 0.065, 0.1, '#d8b0a0', { mat: MAT.PLAIN }, 0, 0.007);
  for (const s of [-1, 1]) {
    k.boxAt(0.024, 0.006, 0.006, [s * 0.026, 0.104, 0.07], [0, 0, s * 0.5], '#e8dcc0', { mat: MAT.PLAIN });
    k.boxAt(0.016, 0.01, 0.006, [s * 0.026, 0.09, 0.065], [0, 0, -s * 0.3], body, { mat: MAT.PLAIN });
  }
  k.boxAt(0.006, 0.05, 0.006, [0, 0.06, -0.068], [0.3, 0, 0], body, { mat: MAT.PLAIN });
  return k.build(PS, 0.02);
}

// ---------------------------------------------------------------------------------------------
// Layer
// ---------------------------------------------------------------------------------------------

export interface PropsLayer {
  /**
   * Re-lays out when houses/terrain/swamps changed; animates animals and sails every call.
   * Pass `dirty` when driven by sim events to skip per-frame state hashing.
   * Returns true if the static (shadow-casting) props were rebuilt.
   */
  update(world: LayoutWorld, time: number, ground: (x: number, z: number) => number, dirty?: boolean): boolean;
  /** Per frame: chunk culling by distance. Returns true if shadow casters changed. */
  updateView(cameraPos: THREE.Vector3): boolean;
  /** Fields, animals, fences, mills... on/off (chore villagers stay). */
  setEnabled(on: boolean): void;
  /** Chore villagers of the current layout (drawn by the entity layer with the walker meshes). */
  readonly villagers: readonly VillagerSlot[];
  /** Static props of the current layout (the entity layer puts contact-shadow skirts under them). */
  readonly placements: readonly PropPlacement[];
  /** Whether props are drawn (setEnabled). */
  readonly enabled: boolean;
  dispose(): void;
}

const CAP_KIND: Record<StaticKind, number> = {
  fieldGreen: 768,
  fieldGold: 768,
  haystack: 384,
  woodpile: 384,
  barrels: 384,
  well: 192,
  cart: 384,
  pen: 256,
  bannerPole: 256,
  watchtower: 256,
  windmill: 256,
};
const CAP_ANIMALS = 768;
const CAP_SAILS = 128;

const FIELD_KINDS: readonly StaticKind[] = ['fieldGreen', 'fieldGold'];
const SMALL_KINDS: readonly StaticKind[] = ['haystack', 'woodpile', 'barrels', 'well', 'cart', 'pen', 'bannerPole'];
const TALL_KINDS: readonly StaticKind[] = ['watchtower', 'windmill'];

interface PropBucket {
  kind: StaticKind;
  mesh: THREE.InstancedMesh;
  geo: THREE.BufferGeometry;
  cap: number;
  count: number;
}

interface PropGroup {
  group: THREE.Group;
  buckets: PropBucket[];
}

function makePropGroup(
  scene: THREE.Scene,
  name: string,
  kinds: readonly StaticKind[],
  builders: Record<StaticKind, () => THREE.BufferGeometry>,
  material: THREE.Material,
  castShadow: boolean,
): PropGroup {
  const group = new THREE.Group();
  group.name = name;
  scene.add(group);
  const buckets: PropBucket[] = [];
  for (const kind of kinds) {
    const geo = builders[kind]();
    const cap = CAP_KIND[kind];
    const mesh = new THREE.InstancedMesh(geo, material, cap);
    mesh.name = `props-${kind}`;
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;
    mesh.count = 0;
    mesh.visible = false;
    mesh.setColorAt(0, TRIBE_COLORS[0]);
    group.add(mesh);
    buckets.push({ kind, mesh, geo, cap, count: 0 });
  }
  return { group, buckets };
}

export function createPropsLayer(
  scene: THREE.Scene,
  batchMaterial: THREE.Material,
  instancedMaterial: THREE.Material = batchMaterial,
): PropsLayer {
  const builders: Record<StaticKind, () => THREE.BufferGeometry> = {
    fieldGreen: () => field(false), fieldGold: () => field(true), haystack, woodpile: woodpileProp, barrels, well, cart, pen,
    watchtower, windmill, bannerPole,
  };
  const geos: THREE.BufferGeometry[] = [];
  const chunked = (name: string, geo: THREE.BufferGeometry, castShadow: boolean, dynamic: boolean): ChunkedInstances => {
    geos.push(geo);
    return new ChunkedInstances(scene, { name, geometry: geo, material: instancedMaterial, chunk: 32, castShadow, dynamic, maxDistance: dynamic ? 120 : Infinity });
  };
  // Per-kind frustum-culled InstancedMeshes grouped under props-field / props-small / props-tall
  // (avoids BatchedMesh draw-call expansion on WebGPU and keeps reflection-cull group names intact).
  const fieldGroup = makePropGroup(scene, 'props-field', FIELD_KINDS, builders, instancedMaterial, false);
  const smallGroup = makePropGroup(scene, 'props-small', SMALL_KINDS, builders, instancedMaterial, true);
  const tallGroup = makePropGroup(scene, 'props-tall', TALL_KINDS, builders, instancedMaterial, true);
  const groups = [fieldGroup, smallGroup, tallGroup];
  const bucketOf = {} as Record<StaticKind, PropBucket>;
  for (const g of groups) for (const b of g.buckets) bucketOf[b.kind] = b;

  // Animals move every frame; casting would force a shadow-map update per frame.
  const sheepLayer = chunked('props-sheep', sheep(), false, true);
  const cowLayer = chunked('props-cow', cow(), false, true);
  const sailGeo = sails();
  const sailMesh = new THREE.InstancedMesh(sailGeo, instancedMaterial, CAP_SAILS);
  sailMesh.name = 'props-sails';
  sailMesh.castShadow = false;
  sailMesh.receiveShadow = true;
  sailMesh.frustumCulled = false;
  sailMesh.count = 0;
  sailMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  sailMesh.setColorAt(0, TRIBE_COLORS[0]);
  scene.add(sailMesh);
  const allLayers = [sheepLayer, cowLayer];
  let enabled = true;
  let size = -1;

  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const q2 = new THREE.Quaternion();
  const p = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  const up = new THREE.Vector3(0, 1, 0);
  const fwd = new THREE.Vector3(0, 0, 1);
  let layout: SettlementLayout | null = null;
  let key = -1;
  const mills: { x: number; z: number; rot: number; y: number }[] = [];
  const animalY = new Float32Array(CAP_ANIMALS * 2);
  const animalYaw = new Float32Array(CAP_ANIMALS * 2);
  const villagers: VillagerSlot[] = [];

  function stateKey(world: LayoutWorld): number {
    let k = Math.imul(world.houses.length + 1, 2654435761) ^ (world.swamps?.length ?? 0);
    for (const hs of world.houses) k = Math.imul(k ^ (hs.id * 31 + Math.floor(hs.x) * 73856093 + Math.floor(hs.z) * 19349663 + hs.level * 83492791 + hs.tribe), 16777619);
    for (const s of world.swamps ?? []) k = Math.imul(k ^ (s.x * 2654435761 + s.z * 97), 16777619);
    const hh = world.terrain.heights;
    for (let i = 0; i < hh.length; i++) k = Math.imul(k ^ (hh[i] * 8 + i), 16777619);
    return k >>> 0;
  }

  function rebuild(world: LayoutWorld, ground: (x: number, z: number) => number): void {
    layout = layoutSettlements(world);
    if (world.terrain.size !== size) {
      size = world.terrain.size;
      for (const l of allLayers) l.setMapSize(size);
    }
    for (const g of groups) for (const b of g.buckets) b.count = 0;
    mills.length = 0;
    for (const pr of layout.props) {
      const b = bucketOf[pr.kind];
      if (!b || b.count >= b.cap) continue;
      const y = ground(pr.x, pr.z);
      p.set(pr.x, y, pr.z);
      q.setFromAxisAngle(up, pr.rot);
      m4.compose(p, q, one);
      b.mesh.setMatrixAt(b.count, m4);
      b.mesh.setColorAt(b.count, TRIBE_COLORS[pr.tribe]);
      b.count++;
      if (pr.kind === 'windmill' && mills.length < CAP_SAILS) mills.push({ x: pr.x, z: pr.z, rot: pr.rot, y });
    }
    for (const g of groups) {
      for (const b of g.buckets) {
        b.mesh.count = b.count;
        b.mesh.visible = enabled && b.count > 0;
        if (b.count > 0) {
          b.mesh.instanceMatrix.needsUpdate = true;
          if (b.mesh.instanceColor) b.mesh.instanceColor.needsUpdate = true;
          b.mesh.computeBoundingSphere();
        }
      }
    }
    villagers.length = 0;
    for (const v of layout.villagers) villagers.push(v);
  }

  function animate(time: number, ground: (x: number, z: number) => number): void {
    if (!layout || !enabled) return;
    let ns = 0, nc = 0;
    const an = layout.animals;
    sheepLayer.begin();
    cowLayer.begin();
    for (let i = 0; i < an.length; i++) {
      const a = an[i];
      const layer = a.kind === 'sheep' ? sheepLayer : cowLayer;
      const idx = a.kind === 'sheep' ? ns : nc;
      if (idx >= CAP_ANIMALS) continue;
      if (a.kind === 'sheep') ns++;
      else nc++;
      // Slow grazing drift: a lissajous path inside the pen, facing the direction of travel.
      const sp = a.kind === 'sheep' ? 0.05 : 0.035;
      const t = time * sp + a.phase;
      const x = a.cx + Math.sin(t * 1.3) * a.rx * 0.8;
      const z = a.cz + Math.sin(t * 0.9 + 1.7) * a.rz * 0.8;
      const vx = Math.cos(t * 1.3) * 1.3 * a.rx, vz = Math.cos(t * 0.9 + 1.7) * 0.9 * a.rz;
      const slot = i % (CAP_ANIMALS * 2);
      const target = Math.atan2(vx, vz);
      let yaw = animalYaw[slot];
      let d = target - yaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      yaw += d * 0.05;
      animalYaw[slot] = yaw;
      // Grazing nod: dip slightly while "eating".
      const nod = Math.max(0, Math.sin(time * 0.7 + a.phase * 3)) * 0.004;
      animalY[slot] = ground(x, z) - nod;
      p.set(x, animalY[slot], z);
      q.setFromAxisAngle(up, yaw);
      m4.compose(p, q, one);
      layer.push(m4.elements, TRIBE_COLORS[0]);
    }
    sheepLayer.end();
    cowLayer.end();
    for (let i = 0; i < mills.length; i++) {
      const m = mills[i];
      const c = Math.cos(m.rot), s = Math.sin(m.rot);
      p.set(m.x + s * MILL_HUB[1], m.y + MILL_HUB[0], m.z + c * MILL_HUB[1]);
      q.setFromAxisAngle(up, m.rot);
      q2.setFromAxisAngle(fwd, time * 0.9 + i * 1.3);
      q.multiply(q2);
      m4.compose(p, q, one);
      sailMesh.setMatrixAt(i, m4);
    }
    sailMesh.count = mills.length;
    const im = sailMesh.instanceMatrix;
    im.clearUpdateRanges();
    im.addUpdateRange(0, mills.length * 16);
    im.needsUpdate = mills.length > 0;
  }

  return {
    villagers,
    get placements() { return layout?.props ?? []; },
    get enabled() { return enabled; },
    update(world, time, ground, dirty) {
      let rebuilt = false;
      if (dirty !== undefined) {
        if (dirty || key === -1) {
          key = 0;
          rebuild(world, ground);
          rebuilt = true;
        }
      } else {
        const k = stateKey(world);
        if (k !== key) {
          key = k;
          rebuild(world, ground);
          rebuilt = true;
        }
      }
      animate(time, ground);
      return rebuilt && enabled;
    },
    updateView(cam) {
      let changed = false;
      for (const l of allLayers) if (l.updateView(cam)) changed = true;
      return changed;
    },
    setEnabled(on) {
      if (on === enabled) return;
      enabled = on;
      for (const l of allLayers) l.setEnabled(on);
      for (const g of groups) for (const b of g.buckets) b.mesh.visible = on && b.count > 0;
      sailMesh.visible = on;
      key = -1; // shadow casters changed; also re-sync after being off
    },
    dispose() {
      for (const l of allLayers) l.dispose();
      for (const g of groups) {
        scene.remove(g.group);
        for (const b of g.buckets) {
          b.mesh.dispose();
          b.geo.dispose();
        }
      }
      for (const g of geos) g.dispose();
      scene.remove(sailMesh);
      sailGeo.dispose();
      sailMesh.dispose();
    },
  };
}
