// Fire VFX for burning houses, ruins and forest fires (#77), drawn from `world.fires` every frame. Never mutates sim
// state. Built to match docs/art/reference-fire-vfx.jpg and the owner's campfire video, as layered emitters per fire:
//   - flames: upright camera-facing billboards sampling the flame flipbook (public/vfx/fire/flames.webp), with
//     per-particle frame offset, size and roll jitter and a heat ramp (white-yellow core -> orange -> deep red tips).
//     Fixed flame slots per house tier hold the silhouette; short-lived flame licks add the chaos on top;
//   - smoke: billboard puffs from the smoke sprite atlas (smoke.webp) that rise, expand, rotate and drift with the
//     wind, warm-underlit near the fire and charcoal higher up, alpha decaying with age;
//   - sparks: additive point sparks and velocity-stretched streaks rising in a turbulent swirl;
//   - ash: dark tumbling flakes with a dying ember rim, drifting on turbulence;
//   - scorch: the charred ember base, a dark ground decal with glowing coal cells;
//   - glow: dynamic ground illumination, a flickering additive warm decal (no point light).
// Stage changes ramp every layer smoothly over ~1 s (fireFxLogic.approachLevels); removed fires fade out.
// The nearest FULL_FIRES fires get the full emitter budget, the rest FAR_LOD; every pool has a fixed global cap.
// All materials are node materials with `mrtNode = overlayMRT()`, so GTAO and TRAA keep the ground's normal and
// velocity (vec4(0) leaves the attachments unchanged under additive, alpha and premultiplied blending alike).
import * as THREE from 'three';
import { MeshBasicNodeMaterial, type Node } from 'three/webgpu';
import {
  abs, attribute, clamp, float, floor, fract, length, mix, mod, mx_noise_float, pow, smoothstep, texture, time, uv, vec2, vec3,
} from 'three/tsl';
import { overlayMRT } from './sceneNormals';
import { houseBaseY, houseYaw } from './models';
import {
  FAR_LOD, FLIPBOOK, ParticlePool, approachLevels, emitCount, fireProfile, flicker, hash01, lodScale, stageTargets,
  zeroLevels, type FireLevels, type FireProfile, type FlameGroup,
} from './fireFxLogic';

/** The parts of a sim `Fire` this layer reads. */
export interface FireFxSource {
  id: number;
  x: number;
  z: number;
  level: number;
  stage: number;
  ticksLeft: number;
  stageTicks: number;
}

/** One fire's current loudness for audio (fireAudio.ts): smoothed stage levels at a world position. */
export interface FireSoundSource { x: number; y: number; z: number; ignite: number; engulf: number; ruin: number }

export interface FireStats { flames: number; smoke: number; embers: number; ash: number; scorch: number; glow: number; fires: number }

export interface FireLayer {
  /**
   * Rebuild the fire instances for this frame. `tiers` (EntityLayer.tierBounds) is accepted for API stability; the
   * placement comes from FIRE_PROFILES. `dt` in seconds.
   */
  update(
    fires: readonly FireFxSource[] | undefined,
    dt: number,
    ground: (x: number, z: number) => number,
    camera: THREE.Camera,
    tiers?: readonly { topY: number; radius: number }[],
  ): void;
  /** Live fires (including ones fading out) with their smoothed levels; reused objects, read-only. */
  sounds(): readonly FireSoundSource[];
  /** Instances drawn last frame, for tests and the perf harness. */
  stats(): FireStats;
  dispose(): void;
}

const MAX_FLAMES = 768;
const MAX_LICKS = 384;
const MAX_SMOKE = 640;
const MAX_SPARKS = 1024;
const MAX_ASH = 320;
const MAX_DECALS = 128;
/** Constant breeze that bends smoke columns and sparks (world units / s). */
const WIND_X = 0.24, WIND_Z = 0.09;

/**
 * Flame slots in fire-local space: [group, x / spread, z / spread, y anchor (0 ground, 1 body, 2 roof), y factor,
 * height / profile.flame, heat bias, weight ignite, weight engulf, weight ruin, threshold, near (kept on far LOD)].
 * A slot's level is clamp((Σ weight × level − threshold) / (1 − threshold)); it scales the flame in and out.
 */
type Slot = readonly [FlameGroup, number, number, 0 | 1 | 2, number, number, number, number, number, number, number, 0 | 1];
const SLOTS: readonly Slot[] = [
  // Ignition: crisp fiery-orange licking tongues climbing from one roof corner, building into a small blaze.
  [1, 0.60, 0.40, 2, 0.74, 0.54, 0.03, 1, 0, 0, 0, 1],
  [1, 0.34, 0.54, 2, 0.82, 0.42, 0.0, 1, 0, 0, 0.22, 0],
  [1, 0.74, 0.16, 2, 0.68, 0.36, -0.02, 1, 0, 0, 0.42, 0],
  [0, 0.54, 0.44, 2, 0.68, 0.62, -0.02, 1, 0, 0, 0.65, 1],
  // Engulfed: one central rolling blaze + leaner flanking blazes + distinct crisp tongues around eaves & walls.
  [0, 0, 0, 1, 0.94, 0.92, 0.0, 0, 1, 0, 0, 1],
  [0, -0.62, 0.22, 1, 0.86, 0.58, -0.05, 0, 1, 0, 0.12, 1],
  [0, 0.64, -0.18, 1, 0.88, 0.60, -0.04, 0, 1, 0, 0.12, 0],
  [1, 0.22, 0.08, 2, 0.92, 0.74, 0.02, 0, 1, 0, 0.12, 1],
  [1, -0.38, -0.16, 2, 0.88, 0.64, -0.02, 0, 1, 0, 0.18, 0],
  [1, 0.58, 0.34, 2, 0.82, 0.58, -0.03, 0, 1, 0, 0.22, 0],
  [1, 0.88, 0.48, 1, 0.58, 0.56, -0.04, 0, 1, 0, 0.18, 0],
  [1, -0.84, -0.52, 1, 0.54, 0.54, -0.05, 0, 1, 0, 0.18, 0],
  [1, 0.18, 0.86, 1, 0.72, 0.62, -0.02, 0, 1, 0, 0.15, 1],
  [1, -0.32, -0.84, 1, 0.76, 0.58, -0.04, 0, 1, 0, 0.22, 0],
  [1, 0.70, -0.74, 0, 0, 0.36, -0.08, 0, 1, 0, 0.28, 0],
  [1, -0.74, 0.70, 0, 0, 0.34, -0.08, 0, 1, 0, 0.28, 0],
  // Ruin: bright low ember licks flickering among the charred wall stubs.
  [1, 0.28, -0.18, 1, 0.45, 0.30, -0.06, 0, 0, 1, 0, 1],
  [1, -0.34, 0.28, 1, 0.38, 0.26, -0.08, 0, 0, 1, 0.15, 0],
  [1, 0.06, 0.40, 1, 0.28, 0.22, -0.10, 0, 0, 1, 0.3, 0],
  [1, -0.12, -0.44, 0, 0, 0.26, -0.07, 0, 0, 1, 0.45, 0],
  [1, 0.56, 0.50, 0, 0, 0.18, -0.11, 0, 0, 1, 0.55, 0],
];

