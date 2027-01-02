import * as THREE from 'three';
import { MeshBasicNodeMaterial, SpriteNodeMaterial } from 'three/webgpu';
import type { UniformNode } from 'three/webgpu';
import {
  Fn, uniform, attribute, uv, vec4, float, abs, pow, sin, mix, smoothstep, length, max,
  positionWorld,
} from 'three/tsl';
import { EARTHQUAKE_RADIUS, SWAMP_RADIUS } from '../sim/powers';
import type { TsunamiPlan } from '../sim/tsunami';
import type { PowerId } from '../sim/types';
import type { PickResult, Tile } from './picking';
import type { LevelOp, PowerSource } from './brush';
import { tsunamiBoundaryLoops, tsunamiReticleAnchor, type TsunamiReticleAnchor } from './tsunamiPreview';
import { overlayMRT } from '../render/sceneNormals';

/**
 * Terrain-tool display flags. `exact`: this is the op that will fire, so the Shift/Ctrl preview must not invert it
 * (drag-to-level, #117). `idle`: the tile is already level at the drag target, so nothing fires there: a dimmed gold
 * column without arrows. `warn`: allowed, but the edit would destroy or flood the player's houses (#115): amber, throbbing.
 */
export interface TerrainBrushFlags { blocked?: boolean; exact?: boolean; idle?: boolean; warn?: boolean }

/** What the cursor feedback shows. */
export type BrushMode =
  | { kind: 'none' }
  | ({ kind: 'raise' } & TerrainBrushFlags)
  | ({ kind: 'lower' } & TerrainBrushFlags)
  /** `invalid`: the hovered spot is not a valid target (a Tsunami needs a coast): drawn in the unaffordable style. */
  | { kind: 'power'; power: PowerId; affordable?: boolean; invalid?: boolean };

export interface BrushFeedbackOptions {
  /** Smooth rendered ground height, e.g. `(x, z) => groundY(terrain, x, z)`. */
  groundY(x: number, z: number): number;
  /** Terrain size in tiles (`terrain.size`). */
  size: number;
  /** Ring radius per power in world units. Defaults: sim SWAMP_RADIUS / EARTHQUAKE_RADIUS, tsunami 1.2 (target ring). */
  radius?: Partial<Record<PowerId, number>>;
  /** Holding Shift previews the opposite terrain tool (matches attachInput). Default true. */
  trackShift?: boolean;
}

export interface BrushFeedback {
  /** Cursor target, or null to hide. Pass the same PickResult the input layer uses. */
  setPick(pick: PickResult | null): void;
  setMode(mode: BrushMode): void;
  /** Player houses the current edit would destroy or flood (#115): amber markers while the mode has `warn`. */
  setWarnTiles(tiles: readonly Tile[] | null): void;
  /** Tsunami preview (#44): the predicted wave for the hovered tile (`predictTsunami`), shown while Tsunami is armed. */
  setTsunamiPlan(plan: TsunamiPlan | null): void;
  /** True while Shift/Ctrl is held, i.e. the preview (and the click) use the opposite raise/lower tool. */
  inverted(): boolean;
  /** Brief flash, e.g. when an action is emitted. */
  pulse(): void;
  /** Animate and re-drape on the current terrain. Call once per frame with seconds. */
  update(dt: number): void;
  dispose(): void;
}

/**
 * Brush mode for the current power-bar state. During a drag-to-level, pass the input handle's `levelOp()` as
 * `level`: a raise/lower is shown as that exact op (no Shift preview), 'level' as the idle column.
 * `warn`: the edit would cost the player houses (#115); ignored when blocked or idle.
 */
export function brushModeOf(src: PowerSource | null, blocked = false, level: LevelOp | null = null, warn = false): BrushMode {
  const p = src?.selected() ?? null;
  if (p) return { kind: 'power', power: p, affordable: src?.affordable?.(p) ?? true };
  const t = src?.terrainMode?.() ?? null;
  if (!t) return { kind: 'none' };
  if (level === 'level') return { kind: t, exact: true, idle: true };
  const kind = level ?? t;
  const exact = level !== null ? { exact: true } : {};
  return warn && !blocked ? { kind, blocked, warn: true, ...exact } : { kind, blocked, ...exact };
}

// Saturated on purpose: the post pipeline's AgX tone mapping pulls bright additive light toward white.
const GOLD = new THREE.Color(1.0, 0.62, 0.12);
const POWER_COLOR: Record<PowerId, THREE.Color> = {
  swamp: new THREE.Color(0.35, 1.0, 0.1),
  earthquake: new THREE.Color(1.0, 0.32, 0.04),
  tsunami: new THREE.Color(0.14, 0.88, 1.0),
};
/** Rich warm gold for the Tsunami seaward reticle rings and center flare (matches reference-endgoal-flooded-coast.jpg). */
const TSUNAMI_GOLD = new THREE.Color(1.0, 0.62, 0.10);
const POOR = new THREE.Color(0.75, 0.16, 0.12);
const POOR_ALT = new THREE.Color(0.88, 0.34, 0.18);

