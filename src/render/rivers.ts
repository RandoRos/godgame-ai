import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, uniform, attribute, uv, vec2, vec3, vec4, float, floor, fract, dot, mix, smoothstep,
  clamp, sin, cos, length, positionLocal, positionWorld, cameraWorldMatrix, cameraPosition,
} from 'three/tsl';
import { FLOW_DIRS } from '../sim/hydrology';
import { isWaterTile } from '../sim/terrain';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState } from '../sim/types';
import { createFreshwater } from './freshwater';
import type { FreshwaterLightUniforms, FreshwaterSettings } from './freshwater';
import type { CloudUniforms } from './envClouds';
import type { WaterViewport } from './waterViewport';
import type { LookSettings } from './look';
import { buildFreshField, buildSurfaceGrid, estuaryMask, fallSurface, FALLBACK_LIFT, riverHalfWidth, SEA_Y, tileGround } from './freshwaterField';
import { createRiverPropsLayer } from './riverProps';
import type { BankRock, RiverPropPlacement, WaterwheelSlot } from './riverProps';
import { MAX_BANK_ROCKS } from './riverProps';
import type { TerrainUniforms } from './terrainLook';
import { groundY } from './terrainMesh';

export interface RiverLayer {
  mesh: THREE.Mesh;
  /** Rebuilds river ribbons, waterfall mist & riverside props when hydrology/houses/roads change. */
  update(world: WorldState, timeSec: number): void;
  /** Advances flow, waterfall mist & spinning waterwheels every render frame. */
  animate(timeSec: number): void;
  /** Freshwater clarity, foam, refraction and cloud-reflection settings. */
  applySettings(s: FreshwaterSettings): void;
  /** Dev-only Look freshwater colour override (#83). */
  applyLook(look: Pick<LookSettings, 'riverWaterColor'>): void;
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

/** One traced chain point (tile centre): water surface and ground there. */
interface RawPt extends SplinePt {
  surf: number;
  ground: number;
  pool: boolean;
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
      if (i > 0) next.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25, flow: a.flow * 0.75 + b.flow * 0.25, isMouth: false });
      if (i < cur.length - 2) next.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75, flow: a.flow * 0.25 + b.flow * 0.75, isMouth: false });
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
      out.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, flow: a.flow + (b.flow - a.flow) * t, isMouth: b.isMouth && t > 0.85 });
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

/** Growable typed float buffer (no per-rebuild array-of-number churn for big maps). */
class FBuf {
  a = new Float32Array(1024);
  n = 0;
  push4(x: number, y: number, z: number, w: number): void {
    if (this.n + 4 > this.a.length) this.grow();
    const a = this.a, n = this.n;
    a[n] = x; a[n + 1] = y; a[n + 2] = z; a[n + 3] = w;
    this.n = n + 4;
  }
  push3(x: number, y: number, z: number): void {
    if (this.n + 3 > this.a.length) this.grow();
    const a = this.a, n = this.n;
    a[n] = x; a[n + 1] = y; a[n + 2] = z;
    this.n = n + 3;
  }
  push2(x: number, y: number): void {
    if (this.n + 2 > this.a.length) this.grow();
    this.a[this.n] = x; this.a[this.n + 1] = y;
    this.n += 2;
  }
  private grow(): void {
    const b = new Float32Array(this.a.length * 2);
    b.set(this.a);
    this.a = b;
  }
  view(): Float32Array { return this.a.slice(0, this.n); }
}

/** Vertex streams of one freshwater mesh: position, uv, aWater, aInfo (+ normals computed). */
class WaterGeo {
  pos = new FBuf();
  uv = new FBuf();
  water = new FBuf();
  info = new FBuf();
  idx: number[] = [];
  get count(): number { return this.pos.n / 3; }
  vert(x: number, y: number, z: number, u: number, v: number, steep: number, foam: number, bias: number, fade: number,
    speed: number, kind: number, dx: number, dz: number): number {
    const i = this.count;
    this.pos.push3(x, y, z);
    this.uv.push2(u, v);
    this.water.push4(steep, foam, bias, fade);
    this.info.push4(speed, kind, dx, dz);
    return i;
  }
  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.view(), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.view(), 2));
    g.setAttribute('aWater', new THREE.BufferAttribute(this.water.view(), 4));
    g.setAttribute('aInfo', new THREE.BufferAttribute(this.info.view(), 4));
    g.setIndex(this.idx);
    if (this.count > 0) g.computeVertexNormals();
    else g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(0), 3));
    return g;
  }
}

export interface RiverLayerOptions {
  /** Shared smoothed height field (water depth under each pixel). Without it, depth comes from vertex bias. */
  hf?: TerrainUniforms;
  /** Sun and sky uniforms (the ocean's), so fresh and sea water are lit alike. */
  light?: FreshwaterLightUniforms;
  /** The ocean's estuary mask slot: rivers.ts writes the mask, the ocean fades out over fresh water. */
  estuary?: { value: THREE.Texture };
  /** Shared opaque-scene colour & depth snapshots (same instance as ocean.ts). */
  viewport?: WaterViewport;
  /** Drifting cloud uniforms for glassy lake/river reflections. */
  clouds?: CloudUniforms;
}

/**
 * Concept-art freshwater system (WebGPU/TSL, see docs/render/rivers.md):
 * 01 | Springheads (shrine, spring pool, mist)
 * 02 | Tiered cascades: the surface follows the cliff face, layered veil sheets, lip and plunge churn, mist, rocks
 * 03 | Meanders, lakes and ponds: flat surfaces at `waterSurface`, lily pads and reeds in slow water, sandbars
 * 04 | Crossings & watermills
 * 05 | Estuary: the river flares and fades into the sea surf at the mouth
 */
