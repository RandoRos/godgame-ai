import * as THREE from 'three';
import { MeshBasicNodeMaterial, MeshStandardNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, uniform, attribute, uv, vec2, vec3, vec4, float, floor, fract, dot, mix, smoothstep,
  clamp, sin, cos, max, length, positionLocal,
} from 'three/tsl';
import { FLOW_DIRS } from '../sim/hydrology';
import { isWaterTile } from '../sim/terrain';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState } from '../sim/types';
import { createRiverPropsLayer } from './riverProps';
import type { RiverPropPlacement, WaterwheelSlot } from './riverProps';
import { groundY } from './terrainMesh';

export interface RiverLayer {
  mesh: THREE.Mesh;
  /** Rebuilds river ribbons, waterfall mist & riverside props when hydrology/houses/roads change. */
  update(world: WorldState, timeSec: number): void;
  /** Advances flow, waterfall mist & spinning waterwheels every render frame. */
  animate(timeSec: number): void;
  /** Bumped on every rebuild (river props cast shadows). */
  readonly version: number;
  dispose(): void;
}

/** Level 2+ houses within this Chebyshev distance of a river tile can get a watermill (<= 3.6 from the stream). */
const MILL_REACH = 5;
/** Any house within this distance of a river tile can block a mill spot (< 1.1 from a bank ~0.7 off the stream). */
const BLOCK_REACH = 3;
/** Tiles within this distance of a river tile can affect bridge placement (road checks). */
const BRIDGE_REACH = 2;
/**
 * Min seconds between rebuilds caused only by roads/houses (bridges, mills). Road wear near the
 * 40/50 bands flips back and forth as villagers come and go; hydrology changes rebuild at once.
 */
const RIVER_DETAIL_INTERVAL = 1;

/**
 * Tiles near rivers, by reach: `bridge` lists tiles within BRIDGE_REACH of a flowing tile, `mill`
 * flags tiles within MILL_REACH. Recomputed only when hydrology changes.
 */
export interface RiverReach { bridge: Int32Array; mill: Uint8Array; block: Uint8Array; size: number }

export function riverReach(flow: ArrayLike<number>, size: number): RiverReach {
  const mark = (r: number): Uint8Array => {
    const m = new Uint8Array(size * size);
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        if (!(flow[z * size + x]! > 0)) continue;
        for (let dz = -r; dz <= r; dz++) {
          const zz = z + dz;
          if (zz < 0 || zz >= size) continue;
          for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx;
            if (xx >= 0 && xx < size) m[zz * size + xx] = 1;
          }
        }
      }
    }
    return m;
  };
  const b = mark(BRIDGE_REACH);
  const list: number[] = [];
  for (let i = 0; i < b.length; i++) if (b[i]) list.push(i);
  return { bridge: Int32Array.from(list), mill: mark(MILL_REACH), block: mark(BLOCK_REACH), size };
}

/**
 * Hash of the non-hydrology inputs the river layer reads: road wear bands (40 / 50, used for
 * bridges) on tiles near rivers, level 2+ houses (position, tribe) that can get a watermill, and
 * houses close enough to block a mill spot. Forest growth, roads far from water and house
 * upgrades beyond level 2 don't change it, so they don't rebuild rivers.
 */
export function riverDetailKey(
  reach: RiverReach,
  roads: ArrayLike<number>,
  houses: readonly { x: number; z: number; level: number; tribe?: number }[],
): number {
  let k = 2166136261;
  const b = reach.bridge;
  for (let j = 0; j < b.length; j++) {
    const r = roads[b[j]!]!;
    const band = r >= 50 ? 2 : r >= 40 ? 1 : 0;
    if (band) k = Math.imul(k ^ (b[j]! * 4 + band), 16777619);
  }
  const size = reach.size;
  for (const h of houses) {
    const tx = Math.floor(h.x), tz = Math.floor(h.z);
    if (tx < 0 || tz < 0 || tx >= size || tz >= size) continue;
    const ti = tz * size + tx;
    const mill = h.level >= 2 && reach.mill[ti];
    if (!mill && !reach.block[ti]) continue;
    k = Math.imul(k ^ Math.round(h.x * 64), 16777619);
    k = Math.imul(k ^ Math.round(h.z * 64), 16777619);
    k = Math.imul(k ^ (mill ? 977 + (h.tribe ?? 0) : 1), 16777619);
  }
  return k >>> 0;
}