const LOWER = new THREE.Color(1.0, 0.36, 0.04);
/** House-loss warning (#115): yellow amber, between the gold/orange tools and the red `blocked` state, and throbbing. */
const WARN = new THREE.Color(1.0, 0.74, 0.0);
/** At most this many Tsunami preview tiles are drawn (a wave reaches ~60-120 tiles). */
const MAX_TSUNAMI_TILES = 200;
/** At most this many house markers are drawn (they share the brush meshes, so no extra draw calls). */
const MAX_WARN_MARKERS = 32;
/** Marker: outline grown past the tile so it shows around the house, and corner posts this tall. */
const WARN_PAD = 0.1;
const WARN_POST_H = 0.9;
/** Deeper gold for the raise column so its beams survive tone mapping as gold, not cream. */
const COLUMN = new THREE.Color(1.0, 0.5, 0.04);
const LIFT = 0.05;
const X_AXIS = new THREE.Vector3(1, 0, 0);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const STEP = 1 / 6; // drape sample spacing (matches the render mesh subdivision)
/** Height of the golden column above the tile's highest corner. */
const BOX_H = 1.05;
const ARROWS = 3;
/** Arrow offsets from the tile centre (x, z) and phase. */
const ARROW_SLOTS: [number, number, number][] = [[0, 0, 0], [-0.24, 0.2, 0.36], [0.24, -0.2, 0.68]];

interface AdditiveBrushMat {
  mat: MeshBasicNodeMaterial;
  uniforms: {
    uColor: UniformNode<'color'>;
    uAltColor?: UniformNode<'color'>;
    uGain: UniformNode<'float'>;
    uTime: UniformNode<'float'>;
    uDir?: UniformNode<'float'>;
    uSquare?: UniformNode<'float'>;
  };
}

function makeAdditiveMat(): MeshBasicNodeMaterial {
  const mat = new MeshBasicNodeMaterial();
  mat.transparent = true;
  mat.depthWrite = false;
  mat.blending = THREE.AdditiveBlending;
  mat.side = THREE.DoubleSide;
  mat.toneMapped = false;
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -2;
  mat.polygonOffsetUnits = -4;
  mat.mrtNode = overlayMRT();
  return mat;
}

function makeRibbonMat(): AdditiveBrushMat {
  const uColor = uniform(GOLD.clone());
  const uAltColor = uniform(TSUNAMI_GOLD.clone());
  const uGain = uniform(1);
  const uTime = uniform(0);
  const edge = attribute('edge', 'float');
  // aStyle: x = alpha, y = 0..1 blend from uColor to uAltColor (lets Tsunami mix cyan + gold in one draw).
  const style = attribute('aStyle', 'vec2');
  const out = Fn(() => {
    const e = abs(edge);
    const core = smoothstep(0.28, 0.0, e);
    const glow = pow(float(1.0).sub(e), 2.2).mul(0.55);
    const col = mix(uColor, uAltColor, style.y);
    return vec4(col.mul(core.mul(2.2).add(glow.mul(1.2))).mul(uGain), style.x);
  })();
  const mat = makeAdditiveMat();
  mat.colorNode = out.rgb;
  mat.opacityNode = out.a;
  return { mat, uniforms: { uColor, uAltColor, uGain, uTime } };
}

function makeCurtainMat(): AdditiveBrushMat {
  const uColor = uniform(GOLD.clone());
  const uGain = uniform(1);
  const uTime = uniform(0);
  const uDir = uniform(1);
  const vAttr = attribute('v', 'float');
  const out = Fn(() => {
    const fade = pow(float(1.0).sub(vAttr), 1.6);
    const band = float(0.5).add(sin(vAttr.mul(9.0).sub(uTime.mul(3.2).mul(uDir)).add(positionWorld.x.add(positionWorld.z).mul(0.6))).mul(0.5));
    const a = fade.mul(float(0.7).add(band.mul(0.5)));
    return uColor.mul(a).mul(uGain);
  })();
  const mat = makeAdditiveMat();
  mat.colorNode = out;
  return { mat, uniforms: { uColor, uGain, uTime, uDir } };
}