interface FireState {
  id: number; x: number; z: number; level: number; stage: number; p: number;
  baseY: number; yaw: number; seed: number; seen: number; alive: boolean;
  prof: FireProfile;
  lv: FireLevels; target: FireLevels;
  acc: { lick: { v: number }; smoke: { v: number }; spark: { v: number }; ash: { v: number } };
  dist: number;
  sound: FireSoundSource;
}

// Pool layouts (floats per particle).
const LK = { x: 0, y: 1, z: 2, age: 3, life: 4, h: 5, frame: 6, heat: 7, roll: 8, vy: 9, pull: 10 } as const;
const SM = { x: 0, y: 1, z: 2, vx: 3, vy: 4, vz: 5, age: 6, life: 7, s0: 8, s1: 9, rot: 10, rotV: 11, grey: 12, alpha: 13, warm: 14, sprite: 15 } as const;
const SP = { x: 0, y: 1, z: 2, vx: 3, vy: 4, vz: 5, age: 6, life: 7, size: 8, seed: 9, cx: 10, cz: 11, swirl: 12, streak: 13 } as const;
const AS = { x: 0, y: 1, z: 2, vx: 3, vy: 4, vz: 5, age: 6, life: 7, size: 8, seed: 9, ax: 10, ay: 11, az: 12, spin: 13, ember: 14 } as const;

/** Unit quad facing +z; `bottom` puts its bottom edge at the origin (flames), otherwise it is centred. */
function makeQuad(bottom: boolean, horizontal = false): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1);
  if (bottom) g.translate(0, 0.5, 0);
  if (horizontal) g.rotateX(-Math.PI / 2);
  g.deleteAttribute('normal');
  return g;
}

function makeMesh(name: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, attr: string, order: number) {
  const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
  a.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute(attr, a);
  const m = new THREE.InstancedMesh(geo, mat, cap);
  m.name = name;
  m.frustumCulled = false;
  m.count = 0;
  m.visible = false;
  m.renderOrder = order;
  m.castShadow = false;
  m.receiveShadow = false;
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.raycast = () => {};
  return { mesh: m, data: a.array as Float32Array, mat: m.instanceMatrix.array as Float32Array, attr: a, n: 0, cap };
}
type Batch = ReturnType<typeof makeMesh>;