export function createRiverLayer(scene: THREE.Scene, opts: RiverLayerOptions = {}): RiverLayer {
  const fresh = createFreshwater(opts.hf, opts.light, { viewport: opts.viewport, clouds: opts.clouds });
  const uTime = uniform(0);

  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), fresh.material);
  mesh.name = 'rivers';
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.raycast = () => {};
  mesh.visible = false;
  scene.add(mesh);

  // Waterfall veil sheets: drawn after the river surface (same material, kind 2).
  const veilMesh = new THREE.Mesh(new THREE.BufferGeometry(), fresh.material);
  veilMesh.name = 'river-falls';
  veilMesh.frustumCulled = false;
  veilMesh.renderOrder = 3;
  veilMesh.raycast = () => {};
  veilMesh.visible = false;
  scene.add(veilMesh);

  // ---------------------------------------------------------------------------
  // Animated camera-facing waterfall plunge-mist plumes (1 draw call, pure TSL)
  // ---------------------------------------------------------------------------
  const aMist = attribute('aPhase', 'vec2'); // x = cycle phase 0..1, y = puff diameter
  const mistPos = Fn(() => {
    const ph = aMist.x;
    const size = aMist.y;
    const cycle = fract(uTime.mul(0.28).add(ph));
    const lift = cycle.mul(0.32);
    const swayX = sin(uTime.mul(1.35).add(ph.mul(6.28))).mul(0.08).mul(cycle);
    const swayZ = cos(uTime.mul(1.15).add(ph.mul(9.1))).mul(0.08).mul(cycle);
    // Game-zoom plume: puffs swell with camera distance so each fall foot reads as a white break (#132).
    const farM = smoothstep(16.0, 40.0, length(cameraPosition.sub(positionLocal)));
    const grow = float(0.65).add(cycle.mul(0.6)).mul(mix(float(1.0), float(1.8), farM));
    const camRight = cameraWorldMatrix.mul(vec4(1.0, 0.0, 0.0, 0.0)).xyz;
    const camUp = cameraWorldMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz;
    const off = uv().sub(vec2(0.5, 0.5)).mul(size).mul(grow);
    return positionLocal.add(vec3(swayX, lift, swayZ)).add(camRight.mul(off.x)).add(camUp.mul(off.y));
  })();

  const mistCol = Fn(() => {
    const ph = aMist.x;
    const puv = uv();
    const d = length(puv.sub(vec2(0.5, 0.5))).mul(2.0);
    const cycle = fract(uTime.mul(0.28).add(ph));
    const life = smoothstep(0.0, 0.22, cycle).mul(float(1.0).sub(smoothstep(0.38, 1.0, cycle)));
    const soft = float(1.0).sub(smoothstep(0.08, 1.0, d));
    const n1 = rNoise(puv.mul(3.4).add(vec2(ph.mul(7.3), uTime.mul(-0.35))));
    const n2 = rNoise(puv.mul(6.8).add(vec2(ph.mul(13.1), uTime.mul(-0.55))));
    const billow = n1.mul(0.65).add(n2.mul(0.35));
    const farM = smoothstep(16.0, 40.0, length(cameraPosition.sub(positionWorld)));
    const a = soft.mul(soft).mul(life).mul(float(0.11).add(billow.mul(0.24))).mul(mix(float(1.0), float(2.1), farM));
    // Sunlit warm-white puff crown over cool aqua-mist underside (tight localized base spray, #132).
    const mistRgb = mix(vec3(0.74, 0.86, 0.91), vec3(0.99, 0.99, 0.98), clamp(puv.y.mul(0.7).add(billow.mul(0.4)), 0.0, 1.0));
    return vec4(mistRgb, clamp(a, 0.0, mix(float(0.28), float(0.55), farM)));
  })();

  const mistMat = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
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

  const propsLayer = createRiverPropsLayer(scene);

  // Estuary mask (see freshwaterField `estuaryMask`): shared by this layer and the ocean.
  let maskTex: THREE.DataTexture | null = null;
  let maskData = new Uint16Array(2);
  const writeEstuary = (t: WorldState['terrain'], field: ReturnType<typeof buildFreshField>): void => {
    const s = field.size;
    const m = estuaryMask(t, field);
    if (!maskTex || maskTex.image.width !== s) {
      maskTex?.dispose();
      maskData = new Uint16Array(s * s * 2);
      maskTex = new THREE.DataTexture(maskData, s, s, THREE.RGFormat, THREE.HalfFloatType);
      maskTex.magFilter = THREE.LinearFilter;
      maskTex.minFilter = THREE.LinearFilter;
      maskTex.wrapS = maskTex.wrapT = THREE.ClampToEdgeWrapping;
      maskTex.generateMipmaps = false;
    }
    for (let i = 0; i < m.length; i++) maskData[i] = THREE.DataUtils.toHalfFloat(m[i]!);
    maskTex.needsUpdate = true;
    fresh.setEstuaryMask(maskTex, s);
    if (opts.estuary) opts.estuary.value = maskTex;
  };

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
      veilMesh.visible = false;
      mistMesh.visible = false;
      propsLayer.setPlacements([], []);
      return;
    }
    const t = world.terrain;
    const size = eco.size;
    const { flow, flowDir, roads } = eco;
    const field = buildFreshField(t, eco);
    writeEstuary(t, field);
    const { surf: fSurf, pool: fPool, measured } = field;
    // One continuous surface over all wet tiles and a shore ring (rivers, lakes, junctions).
    const grid = measured ? buildSurfaceGrid(field, flow, flowDir, (x, z) => groundY(t, x, z), (x, z) => tileGround(t, x, z), 2) : null;
    /** Bilinear sample of a grid channel at world (x, z). */
    const gridAt = (ch: Float32Array, x: number, z: number): number => {
      const g = grid!, n = g.n;
      const fx = Math.max(0, Math.min(n - 1.001, x * g.sub)), fz = Math.max(0, Math.min(n - 1.001, z * g.sub));
      const a = Math.floor(fx), b = Math.floor(fz), u = fx - a, w = fz - b, v = b * n + a;
      return (ch[v]! * (1 - u) + ch[v + 1]! * u) * (1 - w) + (ch[v + n]! * (1 - u) + ch[v + n + 1]! * u) * w;
    };
    const wetAt = (x: number, z: number): number => {
      const tx = Math.floor(x), tz = Math.floor(z);
      if (tx < 0 || tz < 0 || tx >= size || tz >= size) return NaN;
      return fSurf[tz * size + tx]!;
    };
    const poolAt = (x: number, z: number): boolean => {
      const tx = Math.floor(x), tz = Math.floor(z);
      return tx >= 0 && tz >= 0 && tx < size && tz < size && fPool[tz * size + tx] === 1;
    };

    const W = new WaterGeo();
    const veil = new WaterGeo();
    const mPos = new FBuf();
    const mUv = new FBuf();
    const mPhase: number[] = [];
    const mIdx: number[] = [];

    const props: RiverPropPlacement[] = [];
    const wheels: WaterwheelSlot[] = [];
    const occupied: Array<[number, number]> = [];
    const farFromProps = (x: number, z: number, minDist: number): boolean => {
      const d2 = minDist * minDist;
      for (const [ox, oz] of occupied) if ((ox - x) * (ox - x) + (oz - z) * (oz - z) < d2) return false;
      return true;
    };
    const rocks: BankRock[] = [];
    const rockCells = new Set<number>();
    /** Bank rock on the ground at (x, z); one per 0.3-tile cell, never inside a landmark's footprint. */
    const addRock = (x: number, z: number, scale: number, seed: number): void => {
      if (rocks.length >= MAX_BANK_ROCKS) return;
      const key = Math.round(x / 0.3) * 4096 + Math.round(z / 0.3);
      if (rockCells.has(key) || !farFromProps(x, z, 0.28)) return;
      const g = groundY(t, x, z);
      if (g < SEA_Y - 0.02) return;
      rockCells.add(key);
      rocks.push({ x, y: g - 0.025 * scale, z, rotY: hash1(x, z, seed) * 6.28, scale, squash: 0.7 + hash1(x, z, seed + 1) * 0.6 });
    };

    const addProp = (p: RiverPropPlacement, spacing: number): boolean => {
      if (props.length >= 500 || !farFromProps(p.x, p.z, spacing)) return false;
      props.push(p);
      occupied.push([p.x, p.z]);
      return true;
    };

    /** Fallback pool disc (closed basins, spring pools) on uncarved ground. */
    const addPoolDisc = (cx: number, cz: number, radius: number): void => {
      const segs = 16;
      const cy = Math.max(SEA_Y + 0.02, groundY(t, cx, cz) + 0.085);
      const c = W.vert(cx, cy, cz, cx, cz, 0, 0.15, 0.3, 1, 0, 1, 0, 1);
      const ring = W.count;
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const wx = cx + Math.cos(ang) * radius, wz = cz + Math.sin(ang) * radius;
        const wy = Math.max(SEA_Y + 0.02, groundY(t, wx, wz) + 0.04);
        W.vert(wx, wy, wz, wx, wz, 0, 0.3, 0.04, 0, 0, 1, 0, 1);
      }
      for (let i = 0; i < segs; i++) W.idx.push(c, ring + ((i + 1) % segs), ring + i);
    };

    const addMistCluster = (cx: number, cy: number, cz: number, scale: number, seed: number): void => {
      // 5 tight camera-facing spray puffs clustered right at the waterfall foot (zero edge-on slashes).
      for (let q = 0; q < 5; q++) {
        const ang = (q / 5) * Math.PI * 2 + seed * 3.7;
        const rad = scale * (0.08 + (q % 2) * 0.14);
        const px = cx + Math.cos(ang) * rad;
        const pz = cz + Math.sin(ang) * rad;
        const py = cy + 0.08 + (q % 3) * 0.04;
        const puffSize = scale * (0.58 + (q % 3) * 0.14);
        const ph = (seed + q * 0.2) % 1;
        const base = mPos.n / 3;
        mPos.push3(px, py, pz);
        mPos.push3(px, py, pz);
        mPos.push3(px, py, pz);
        mPos.push3(px, py, pz);
        mUv.push2(0, 0); mUv.push2(1, 0); mUv.push2(1, 1); mUv.push2(0, 1);
        mPhase.push(ph, puffSize, ph, puffSize, ph, puffSize, ph, puffSize);
        mIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    };

    /**
     * River ribbon along `samples`; surface heights come from the raw chain (`raw`), so carved
     * channels show real depth. `endFade`: fade out at the end (merge into a trunk or a lake).
     */
    const emitRibbon = (raw: RawPt[], samples: SplinePt[], widthScale: number, flareEnd: boolean, endFade: boolean, startFade: boolean): void => {
      const n = samples.length;
      if (n < 2) return;
      // Per-sample centre surface (projected onto the raw chain) and ground.
      const yc = new Float32Array(n), gc = new Float32Array(n), segK = new Int32Array(n), segT = new Float32Array(n);
      let cur = 0;
      for (let i = 0; i < n; i++) {
        const p = samples[i]!;
        let best = Infinity, bk = cur, bt = 0;
        for (let k = Math.max(0, cur - 1); k < Math.min(raw.length - 1, cur + 4); k++) {
          const a = raw[k]!, b = raw[k + 1]!;
          const ex = b.x - a.x, ez = b.z - a.z;
          const l2 = ex * ex + ez * ez || 1;
          const tt = Math.max(0, Math.min(1, ((p.x - a.x) * ex + (p.z - a.z) * ez) / l2));
          const d = Math.hypot(a.x + ex * tt - p.x, a.z + ez * tt - p.z);
          if (d < best) { best = d; bk = k; bt = tt; }
        }
        if (raw.length === 1) { bk = 0; bt = 0; }
        cur = bk;
        segK[i] = bk;
        segT[i] = bt;
        const a = raw[bk]!, b = raw[Math.min(raw.length - 1, bk + 1)]!;
        const g = groundY(t, p.x, p.z);
        gc[i] = g;
        yc[i] = fallSurface(a.surf, b.surf, a.ground, b.ground, g, bt);
      }
      // Steepness of the surface, plus lip / plunge churn and ends fade.
      const steepA = new Float32Array(n), foamA = new Float32Array(n), fadeA = new Float32Array(n);
      const dist = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const a = samples[Math.max(0, i - 1)]!, b = samples[Math.min(n - 1, i + 1)]!;
        const ds = Math.max(0.12, Math.hypot(b.x - a.x, b.z - a.z));
        steepA[i] = Math.min(1, Math.max(0, (yc[Math.max(0, i - 1)]! - yc[Math.min(n - 1, i + 1)]!) / ds) * 0.85);
        if (i > 0) dist[i] = dist[i - 1]! + Math.hypot(samples[i]!.x - samples[i - 1]!.x, samples[i]!.z - samples[i - 1]!.z);
        fadeA[i] = poolAt(samples[i]!.x, samples[i]!.z) && measured ? 0 : 1;
      }
      // Soften pool cut-outs along the chain.
      for (let pass = 0; pass < 3; pass++) {
        let prev = fadeA[0]!;
        for (let i = 1; i < n - 1; i++) {
          const v = (prev + fadeA[i]! * 2 + fadeA[i + 1]!) * 0.25;
          prev = fadeA[i]!;
          fadeA[i] = Math.min(fadeA[i]!, v * 1.0);
        }
      }
      const L = dist[n - 1]!;
      for (let i = 0; i < n; i++) {
        if (startFade) fadeA[i] = fadeA[i]! * Math.min(1, dist[i]! / 0.5);
        if (endFade) fadeA[i] = fadeA[i]! * Math.min(1, (L - dist[i]!) / 0.7);
      }
      // Churn: below each fall (plunge pool) and just above it (lip).
      let since = 99;
      for (let i = 0; i < n; i++) {
        if (steepA[i]! > 0.45) since = 0;
        else if (i > 0) since += dist[i]! - dist[i - 1]!;
        foamA[i] = since < 99 ? Math.exp(-since / 0.55) * 0.85 : 0;
      }
      let ahead = 99;
      for (let i = n - 1; i >= 0; i--) {
        if (steepA[i]! > 0.45) ahead = 0;
        else if (i < n - 1) ahead += dist[i + 1]! - dist[i]!;
        foamA[i] = Math.max(foamA[i]!, ahead < 0.45 ? 0.55 * (1 - ahead / 0.45) : 0);
      }

      let maxHalf = 0;
      for (const p of samples) maxHalf = Math.max(maxHalf, riverHalfWidth(p.flow));
      const ACROSS = maxHalf * widthScale > 1.1 ? 9 : maxHalf * widthScale > 0.55 ? 7 : 5;
      // Measured water is drawn by the surface grid; the chain still places veils, mist and props.
      const RW = measured ? new WaterGeo() : W;
      const base = RW.count;
      const prevX = new Float32Array(ACROSS), prevZ = new Float32Array(ACROSS);
      let prevSteep = 0;
      let lastPlunge = -10;
      let fallStart = -1;

      for (let i = 0; i < n; i++) {
        const p = samples[i]!;
        const pPrev = samples[Math.max(0, i - 1)]!;
        const pNext = samples[Math.min(n - 1, i + 1)]!;
        let tx = pNext.x - pPrev.x, tz = pNext.z - pPrev.z;
        const tLen = Math.hypot(tx, tz) || 1;
        tx /= tLen; tz /= tLen;
        const px = -tz, pz = tx;
        const steep = steepA[i]!;
        const plunge = Math.exp(-Math.max(0, i - lastPlunge) * 0.24 / 1.2); // widen just below a fall
        const mouthT = flareEnd ? Math.max(0, (i / (n - 1) - 0.72) / 0.28) : 0;
        // Fallback ribbons cover the wet tile's bed splat (otherwise a bare pebble band shows beside them).
        const halfW = (measured ? riverHalfWidth(p.flow) : Math.max(0.46, riverHalfWidth(p.flow) * 1.1)) * widthScale * (1 + mouthT * 1.1) * (1 - Math.min(0.3, steep * 0.3)) * (1 + plunge * 0.25);
        const speed = 0.35 + 0.45 / (halfW + 0.35) + steep * 2.4 + Math.min(1.6, Math.max(0, (steep - 0.06) * 6));
        const archOut = steep > 0.25 ? Math.sin(Math.min(1, (steep - 0.25) / 0.65) * Math.PI * 0.85) * 0.12 : 0;
        const k = segK[i]!;
        const A = raw[k]!, B = raw[Math.min(raw.length - 1, k + 1)]!;

        for (let a = 0; a < ACROSS; a++) {
          const side = (a / (ACROSS - 1) - 0.5) * 2;
          const cw = Math.cos(side * Math.PI * 0.5);
          let wx = p.x + px * halfW * side + tx * archOut * cw;
          let wz = p.z + pz * halfW * side + tz * archOut * cw;
          // Inner side of tight bends: never step backwards along the flow (no folded, flipped quads).
          if (i > 0) {
            const adv = (wx - prevX[a]!) * tx + (wz - prevZ[a]!) * tz;
            if (adv < 0.02) { wx += tx * (0.02 - adv); wz += tz * (0.02 - adv); }
          }
          prevX[a] = wx;
          prevZ[a] = wz;
          const g = groundY(t, wx, wz);
          let y: number, fade = fadeA[i]!, bias = 0;
          if (measured) {
            y = steep > 0.12 ? fallSurface(A.surf, B.surf, A.ground, B.ground, g, segT[i]!) : yc[i]!;
            y += steep * (0.05 + cw * 0.05);
            if (g < y - 1.6 && !Number.isFinite(wetAt(wx, wz))) { y = g + 0.04; fade = 0; }
          } else {
            y = g + 0.045 + cw * 0.035 + steep * (0.06 + cw * 0.07);
            bias = (0.08 + cw * 0.55) * Math.min(1.3, 0.8 + p.flow * 0.12);
            if (Math.abs(side) > 0.99) fade = 0;
          }
          y = Math.max(SEA_Y + 0.02, y);
          RW.vert(wx, y, wz, side * halfW, dist[i]!, steep, foamA[i]!, bias, fade, speed, 0, tx, tz);
        }

        // Waterfall faces: veil sheets in front of the curtain, plunge mist, flanking boulders.
        if (steep > 0.45 && fallStart < 0) fallStart = i;
        const fallEnds = fallStart >= 0 && (steep <= 0.45 || i === n - 1);
        if (fallEnds) {
          emitVeils(samples, yc, steepA, dist, fallStart, i, halfW);
          fallStart = -1;
        }
        if (prevSteep > 0.45 && steep <= 0.32 && dist[i]! - (lastPlunge >= 0 ? dist[lastPlunge]! : -10) > 1.2 && yc[i]! > SEA_Y - 0.1) {
          lastPlunge = i;
          addMistCluster(p.x + tx * 0.15, yc[i]!, p.z + tz * 0.15, 0.6 + Math.min(0.6, halfW * 0.35), hash1(p.x, p.z, 7));
          emitPlungeRing(p.x + tx * 0.25, yc[i]!, p.z + tz * 0.25, 0.3 + halfW * 0.5, tx, tz);
          // Tumbled rocks round the pool rim: on the shore or just breaking the surface, never mid-pool.
          for (let r = 0; r < 9; r++) {
            const ang = (r / 9) * Math.PI * 2 + hash1(p.x, p.z, 41) * 0.7;
            const rr = (halfW + 0.2) * (1 + hash1(p.x, p.z, 43 + r) * 0.4);
            const rx = p.x + tx * 0.25 + Math.cos(ang) * rr, rz = p.z + tz * 0.25 + Math.sin(ang) * rr;
            if (groundY(t, rx, rz) > yc[i]! - 0.1) addRock(rx, rz, 0.85 + hash1(rx, rz, 47) * 0.8, 49);
          }
          for (const s of [-1, 1]) {
            const bx = p.x + px * halfW * 1.05 * s, bz = p.z + pz * halfW * 1.05 * s;
            const by = groundY(t, bx, bz);
            if (by > SEA_Y) addProp({ kind: 'boulder', x: bx, y: Math.max(by, yc[i]! - 0.12) - 0.04, z: bz, rotY: hash1(bx, bz, 11 + s) * 6.28, scale: 0.9 + hash1(bx, bz, 13 + s) * 0.7 }, 0.35);
          }
        }
        // Bank rocks along steep reaches, beside fall faces and just below falls.
        const nearFall = steep > 0.06 || (lastPlunge >= 0 && dist[i]! - dist[lastPlunge]! < 1.6);
        if (nearFall) {
          for (const s of [-1, 1]) {
            const h = hash1(p.x, p.z, 61 + s);
            if (h > 0.6) continue;
            const off = halfW * (0.95 + h * 0.5) + 0.06;
            const rx = p.x + px * off * s, rz = p.z + pz * off * s;
            addRock(rx, rz, 0.7 + hash1(rx, rz, 65) * 0.9 + Math.min(0.4, steep * 0.6), 67);
          }
        }
        // Rocks breaking the surface in rapids and below falls.
        const rapid = (steep > 0.08 && steep < 0.42) || (lastPlunge >= 0 && i - lastPlunge > 2 && i - lastPlunge < 9);
        if (rapid && i % 2 === 0 && hash1(p.x, p.z, 91) < 0.4) {
          const s = (hash1(p.x, p.z, 93) - 0.5) * 1.5;
          const bx = p.x + px * halfW * s, bz = p.z + pz * halfW * s;
          const by = groundY(t, bx, bz);
          const top = measured ? yc[i]! : by + 0.08;
          if (top > SEA_Y + 0.1) addProp({ kind: 'boulder', x: bx, y: Math.max(by, top - 0.11) - 0.02, z: bz, rotY: hash1(bx, bz, 95) * 6.28, scale: 0.75 + hash1(bx, bz, 97) * 0.75 }, 0.45);
        }
        // Slow wide water: lily pads near the banks, reeds on them.
        if (steep < 0.03 && fadeA[i]! > 0.5 && i % 3 === 0 && halfW > 0.45) {
          const r = hash1(p.x, p.z, 23);
          const s = r < 0.5 ? -1 : 1;
          if (r < 0.3 || (r > 0.7 && halfW > 0.9)) {
            const off = halfW * (0.55 + hash1(p.x, p.z, 25) * 0.3) * s;
            const lx = p.x + px * off, lz = p.z + pz * off;
            const gy = groundY(t, lx, lz);
            const wy = measured ? yc[i]! : gy + 0.07;
            if (!measured || gy < wy - 0.06) addProp({ kind: 'lilies', x: lx, y: wy - 0.006, z: lz, rotY: hash1(lx, lz, 29) * 6.28, scale: 0.9 + Math.min(0.8, halfW * 0.3) + hash1(lx, lz, 31) * 0.3 }, 0.32);
          }
          const rr = hash1(p.x, p.z, 51);
          if (rr < 0.45) {
            const s2 = rr < 0.22 ? -1 : 1;
            const off = halfW * (0.92 + hash1(p.x, p.z, 53) * 0.25) * s2;
            const bx = p.x + px * off, bz = p.z + pz * off;
            const by = groundY(t, bx, bz);
            const wy = measured ? yc[i]! : by;
            if (by > wy - 0.25 && by < wy + 0.4 && by > SEA_Y) addProp({ kind: 'reeds', x: bx, y: Math.max(by, wy - 0.12) - 0.02, z: bz, rotY: hash1(bx, bz, 61) * 6.28, scale: 0.9 + hash1(bx, bz, 63) * 0.5 }, 0.3);
          }
        }
        prevSteep = steep;
      }
      for (let i = 0; i < n - 1; i++) {
        for (let a = 0; a < ACROSS - 1; a++) {
          const v00 = base + i * ACROSS + a, v10 = v00 + 1, v01 = v00 + ACROSS, v11 = v01 + 1;
          RW.idx.push(v00, v01, v11, v00, v11, v10);
        }
      }
    };

    /**
     * Plunge-pool churn: organic multi-ring boiling foam (`kind = 3`) at the base of a fall.
     * Perturbed radial footprint and smooth exponential fade dissolve cleanly into clear turquoise
     * water without forming a flat circular disc.
     */
    const emitPlungeRing = (cx: number, cy: number, cz: number, r: number, dx: number, dz: number): void => {
      const SEG = 20;
      const base = veil.count;
      const radii = [0, 0.35, 0.7, 1] as const;
      const fades = [0.95, 0.62, 0.24, 0] as const;
      for (let k = 0; k <= SEG; k++) {
        const ang = (k / SEG) * Math.PI * 2;
        const ca = Math.cos(ang), sa = Math.sin(ang);
        // Slightly longer downstream + organic angular breakup so the footprint is never a geometric circle.
        const wobble = 1 + 0.18 * Math.sin(ang * 3 + cx * 1.7) + 0.12 * Math.cos(ang * 5 - cz * 2.3);
        const stretch = (1 + 0.42 * Math.max(0, ca * dx + sa * dz)) * wobble;
        for (let ri = 0; ri < radii.length; ri++) {
          const q = radii[ri]!;
          const rr = r * q * stretch;
          const wy = cy;
          const wx = cx + ca * rr, wz = cz + sa * rr;
          let fade = fades[ri]!;
          // Stay flat at pool level: drop the ring where it would cut into the fall face, a dry bank,
          // or overhang a lower cliff/sea drop (preventing floating foam shelves over coastal deltas).
          if (grid) {
            const gy = gridAt(grid.y, wx, wz);
            if (!Number.isFinite(gy) || gy > cy + 0.08 || gy < cy - 0.14) fade = 0;
          }
          if (groundY(t, wx, wz) > cy - 0.02) fade = 0;
          veil.vert(wx, wy + 0.022, wz, q, k / SEG, 0, 0, 0, fade, 1.5, 3, ca, sa);
        }
      }
      for (let k = 0; k < SEG; k++) {
        for (let a = 0; a < radii.length - 1; a++) {
          const v00 = base + k * radii.length + a, v01 = v00 + 1, v10 = v00 + radii.length, v11 = v10 + 1;
          veil.idx.push(v00, v10, v11, v00, v11, v01);
        }
      }
    };

    /** Two veil sheets standing off a waterfall face (samples i0..i1), narrower than the channel. */
    const emitVeils = (samples: SplinePt[], yc: Float32Array, steepA: Float32Array, dist: Float32Array, i0: number, i1: number, halfW: number): void => {
      const a0 = Math.max(0, i0 - 1), a1 = Math.min(samples.length - 1, i1 + 1);
      if (a1 - a0 < 1) return;
      for (const [off, wScale, lift] of [[0.07, 0.85, 0.03], [0.15, 0.6, 0.05]] as const) {
        const base = veil.count;
        for (let i = a0; i <= a1; i++) {
          const p = samples[i]!;
          const pPrev = samples[Math.max(0, i - 1)]!, pNext = samples[Math.min(samples.length - 1, i + 1)]!;
          let tx = pNext.x - pPrev.x, tz = pNext.z - pPrev.z;
          const l = Math.hypot(tx, tz) || 1;
          tx /= l; tz /= l;
          const st = steepA[i]!;
          const o = off * Math.min(1, st * 1.6);
          for (let a = 0; a < 3; a++) {
            const side = a - 1;
            const wx = p.x - tz * halfW * wScale * side + tx * o;
            const wz = p.z + tx * halfW * wScale * side + tz * o;
            let end = i === a0 || i === a1 ? 0 : 1;
            let wy = yc[i]!;
            if (grid) {
              // Hug the grid's fall face; fade where the grid surface is no longer a face (pool, lip).
              // Off the grid (dry corners are NaN) keep the ribbon height and fade the vertex out.
              const gy = gridAt(grid.y, wx, wz);
              const gs = gridAt(grid.steep, wx, wz);
              if (Number.isFinite(gy) && Number.isFinite(gs)) {
                wy = gy;
                end *= Math.min(1, Math.max(0, (gs - 0.18) / 0.2));
              } else end = 0;
            }
            veil.vert(wx, wy + lift + st * 0.06, wz, side, dist[i]! * (1 + off), st, 0, 0, end, 2, 2, tx, tz);
          }
        }
        for (let i = 0; i < a1 - a0; i++) {
          for (let a = 0; a < 2; a++) {
            const v00 = base + i * 3 + a, v10 = v00 + 1, v01 = v00 + 3, v11 = v01 + 1;
            veil.idx.push(v00, v01, v11, v00, v11, v10);
          }
        }
      }
    };

    // -------------------------------------------------------------------------
    // Chain starts: springs first (shrines), then any flowing tile nothing flows into (lake outlets).
    // -------------------------------------------------------------------------
    const hasUp = new Uint8Array(size * size);
    for (let i = 0; i < size * size; i++) {
      const d = flowDir[i]!;
      if (d < 0 || !(flow[i]! > 0)) continue;
      const x = i % size, z = (i - x) / size;
      const nx = x + FLOW_DIRS[d]![0], nz = z + FLOW_DIRS[d]![1];
      if (nx >= 0 && nz >= 0 && nx < size && nz < size) hasUp[nz * size + nx] = 1;
    }
    const starts: Array<{ x: number; z: number; spring: boolean }> = [];
    for (const sp of eco.springs) {
      if (sp.x < 0 || sp.z < 0 || sp.x >= size || sp.z >= size) continue;
      if (flow[sp.z * size + sp.x]! <= 0) continue;
      starts.push({ x: sp.x, z: sp.z, spring: true });
    }
    for (let i = 0; i < size * size; i++) {
      // Wetted bank tiles are part of their channel (drawn by the surface grid), not sideways streams.
      if (!(flow[i]! > 0) || flowDir[i]! < 0 || hasUp[i] || field.bank[i]) continue;
      const x = i % size, z = (i - x) / size;
      if (!eco.springs.some((s) => s.x === x && s.z === z)) starts.push({ x, z, spring: false });
    }

    const traced = new Uint8Array(size * size);
    const bridges: Array<[number, number]> = [];
    const mills: Array<[number, number]> = [];
    const farFrom = (list: Array<[number, number]>, x: number, z: number, d: number): boolean => {
      const d2 = d * d;
      for (const [ox, oz] of list) if ((ox - x) * (ox - x) + (oz - z) * (oz - z) < d2) return false;
      return true;
    };
    const surfOf = (ti: number, x: number, z: number): number => {
      const s = fSurf[ti]!;
      return Number.isFinite(s) ? s : tileGround(t, x, z) + FALLBACK_LIFT;
    };

    // 04 | Sim-built wooden bridges (multi-tile spans across great rivers, 1:1 with eco.bridges).
    const simBridges = eco.bridges;
    if (simBridges) {
      for (let tz = 0; tz < size; tz++) {
        for (let tx = 0; tx < size; tx++) {
          const ti = tz * size + tx;
          const axis = simBridges[ti]!;
          if (axis !== 1 && axis !== 2) continue;
          const cx = tx + 0.5, cz = tz + 0.5;
          const yCur = groundY(t, cx, cz);
          const surf = surfOf(ti, tx, tz);
          // Check whether this bridge tile joins a neighbour along its crossing axis (multi-arch span).
          const dx = axis === 1 ? 1 : 0, dz = axis === 2 ? 1 : 0;
          const hasPrev = tx - dx >= 0 && tz - dz >= 0 && simBridges[(tz - dz) * size + (tx - dx)] === axis;
          const hasNext = tx + dx < size && tz + dz < size && simBridges[(tz + dz) * size + (tx + dx)] === axis;
          const scale = (hasPrev || hasNext) ? 0.84 : 0.92;
          // makeArchedBridgeGeo() spans along local X: axis 1 (E-W) -> rotY = 0, axis 2 (N-S) -> rotY = PI/2.
          const rotY = axis === 1 ? 0 : Math.PI / 2;
          bridges.push([cx, cz]);
          addProp({ kind: 'bridge', x: cx, y: Math.max(yCur + 0.02, surf - 0.03), z: cz, rotY, scale }, 0);
        }
      }
    }

    for (let sIdx = 0; sIdx < starts.length; sIdx++) {
      const st = starts[sIdx]!;
      const raw: RawPt[] = [];
      let cx = st.x, cz = st.z;
      let hitSea = false, merged = false, intoPool = false;
      let seaDx = 0, seaDz = 0;
      const seen = new Set<number>();
      for (let step = 0; step < size * 3; step++) {
        const ti = cz * size + cx;
        if (seen.has(ti)) break;
        seen.add(ti);
        const fl = flow[ti]!;
        raw.push({ x: cx + 0.5, z: cz + 0.5, flow: fl, isMouth: false, surf: surfOf(ti, cx, cz), ground: groundY(t, cx + 0.5, cz + 0.5), pool: fPool[ti] === 1 });
        if (fPool[ti] === 1 && step > 0) { intoPool = true; break; }
        const already = traced[ti] === 1;
        traced[ti] = 1;
        if (already && step > 0) { merged = true; break; }
        const dIdx = flowDir[ti]!;
        if (dIdx < 0) break;
        const [dx, dz] = FLOW_DIRS[dIdx]!;
        const nx = cx + dx, nz = cz + dz;
        if (nx < 0 || nz < 0 || nx >= size || nz >= size) break;
        if (isWaterTile(t, nx, nz)) {
          hitSea = true;
          seaDx = dx; seaDz = dz;
          raw.push({ x: nx + 0.5, z: nz + 0.5, flow: fl, isMouth: true, surf: SEA_Y, ground: groundY(t, nx + 0.5, nz + 0.5), pool: false });
          break;
        }
        cx = nx; cz = nz;
      }
      if (raw.length === 0) continue;

      // 01 | Springhead shrine and spring pool (mountain/river springs only — never submerged inside lakes).
      const s0 = raw[0]!;
      const sNext = raw[Math.min(1, raw.length - 1)]!;
      const sDirX = sNext.x - s0.x || 0, sDirZ = sNext.z - s0.z || 1;
      const sDirLen = Math.hypot(sDirX, sDirZ) || 1;
      const sUx = sDirX / sDirLen, sUz = sDirZ / sDirLen;
      if (st.spring && !s0.pool) {
        for (const back of [0.45, 0.78, 1.1]) {
          const shrineX = s0.x - sUx * back, shrineZ = s0.z - sUz * back;
          const stx = Math.floor(shrineX), stz = Math.floor(shrineZ);
          if (stx < 0 || stz < 0 || stx >= size || stz >= size) continue;
          const sti = stz * size + stx;
          if (fPool[sti]) continue;
          const shrineY = groundY(t, shrineX, shrineZ);
          const waterHere = wetAt(shrineX, shrineZ);
          if (Number.isFinite(waterHere) && shrineY < waterHere + 0.08) continue;
          if (shrineY <= WATER_LEVEL + 0.5) continue;
          addProp({ kind: 'shrine', x: shrineX, y: shrineY - 0.04, z: shrineZ, rotY: Math.atan2(sUx, sUz), scale: 0.95 }, 0.1);
          break;
        }
        if (!measured) addPoolDisc(s0.x + sUx * 0.12, s0.z + sUz * 0.12, 0.44);
        addMistCluster(s0.x + sUx * 0.1, s0.surf, s0.z + sUz * 0.1, 0.5, sIdx * 0.37);
      }
      if (raw.length < 2) continue;

      const samples = resamplePolyline(smoothPolyline(raw), 0.24);
      emitRibbon(raw, samples, 1.0, hitSea, merged || intoPool, !st.spring);

      // 05 | Estuary (fallback only: carved deltas come from the sim): braided branches and a reed bar.
      if (hitSea && raw.length >= 3 && !measured) {
        const mouth = raw[raw.length - 1]!, pre = raw[raw.length - 2]!;
        const len = Math.hypot(seaDx, seaDz) || 1;
        const ux = seaDx / len, uz = seaDz / len;
        const rx = -uz, rz = ux;
        const fl = mouth.flow;
        for (const side of [-1, 1]) {
          const pts: RawPt[] = [
            { ...pre, x: pre.x - ux * 0.2, z: pre.z - uz * 0.2, flow: fl * 0.55 },
            { ...pre, x: (pre.x + mouth.x) * 0.5 + rx * side * 0.52, z: (pre.z + mouth.z) * 0.5 + rz * side * 0.52, flow: fl * 0.5, surf: (pre.surf + SEA_Y) * 0.5 },
            { ...mouth, x: mouth.x + ux * 0.55 + rx * side * 0.92, z: mouth.z + uz * 0.55 + rz * side * 0.92, flow: fl * 0.45 },
          ];
          emitRibbon(pts, resamplePolyline(smoothPolyline(pts), 0.22), 0.65, true, false, true);
        }
        const barX = pre.x + ux * 0.65, barZ = pre.z + uz * 0.65;
        const barY = groundY(t, barX, barZ);
        if (barY > WATER_LEVEL - 0.15) {
          addProp({ kind: 'reeds', x: barX, y: Math.max(SEA_Y - 0.02, barY - 0.02), z: barZ, rotY: hash1(barX, barZ, 41) * 6.28, scale: 1.05 }, 0.1);
          addProp({ kind: 'reeds', x: barX + rx * 0.26, y: Math.max(SEA_Y - 0.02, barY - 0.03), z: barZ + rz * 0.26, rotY: hash1(barX, barZ, 43) * 6.28, scale: 0.85 }, 0.1);
        }
      }

      // 04 | Bridges where roads cross calm water; watermills next to villages.
      for (let i = 1; i < raw.length - 1; i++) {
        const pt = raw[i]!, pPrev = raw[i - 1]!, pNext = raw[i + 1]!;
        if (pt.pool) continue;
        const tx = Math.floor(pt.x), tz = Math.floor(pt.z);
        const ti = tz * size + tx;
        const yCur = groundY(t, pt.x, pt.z);
        if (pt.surf <= SEA_Y + 0.1) continue;
        const dx = pNext.x - pPrev.x, dz = pNext.z - pPrev.z;
        const dLen = Math.hypot(dx, dz) || 1;
        const ux = dx / dLen, uz = dz / dLen;
        const rx = -uz, rz = ux;
        const flowYaw = Math.atan2(ux, uz);
        const localDrop = Math.abs(pPrev.surf - pNext.surf) / dLen;
        const calm = localDrop < 0.18;
        const roadHere = roads[ti]! >= 40
          || (tx > 0 && roads[ti - 1]! >= 50)
          || (tx + 1 < size && roads[ti + 1]! >= 50)
          || (tz > 0 && roads[ti - size]! >= 50)
          || (tz + 1 < size && roads[ti + size]! >= 50);
        if (!simBridges && calm && roadHere && riverHalfWidth(pt.flow) < 1.0 && farFrom(bridges, pt.x, pt.z, 5.5) && farFromProps(pt.x, pt.z, 1.4)) {
          bridges.push([pt.x, pt.z]);
          addProp({ kind: 'bridge', x: pt.x, y: Math.max(yCur + 0.02, pt.surf - 0.05), z: pt.z, rotY: flowYaw, scale: 0.92 }, 0);
          continue;
        }
        if (farFrom(mills, pt.x, pt.z, 8.0)) {
          let nearHouse: { tribe: 0 | 1 } | null = null;
          for (const h of world.houses) {
            if (h.level < 2) continue;
            const hd = Math.hypot(h.x - pt.x, h.z - pt.z);
            if (hd > 1.2 && hd <= 3.6) { nearHouse = h; break; }
          }
          if (!nearHouse) continue;
          const bank = 0.72 + Math.max(0, riverHalfWidth(pt.flow) - 0.45);
          for (const side of [-1, 1]) {
            const mx = pt.x + rx * side * bank, mz = pt.z + rz * side * bank;
            const mtx = Math.floor(mx), mtz = Math.floor(mz);
            if (mtx < 1 || mtz < 1 || mtx >= size - 1 || mtz >= size - 1) continue;
            if (flow[mtz * size + mtx]! > 0 || Number.isFinite(fSurf[mtz * size + mtx]!) || !t.isFlat(mtx, mtz)) continue;
            if (!farFromProps(mx, mz, 1.5)) continue;
            let blocked = false;
            for (const h of world.houses) if (Math.hypot(h.x - mx, h.z - mz) < 1.1) { blocked = true; break; }
            if (blocked) continue;
            const my = groundY(t, mx, mz);
            const toRiverYaw = Math.atan2(-(pt.z - mz), pt.x - mx);
            mills.push([mx, mz]);
            addProp({ kind: 'watermill', x: mx, y: my, z: mz, rotY: toRiverYaw, scale: 0.9, tribe: nearHouse.tribe }, 0);
            const c = Math.cos(toRiverYaw), s = Math.sin(toRiverYaw);
            const wheelOff = 0.34 * 0.9;
            wheels.push({
              x: mx + c * wheelOff, y: my + 0.19 * 0.9, z: mz - s * wheelOff, rotY: toRiverYaw, scale: 0.9,
              speed: 1.6 + Math.min(1.8, localDrop * 2.5), phase: hash1(mx, mz, 71) * 6.28,
            });
            break;
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 03 | Lakes and ponds: flat surfaces at the pool level over pool tiles and a one-tile shore ring
    // (the terrain hides what lies under higher banks, so the shoreline follows the ground).
    // -------------------------------------------------------------------------
    if (measured) {
      const level = new Float32Array(size * size).fill(NaN);
      for (let i = 0; i < size * size; i++) {
        if (!fPool[i]) continue;
        const x = i % size, z = (i - x) / size;
        const s = fSurf[i]!;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx, zz = z + dz;
            if (xx < 0 || zz < 0 || xx >= size || zz >= size) continue;
            const j = zz * size + xx;
            // Pools draw themselves and rivers their ribbons; dry shore and still channel-side tiles join this pool.
            if (j !== i && (fPool[j] || flow[j]! > 0)) continue;
            if (!(level[j]! >= s)) level[j] = s;
          }
        }
      }
      for (let j = 0; j < size * size; j++) {
        const s = level[j]!;
        if (!Number.isFinite(s)) continue;
        const x = j % size, z = (j - x) / size;
        // Dressing: lily pads in the shallows of pool tiles, reeds along gentle lake banks.
        for (let q = 0; q < 2; q++) {
          const hx = x + 0.18 + hash1(x, z, 201 + q) * 0.64, hz = z + 0.18 + hash1(x, z, 203 + q) * 0.64;
          const g = groundY(t, hx, hz);
          const depth = s - g;
          const r = hash1(x, z, 205 + q);
          if (fPool[j] && depth > 0.04 && depth < 0.85 && r < 0.48) {
            addProp({ kind: 'lilies', x: hx, y: s - 0.006, z: hz, rotY: r * 40, scale: 1.0 + hash1(hx, hz, 207) * 0.6 }, 0.3);
          } else if (depth > -0.35 && depth < 0.18 && r < 0.65) {
            addProp({ kind: 'reeds', x: hx, y: Math.max(g, s - 0.1) - 0.02, z: hz, rotY: r * 40, scale: 0.95 + hash1(hx, hz, 209) * 0.5 }, 0.26);
          }
        }
      }
      if (!grid) throw new Error('surface grid missing');
      const gn = grid.n, cn = gn - 1;
      const vMap = new Int32Array(gn * gn).fill(-1);
      const vid = (v: number): number => {
        let k = vMap[v]!;
        if (k < 0) {
          const a = v % gn, b = (v - a) / gn;
          const wx = a / grid.sub, wz = b / grid.sub;
          k = W.vert(wx, grid.y[v]!, wz, wx, wz, grid.steep[v]!, grid.foam[v]!, grid.bias[v]!, grid.fade[v]!,
            grid.speed[v]!, grid.still[v]!, grid.dirX[v]!, grid.dirZ[v]!);
          vMap[v] = k;
        }
        return k;
      };
      for (let b = 0; b < cn; b++) {
        for (let a = 0; a < cn; a++) {
          if (!grid.cells[b * cn + a]) continue;
          const v = b * gn + a;
          const v00 = vid(v), v10 = vid(v + 1), v01 = vid(v + gn), v11 = vid(v + gn + 1);
          W.idx.push(v00, v01, v11, v00, v11, v10);
        }
      }
    } else {
      // Fallback: closed highland basins become small pond discs.
      for (let tz = 0; tz < size; tz++) {
        for (let tx = 0; tx < size; tx++) {
          const ti = tz * size + tx;
          if (flow[ti]! > 1.2 && flowDir[ti] === -1) {
            addPoolDisc(tx + 0.5, tz + 0.5, Math.min(0.75, 0.46 + Math.sqrt(flow[ti]!) * 0.08));
            const r = hash1(tx, tz, 211);
            if (r < 0.6) addProp({ kind: 'lilies', x: tx + 0.5 + (r - 0.3) * 0.5, y: groundY(t, tx + 0.5, tz + 0.5) + 0.075, z: tz + 0.5 + (0.3 - r) * 0.4, rotY: r * 30, scale: 1 }, 0.3);
          }
        }
      }
    }

    const geo = W.build();
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.visible = W.idx.length > 0;

    const vGeo = veil.build();
    veilMesh.geometry.dispose();
    veilMesh.geometry = vGeo;
    veilMesh.visible = veil.idx.length > 0;

    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.BufferAttribute(mPos.view(), 3));
    mGeo.setAttribute('uv', new THREE.BufferAttribute(mUv.view(), 2));
    mGeo.setAttribute('aPhase', new THREE.Float32BufferAttribute(mPhase, 2));
    mGeo.setIndex(mIdx);
    mistMesh.geometry.dispose();
    mistMesh.geometry = mGeo;
    mistMesh.visible = mIdx.length > 0;

    propsLayer.setPlacements(props, wheels, rocks);
  }

  const hide = (): void => {
    mesh.visible = false;
    veilMesh.visible = false;
    mistMesh.visible = false;
  };

  return {
    mesh,
    update(world, timeSec) {
      uTime.value = timeSec;
      fresh.uTime.value = timeSec;
      propsLayer.animate(timeSec);
      const eco = world.ecology;
      if (!eco) {
        hide();
        return;
      }
      // Rebuild on hydrology changes (the sim recomputes hydrology after every terrain edit); roads
      // and houses only when they touch bridges or mills.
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
      fresh.uTime.value = timeSec;
      fresh.syncHeightTexture();
      propsLayer.animate(timeSec);
    },
    applySettings(s) {
      fresh.applySettings(s);
    },
    applyLook(look) {
      fresh.applyLook(look);
    },
    get version() { return version; },
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      scene.remove(veilMesh);
      veilMesh.geometry.dispose();
      fresh.dispose();
      maskTex?.dispose();
      scene.remove(mistMesh);
      mistMesh.geometry.dispose();
      mistMat.dispose();
      propsLayer.dispose();
    },
  };
}