const rHash = Fn(([p]: [Node<'vec2'>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
});

const rNoise = Fn(([p]: [Node<'vec2'>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  return mix(
    mix(rHash(i), rHash(i.add(vec2(1.0, 0.0))), u.x),
    mix(rHash(i.add(vec2(0.0, 1.0))), rHash(i.add(vec2(1.0, 1.0))), u.x),
    u.y,
  );
});

function hash1(x: number, z: number, seed: number): number {
  let h = Math.imul(Math.floor(x * 13) + 374761393, 668265263) ^ Math.imul(Math.floor(z * 13) + 1274126177, 2246822519) ^ Math.imul(seed, 3266489917);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

interface SplinePt {
  x: number;
  z: number;
  flow: number;
  isMouth: boolean;
}

/** Smooth a tile-center polyline with two Chaikin corner-cutting passes for organic plateau meanders. */
function smoothPolyline(pts: SplinePt[]): SplinePt[] {
  if (pts.length <= 2) return pts;
  let cur = pts;
  for (let pass = 0; pass < 2; pass++) {
    const next: SplinePt[] = [cur[0]!];
    for (let i = 0; i < cur.length - 1; i++) {
      const a = cur[i]!;
      const b = cur[i + 1]!;
      if (i > 0) {
        next.push({
          x: a.x * 0.75 + b.x * 0.25,
          z: a.z * 0.75 + b.z * 0.25,
          flow: a.flow * 0.75 + b.flow * 0.25,
          isMouth: false,
        });
      }
      if (i < cur.length - 2) {
        next.push({
          x: a.x * 0.25 + b.x * 0.75,
          z: a.z * 0.25 + b.z * 0.75,
          flow: a.flow * 0.25 + b.flow * 0.75,
          isMouth: false,
        });
      }
    }
    next.push(cur[cur.length - 1]!);
    cur = next;
  }
  return cur;
}

/** Resample a polyline to uniform spacing `step` (world units) for crisp cliff draping & continuous UVs. */
function resamplePolyline(pts: SplinePt[], step: number): SplinePt[] {
  if (pts.length < 2) return pts;
  const out: SplinePt[] = [pts[0]!];
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    const segLen = Math.hypot(b.x - a.x, b.z - a.z);
    if (segLen < 1e-4) continue;
    let d = step - acc;
    while (d <= segLen) {
      const t = d / segLen;
      out.push({
        x: a.x + (b.x - a.x) * t,
        z: a.z + (b.z - a.z) * t,
        flow: a.flow + (b.flow - a.flow) * t,
        isMouth: b.isMouth && t > 0.85,
      });
      d += step;
    }
    acc = segLen - (d - step);
  }
  const last = pts[pts.length - 1]!;
  const tail = out[out.length - 1]!;
  if (Math.hypot(last.x - tail.x, last.z - tail.z) > 0.04) out.push(last);
  else out[out.length - 1] = last;
  return out;
}

/**
 * Concept-art river system (WebGPU/TSL):
 * 01 | Mountain springheads (stone shrine, mossy boulders, emerald plunge basin)
 * 02 | Tiered cascades (3D arched waterfall curtains, white-water streaks, churning plunge foam & rising mist)
 * 03 | Plateau meanders (Chaikin-smoothed curves, glassy teal depth, caustics, lily pads & reeds)
 * 04 | Crossings & watermills (arched oak footbridges on roads, spinning riverside watermills near villages)
 * 05 | Estuary deltas (widening multi-channel braided outlets with coastal sandbars & reeds)
 */
export function createRiverLayer(scene: THREE.Scene): RiverLayer {
  const uTime = uniform(0);
  const aSteep = attribute('aSteep', 'float');
  const aFlow = attribute('aFlow', 'float');
  const aPool = attribute('aPool', 'float'); // 1 on spring/plunge pools (radial ripples), 0 on flowing ribbons

  // ---------------------------------------------------------------------------
  // 1. River & Waterfall TSL Shader
  // ---------------------------------------------------------------------------
  const riverShade = Fn(() => {
    const vUv = uv();
    const flowSpeed = float(1.1).add(aSteep.mul(2.8)).add(clamp(aFlow.mul(0.22), 0.0, 0.7));
    const flowV = vUv.y.sub(uTime.mul(flowSpeed));

    // Dual-layer scrolling water ripples & underwater caustic shimmer.
    const n1 = rNoise(vec2(vUv.x.mul(6.0), flowV.mul(3.4)));
    const n2 = rNoise(vec2(vUv.x.mul(13.0).add(3.7), flowV.mul(6.8).sub(uTime.mul(0.55))));
    const streak = rNoise(vec2(vUv.x.mul(16.0).sub(1.4), flowV.mul(2.2)));
    const ripple = n1.mul(0.55).add(n2.mul(0.45));

    // Bank feathering: smooth clear shallow edges -> deep emerald-teal center.
    const edgeDist = float(1.0).sub(vUv.x.sub(0.5).abs().mul(2.0)); // 0 at bank, 1 at center
    const bankMask = smoothstep(0.0, 0.26, edgeDist);
    const radialDist = length(vUv.sub(vec2(0.5, 0.5))).mul(2.0); // for spring/plunge pools
    const poolMask = float(1.0).sub(smoothstep(0.55, 1.0, radialDist));
    const mask = mix(bankMask, poolMask, aPool);
    const center = mix(sin(vUv.x.mul(3.14159)), float(1.0).sub(clamp(radialDist, 0.0, 1.0)), aPool);

    // Emerald-turquoise palette matching concept art (crystal shallows -> rich blue-teal center).
    const deepCol = vec3(0.055, 0.36, 0.49);
    const midCol = vec3(0.11, 0.54, 0.59);
    const shallowCol = vec3(0.24, 0.74, 0.72);
    const baseCol = mix(shallowCol, mix(midCol, deepCol, center), smoothstep(0.08, 0.75, center)).toVar();

    // Subtle sunlit caustic shimmer on calm plateaus.
    const caust = smoothstep(0.58, 0.92, ripple).mul(float(1.0).sub(aSteep.mul(0.7)));
    baseCol.addAssign(vec3(0.16, 0.3, 0.32).mul(caust));

    // Waterfall vertical rushing white-water strands + frothy curtain on steep cascades.
    const fallMask = smoothstep(0.2, 0.62, aSteep);
    const fallStrands = smoothstep(0.22, 0.78, streak.mul(0.75).add(n2.mul(0.4)).add(aSteep.mul(0.38)));
    const waterfallFoam = fallMask.mul(float(0.48).add(fallStrands.mul(0.52)));

    // Concentric animated white foam rings on springheads & waterfall plunge pools.
    const ringWave = sin(radialDist.mul(18.0).sub(uTime.mul(4.5))).mul(0.5).add(0.5);
    const poolFoam = aPool.mul(
      smoothstep(0.45, 0.92, ringWave.mul(0.65).add(n2.mul(0.5))).mul(smoothstep(0.0, 0.7, radialDist))
        .add(float(1.0).sub(smoothstep(0.0, 0.42, radialDist)).mul(0.75)),
    );

    // Gentle lacy froth along riverbanks & fast rapids.
    const bankFroth = float(1.0).sub(smoothstep(0.06, 0.28, edgeDist))
      .mul(smoothstep(0.48, 0.85, n2))
      .mul(float(0.35).add(aSteep.mul(0.45)))
      .mul(float(1.0).sub(aPool));

    const foam = clamp(max(max(waterfallFoam, poolFoam), bankFroth), 0.0, 1.0);
    const foamCol = vec3(0.92, 0.97, 0.99);
    const col = mix(baseCol, foamCol, foam);

    // Shallow clear edges let the wet darkened riverbed show through; waterfalls & foam are crisp white.
    const waterAlpha = mask.mul(float(0.62).add(center.mul(0.28)));
    const alpha = clamp(max(waterAlpha, foam.mul(mask).mul(0.96)), 0.0, 0.97);
    return vec4(col, alpha);
  })();

  const riverMat = new MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    roughness: 0.1,
    metalness: 0.06,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  riverMat.colorNode = riverShade.rgb;
  riverMat.opacityNode = riverShade.a;

  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), riverMat);
  mesh.name = 'rivers';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.raycast = () => {};
  mesh.visible = false;
  scene.add(mesh);

  // ---------------------------------------------------------------------------
  // 2. Animated Waterfall Plunge-Mist Plumes (1 draw call, pure TSL)
  // ---------------------------------------------------------------------------
  const aMistPhase = attribute('aPhase', 'float');
  const mistPos = Fn(() => {
    const cycle = fract(uTime.mul(0.45).add(aMistPhase));
    const lift = cycle.mul(0.38);
    const swayX = sin(uTime.mul(1.7).add(aMistPhase.mul(6.28))).mul(0.06).mul(cycle);
    const swayZ = cos(uTime.mul(1.4).add(aMistPhase.mul(9.1))).mul(0.06).mul(cycle);
    return positionLocal.add(vec3(swayX, lift, swayZ));
  })();

  const mistCol = Fn(() => {
    const d = length(uv().sub(vec2(0.5, 0.5))).mul(2.0);
    const cycle = fract(uTime.mul(0.45).add(aMistPhase));
    const life = smoothstep(0.0, 0.22, cycle).mul(float(1.0).sub(smoothstep(0.45, 1.0, cycle)));
    const soft = float(1.0).sub(smoothstep(0.1, 1.0, d));
    const n = rNoise(uv().mul(4.0).add(vec2(aMistPhase.mul(7.0), uTime.mul(-0.6))));
    const a = soft.mul(soft).mul(life).mul(float(0.32).add(n.mul(0.24)));
    return vec4(vec3(0.92, 0.97, 1.0), clamp(a, 0.0, 0.55));
  })();

  const mistMat = new MeshBasicNodeMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  mistMat.positionNode = mistPos;
  mistMat.colorNode = mistCol.rgb;
  mistMat.opacityNode = mistCol.a;

  const mistMesh = new THREE.Mesh(new THREE.BufferGeometry(), mistMat);
  mistMesh.name = 'river-mist';
  mistMesh.frustumCulled = false;
  mistMesh.renderOrder = 4;
  mistMesh.raycast = () => {};
  mistMesh.visible = false;
  scene.add(mistMesh);

  // ---------------------------------------------------------------------------
  // 3. Riverside Architecture & Flora Layer (Shrines, Bridges, Watermills, Flora)
  // ---------------------------------------------------------------------------
  const propsLayer = createRiverPropsLayer(scene);

  let builtHydroVer = -1;
  let builtDetailKey = -1;
  let builtSize = -1;
  let reach: RiverReach | null = null;
  let version = 0;
  let builtAt = -Infinity;

  function rebuild(world: WorldState): void {
    const eco = world.ecology;
    if (!eco) {
      mesh.visible = false;
      mistMesh.visible = false;
      propsLayer.setPlacements([], []);
      return;
    }
    const t = world.terrain;
    const size = eco.size;
    const { flow, flowDir, roads } = eco;

    const pos: number[] = [];
    const nrm: number[] = [];
    const uvs: number[] = [];
    const steepArr: number[] = [];
    const flowArr: number[] = [];
    const poolArr: number[] = [];
    const idx: number[] = [];

    const mPos: number[] = [];
    const mUv: number[] = [];
    const mPhase: number[] = [];
    const mIdx: number[] = [];

    const props: RiverPropPlacement[] = [];
    const wheels: WaterwheelSlot[] = [];

    const pushVert = (x: number, y: number, z: number, u: number, v: number, st: number, fl: number, pl: number): number => {
      const vi = pos.length / 3;
      pos.push(x, y, z);
      nrm.push(0, 1, 0);
      uvs.push(u, v);
      steepArr.push(st);
      flowArr.push(fl);
      poolArr.push(pl);
      return vi;
    };

    const addPoolDisc = (cx: number, cz: number, radius: number, fl: number, steepHint = 0.2): void => {
      const segs = 14;
      const cy = groundY(t, cx, cz) + 0.085;
      const centerVi = pushVert(cx, cy, cz, 0.5, 0.5, steepHint, fl, 1);
      const ringBase = pos.length / 3;
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const wx = cx + Math.cos(ang) * radius;
        const wz = cz + Math.sin(ang) * radius;
        const wy = Math.max(WATER_LEVEL + 0.21, groundY(t, wx, wz) + 0.04);
        pushVert(wx, wy, wz, 0.5 + Math.cos(ang) * 0.5, 0.5 + Math.sin(ang) * 0.5, steepHint * 0.5, fl, 1);
      }
      for (let i = 0; i < segs; i++) {
        const next = (i + 1) % segs;
        idx.push(centerVi, ringBase + next, ringBase + i);
      }
    };

    const addMistCluster = (cx: number, cy: number, cz: number, scale: number, seed: number): void => {
      // Three crossed soft mist quads rising from the waterfall plunge base.
      for (let q = 0; q < 3; q++) {
        const ang = (q / 3) * Math.PI + seed * 2.1;
        const ox = Math.cos(ang * 2.3) * scale * 0.25;
        const oz = Math.sin(ang * 2.3) * scale * 0.25;
        const dx = Math.cos(ang) * scale * 0.5;
        const dz = Math.sin(ang) * scale * 0.5;
        const h = scale * 0.72;
        const ph = (seed + q * 0.33) % 1;
        const base = mPos.length / 3;
        const y0 = cy + 0.02;
        mPos.push(
          cx + ox - dx, y0, cz + oz - dz,
          cx + ox + dx, y0, cz + oz + dz,
          cx + ox + dx, y0 + h, cz + oz + dz,
          cx + ox - dx, y0 + h, cz + oz - dz,
        );
        mUv.push(0, 0, 1, 0, 1, 1, 0, 1);
        mPhase.push(ph, ph, ph, ph);
        mIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    };

    const emitRibbon = (samples: SplinePt[], widthScale: number, flareEnd: boolean): void => {
      if (samples.length < 2) return;
      const ACROSS = 5; // 5 verts across width gives curved waterfall crown & crisp bank taper
      const base = pos.length / 3;
      let distAcc = 0;
      let prevSteep = 0;
      let lastPlungeDist = -10;

      for (let i = 0; i < samples.length; i++) {
        const p = samples[i]!;
        const pPrev = samples[Math.max(0, i - 1)]!;
        const pNext = samples[Math.min(samples.length - 1, i + 1)]!;
        let tx = pNext.x - pPrev.x;
        let tz = pNext.z - pPrev.z;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen;
        tz /= tLen;
        const px = -tz;
        const pz = tx;

        if (i > 0) distAcc += Math.hypot(p.x - pPrev.x, p.z - pPrev.z);

        const yPrev = groundY(t, pPrev.x, pPrev.z);
        const yCur = groundY(t, p.x, p.z);
        const yNext = groundY(t, pNext.x, pNext.z);
        const ds = Math.max(0.12, Math.hypot(pNext.x - pPrev.x, pNext.z - pPrev.z));
        const slopeDrop = Math.max(0, (yPrev - yNext) / ds);
        const steep = Math.min(1, slopeDrop * 0.85);

        // Channel width swells on flat plateaus, tightens into chutes on cliffs, flares at estuary mouth.
        const mouthT = flareEnd ? Math.max(0, (i / (samples.length - 1) - 0.72) / 0.28) : 0;
        const flatBoost = (1 - steep) * 0.08;
        const halfW = Math.min(0.95, (0.21 + Math.sqrt(Math.max(0.5, p.flow)) * 0.12 + flatBoost) * widthScale * (1 + mouthT * 1.15));

        // 02 | Waterfall arch: push water curtain slightly forward off steep cliff lips for true 3D falls.
        const archOut = steep > 0.25 ? Math.sin(Math.min(1, (steep - 0.25) / 0.65) * Math.PI * 0.85) * 0.14 : 0;

        for (let a = 0; a < ACROSS; a++) {
          const u = a / (ACROSS - 1);
          const side = (u - 0.5) * 2; // -1..+1
          const centerWeight = Math.cos(side * Math.PI * 0.5);
          const wx = p.x + px * halfW * side + tx * archOut * centerWeight;
          const wz = p.z + pz * halfW * side + tz * archOut * centerWeight;
          const gY = groundY(t, wx, wz);
          // On waterfalls, lift the curtain off the cliff face so it never clips into strata.
          const lift = 0.045 + centerWeight * 0.035 + steep * (0.06 + centerWeight * 0.07);
          const wy = Math.max(WATER_LEVEL + 0.205, gY + lift);
          pushVert(wx, wy, wz, u, distAcc, steep, p.flow, 0);
        }

        // Detect waterfall plunge base (transition from steep fall back to flatter terrace).
        if (prevSteep > 0.45 && steep <= 0.32 && distAcc - lastPlungeDist > 1.2 && yCur > WATER_LEVEL + 0.15) {
          lastPlungeDist = distAcc;
          addPoolDisc(p.x, p.z, halfW * 1.35, p.flow, 0.55);
          addMistCluster(p.x, yCur, p.z, 0.65 + Math.min(0.4, p.flow * 0.08), hash1(p.x, p.z, 7));
          // Flanking mossy cascade boulders on both banks of the plunge pool.
          for (const side of [-1, 1]) {
            const bx = p.x + px * (halfW * 1.15) * side;
            const bz = p.z + pz * (halfW * 1.15) * side;
            const by = groundY(t, bx, bz);
            if (by > WATER_LEVEL + 0.15) {
              props.push({
                kind: 'boulder',
                x: bx, y: by - 0.04, z: bz,
                rotY: hash1(bx, bz, 11 + side) * Math.PI * 2,
                scale: 0.8 + hash1(bx, bz, 13 + side) * 0.5,
              });
            }
          }
        }
        prevSteep = steep;
      }

      for (let i = 0; i < samples.length - 1; i++) {
        for (let a = 0; a < ACROSS - 1; a++) {
          const v00 = base + i * ACROSS + a;
          const v10 = v00 + 1;
          const v01 = v00 + ACROSS;
          const v11 = v01 + 1;
          idx.push(v00, v01, v11, v00, v11, v10);
        }
      }
    };

    // -------------------------------------------------------------------------
    // Trace continuous river chains from every active spring
    // -------------------------------------------------------------------------
    const traced = new Uint8Array(size * size);
    const occupiedPropTiles: Array<[number, number]> = [];
    const farFromProps = (x: number, z: number, minDist: number): boolean => {
      const d2 = minDist * minDist;
      for (const [ox, oz] of occupiedPropTiles) {
        if ((ox - x) * (ox - x) + (oz - z) * (oz - z) < d2) return false;
      }
      return true;
    };

    // Track placed bridges & watermills so they stay tastefully spaced.
    const bridges: Array<[number, number]> = [];
    const mills: Array<[number, number]> = [];
    const farFrom = (list: Array<[number, number]>, x: number, z: number, d: number): boolean => {
      const d2 = d * d;
      for (const [ox, oz] of list) if ((ox - x) * (ox - x) + (oz - z) * (oz - z) < d2) return false;
      return true;
    };

    for (let sIdx = 0; sIdx < eco.springs.length; sIdx++) {
      const sp = eco.springs[sIdx]!;
      if (sp.x < 0 || sp.z < 0 || sp.x >= size || sp.z >= size) continue;
      if (flow[sp.z * size + sp.x]! <= 0) continue;

      const raw: SplinePt[] = [];
      let cx = sp.x, cz = sp.z;
      let hitSea = false;
      let seaDx = 0, seaDz = 0;
      const seen = new Set<number>();

      for (let step = 0; step < size * 3; step++) {
        const ti = cz * size + cx;
        if (seen.has(ti)) break;
        seen.add(ti);
        const fl = flow[ti]!;
        raw.push({ x: cx + 0.5, z: cz + 0.5, flow: fl, isMouth: false });

        const alreadyMain = traced[ti] === 1;
        traced[ti] = 1;
        if (alreadyMain && step > 0) break; // cleanly merged into an existing downstream trunk

        const dIdx = flowDir[ti]!;
        if (dIdx < 0) break;
        const [dx, dz] = FLOW_DIRS[dIdx]!;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) break;
        if (isWaterTile(t, nx, nz)) {
          hitSea = true;
          seaDx = dx;
          seaDz = dz;
          raw.push({ x: nx + 0.5, z: nz + 0.5, flow: fl, isMouth: true });
          break;
        }
        cx = nx;
        cz = nz;
      }

      if (raw.length === 0) continue;

      // 01 | Mountain Springhead shrine + emerald spring basin + bubbling mist.
      const s0 = raw[0]!;
      const sNext = raw[Math.min(1, raw.length - 1)]!;
      const sDirX = sNext.x - s0.x || 0;
      const sDirZ = sNext.z - s0.z || 1;
      const sDirLen = Math.hypot(sDirX, sDirZ) || 1;
      const sUx = sDirX / sDirLen, sUz = sDirZ / sDirLen;
      const springYaw = Math.atan2(sUx, sUz);
      const shrineX = s0.x - sUx * 0.34;
      const shrineZ = s0.z - sUz * 0.34;
      const shrineY = groundY(t, shrineX, shrineZ);
      if (shrineY > WATER_LEVEL + 0.5) {
        props.push({ kind: 'shrine', x: shrineX, y: shrineY - 0.04, z: shrineZ, rotY: springYaw, scale: 0.95 });
        occupiedPropTiles.push([shrineX, shrineZ]);
      }
      addPoolDisc(s0.x + sUx * 0.12, s0.z + sUz * 0.12, 0.44, 1.5, 0.38);
      addMistCluster(s0.x + sUx * 0.1, groundY(t, s0.x, s0.z), s0.z + sUz * 0.1, 0.55, sIdx * 0.37);

      // Smooth & emit the main continuous river ribbon.
      const smooth = smoothPolyline(raw);
      const samples = resamplePolyline(smooth, 0.24);
      emitRibbon(samples, 1.0, hitSea);

      // 05 | Estuary Delta: add 2 braided outflow branches & reed sandbar at sea outlets!
      if (hitSea && raw.length >= 3) {
        const mouth = raw[raw.length - 1]!;
        const pre = raw[raw.length - 2]!;
        const len = Math.hypot(seaDx, seaDz) || 1;
        const ux = seaDx / len, uz = seaDz / len;
        const rx = -uz, rz = ux;
        const fl = mouth.flow;

        for (const side of [-1, 1]) {
          const branch = resamplePolyline(
            smoothPolyline([
              { x: pre.x - ux * 0.2, z: pre.z - uz * 0.2, flow: fl * 0.55, isMouth: false },
              { x: (pre.x + mouth.x) * 0.5 + rx * side * 0.52, z: (pre.z + mouth.z) * 0.5 + rz * side * 0.52, flow: fl * 0.5, isMouth: false },
              { x: mouth.x + ux * 0.55 + rx * side * 0.92, z: mouth.z + uz * 0.55 + rz * side * 0.92, flow: fl * 0.45, isMouth: true },
            ]),
            0.22,
          );
          emitRibbon(branch, 0.65, true);
        }
        // Central coastal sandbar reeds between the braided channels.
        const barX = pre.x + ux * 0.65;
        const barZ = pre.z + uz * 0.65;
        const barY = groundY(t, barX, barZ);
        if (barY > WATER_LEVEL - 0.15) {
          props.push({ kind: 'reeds', x: barX, y: Math.max(WATER_LEVEL + 0.18, barY - 0.02), z: barZ, rotY: hash1(barX, barZ, 41) * 6.28, scale: 1.05 });
          props.push({ kind: 'reeds', x: barX + rx * 0.26, y: Math.max(WATER_LEVEL + 0.18, barY - 0.03), z: barZ + rz * 0.26, rotY: hash1(barX, barZ, 43) * 6.28, scale: 0.85 });
        }
      }

      // 03 & 04 | Scatter plateau flora (reeds, lily pads, boulders), wooden bridges & watermills along the chain!
      for (let i = 1; i < raw.length - 1; i++) {
        const pt = raw[i]!;
        const pPrev = raw[i - 1]!;
        const pNext = raw[i + 1]!;
        const tx = Math.floor(pt.x), tz = Math.floor(pt.z);
        const ti = tz * size + tx;
        const yPrev = groundY(t, pPrev.x, pPrev.z);
        const yCur = groundY(t, pt.x, pt.z);
        const yNext = groundY(t, pNext.x, pNext.z);
        if (yCur <= WATER_LEVEL + 0.25) continue;

        const dx = pNext.x - pPrev.x, dz = pNext.z - pPrev.z;
        const dLen = Math.hypot(dx, dz) || 1;
        const ux = dx / dLen, uz = dz / dLen;
        const rx = -uz, rz = ux;
        const flowYaw = Math.atan2(ux, uz);
        const localDrop = Math.abs(yPrev - yNext) / dLen;
        const calm = localDrop < 0.18;

        // 04a | Automatic Arched Wooden Footbridge where a dirt road crosses a calm river tile!
        const roadHere = roads[ti]! >= 40
          || (tx > 0 && roads[ti - 1]! >= 50)
          || (tx + 1 < size && roads[ti + 1]! >= 50)
          || (tz > 0 && roads[ti - size]! >= 50)
          || (tz + 1 < size && roads[ti + size]! >= 50);

        if (calm && roadHere && farFrom(bridges, pt.x, pt.z, 5.5) && farFromProps(pt.x, pt.z, 1.4)) {
          bridges.push([pt.x, pt.z]);
          occupiedPropTiles.push([pt.x, pt.z]);
          // Bridge spans along local X, so rotate by flowYaw (local +Z along river, local +X across river!).
          props.push({ kind: 'bridge', x: pt.x, y: yCur + 0.02, z: pt.z, rotY: flowYaw, scale: 0.92 });
          continue;
        }

        // 04b | Automatic Riverside Watermill when a Level 2+ house settles near a flowing river!
        if (farFrom(mills, pt.x, pt.z, 8.0)) {
          let nearHouse: { tribe: 0 | 1 } | null = null;
          for (const h of world.houses) {
            if (h.level < 2) continue;
            const hd = Math.hypot(h.x - pt.x, h.z - pt.z);
            if (hd > 1.2 && hd <= 3.6) { nearHouse = h; break; }
          }
          if (nearHouse) {
            // Try placing the mill on the left or right dry bank facing the stream.
            for (const side of [-1, 1]) {
              const mx = pt.x + rx * side * 0.72;
              const mz = pt.z + rz * side * 0.72;
              const mtx = Math.floor(mx), mtz = Math.floor(mz);
              if (mtx < 1 || mtz < 1 || mtx >= size - 1 || mtz >= size - 1) continue;
              if (flow[mtz * size + mtx]! > 0 || !t.isFlat(mtx, mtz)) continue;
              if (!farFromProps(mx, mz, 1.5)) continue;
              // Ensure no house directly occupies the mill's bank tile.
              let blocked = false;
              for (const h of world.houses) {
                if (Math.hypot(h.x - mx, h.z - mz) < 1.1) { blocked = true; break; }
              }
              if (blocked) continue;
              const my = groundY(t, mx, mz);
              // Millhouse wheel is at local +X; orient local +X toward the river center!
              const toRiverYaw = Math.atan2(-(pt.z - mz), pt.x - mx);
              mills.push([mx, mz]);
              occupiedPropTiles.push([mx, mz]);
              props.push({ kind: 'watermill', x: mx, y: my, z: mz, rotY: toRiverYaw, scale: 0.9, tribe: nearHouse.tribe });
              // Matching spinning wheel at local (+0.34, +0.20, 0) in millhouse world frame.
              const c = Math.cos(toRiverYaw), s = Math.sin(toRiverYaw);
              const wheelOff = 0.34 * 0.9;
              wheels.push({
                x: mx + c * wheelOff,
                y: my + 0.19 * 0.9,
                z: mz - s * wheelOff,
                rotY: toRiverYaw,
                scale: 0.9,
                speed: 1.6 + Math.min(1.8, localDrop * 2.5),
                phase: hash1(mx, mz, 71) * 6.28,
              });
              break;
            }
          }
        }

        // 03 | Calm plateau meander flora: floating lily pads & swaying riverbank cattail reeds.
        if (calm) {
          const r = hash1(pt.x, pt.z, 23);
          if (r < 0.34 && farFromProps(pt.x, pt.z, 0.9)) {
            const side = r < 0.17 ? -1 : 1;
            const lx = pt.x + rx * side * 0.14;
            const lz = pt.z + rz * side * 0.14;
            props.push({ kind: 'lilies', x: lx, y: groundY(t, lx, lz) + 0.068, z: lz, rotY: hash1(lx, lz, 29) * 6.28, scale: 0.85 + hash1(lx, lz, 31) * 0.35 });
          }
          for (const side of [-1, 1]) {
            const rr = hash1(pt.x, pt.z, 51 + side);
            if (rr < 0.42) {
              const bx = pt.x + rx * side * (0.38 + rr * 0.35);
              const bz = pt.z + rz * side * (0.38 + rr * 0.35);
              const by = groundY(t, bx, bz);
              if (by > WATER_LEVEL + 0.25 && farFromProps(bx, bz, 0.65)) {
                props.push({
                  kind: rr < 0.13 ? 'boulder' : 'reeds',
                  x: bx, y: by - 0.03, z: bz,
                  rotY: hash1(bx, bz, 61 + side) * 6.28,
                  scale: 0.72 + hash1(bx, bz, 63 + side) * 0.45,
                });
              }
            }
          }
        }
      }
    }

    // Closed highland pools (ponds in basins with no outlet).
    for (let tz = 0; tz < size; tz++) {
      for (let tx = 0; tx < size; tx++) {
        const ti = tz * size + tx;
        if (flow[ti]! > 1.2 && flowDir[ti] === -1) {
          addPoolDisc(tx + 0.5, tz + 0.5, Math.min(0.68, 0.42 + Math.sqrt(flow[ti]!) * 0.08), flow[ti]!, 0.12);
        }
      }
    }

    // Upload river mesh.
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aSteep', new THREE.Float32BufferAttribute(steepArr, 1));
    geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flowArr, 1));
    geo.setAttribute('aPool', new THREE.Float32BufferAttribute(poolArr, 1));
    geo.setIndex(idx);
    if (pos.length > 0) geo.computeVertexNormals();
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.visible = idx.length > 0;

    // Upload waterfall plunge-mist mesh.
    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mPos, 3));
    mGeo.setAttribute('uv', new THREE.Float32BufferAttribute(mUv, 2));
    mGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(mPhase, 1));
    mGeo.setIndex(mIdx);
    mistMesh.geometry.dispose();
    mistMesh.geometry = mGeo;
    mistMesh.visible = mIdx.length > 0;

    // Upload shrines, bridges, watermills, mossy boulders, reeds & lily pads.
    propsLayer.setPlacements(props, wheels);
  }

  return {
    mesh,
    update(world, timeSec) {
      uTime.value = timeSec;
      propsLayer.animate(timeSec);
      const eco = world.ecology;
      if (!eco) {
        mesh.visible = false;
        mistMesh.visible = false;
        return;
      }
      // Rebuild on hydrology changes; ecology/house changes only when they touch bridges or mills.
      const hydro = eco.hydroVersion !== builtHydroVer || eco.size !== builtSize || !reach;
      if (hydro) reach = riverReach(eco.flow, eco.size);
      const detail = riverDetailKey(reach!, eco.roads, world.houses);
      if (hydro || (detail !== builtDetailKey && timeSec - builtAt >= RIVER_DETAIL_INTERVAL)) {
        builtAt = timeSec;
        builtHydroVer = eco.hydroVersion;
        builtDetailKey = detail;
        builtSize = eco.size;
        rebuild(world);
        version++;
      }
    },
    animate(timeSec) {
      uTime.value = timeSec;
      propsLayer.animate(timeSec);
    },
    get version() { return version; },
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      riverMat.dispose();
      scene.remove(mistMesh);
      mistMesh.geometry.dispose();
      mistMat.dispose();
      propsLayer.dispose();
    },
  };
}