function makeGlowMat(): AdditiveBrushMat {
  const uColor = uniform(GOLD.clone());
  const uAltColor = uniform(TSUNAMI_GOLD.clone());
  const uGain = uniform(1);
  const uTime = uniform(0);
  const uSquare = uniform(0);
  // aKind: x = mode (0 radial halo, 1 square tile fill, 2 seamless flat wash), y = 0..1 blend to uAltColor.
  const kindAttr = attribute('aKind', 'vec2');
  const out = Fn(() => {
    const p = uv().mul(2.0).sub(1.0);
    const d = mix(length(p), max(abs(p.x), abs(p.y)), uSquare);
    const halo = smoothstep(1.0, 0.0, d);
    const fill = float(0.32).add(pow(d, 4.0).mul(0.68));
    const flat = float(0.24);
    const k = kindAttr.x;
    const shape = mix(mix(halo, fill, smoothstep(0.0, 1.0, k)), flat, smoothstep(1.0, 2.0, k));
    const a = shape.mul(float(0.75).add(sin(uTime.mul(4.0)).mul(0.1)));
    const col = mix(uColor, uAltColor, kindAttr.y);
    return col.mul(a).mul(uGain);
  })();
  const mat = makeAdditiveMat();
  mat.colorNode = out;
  return { mat, uniforms: { uColor, uAltColor, uGain, uTime, uSquare } };
}

/** Growable vertex/index buffers for a mesh rebuilt each frame. */
class Builder {
  pos: number[] = [];
  a: number[] = [];
  b: number[] = [];
  idx: number[] = [];
  reset(): void { this.pos.length = 0; this.a.length = 0; this.b.length = 0; this.idx.length = 0; }
  vert(x: number, y: number, z: number, a: number, b0 = 0, b1?: number): number {
    this.pos.push(x, y, z);
    this.a.push(a);
    this.b.push(b0);
    if (b1 !== undefined) this.b.push(b1);
    return this.pos.length / 3 - 1;
  }
  quad(i0: number, i1: number, i2: number, i3: number): void { this.idx.push(i0, i1, i2, i1, i3, i2); }
  flush(geo: THREE.BufferGeometry, aName: string, bName: string | null, itemA = 1, itemB = 1): void {
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute(aName, new THREE.Float32BufferAttribute(this.a, itemA));
    if (bName) geo.setAttribute(bName, new THREE.Float32BufferAttribute(this.b, itemB));
    geo.setIndex(this.idx);
  }
}

function arrowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 96;
  const g = c.getContext('2d')!;
  g.translate(32, 50);
  const path = (): void => {
    g.beginPath();
    g.moveTo(0, -38);
    g.lineTo(22, -12);
    g.lineTo(8, -12);
    g.lineTo(8, 34);
    g.lineTo(-8, 34);
    g.lineTo(-8, -12);
    g.lineTo(-22, -12);
    g.closePath();
  };
  g.shadowColor = 'rgba(255,200,80,1)';
  g.shadowBlur = 12;
  const grd = g.createLinearGradient(0, -38, 0, 34);
  grd.addColorStop(0, 'rgba(255,250,220,1)');
  grd.addColorStop(0.5, 'rgba(255,214,110,.85)');
  grd.addColorStop(1, 'rgba(255,170,40,0)');
  g.fillStyle = grd;
  path();
  g.fill();
  g.shadowBlur = 0;
  g.strokeStyle = 'rgba(255,245,200,.9)';
  g.lineWidth = 2;
  path();
  g.stroke();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * Glowing golden cursor feedback in the 3D scene.
 * Raise/lower: exactly one tile (the sim edits `pick.tile`). A golden column outline stands on that
 * tile: draped ground outline, glowing pillars and top rim, faint level lines, light curtains on the
 * walls, a soft additive glow on the tile top, and arrows rising (raise) or sinking (lower). Powers: a pulsing ring in the power's
 * colour with the power's radius (red-grey when unaffordable or an invalid target, crossed when invalid). Tsunami with a
 * valid target: the predicted wave (`addTsunamiPreview`). Never touches sim state.
 */