/** Loads a VFX texture from public/vfx/fire (data, not colour: the flipbooks store heat and density). */
function loadTexture(file: string): THREE.Texture {
  if (typeof document === 'undefined') {
    // Headless (Vitest): a 1×1 placeholder keeps the node graph valid.
    const t = new THREE.DataTexture(new Uint8Array([200, 200, 200, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
  }
  const t = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}vfx/fire/${file}`);
  t.flipY = false;
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.anisotropy = 1;
  return t;
}

/**
 * Flame flipbook with heat ramp. Premultiplied blending (ONE, ONE_MINUS_SRC_ALPHA): the colour is emitted in full
 * while the alpha only partly occludes the background, so cores read solid and red tips glow over grass or sky without
 * washing out to beige (pure additive) or going muddy (pure alpha). The ramp is authored for AgX: body orange is kept
 * at moderate linear values with very low blue so AgX keeps it saturated; only the white-yellow core goes HDR (up to
 * ~4) for bloom.
 */
function flameMaterial(tex: THREE.Texture): MeshBasicNodeMaterial {
  const a = attribute('aFlame', 'vec4'); // x intensity, y frame offset, z heat bias, w group (0 video blaze, 1 tongues)
  const u = uv();
  const g = a.w;
  const g0 = FLIPBOOK.groups[0], g1 = FLIPBOOK.groups[1];
  const frames = mix(float(g0.frames), float(g1.frames), g);
  const fps = mix(float(g0.fps), float(g1.fps), g);
  const f = time.mul(fps).add(a.y);
  const fi = floor(f);
  const blend = fract(f);
  const rowBase = mix(float(g0.row), float(g1.row), g);
  const cell = (fr: Node<'float'>) => {
    const col = fr.mod(float(FLIPBOOK.cols));
    const row = floor(fr.div(FLIPBOOK.cols)).add(rowBase);
    return vec2(col.add(u.x).div(FLIPBOOK.cols), row.add(float(1).sub(u.y)).div(FLIPBOOK.rows));
  };
  const s = mix(texture(tex, cell(fi.mod(frames))), texture(tex, cell(fi.add(1).mod(frames))), blend);
  // Upward-scrolling internal flame veins carve crisp dark-orange crevices & bright gold filaments through the core.
  const vein = mx_noise_float(vec3(u.x.mul(5.0).add(a.y.mul(0.7)), u.y.mul(2.4).sub(time.mul(3.6)), a.y.mul(0.37)))
    .mul(mix(float(0.18), float(0.08), g))
    .mul(smoothstep(0.06, 0.48, s.r));
  // Steep response puts ~80% of each flame into rich crimson/orange/amber under AgX, reserving hot gold-white
  // strictly for the tightest inner core filaments (matching reference-fire-vfx.jpg Panels 01 & 04).
  const heat = clamp(pow(s.r, mix(float(3.2), float(1.85), g)).add(vein).add(a.z), 0.0, 1.0);
  const red = vec3(0.45, 0.012, 0.0), orange = vec3(0.95, 0.16, 0.001), amber = vec3(1.0, 0.42, 0.015), core = vec3(1.0, 0.74, 0.22);
  let c = mix(red, orange, smoothstep(0.04, 0.34, heat));
  c = mix(c, amber, smoothstep(0.38, 0.78, heat));
  c = mix(c, core, smoothstep(0.86, 1.0, heat));
  // Controlled AgX energy: rich deep orange (~0.62) up to luminous golden core (~1.65) so overlapping billboards
  // never sum into a blown-out pale cream wash.
  const energy = mix(float(0.62), float(1.65), pow(smoothstep(0.48, 1.0, heat), 1.85));
  const alpha = s.a.mul(a.x).mul(smoothstep(0.03, 0.22, heat));
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.name = 'fire-flames';
  m.blending = THREE.CustomBlending;
  m.blendSrc = THREE.OneFactor;
  m.blendDst = THREE.OneMinusSrcAlphaFactor;
  m.blendSrcAlpha = THREE.OneFactor;
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  m.colorNode = c.mul(energy).mul(alpha);
  // Stronger premultiplied occlusion on inner tongues stops stacked layers from adding together into white-out,
  // preserving individual layered flame silhouettes and deep fiery saturation.
  m.opacityNode = alpha.mul(mix(float(0.58), float(0.96), smoothstep(0.15, 0.70, heat)));
  m.mrtNode = overlayMRT();
  m.fog = false; // fog would add its colour to the premultiplied quad
  return m;
}

/** Smoke puffs: volumetric billowing charcoal shading (top-lit ridges, dark underside) + warm orange underlight. */
function smokeMaterial(tex: THREE.Texture): MeshBasicNodeMaterial {
  const a = attribute('aPuff', 'vec4'); // x grey, y alpha, z warm underglow, w sprite 0..3
  const u = uv();
  const col = mod(a.w, 2.0), row = floor(a.w.div(2.0));
  const s = texture(tex, vec2(col.add(u.x).div(2.0), row.add(float(1).sub(u.y)).div(2.0)));
  const shade = s.r;
  // Directional volumetric lighting across each puff: sunlit upper cauliflower ridges vs dark shadowed underside.
  const topLight = mix(float(0.52), float(1.42), smoothstep(0.1, 0.9, u.y));
  const billow = mix(float(0.45), float(1.48), shade).mul(topLight);
  const grey = vec3(a.x.mul(0.95), a.x.mul(0.97), a.x.mul(1.03)).mul(billow);
  // Warm orange underlighting from the fire below: illuminates the lower charcoal folds without washing them pale.
  const under = smoothstep(0.60, 0.04, u.y).mul(float(1.0).sub(shade.mul(0.42)));
  const glow = vec3(1.0, 0.24, 0.02).mul(a.z).mul(under).mul(1.85);
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.name = 'fire-smoke';
  m.colorNode = grey.add(glow);
  m.opacityNode = s.a.mul(a.y);
  m.mrtNode = overlayMRT();
  return m;
}

/** Sparks: additive glowing embers & velocity-stretched streaks with bright leading head and tapered motion tail. */
function sparkMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aEmber', 'vec4'); // x brightness, y seed, z heat (0 orange .. 1 yellow), w streak flag
  const p = uv().sub(0.5).mul(2.0);
  // Shift the hot core slightly forward (+y along velocity) on streaks for a crisp head-to-tail comet taper.
  const headShift = a.w.mul(0.32);
  const dx = p.x;
  const dy = p.y.sub(headShift).div(mix(float(1.0), float(1.25), a.w));
  const d = length(vec2(dx, dy));
  const core = pow(smoothstep(1.0, 0.0, d), 2.0);
  const tail = mix(float(1.0), smoothstep(-1.0, 0.55, p.y), a.w.mul(0.75));
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  m.name = 'fire-embers';
  m.colorNode = mix(vec3(1.0, 0.24, 0.015), vec3(1.0, 0.85, 0.42), core.mul(a.z)).mul(core).mul(tail).mul(a.x).mul(7.5);
  m.mrtNode = overlayMRT();
  m.fog = false;
  return m;
}

/** Ash flakes: crisp irregular dark charred bits with a fading ember rim. Alpha blended. */
function ashMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aAsh', 'vec4'); // x alpha, y seed, z ember rim
  const u = uv();
  const n = mx_noise_float(vec3(u.mul(3.4).add(a.y.mul(13.0)), a.y.mul(7.0)));
  const d = length(u.sub(0.5)).mul(2.0).add(n.mul(0.52));
  const mask = smoothstep(0.95, 0.65, d);
  const rim = smoothstep(0.42, 0.88, d).mul(mask).mul(a.z);
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.name = 'fire-ash';
  m.colorNode = mix(vec3(0.035, 0.03, 0.028), vec3(1.0, 0.32, 0.04).mul(3.8), rim);
  m.opacityNode = mask.mul(a.x);
  m.mrtNode = overlayMRT();
  return m;
}

/** Charred ember base: a dark scorch decal with glowing, flickering coal cells. Alpha blended. */
function scorchMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aScorch', 'vec4'); // x alpha, y seed, z ember glow, w engulfed heat
  const u = uv();
  const d = length(u.sub(0.5)).mul(2.0);
  const n = mx_noise_float(vec3(u.mul(5.0).add(a.y.mul(11.0)), a.y));
  const mask = smoothstep(1.0, 0.32, d.add(n.mul(0.32)));
  const cells = mx_noise_float(vec3(u.mul(16.0).add(a.y.mul(5.0)), time.mul(0.35)));
  const coal = smoothstep(0.30, 0.78, cells).mul(smoothstep(0.88, 0.14, d)).mul(a.z);
  const pulse = float(0.72).add(abs(mx_noise_float(vec3(u.mul(4.0), time.mul(1.4)))).mul(0.55));
  const m = new MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  m.name = 'fire-scorch';
  m.colorNode = mix(vec3(0.022, 0.017, 0.014), vec3(1.0, 0.25, 0.025).mul(mix(float(1.6), float(3.2), a.w)).mul(pulse), coal);
  m.opacityNode = mask.mul(a.x).mul(0.94).add(coal.mul(0.06));
  m.mrtNode = overlayMRT();
  return m;
}

/** Dynamic ground illumination: warm fiery orange-amber radial bounce light driven per fire from the CPU. */
function glowMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aGlow', 'vec4'); // x intensity
  const d = length(uv().sub(0.5)).mul(2.0);
  const g = pow(smoothstep(1.0, 0.0, d), 2.4).mul(0.82).add(pow(smoothstep(1.0, 0.0, d), 1.35).mul(0.24));
  const m = new MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  });
  m.name = 'fire-glow';
  m.colorNode = vec3(1.0, 0.19, 0.015).mul(g).mul(a.x);
  m.mrtNode = overlayMRT();
  m.fog = false;
  return m;
}

export function createFireLayer(scene: THREE.Scene): FireLayer {
  const flameTex = loadTexture('flames.webp');
  const smokeTex = loadTexture('smoke.webp');
  const flames = makeMesh('fire-flames', makeQuad(true), flameMaterial(flameTex), MAX_FLAMES, 'aFlame', 6);
  const smoke = makeMesh('fire-smoke', makeQuad(false), smokeMaterial(smokeTex), MAX_SMOKE, 'aPuff', 5);
  const sparks = makeMesh('fire-embers', makeQuad(false), sparkMaterial(), MAX_SPARKS, 'aEmber', 7);
  const ash = makeMesh('fire-ash', makeQuad(false), ashMaterial(), MAX_ASH, 'aAsh', 5);
  const scorch = makeMesh('fire-scorch', makeQuad(false, true), scorchMaterial(), MAX_DECALS, 'aScorch', 1);
  const glow = makeMesh('fire-glow', makeQuad(false, true), glowMaterial(), MAX_DECALS, 'aGlow', 2);
  const all = [flames, smoke, sparks, ash, scorch, glow];
  for (const k of all) scene.add(k.mesh);

  const licks = new ParticlePool(MAX_LICKS, 11);
  const puffs = new ParticlePool(MAX_SMOKE, 16);
  const sparkPool = new ParticlePool(MAX_SPARKS, 14);
  const ashPool = new ParticlePool(MAX_ASH, 15);
  const states = new Map<number, FireState>();
  const order: FireState[] = [];
  const sounds: FireSoundSource[] = [];
  let frame = 0;
  let clock = 0;
  let rngState = 0x2545f491;
  const rnd = (): number => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return rngState / 4294967296;
  };
  const m4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const axis = new THREE.Vector3();
  const camQ = new THREE.Quaternion();
  const camP = new THREE.Vector3();
  const roll = new THREE.Quaternion();
  const fwd = new THREE.Vector3(0, 0, 1);
  const xAx = new THREE.Vector3(), yAx = new THREE.Vector3(), zAx = new THREE.Vector3();
  const basis = new THREE.Matrix4();
  const counts: FireStats = { flames: 0, smoke: 0, embers: 0, ash: 0, scorch: 0, glow: 0, fires: 0 };

  function finish(k: Batch): void {
    const m = k.mesh, n = k.n;
    if (n === 0 && m.count === 0) return;
    m.count = n;
    m.visible = n > 0;
    m.instanceMatrix.clearUpdateRanges();
    m.instanceMatrix.addUpdateRange(0, n * 16);
    m.instanceMatrix.needsUpdate = true;
    k.attr.clearUpdateRanges();
    k.attr.addUpdateRange(0, n * 4);
    k.attr.needsUpdate = true;
  }

  function put(k: Batch, a0: number, a1: number, a2: number, a3: number): void {
    m4.compose(pos, quat, scl);
    m4.toArray(k.mat, k.n * 16);
    const o = k.n * 4;
    k.data[o] = a0; k.data[o + 1] = a1; k.data[o + 2] = a2; k.data[o + 3] = a3;
    k.n++;
  }

  /**
   * Camera-facing billboard whose up axis is world up projected onto the view plane, so flames stay upright on screen
   * and are not foreshortened from the high god-game camera. `r` rolls about the view axis. Writes `quat`.
   */
  function faceUpright(x: number, y: number, z: number, r: number): void {
    zAx.set(camP.x - x, camP.y - y, camP.z - z).normalize();
    yAx.copy(up).addScaledVector(zAx, -zAx.y);
    if (yAx.lengthSq() < 1e-6) yAx.set(0, 0, -1);
    yAx.normalize();
    xAx.crossVectors(yAx, zAx);
    basis.makeBasis(xAx, yAx, zAx);
    quat.setFromRotationMatrix(basis);
    roll.setFromAxisAngle(fwd, r);
    quat.multiply(roll);
  }

  /** Move `pos` `d` units along the ray toward the camera; returns the scale that keeps its screen size. */
  function pullToCamera(d: number): number {
    const dx = camP.x - pos.x, dy = camP.y - pos.y, dz = camP.z - pos.z;
    const dist = Math.hypot(dx, dy, dz);
    const m = Math.min(d, dist * 0.5);
    if (dist < 1e-4) return 1;
    pos.x += (dx / dist) * m; pos.y += (dy / dist) * m; pos.z += (dz / dist) * m;
    return (dist - m) / dist;
  }

  /** Local (lx, lz) in units of `spread` -> world, rotated with the house. */
  function toWorld(st: FireState, lx: number, lz: number, out: THREE.Vector3, y: number): THREE.Vector3 {
    const cy = Math.cos(st.yaw), sy = Math.sin(st.yaw), R = st.prof.spread;
    const ox = lx * R, oz = lz * R;
    return out.set(st.x + ox * cy + oz * sy, y, st.z - ox * sy + oz * cy);
  }

  function slotY(st: FireState, anchor: 0 | 1 | 2, f: number): number {
    const pr = st.prof;
    return st.baseY + (anchor === 0 ? 0.02 : anchor === 1 ? pr.body * f : pr.roof * f);
  }

  /** Pick where a new particle starts, weighted by the fire's levels: roof corner, burning body, or low ruin. */
  function emitSite(st: FireState, out: THREE.Vector3, high: number): THREE.Vector3 {
    const L = st.lv, pr = st.prof;
    const wi = L.ignite, we = L.engulf, wr = L.ruin + 0.02;
    const r = rnd() * (wi + we + wr);
    if (r < wi) {
      toWorld(st, 0.55 + (rnd() - 0.5) * 0.3, 0.45 + (rnd() - 0.5) * 0.3, out, st.baseY + pr.roof * 0.85 + high * pr.flame * 0.35);
    } else if (r < wi + we) {
      const ang = rnd() * Math.PI * 2, rad = Math.sqrt(rnd()) * 0.85;
      toWorld(st, Math.cos(ang) * rad, Math.sin(ang) * rad, out, st.baseY + pr.body * (0.6 + 0.6 * rnd()) + high * pr.flame * 0.7);
    } else {
      const ang = rnd() * Math.PI * 2, rad = Math.sqrt(rnd()) * 0.7;
      toWorld(st, Math.cos(ang) * rad, Math.sin(ang) * rad, out, st.baseY + 0.03 + high * pr.flame * 0.1);
    }
    return out;
  }

  function update(
    fires: readonly FireFxSource[] | undefined,
    dt: number,
    ground: (x: number, z: number) => number,
    camera: THREE.Camera,
  ): void {
    frame++;
    const step = Math.min(0.1, Math.max(0, dt));
    clock += step;
    camera.getWorldQuaternion(camQ);
    camera.getWorldPosition(camP);
    for (const k of all) k.n = 0;

    // Fire states: create, refresh, mark the missing ones as fading out.
    for (const f of fires ?? []) {
      let st = states.get(f.id);
      if (!st) {
        st = {
          id: f.id, x: f.x, z: f.z, level: f.level, stage: f.stage, p: 0, baseY: 0, yaw: 0, seed: hash01(f.id), seen: frame,
          alive: true, prof: fireProfile(f.level), lv: zeroLevels(), target: zeroLevels(),
          acc: { lick: { v: 0 }, smoke: { v: 0 }, spark: { v: 0 }, ash: { v: 0 } }, dist: 0,
          sound: { x: f.x, y: 0, z: f.z, ignite: 0, engulf: 0, ruin: 0 },
        };
        states.set(f.id, st);
      }
      const forest = f.level < 1;
      st.seen = frame; st.alive = true;
      st.x = f.x; st.z = f.z; st.level = f.level; st.stage = f.stage; st.prof = fireProfile(f.level);
      st.p = f.stageTicks > 0 ? Math.min(1, Math.max(0, 1 - f.ticksLeft / f.stageTicks)) : 0;
      st.baseY = forest ? ground(f.x, f.z) : houseBaseY(f.x, f.z, ground);
      st.yaw = forest ? 0 : houseYaw(f.id);
    }
    order.length = 0;
    sounds.length = 0;
    for (const st of states.values()) {
      if (st.seen !== frame) st.alive = false;
      if (st.alive) stageTargets(st.stage, st.p, st.target);
      else stageTargets(0, 0, st.target);
      // Forest fires have no building: no ignition corner, the "engulfed" blaze is the tree.
      const left = approachLevels(st.lv, st.target, step);
      if (!st.alive && left === 0) { states.delete(st.id); continue; }
      st.dist = Math.hypot(st.x - camP.x, st.baseY - camP.y, st.z - camP.z);
      order.push(st);
      const s = st.sound;
      s.x = st.x; s.y = st.baseY + st.prof.body; s.z = st.z;
      s.ignite = st.lv.ignite; s.engulf = st.lv.engulf; s.ruin = st.lv.ruin;
      sounds.push(s);
    }
    order.sort((a, b) => a.dist - b.dist);

    for (let rank = 0; rank < order.length; rank++) {
      const st = order[rank]!;
      const L = st.lv, pr = st.prof;
      const lod = lodScale(rank);
      const near = lod === 1;

      // Flame slots.
      for (let i = 0; i < SLOTS.length && flames.n < MAX_FLAMES; i++) {
        const [group, lx, lz, anchor, yf, hf, heat, wI, wE, wR, thr, keep] = SLOTS[i]!;
        if (!near && !keep) continue;
        let lvl = (wI * L.ignite + wE * L.engulf + wR * L.ruin - thr) / (1 - thr);
        if (wR > 0) lvl *= Math.min(1, Math.max(0, 0.55 + 0.8 * flicker(clock * 0.35, st.seed * 7 + i))); // ruin flickers
        if (lvl <= 0.01) continue;
        lvl = Math.min(1, lvl);
        const sd = st.seed * 31 + i * 7.13;
        const breathe = 1 + 0.07 * flicker(clock * 0.8, sd);
        const h = hf * pr.flame * (0.45 + 0.55 * lvl) * breathe;
        const w = h * FLIPBOOK.groups[group].aspect * (0.9 + 0.2 * hash01(sd));
        toWorld(st, lx, lz, pos, slotY(st, anchor, yf) - (group === 0 ? h * 0.12 : h * 0.04));
        // Pull flames along the view ray toward the camera so they burn in front of the building's walls and roof
        // instead of being hidden behind them; the size is scaled so the flame keeps its place and size on screen.
        const k = pullToCamera(pr.spread * (group === 0 ? 1.15 : 0.7));
        faceUpright(pos.x, pos.y, pos.z, 0.06 * flicker(clock * 0.5, sd + 3));
        scl.set(w * k, h * k, 1);
        put(flames, Math.min(1, lvl * 1.4), hash01(sd + 1) * 24, heat, group);
      }

      // Flame licks: short-lived tongues over the burning area.
      const lickRate = (L.engulf * 12 + L.ignite * 5 + L.ruin * 2.0) * lod;
      for (let n = emitCount(st.acc.lick, lickRate, step); n > 0; n--) {
        const o = licks.spawn();
        if (o < 0) break;
        emitSite(st, pos, 0);
        const d = licks.data;
        const big = L.engulf / (L.engulf + L.ignite + L.ruin + 1e-3);
        d[o + LK.x] = pos.x; d[o + LK.y] = pos.y; d[o + LK.z] = pos.z;
        d[o + LK.life] = 0.42 + rnd() * 0.48;
        d[o + LK.h] = pr.flame * (0.24 + 0.30 * big) * (0.7 + 0.6 * rnd());
        d[o + LK.frame] = rnd() * 8;
        d[o + LK.heat] = -0.02 - rnd() * 0.08 - L.ruin * 0.08;
        d[o + LK.roll] = (rnd() - 0.5) * 0.55;
        d[o + LK.vy] = pr.flame * (0.28 + 0.34 * rnd());
        d[o + LK.pull] = pr.spread * 0.8;
      }

      // Smoke: a readable curling grey wisp on ignition/ruin, a billowing volumetric charcoal column when engulfed.
      const smokeRate = L.smoke * (4.2 + 8.0 * L.dark) * (0.7 + 0.5 * pr.spread) * (near ? 1 : FAR_LOD * 1.5);
      for (let n = emitCount(st.acc.smoke, smokeRate, step); n > 0; n--) {
        const o = puffs.spawn();
        if (o < 0) break;
        emitSite(st, pos, 0.55 + 0.45 * L.engulf);
        const d = puffs.data, sc = pr.flame * 0.62;
        d[o + SM.x] = pos.x; d[o + SM.y] = pos.y; d[o + SM.z] = pos.z;
        d[o + SM.vx] = (rnd() - 0.5) * 0.16; d[o + SM.vy] = (0.34 + 0.52 * L.dark) * sc * (0.8 + 0.4 * rnd()); d[o + SM.vz] = (rnd() - 0.5) * 0.16;
        d[o + SM.life] = (3.4 + 3.2 * L.dark) * (0.8 + 0.4 * rnd());
        d[o + SM.s0] = sc * (0.32 + 0.24 * L.dark);
        d[o + SM.s1] = sc * (1.05 + 1.65 * L.dark) * (0.8 + 0.4 * rnd()) * (0.8 + 0.4 * pr.spread);
        d[o + SM.rot] = rnd() * Math.PI * 2; d[o + SM.rotV] = (rnd() - 0.5) * 0.45;
        // Deep billowing charcoal (~0.045 base, sunlit ridges ~0.12) when engulfed; cool grey (~0.20) on ignition & ruin.
        d[o + SM.grey] = (0.24 - 0.195 * L.dark) * (0.85 + 0.3 * rnd());
        d[o + SM.alpha] = (0.48 + 0.44 * L.dark) * Math.min(1, L.smoke * 1.55);
        d[o + SM.warm] = Math.min(1, L.engulf * 0.85 + L.ignite * 0.40 + L.ruin * 0.28);
        d[o + SM.sprite] = Math.floor(rnd() * 4);
      }

      // Sparks: pinpoint golden embers and short curved streaks swirling around the flames and smoke.
      const sparkRate = L.spark * (9 + 64 * L.engulf) * (0.7 + 0.5 * pr.spread) * lod;
      for (let n = emitCount(st.acc.spark, sparkRate, step); n > 0; n--) {
        const o = sparkPool.spawn();
        if (o < 0) break;
        emitSite(st, pos, 0.28);
        const d = sparkPool.data, sc = pr.flame * 0.62, streak = rnd() < 0.28 ? 1 : 0;
        d[o + SP.x] = pos.x; d[o + SP.y] = pos.y; d[o + SP.z] = pos.z;
        d[o + SP.vx] = (rnd() - 0.5) * 1.1; d[o + SP.vz] = (rnd() - 0.5) * 1.1;
        d[o + SP.vy] = sc * (0.75 + 1.25 * rnd()) * (L.ruin > L.engulf ? 0.55 : 1) * (streak ? 1.25 : 1);
        d[o + SP.life] = 0.85 + rnd() * 1.55;
        d[o + SP.size] = (0.022 + rnd() * 0.028) * (0.85 + 0.28 * sc);
        d[o + SP.seed] = rnd();
        d[o + SP.cx] = st.x; d[o + SP.cz] = st.z;
        d[o + SP.swirl] = (rnd() < 0.5 ? -1 : 1) * (1.2 + rnd() * 1.4);
        d[o + SP.streak] = streak;
      }

      // Ash flakes: crisp charred bits tumbling outward in the draft.
      if (near) {
        for (let n = emitCount(st.acc.ash, L.ash * 11 * (0.7 + 0.5 * pr.spread), step); n > 0; n--) {
          const o = ashPool.spawn();
          if (o < 0) break;
          emitSite(st, pos, 0.72);
          const d = ashPool.data;
          d[o + AS.x] = pos.x; d[o + AS.y] = pos.y; d[o + AS.z] = pos.z;
          d[o + AS.vx] = (rnd() - 0.5) * 0.55; d[o + AS.vy] = pr.flame * 0.62 * (0.45 + 0.55 * rnd()); d[o + AS.vz] = (rnd() - 0.5) * 0.55;
          d[o + AS.life] = 2.6 + rnd() * 2.6;
          d[o + AS.size] = (0.048 + rnd() * 0.052) * (0.85 + 0.2 * pr.flame);
          d[o + AS.seed] = rnd();
          d[o + AS.ax] = rnd() - 0.5; d[o + AS.ay] = rnd() - 0.5; d[o + AS.az] = rnd() - 0.5;
          d[o + AS.spin] = (rnd() - 0.5) * 8;
          d[o + AS.ember] = rnd() < 0.6 ? 0.65 + rnd() * 0.35 : 0;
        }
      }

      // Ground: charred ember base and flickering warm ground light.
      if (L.scorch > 0.005 && scorch.n < MAX_DECALS) {
        const size = (pr.spread * 2.6 + 0.35) * (0.75 + 0.25 * Math.min(1, L.scorch * 1.5));
        pos.set(st.x, st.baseY + 0.02, st.z);
        quat.setFromAxisAngle(up, st.seed * Math.PI * 2);
        scl.set(size, 1, size);
        put(scorch, L.scorch, st.seed, L.ember, L.engulf);
      }
      if (L.glow > 0.005 && glow.n < MAX_DECALS) {
        const size = pr.spread * 4.6 + 1.0;
        const fl = 0.82 + 0.18 * flicker(clock * 1.7, st.seed * 13);
        pos.set(st.x, st.baseY + 0.03, st.z);
        quat.identity();
        scl.set(size, 1, size);
        put(glow, L.glow * 0.42 * fl, st.seed, 0, 0);
      }
    }

    // Licks: rise, grow in and shrink away.
    {
      const d = licks.data;
      for (let i = 0; i < licks.count; i++) {
        const o = i * licks.stride;
        d[o + LK.age] += step;
        const u = d[o + LK.age]! / d[o + LK.life]!;
        if (u >= 1) { licks.kill(i--); continue; }
        d[o + LK.y] += d[o + LK.vy]! * step;
        if (flames.n >= MAX_FLAMES) continue;
        const env = Math.sin(Math.PI * Math.min(1, u * 1.15));
        const h = d[o + LK.h]! * (0.55 + 0.45 * env);
        pos.set(d[o + LK.x]!, d[o + LK.y]!, d[o + LK.z]!);
        const k = pullToCamera(d[o + LK.pull]!);
        faceUpright(pos.x, pos.y, pos.z, d[o + LK.roll]!);
        scl.set(h * FLIPBOOK.groups[1].aspect * k, h * k, 1);
        put(flames, env * 0.9, d[o + LK.frame]!, d[o + LK.heat]!, 1);
      }
    }

    // Smoke puffs: rise, drift with the breeze, slow down, grow, spin slowly and fade.
    {
      const d = puffs.data;
      for (let i = 0; i < puffs.count; i++) {
        const o = i * puffs.stride;
        d[o + SM.age] += step;
        const u = d[o + SM.age]! / d[o + SM.life]!;
        if (u >= 1) { puffs.kill(i--); continue; }
        d[o + SM.vx] += WIND_X * step * 0.5; d[o + SM.vz] += WIND_Z * step * 0.5;
        d[o + SM.vy] *= 1 - 0.16 * step;
        d[o + SM.x] += d[o + SM.vx]! * step; d[o + SM.y] += d[o + SM.vy]! * step; d[o + SM.z] += d[o + SM.vz]! * step;
        if (smoke.n >= MAX_SMOKE) continue;
        const size = d[o + SM.s0]! + (d[o + SM.s1]! - d[o + SM.s0]!) * Math.sqrt(u);
        roll.setFromAxisAngle(fwd, d[o + SM.rot]! + d[o + SM.rotV]! * d[o + SM.age]!);
        pos.set(d[o + SM.x]!, d[o + SM.y]!, d[o + SM.z]!);
        quat.copy(camQ).multiply(roll);
        scl.set(size, size, size);
        const alpha = d[o + SM.alpha]! * Math.min(1, u * 7) * Math.pow(1 - u, 1.4);
        put(smoke, d[o + SM.grey]! * (1 + 0.6 * u), alpha, d[o + SM.warm]! * Math.pow(Math.max(0, 1 - u * 4), 2), d[o + SM.sprite]!);
      }
    }

    // Sparks: swirl around the fire axis with turbulence and wind; streaks stretch along their screen velocity.
    {
      const d = sparkPool.data, M = sparks.mat;
      for (let i = 0; i < sparkPool.count; i++) {
        const o = i * sparkPool.stride;
        d[o + SP.age] += step;
        const age = d[o + SP.age]!, u = age / d[o + SP.life]!;
        if (u >= 1) { sparkPool.kill(i--); continue; }
        const x = d[o + SP.x]!, y = d[o + SP.y]!, z = d[o + SP.z]!, seed = d[o + SP.seed]!;
        const rx = x - d[o + SP.cx]!, rz = z - d[o + SP.cz]!, rl = Math.hypot(rx, rz) + 0.18;
        const sw = d[o + SP.swirl]! / rl;
        d[o + SP.vx] += (-rz * sw - rx * 0.35 + Math.sin(y * 3.8 + clock * 3.2 + seed * 40) * 1.9 + WIND_X * 1.2) * step;
        d[o + SP.vz] += (rx * sw - rz * 0.35 + Math.cos(y * 3.4 + clock * 2.8 + seed * 25) * 1.9 + WIND_Z * 1.2) * step;
        d[o + SP.vy] += -0.18 * step;
        const drag = 1 - 0.72 * step;
        d[o + SP.vx] *= drag; d[o + SP.vy] *= 1 - 0.38 * step; d[o + SP.vz] *= drag;
        d[o + SP.x] = x + d[o + SP.vx]! * step; d[o + SP.y] = y + d[o + SP.vy]! * step; d[o + SP.z] = z + d[o + SP.vz]! * step;
        if (sparks.n >= MAX_SPARKS) continue;
        // Basis: Y along the velocity projected on the view plane, Z toward the camera, X = Y × Z.
        const px = d[o + SP.x]!, py = d[o + SP.y]!, pz = d[o + SP.z]!;
        let zx = camP.x - px, zy = camP.y - py, zz = camP.z - pz;
        const zl = Math.hypot(zx, zy, zz) || 1; zx /= zl; zy /= zl; zz /= zl;
        let vx = d[o + SP.vx]!, vy = d[o + SP.vy]!, vz = d[o + SP.vz]!;
        const vd = vx * zx + vy * zy + vz * zz;
        vx -= vd * zx; vy -= vd * zy; vz -= vd * zz;
        const speed = Math.hypot(vx, vy, vz);
        if (speed > 1e-4) { vx /= speed; vy /= speed; vz /= speed; } else { vx = 0; vy = 1; vz = 0; }
        const xx = vy * zz - vz * zy, xy = vz * zx - vx * zz, xz = vx * zy - vy * zx;
        const size = d[o + SP.size]! * (1 - 0.38 * u);
        // Capped streak ratio (3..5.5x width) for crisp curved ember trails instead of tall vertical spikes.
        const isStreak = d[o + SP.streak]!;
        const len = size * (1 + isStreak * (1.8 + Math.min(2.6, speed * 1.15)) + Math.min(0.6, speed * 0.25));
        const k = sparks.n * 16;
        M[k] = xx * size; M[k + 1] = xy * size; M[k + 2] = xz * size; M[k + 3] = 0;
        M[k + 4] = vx * len; M[k + 5] = vy * len; M[k + 6] = vz * len; M[k + 7] = 0;
        M[k + 8] = zx; M[k + 9] = zy; M[k + 10] = zz; M[k + 11] = 0;
        M[k + 12] = px; M[k + 13] = py; M[k + 14] = pz; M[k + 15] = 1;
        const a4 = sparks.n * 4;
        sparks.data[a4] = (1 - u) * (0.78 + 0.22 * Math.sin(age * 31 + seed * 40)) * Math.min(1, age * 8);
        sparks.data[a4 + 1] = seed;
        sparks.data[a4 + 2] = Math.max(0, 1 - u * 1.45);
        sparks.data[a4 + 3] = isStreak;
        sparks.n++;
      }
    }

    // Ash: tumble on turbulence, rise, then settle.
    {
      const d = ashPool.data;
      for (let i = 0; i < ashPool.count; i++) {
        const o = i * ashPool.stride;
        d[o + AS.age] += step;
        const age = d[o + AS.age]!, u = age / d[o + AS.life]!;
        if (u >= 1) { ashPool.kill(i--); continue; }
        const seed = d[o + AS.seed]!;
        d[o + AS.vx] += (Math.sin(age * 2.3 + seed * 30) * 0.5 + WIND_X * 0.8) * step;
        d[o + AS.vz] += (Math.cos(age * 1.9 + seed * 17) * 0.5 + WIND_Z * 0.8) * step;
        d[o + AS.vy] += -0.22 * step;
        d[o + AS.vy] *= 1 - 0.5 * step;
        d[o + AS.x] += d[o + AS.vx]! * step; d[o + AS.y] += d[o + AS.vy]! * step; d[o + AS.z] += d[o + AS.vz]! * step;
        if (ash.n >= MAX_ASH) continue;
        axis.set(d[o + AS.ax]!, d[o + AS.ay]!, d[o + AS.az]! + 1e-3).normalize();
        quat.setFromAxisAngle(axis, d[o + AS.spin]! * age);
        pos.set(d[o + AS.x]!, d[o + AS.y]!, d[o + AS.z]!);
        scl.setScalar(d[o + AS.size]!);
        put(ash, Math.min(1, u * 6) * (1 - u) * 0.95, seed, d[o + AS.ember]! * Math.max(0, 1 - u * 2.5), 0);
      }
    }

    for (const k of all) finish(k);
    counts.flames = flames.n; counts.smoke = smoke.n; counts.embers = sparks.n; counts.ash = ash.n;
    counts.scorch = scorch.n; counts.glow = glow.n; counts.fires = order.length;
  }

  function dispose(): void {
    for (const k of all) {
      scene.remove(k.mesh);
      k.mesh.geometry.dispose();
      (k.mesh.material as THREE.Material).dispose();
      k.mesh.dispose();
    }
    flameTex.dispose();
    smokeTex.dispose();
    licks.clear(); puffs.clear(); sparkPool.clear(); ashPool.clear();
    states.clear();
  }

  return { update, sounds: () => sounds, stats: () => ({ ...counts }), dispose };
}