export function createBrushFeedback(scene: THREE.Scene, opts: BrushFeedbackOptions): BrushFeedback {
  const radius: Record<PowerId, number> = {
    swamp: SWAMP_RADIUS, earthquake: EARTHQUAKE_RADIUS, tsunami: 1.2, ...opts.radius,
  };
  const group = new THREE.Group();
  group.name = 'gg-brush-feedback';
  group.renderOrder = 20;
  scene.add(group);

  const ribbonB = makeRibbonMat();
  const curtainB = makeCurtainMat();
  const glowB = makeGlowMat();
  const ribbonMat = ribbonB.mat;
  const curtainMat = curtainB.mat;
  const glowMat = glowB.mat;
  const ribbonGeo = new THREE.BufferGeometry();
  const curtainGeo = new THREE.BufferGeometry();
  const glowGeo = new THREE.BufferGeometry();
  const ribbon = new THREE.Mesh(ribbonGeo, ribbonMat);
  const curtain = new THREE.Mesh(curtainGeo, curtainMat);
  const glow = new THREE.Mesh(glowGeo, glowMat);
  for (const [m, o] of [[glow, 0], [curtain, 1], [ribbon, 2]] as const) {
    m.frustumCulled = false;
    m.renderOrder = 20 + o;
    group.add(m);
  }

  const arrowTex = arrowTexture();
  const arrows = Array.from({ length: ARROWS }, () => {
    const mat = new SpriteNodeMaterial({
      map: arrowTex, color: GOLD.clone(), transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, toneMapped: false,
    });
    mat.mrtNode = overlayMRT();
    const s = new THREE.Sprite(mat);
    s.scale.set(0.5, 0.75, 1);
    s.renderOrder = 23;
    group.add(s);
    return s;
  });

  let pick: PickResult | null = null;
  let warnTiles: Tile[] = [];
  let tsunamiPlan: TsunamiPlan | null = null;
  let tsunamiLoops: [number, number][][] = [];
  let tsunamiAnchor: TsunamiReticleAnchor | null = null;
  let mode: BrushMode = { kind: 'raise' };
  let shift = false;
  let time = 0;
  let flash = 0;
  const rb = new Builder();
  const tmpD = new THREE.Vector3();
  const tmpP1 = new THREE.Vector3();
  const tmpP2 = new THREE.Vector3();
  const corner = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const cornerTop = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const mid = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const cb = new Builder();
  const gb = new Builder();
  const size = opts.size;
  const gy = (x: number, z: number): number => {
    const cx = Math.min(size, Math.max(0, x));
    const cz = Math.min(size, Math.max(0, z));
    return Math.max(opts.groundY(cx, cz), 0.2);
  };

  /** Ribbon along a polyline, draped on terrain or pinned flat at `fixedY` (e.g. seaward Tsunami reticle on water). */
  function addRibbon(
    pts: [number, number][], width: number, closed: boolean, alpha = 1, tint = 0, lift = LIFT, fixedY?: number,
  ): void {
    const n = pts.length;
    const hw = width / 2;
    let prev = -1;
    for (let i = 0; i < n; i++) {
      const a = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]!;
      const b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]!;
      let tx = b[0] - a[0];
      let tz = b[1] - a[1];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l; tz /= l;
      const [px, pz] = pts[i]!;
      const lx = px - tz * hw;
      const lz = pz + tx * hw;
      const rx = px + tz * hw;
      const rz = pz - tx * hw;
      const ly = fixedY !== undefined ? fixedY + lift : gy(lx, lz) + lift;
      const ry = fixedY !== undefined ? fixedY + lift : gy(rx, rz) + lift;
      const i0 = rb.vert(lx, ly, lz, -1, alpha, tint);
      rb.vert(rx, ry, rz, 1, alpha, tint);
      if (prev >= 0) rb.quad(prev, prev + 1, i0, i0 + 1);
      prev = i0;
    }
    if (closed && n > 1) rb.quad(prev, prev + 1, rb.pos.length / 3 - 2 * n, rb.pos.length / 3 - 2 * n + 1);
  }
  /** Glowing 3D line segment: two crossed quads so it reads from any camera angle. */
  function addBeam(a: THREE.Vector3, b: THREE.Vector3, width: number, alpha = 1, tint = 0): void {
    const d = tmpD.subVectors(b, a).normalize();
    const p1 = tmpP1.crossVectors(d, Math.abs(d.y) > 0.9 ? X_AXIS : Y_AXIS).normalize().multiplyScalar(width / 2);
    const p2 = tmpP2.crossVectors(d, p1).normalize().multiplyScalar(width / 2);
    for (const p of [p1, p2]) {
      const i0 = rb.vert(a.x - p.x, a.y - p.y, a.z - p.z, -1, alpha, tint);
      rb.vert(a.x + p.x, a.y + p.y, a.z + p.z, 1, alpha, tint);
      rb.vert(b.x - p.x, b.y - p.y, b.z - p.z, -1, alpha, tint);
      rb.vert(b.x + p.x, b.y + p.y, b.z + p.z, 1, alpha, tint);
      rb.quad(i0, i0 + 1, i0 + 2, i0 + 3);
    }
  }
  const line = (x0: number, z0: number, x1: number, z1: number): [number, number][] => {
    const len = Math.hypot(x1 - x0, z1 - z0);
    const k = Math.max(1, Math.ceil(len / STEP));
    const out: [number, number][] = [];
    for (let i = 0; i <= k; i++) out.push([x0 + ((x1 - x0) * i) / k, z0 + ((z1 - z0) * i) / k]);
    return out;
  };
  /** Subdivide a polyline (open or closed) so terrain draping follows cliffs and terraces smoothly. */
  const drapePoly = (pts: [number, number][], closed: boolean, step = STEP): [number, number][] => {
    const out: [number, number][] = [];
    const n = pts.length;
    const segs = closed ? n : n - 1;
    for (let i = 0; i < segs; i++) {
      const a = pts[i]!, b = pts[(i + 1) % n]!;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const k = Math.max(1, Math.ceil(len / step));
      for (let s = 0; s < k; s++) out.push([a[0] + ((b[0] - a[0]) * s) / k, a[1] + ((b[1] - a[1]) * s) / k]);
    }
    if (!closed && n > 0) out.push(pts[n - 1]!);
    return out;
  };
  const circle = (cx: number, cz: number, r: number): [number, number][] => {
    const k = Math.max(24, Math.ceil((2 * Math.PI * r) / (STEP * 2)));
    const out: [number, number][] = [];
    for (let i = 0; i < k; i++) {
      const a = (i / k) * Math.PI * 2;
      out.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
    return out;
  };
  /** Draped quad grid over [x0,x1]x[z0,z1] with uv 0..1. `kind`: 0 radial halo, 1 square tile, 2 flat wash. */
  function addGlow(
    x0: number, z0: number, x1: number, z1: number, kind = 0, lift = LIFT * 0.6, tint = 0, fixedY?: number,
  ): void {
    const k = Math.max(2, Math.ceil(Math.max(x1 - x0, z1 - z0) / (STEP * 2)));
    const base = gb.pos.length / 3;
    for (let j = 0; j <= k; j++)
      for (let i = 0; i <= k; i++) {
        const x = x0 + ((x1 - x0) * i) / k;
        const z = z0 + ((z1 - z0) * j) / k;
        gb.pos.push(x, (fixedY !== undefined ? fixedY : gy(x, z)) + lift, z);
        gb.a.push(kind, tint);
        gb.b.push(i / k, j / k);
      }
    for (let j = 0; j < k; j++)
      for (let i = 0; i < k; i++) {
        const a = base + j * (k + 1) + i;
        gb.quad(a, a + 1, a + k + 1, a + k + 2);
      }
  }
  /** Vertical light walls along a closed polyline, from the ground up to a flat top at `topY`. */
  function addCurtain(pts: [number, number][], topY: number): void {
    let prev = -1;
    const first = cb.pos.length / 3;
    for (const [x, z] of pts) {
      const y = gy(x, z) + LIFT;
      const i0 = cb.vert(x, y, z, 0);
      cb.vert(x, topY, z, 1);
      if (prev >= 0) cb.quad(prev, prev + 1, i0, i0 + 1);
      prev = i0;
    }
    cb.quad(prev, prev + 1, first, first + 1);
  }

  /** Amber outline, corner posts and halo around each warned house tile, in the brush's own meshes. */
  function addWarnMarkers(): void {
    const count = Math.min(warnTiles.length, MAX_WARN_MARKERS);
    for (let k = 0; k < count; k++) {
      const { x, z } = warnTiles[k]!;
      const x0 = x - WARN_PAD, z0 = z - WARN_PAD, x1 = x + 1 + WARN_PAD, z1 = z + 1 + WARN_PAD;
      addRibbon([
        ...line(x0, z0, x1, z0).slice(0, -1), ...line(x1, z0, x1, z1).slice(0, -1),
        ...line(x1, z1, x0, z1).slice(0, -1), ...line(x0, z1, x0, z0).slice(0, -1),
      ], 0.1, true);
      for (const [cx, cz] of [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const) {
        const y = gy(cx, cz) + LIFT;
        mid[0]!.set(cx, y, cz);
        mid[1]!.set(cx, y + WARN_POST_H, cz);
        addBeam(mid[0]!, mid[1]!, 0.07, 0.8);
      }
      addGlow(x0 - 0.3, z0 - 0.3, x1 + 0.3, z1 + 0.3, 0, LIFT * 0.4);
    }
  }

  /**
   * Tsunami preview (#44, styled after `docs/art/reference-endgoal-flooded-coast.jpg`):
   * - On land: a crisp glowing turquoise boundary contour hugging the predicted flood zone (smoothed perimeter loops
   *   draped over cliffs/terraces) with a soft borderless turquoise wash inside so villages stay clear underneath.
   * - At sea: concentric golden-to-cyan arcane targeting rings just offshore of the coast with a bright luminous center
   *   flare and a bold hollow outlined arrow pointing inland along the wave's travel direction.
   * All rendered inside the shared ribbon and glow meshes (zero extra draw calls).
   */
  function addTsunamiPreview(plan: TsunamiPlan, poor: boolean, pulse: number): void {
    // 1. Soft seamless interior wash over the predicted flood tiles (no checkerboard tile borders).
    const count = Math.min(plan.tiles.length, MAX_TSUNAMI_TILES);
    for (let i = 0; i < count; i++) {
      const c = plan.tiles[i]!;
      addGlow(c.x, c.z, c.x + 1, c.z + 1, 2, LIFT * 0.55, 0);
    }

    // 2. Crisp glowing turquoise perimeter outline hugging the flood boundary (outer halo + sharp core).
    for (let l = 0; l < tsunamiLoops.length; l++) {
      const draped = drapePoly(tsunamiLoops[l]!, true, STEP);
      addRibbon(draped, 0.42, true, 0.34, 0, LIFT * 0.9);
      addRibbon(draped, 0.14, true, 0.98, 0, LIFT * 1.1);
    }

    // 3. Seaward concentric golden-cyan targeting reticle + sleek hollow direction arrow, pinned flat on sea level
    // so rings float cleanly in the coastal surf and clip naturally against cliffs instead of climbing rock faces.
    const anchor = tsunamiAnchor ?? tsunamiReticleAnchor(plan);
    const { cx, cz } = anchor;
    const { dirX, dirZ } = plan;
    const px = -dirZ, pz = dirX;
    const local = (u: number, v: number): [number, number] => [cx + dirX * u + px * v, cz + dirZ * u + pz * v];
    const beat = 0.5 + 0.5 * Math.sin(time * 3.8);
    const seaY = 0.24; // just above SEA_Y (0.2)
    const liftSea = LIFT * 1.4;

    // Outer wide cyan wave ripple ring + gentle expanding cyan ripple.
    addRibbon(circle(cx, cz, 4.15), 0.16, true, 0.42, 0, liftSea, seaY);
    const f = (time * 0.45) % 1;
    addRibbon(circle(cx, cz, 1.35 + 3.05 * f), 0.20, true, (1 - f) * 0.48, 0, liftSea, seaY);

    // Main luminous warm-gold compass ring (soft wide gold aura + crisp golden core) + fine inner golden ring.
    const goldRing = circle(cx, cz, 3.05);
    addRibbon(goldRing, 0.58, true, 0.28, 1, liftSea, seaY);
    addRibbon(goldRing, 0.22 + beat * 0.03, true, 0.96, 1, liftSea + 0.01, seaY);
    addRibbon(circle(cx, cz, 2.55), 0.09, true, 0.34, 1, liftSea, seaY);

    // Inner bright cyan ring + warm-gold inner rim + radiant focal burst under the arrow shaft.
    addRibbon(circle(cx, cz, 1.32), 0.20, true, 0.90, 0, liftSea, seaY);
    addRibbon(circle(cx, cz, 1.15), 0.08, true, 0.48, 1, liftSea + 0.01, seaY);
    addRibbon(circle(cx, cz, 0.46), 0.15, true, 0.96, 1, liftSea + 0.01, seaY);
    addGlow(cx - 2.2, cz - 2.2, cx + 2.2, cz + 2.2, 0, liftSea * 0.6, 1, seaY);
    addGlow(cx - 0.9, cz - 0.9, cx + 0.9, cz + 0.9, 0, liftSea * 0.8, 1, seaY);

    // Sleek hollow outlined arrow pointing inland along (dirX, dirZ): outer cyan glow + sharp bright cyan-gold rim.
    const arrowPoly = drapePoly([
      local(-3.45, 0),
      local(-3.90, -0.32),
      local(0.95, -0.34),
      local(0.70, -1.08),
      local(2.95, 0),
      local(0.70, 1.08),
      local(0.95, 0.34),
      local(-3.90, 0.32),
    ], true, STEP);
    addRibbon(arrowPoly, 0.36, true, 0.48, 0, liftSea + 0.02, seaY);
    addRibbon(arrowPoly, 0.13, true, 1.0, 0.35, liftSea + 0.03, seaY);

    // Warm golden inner arrowhead chevron accent.
    const innerHead = drapePoly([local(1.12, -0.64), local(2.38, 0), local(1.12, 0.64)], false, STEP);
    addRibbon(innerHead, 0.11, false, 0.88, 1, liftSea + 0.035, seaY);

    // Subtle animated arc ahead of the arrow tip guiding the eye toward the flooded shore.
    const sf = (time * 0.6) % 1;
    const su = 2.6 + sf * 1.8;
    const arcPts: [number, number][] = [];
    for (let i = -6; i <= 6; i++) {
      const a = (i / 6) * 0.55;
      arcPts.push(local(su + (Math.cos(a) - 1) * 2.2, Math.sin(a) * 2.2));
    }
    addRibbon(arcPts, 0.18, false, Math.sin(Math.PI * sf) * 0.68, 0.15, liftSea + 0.01, seaY);

    const primary = poor ? POOR : POWER_COLOR.tsunami;
    const secondary = poor ? POOR_ALT : TSUNAMI_GOLD;
    ribbonB.uniforms.uColor.value.copy(primary);
    ribbonB.uniforms.uAltColor!.value.copy(secondary);
    glowB.uniforms.uColor.value.copy(primary).multiplyScalar(0.5);
    glowB.uniforms.uAltColor!.value.copy(secondary).multiplyScalar(0.75);
    glowB.uniforms.uSquare!.value = 0;
    ribbonB.uniforms.uGain.value = (poor ? 0.68 : 0.90) * pulse;
    glowB.uniforms.uGain.value = (poor ? 0.45 : 0.78) * pulse;
  }

  function effective(): BrushMode {
    if (mode.kind === 'power' || mode.kind === 'none' || !shift || mode.exact) return mode;
    return { kind: mode.kind === 'raise' ? 'lower' : 'raise', blocked: mode.blocked, idle: mode.idle, warn: mode.warn };
  }

  function rebuild(): void {
    rb.reset(); cb.reset(); gb.reset();
    const m = effective();
    const visible = pick !== null && m.kind !== 'none';
    group.visible = visible;
    if (!visible || !pick) return;
    const pulse = 1 + flash * 1.2;

    if (m.kind === 'power' && m.power === 'tsunami' && tsunamiPlan && m.invalid !== true) {
      addTsunamiPreview(tsunamiPlan, m.affordable === false, pulse);
      curtain.visible = false;
      for (const a of arrows) a.visible = false;
    } else if (m.kind === 'power') {
      const color = m.affordable === false || m.invalid === true ? POOR : POWER_COLOR[m.power];
      const r = radius[m.power];
      const cx = pick.tile.x + 0.5;
      const cz = pick.tile.z + 0.5;
      const beat = 0.5 + 0.5 * Math.sin(time * 5);
      addRibbon(circle(cx, cz, r), 0.34 + beat * 0.08, true);
      addRibbon(circle(cx, cz, r * 0.55), 0.14, true, 0.45);
      addRibbon(circle(cx, cz, 0.32), 0.12, true, 0.9);
      // Two ripples travelling outward, fading.
      for (const off of [0, 0.5]) {
        const f = (time * 0.7 + off) % 1;
        addRibbon(circle(cx, cz, r * (0.15 + 0.85 * f)), 0.22, true, (1 - f) * 0.8);
      }
      addGlow(cx - r * 1.08, cz - r * 1.08, cx + r * 1.08, cz + r * 1.08);
      ribbonB.uniforms.uColor.value.copy(color);
      glowB.uniforms.uColor.value.copy(color).multiplyScalar(0.55);
      glowB.uniforms.uSquare!.value = 0;
      const poor = m.affordable === false || m.invalid === true;
      if (m.invalid === true) { // a cross through the ring: nothing would happen here
        const k = r * 0.6;
        addRibbon(line(cx - k, cz - k, cx + k, cz + k), 0.16, false);
        addRibbon(line(cx - k, cz + k, cx + k, cz - k), 0.16, false);
      }
      ribbonB.uniforms.uGain.value = (poor ? 0.7 : 1) * pulse;
      glowB.uniforms.uGain.value = (poor ? 0.5 : 1) * pulse;
      curtain.visible = false;
      for (const a of arrows) a.visible = false;
    } else {
      // Footprint: exactly the target tile, as a golden column standing on its surface.
      const x0 = Math.min(size - 1, Math.max(0, pick.tile.x));
      const z0 = Math.min(size - 1, Math.max(0, pick.tile.z));
      const x1 = x0 + 1;
      const z1 = z0 + 1;
      const lower = m.kind === 'lower';
      const cs: [number, number][] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      let top = -Infinity;
      cs.forEach(([x, z], i) => {
        const y = gy(x, z) + LIFT;
        corner[i]!.set(x, y, z);
        top = Math.max(top, y);
      });
      const topY = top + BOX_H * (1 + flash * 0.35);
      cs.forEach(([x, z], i) => cornerTop[i]!.set(x, topY, z));
      // Ground outline hugging the (possibly sloped) tile.
      const perim = [
        ...line(x0, z0, x1, z0).slice(0, -1), ...line(x1, z0, x1, z1).slice(0, -1),
        ...line(x1, z1, x0, z1).slice(0, -1), ...line(x0, z1, x0, z0).slice(0, -1),
      ];
      addRibbon(perim, 0.14, true);
      // Box edges: four pillars, the top rim, and two faint level lines across each face.
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        addBeam(corner[i]!, cornerTop[i]!, 0.12);
        addBeam(cornerTop[i]!, cornerTop[j]!, 0.12);
        for (const f of [1 / 3, 2 / 3]) {
          mid[0]!.lerpVectors(corner[i]!, cornerTop[i]!, f);
          mid[1]!.lerpVectors(corner[j]!, cornerTop[j]!, f);
          addBeam(mid[0]!, mid[1]!, 0.05, 0.5);
        }
        // A vertical centre line on each face, like the reference cube's grid.
        mid[2]!.lerpVectors(corner[i]!, corner[j]!, 0.5);
        mid[3]!.lerpVectors(cornerTop[i]!, cornerTop[j]!, 0.5);
        addBeam(mid[2]!, mid[3]!, 0.045, 0.4);
      }
      addCurtain(perim, topY);
      // Tile top fill plus a soft halo that spills a little onto the neighbours.
      addGlow(x0, z0, x1, z1, 1, LIFT * 0.8);
      addGlow(x0 - 0.6, z0 - 0.6, x1 + 0.6, z1 + 0.6, 0, LIFT * 0.4);
      const blocked = m.blocked === true;
      const idle = !blocked && m.idle === true;
      const warn = !blocked && !idle && m.warn === true;
      if (warn) addWarnMarkers();
      const col = blocked ? POOR : warn ? WARN : idle || !lower ? COLUMN : LOWER;
      ribbonB.uniforms.uColor.value.copy(col);
      curtainB.uniforms.uColor.value.copy(col).multiplyScalar(blocked ? 0.45 : 0.7);
      glowB.uniforms.uColor.value.copy(col).multiplyScalar(blocked ? 0.6 : 0.85);
      glowB.uniforms.uSquare!.value = 1;
      curtainB.uniforms.uDir!.value = lower ? -1 : 1;
      // Below 1 so the beam cores stay gold instead of clipping to white under AgX.
      // The warning throbs (~1.4 Hz) so it reads as a caution even where amber sits close to the gold tools.
      const throb = warn ? 0.8 + 0.3 * Math.sin(time * 9) : 1;
      const dim = idle ? 0.55 : 1;
      ribbonB.uniforms.uGain.value = (blocked ? 0.65 : 0.8) * dim * pulse * throb;
      glowB.uniforms.uGain.value = (blocked ? 0.8 : 1.3) * dim * pulse * throb;
      curtainB.uniforms.uGain.value = (blocked ? 0.55 : 1) * dim * pulse * throb;
      curtain.visible = true;
      // Arrows rise through the column (raise) or sink into the tile (lower); hidden when blocked or idle.
      const cx = x0 + 0.5;
      const cz = z0 + 0.5;
      arrows.forEach((s, i) => {
        if (blocked || idle) { s.visible = false; return; }
        const [ox, oz, ph] = ARROW_SLOTS[i]!;
        const ax = cx + ox;
        const az = cz + oz;
        const f = (time * 0.7 + ph) % 1;
        const t = lower ? 1 - f : f;
        const base = gy(ax, az);
        const k = i === 0 ? 1 : 0.75;
        s.scale.set(0.56 * k, 0.82 * k, 1);
        s.position.set(ax, base + 0.3 + t * (topY - base + 0.5), az);
        s.material.rotation = lower ? Math.PI : 0;
        // Plateau-shaped fade so the arrow reads clearly for most of its travel.
        s.material.opacity = Math.min(1, Math.sin(Math.PI * f) * 1.8);
        s.material.color.copy(col).multiplyScalar(1.6);
        s.visible = true;
      });
    }
    rb.flush(ribbonGeo, 'edge', 'aStyle', 1, 2);
    cb.flush(curtainGeo, 'v', null, 1, 1);
    gb.flush(glowGeo, 'aKind', 'uv', 2, 2);
  }

  const onKey = (e: KeyboardEvent): void => {
    shift = e.shiftKey || e.ctrlKey;
  };
  const onBlur = (): void => { shift = false; };
  if (opts.trackShift ?? true) {
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKey);
    window.addEventListener('blur', onBlur);
  }
  group.visible = false;

  return {
    setPick(p) {
      pick = p;
      if (!p) group.visible = false;
    },
    setMode(m) {
      mode = m;
    },
    setWarnTiles(tiles) {
      warnTiles = tiles ? tiles.slice(0, MAX_WARN_MARKERS) : [];
    },
    setTsunamiPlan(plan) {
      if (plan !== tsunamiPlan) {
        tsunamiPlan = plan;
        tsunamiLoops = plan ? tsunamiBoundaryLoops(plan.tiles) : [];
        tsunamiAnchor = plan ? tsunamiReticleAnchor(plan) : null;
      }
    },
    inverted: () => shift,
    pulse() {
      flash = 1;
    },
    update(dt) {
      time += Math.max(0, dt);
      flash = Math.max(0, flash - dt * 3);
      for (const b of [ribbonB, curtainB, glowB]) b.uniforms.uTime.value = time;
      rebuild();
    },
    dispose() {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('blur', onBlur);
      scene.remove(group);
      for (const g of [ribbonGeo, curtainGeo, glowGeo]) g.dispose();
      for (const m of [ribbonMat, curtainMat, glowMat]) m.dispose();
      for (const a of arrows) a.material.dispose();
      arrowTex.dispose();
    },
  };
}
