// Fire VFX for burning houses, ruins and forest fires (#77), drawn from `world.fires` every frame. Never mutates sim
// state. Four instanced meshes, each one draw call and only visible while fires exist:
//   - flames: camera-facing (upright) quads with an animated TSL flame, alpha blended with HDR colour for bloom;
//   - smoke: rising, growing camera-facing puffs, alpha blended (thin and light on ignition, a heavy dark column when
//     engulfed, thinning out over the ruin);
//   - embers: small additive sparks rising from the fire;
//   - scorch: a dark ground decal under the fire.
// All are node materials with `mrtNode = overlayMRT()`, so GTAO and TRAA keep the ground's normal and velocity
// (vec4(0) leaves the attachments unchanged under additive and alpha blending alike). No point lights: the glow
// comes from emissive charred houses (fireLook.ts) and bloom on the bright flames.
import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import {
  abs, attribute, float, length, mix, mx_noise_float, pow, smoothstep, time, uv, vec2, vec3,
} from 'three/tsl';
import { overlayMRT } from './sceneNormals';
import { houseBaseY, houseYaw } from './models';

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

export interface FireLayer {
  /**
   * Rebuild the fire instances for this frame. `tiers[level - 1]` gives each house tier's top height and footprint
   * half-extent (EntityLayer.tierBounds). `dt` in seconds.
   */
  update(
    fires: readonly FireFxSource[] | undefined,
    dt: number,
    ground: (x: number, z: number) => number,
    camera: THREE.Camera,
    tiers: readonly { topY: number; radius: number }[],
  ): void;
  /** Instances drawn last frame, for tests and the perf harness. */
  stats(): { flames: number; smoke: number; embers: number; scorch: number };
  dispose(): void;
}

const MAX_FLAMES = 384;
const MAX_SMOKE = 512;
const MAX_EMBERS = 512;
const MAX_SCORCH = 128;
/** Constant breeze that bends smoke columns (world units / s). */
const WIND_X = 0.22, WIND_Z = 0.08;

interface Puff {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  age: number; life: number; s0: number; s1: number; grey: number; alpha: number; seed: number; warm: number; rot: number;
}

interface Ember { x: number; y: number; z: number; vx: number; vy: number; vz: number; age: number; life: number; size: number; seed: number }

interface FireState { smokeAcc: number; emberAcc: number; seen: number }

/** Flame placements: [local x / radius, local y / topY, local z / radius, width / topY, height / topY, heat]. */
type FlameSpot = readonly [number, number, number, number, number, number];

const IGNITION: FlameSpot[] = [[0.55, 0.7, 0.45, 0.55, 0.7, 0.55], [0.2, 0.8, 0.55, 0.4, 0.5, 0.4]];
const ENGULFED: FlameSpot[] = [
  [0, 0.5, 0, 1.2, 1.7, 1], [-0.5, 0.55, 0.1, 0.9, 1.3, 0.8], [0.5, 0.52, -0.1, 0.9, 1.35, 0.85],
  [0.15, 0.62, 0.45, 0.75, 1.05, 0.7], [-0.25, 0.6, -0.5, 0.75, 1.1, 0.7],
  [0.6, 0.12, 0.66, 0.45, 0.55, 0.5], [-0.62, 0.12, 0.6, 0.42, 0.5, 0.5], // windows and doorway
  [1.15, 0, 0.6, 0.3, 0.3, 0.3], [-0.9, 0, -1.1, 0.28, 0.26, 0.3], // fences and yard
];
const RUIN: FlameSpot[] = [[0.3, 0.05, -0.2, 0.25, 0.3, 0.4], [-0.35, 0.05, 0.3, 0.22, 0.25, 0.35], [0.05, 0.1, 0.35, 0.2, 0.22, 0.3]];
const FOREST: FlameSpot[] = [[0, 0.35, 0, 0.7, 1.2, 0.9], [0.5, 0.25, 0.3, 0.45, 0.8, 0.7], [-0.4, 0.3, -0.35, 0.45, 0.85, 0.7]];

function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/** Unit quad facing +z; `bottom` puts its bottom edge at the origin (flames), otherwise it is centred. */
function makeQuad(bottom: boolean): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1);
  if (bottom) g.translate(0, 0.5, 0);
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
  return { mesh: m, data: a.array as Float32Array, attr: a };
}

function flameMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aFlame', 'vec4'); // x intensity, y seed, z heat (0 red .. 1 white core)
  const u = uv();
  const t = time.add(a.y.mul(17.0));
  const n1 = mx_noise_float(vec3(u.x.mul(3.0), u.y.mul(2.2).sub(t.mul(2.4)), a.y.mul(5.0)));
  const n2 = mx_noise_float(vec3(u.x.mul(7.0), u.y.mul(5.0).sub(t.mul(4.8)), a.y.mul(9.0).add(3.0)));
  const x = u.x.sub(0.5).add(n1.mul(0.14).mul(u.y));
  const width = mix(float(0.44), float(0.03), pow(u.y, 0.75)).mul(float(0.85).add(n2.mul(0.25)));
  const body = smoothstep(width, width.mul(0.2), abs(x));
  const top = smoothstep(1.0, 0.4, u.y.add(n1.mul(0.22)));
  const bottom = smoothstep(0.0, 0.1, u.y);
  const shape = body.mul(top).mul(bottom);
  // A small hot core only low in the flame; the body stays deep orange (AgX pales bright oranges quickly).
  const core = pow(shape, 6.0).mul(smoothstep(0.75, 0.1, u.y));
  const outer = mix(vec3(0.8, 0.07, 0.005), vec3(1.0, 0.3, 0.02), smoothstep(0.0, 0.7, shape));
  const col = mix(outer, vec3(1.0, 0.62, 0.16), core.mul(a.z));
  // Alpha-blended rather than additive: additive flames over grass or sky wash out to beige. Colour above 1 feeds bloom.
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.name = 'fire-flames';
  m.colorNode = col.mul(float(1.0).add(core.mul(a.z).mul(0.8)));
  m.opacityNode = smoothstep(0.0, 0.35, shape).mul(a.x).mul(0.95);
  m.mrtNode = overlayMRT();
  m.fog = true;
  return m;
}

function smokeMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aPuff', 'vec4'); // x grey, y alpha, z seed, w warm underglow
  const u = uv();
  const d = length(u.sub(0.5)).mul(2.0);
  const n = mx_noise_float(vec3(u.mul(2.6).add(vec2(a.z.mul(7.0), a.z.mul(3.0))), time.mul(0.18).add(a.z)));
  const mask = smoothstep(1.0, 0.25, d.add(n.mul(0.28)));
  const shade = float(0.82).add(n.mul(0.18)).add(u.y.sub(0.5).mul(0.25)); // lighter on top, like sunlit smoke
  const grey = vec3(a.x).mul(shade);
  const glow = vec3(1.0, 0.42, 0.12).mul(a.w).mul(smoothstep(0.7, 0.0, u.y));
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide });
  m.name = 'fire-smoke';
  m.colorNode = grey.add(glow);
  m.opacityNode = mask.mul(a.y);
  m.mrtNode = overlayMRT();
  return m;
}

function emberMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aEmber', 'vec4'); // x brightness, y seed
  const d = length(uv().sub(0.5)).mul(2.0);
  const g = pow(smoothstep(1.0, 0.0, d), 2.0);
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  m.name = 'fire-embers';
  m.colorNode = mix(vec3(1.0, 0.32, 0.04), vec3(1.0, 0.85, 0.45), g).mul(g).mul(a.x).mul(3.0);
  m.mrtNode = overlayMRT();
  return m;
}

function scorchMaterial(): MeshBasicNodeMaterial {
  const a = attribute('aScorch', 'vec4'); // x alpha, y seed, z ember glow
  const u = uv();
  const d = length(u.sub(0.5)).mul(2.0);
  const n = mx_noise_float(vec3(u.mul(5.0).add(a.y.mul(11.0)), a.y));
  const mask = smoothstep(1.0, 0.35, d.add(n.mul(0.3)));
  const glowN = mx_noise_float(vec3(u.mul(14.0).add(a.y.mul(5.0)), time.mul(0.4)));
  const glow = smoothstep(0.45, 0.85, glowN).mul(smoothstep(0.8, 0.2, d)).mul(a.z);
  const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  m.name = 'fire-scorch';
  m.colorNode = mix(vec3(0.028, 0.022, 0.018), vec3(1.0, 0.3, 0.05).mul(1.5), glow);
  m.opacityNode = mask.mul(a.x).mul(0.9).add(glow.mul(0.1));
  m.mrtNode = overlayMRT();
  return m;
}

export function createFireLayer(scene: THREE.Scene): FireLayer {
  const flames = makeMesh('fire-flames', makeQuad(true), flameMaterial(), MAX_FLAMES, 'aFlame', 6);
  const smoke = makeMesh('fire-smoke', makeQuad(false), smokeMaterial(), MAX_SMOKE, 'aPuff', 5);
  const embers = makeMesh('fire-embers', makeQuad(false), emberMaterial(), MAX_EMBERS, 'aEmber', 7);
  // Scorch: a horizontal quad with its centre at the origin.
  const scorchGeo = new THREE.PlaneGeometry(1, 1);
  scorchGeo.rotateX(-Math.PI / 2);
  scorchGeo.deleteAttribute('normal');
  const scorch = makeMesh('fire-scorch', scorchGeo, scorchMaterial(), MAX_SCORCH, 'aScorch', 1);
  const all = [flames, smoke, embers, scorch];
  for (const k of all) scene.add(k.mesh);

  const puffs: Puff[] = [];
  const sparks: Ember[] = [];
  const states = new Map<number, FireState>();
  let frame = 0;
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
  const camQ = new THREE.Quaternion();
  const camP = new THREE.Vector3();
  const roll = new THREE.Quaternion();
  const fwd = new THREE.Vector3(0, 0, 1);
  const counts = { flames: 0, smoke: 0, embers: 0, scorch: 0 };

  function finish(k: typeof flames, n: number): void {
    const m = k.mesh;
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

  function update(
    fires: readonly FireFxSource[] | undefined,
    dt: number,
    ground: (x: number, z: number) => number,
    camera: THREE.Camera,
    tiers: readonly { topY: number; radius: number }[],
  ): void {
    frame++;
    const step = Math.min(0.1, Math.max(0, dt));
    camera.getWorldQuaternion(camQ);
    camera.getWorldPosition(camP);
    let nf = 0, ns = 0;
    const list = fires ?? [];
    for (const f of list) {
      let st = states.get(f.id);
      if (!st) { st = { smokeAcc: 0, emberAcc: 0, seen: frame }; states.set(f.id, st); }
      st.seen = frame;
      const forest = f.level < 1;
      const tier = forest ? { topY: 1.15, radius: 0.38 } : tiers[Math.min(4, Math.max(0, Math.round(f.level) - 1))] ?? { topY: 1, radius: 0.6 };
      const H = tier.topY, R = tier.radius;
      const p = f.stageTicks > 0 ? Math.min(1, Math.max(0, 1 - f.ticksLeft / f.stageTicks)) : 0;
      const baseY = forest ? ground(f.x, f.z) : houseBaseY(f.x, f.z, ground);
      const yaw = forest ? 0 : houseYaw(f.id);
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const seed = hash01(f.id);

      // Flames.
      let spots: FlameSpot[];
      let grow = 1;
      if (forest) { spots = f.stage < 3 ? FOREST : []; grow = f.stage === 1 ? 0.4 + 0.6 * p : f.stage === 2 ? 1 - 0.3 * p : 0; }
      else if (f.stage === 1) { spots = p < 0.45 ? IGNITION.slice(0, 1) : IGNITION; grow = 0.55 + 0.7 * p; }
      else if (f.stage === 2) { spots = ENGULFED; grow = p < 0.1 ? 0.7 + 3 * p : 1 - 0.25 * Math.max(0, p - 0.75) * 4; }
      else { spots = p < 0.5 ? RUIN : []; grow = 1 - p * 2; }
      for (let i = 0; i < spots.length && nf < MAX_FLAMES; i++) {
        const [lx, ly, lz, w, h, heat] = spots[i]!;
        const ox = lx * R, oz = lz * R;
        const x = f.x + ox * cy + oz * sy, z = f.z - ox * sy + oz * cy;
        const pulse = 0.9 + 0.1 * Math.sin(frame * 0.21 + i * 1.7 + seed * 9);
        const fh = h * H * grow * pulse, fw = w * H * Math.max(0.4, grow);
        pos.set(x, baseY + ly * H - 0.04 * H, z);
        quat.setFromAxisAngle(up, Math.atan2(camP.x - x, camP.z - z));
        scl.set(fw, fh, 1);
        m4.compose(pos, quat, scl);
        m4.toArray(flames.mesh.instanceMatrix.array, nf * 16);
        const o = nf * 4;
        flames.data[o] = (f.stage === 3 ? 0.7 : 1) * Math.min(1, grow * 1.2);
        flames.data[o + 1] = seed * 13 + i * 0.37;
        flames.data[o + 2] = heat;
        flames.data[o + 3] = 0;
        nf++;
      }

      // Scorched ground: grows in on ignition, full once engulfed, stays dark through the ruin.
      if (ns < MAX_SCORCH) {
        const a = f.stage === 1 ? 0.25 + 0.4 * p : f.stage === 2 ? 0.65 + 0.35 * p : 1 - 0.35 * Math.max(0, p - 0.7) / 0.3;
        const size = (forest ? 1.3 : R * 2.9) * (f.stage === 1 ? 0.7 + 0.3 * p : 1);
        pos.set(f.x, (forest ? ground(f.x, f.z) : baseY) + 0.025, f.z);
        quat.setFromAxisAngle(up, seed * Math.PI * 2);
        scl.set(size, 1, size);
        m4.compose(pos, quat, scl);
        m4.toArray(scorch.mesh.instanceMatrix.array, ns * 16);
        const o = ns * 4;
        scorch.data[o] = a;
        scorch.data[o + 1] = seed;
        scorch.data[o + 2] = f.stage === 3 ? 1 - p : f.stage === 2 ? 0.6 : 0.2;
        scorch.data[o + 3] = 0;
        ns++;
      }

      // Smoke and embers: emission rates per second by stage (forest fires a little lighter).
      const scale = forest ? 0.6 : 0.7 + 0.15 * Math.max(0, f.level - 1);
      let smokeRate = 0, emberRate = 0, grey = 0.5, alpha = 0.4, life = 4, s0 = 0.3, s1 = 1, rise = 0.5, warm = 0;
      if (f.stage === 1) { smokeRate = 2 + 3 * p; emberRate = 2 + 3 * p; grey = 0.3; alpha = 0.3; life = 3.6; s0 = 0.25; s1 = 1.0; rise = 0.5; warm = 0.15; }
      else if (f.stage === 2) { smokeRate = 9; emberRate = 16; grey = 0.035; alpha = 0.82; life = 6.5; s0 = 0.45; s1 = 2.6; rise = 0.85; warm = 0.35; }
      else { const k = Math.pow(1 - p, 1.3); smokeRate = 3.2 * k; emberRate = 5 * k; grey = 0.22; alpha = 0.42 * (0.35 + 0.65 * k); life = 5; s0 = 0.3; s1 = 1.4; rise = 0.45; warm = 0.25 * k; }
      st.smokeAcc += smokeRate * scale * step;
      st.emberAcc += emberRate * scale * step;
      const topY = baseY + (f.stage === 3 ? 0.25 : f.stage === 1 ? 0.85 : 0.75) * H;
      while (st.smokeAcc >= 1) {
        st.smokeAcc -= 1;
        if (puffs.length >= MAX_SMOKE) puffs.shift();
        const sx = f.stage === 1 ? IGNITION[0]![0] * R : (rnd() - 0.5) * R;
        const sz = f.stage === 1 ? IGNITION[0]![2] * R : (rnd() - 0.5) * R;
        puffs.push({
          x: f.x + sx * cy + sz * sy, y: topY, z: f.z - sx * sy + sz * cy,
          vx: (rnd() - 0.5) * 0.12, vy: rise * (0.8 + 0.4 * rnd()) * scale, vz: (rnd() - 0.5) * 0.12,
          age: 0, life: life * (0.8 + 0.4 * rnd()), s0: s0 * scale * H, s1: s1 * scale * H * (0.8 + 0.4 * rnd()),
          grey: grey * (0.85 + 0.3 * rnd()), alpha, seed: rnd(), warm, rot: rnd() * Math.PI * 2,
        });
      }
      while (st.emberAcc >= 1) {
        st.emberAcc -= 1;
        if (sparks.length >= MAX_EMBERS) sparks.shift();
        const ex = (rnd() - 0.5) * R * 1.2, ez = (rnd() - 0.5) * R * 1.2;
        sparks.push({
          x: f.x + ex, y: baseY + (f.stage === 3 ? 0.08 : 0.5) * H, z: f.z + ez,
          vx: (rnd() - 0.5) * 0.5, vy: (f.stage === 3 ? 0.5 : 1.2) + rnd() * 1.1, vz: (rnd() - 0.5) * 0.5,
          age: 0, life: 0.9 + rnd() * 1.6, size: (0.025 + rnd() * 0.035) * (f.stage === 2 ? 1.2 : 1), seed: rnd(),
        });
      }
    }
    if (states.size > list.length) for (const [id, st] of states) if (st.seen !== frame) states.delete(id);
    finish(flames, nf);
    finish(scorch, ns);

    // Smoke puffs: rise, drift with the breeze, slow down, grow and fade.
    let np = 0;
    for (let i = 0; i < puffs.length; i++) {
      const s = puffs[i]!;
      s.age += step;
      if (s.age >= s.life) continue;
      const u = s.age / s.life;
      s.vx += WIND_X * step * 0.5; s.vz += WIND_Z * step * 0.5;
      s.vy *= 1 - 0.18 * step;
      s.x += s.vx * step; s.y += s.vy * step; s.z += s.vz * step;
      const size = s.s0 + (s.s1 - s.s0) * Math.sqrt(u);
      roll.setFromAxisAngle(fwd, s.rot + u * 0.6);
      pos.set(s.x, s.y, s.z);
      quat.copy(camQ).multiply(roll);
      scl.set(size, size, size);
      m4.compose(pos, quat, scl);
      m4.toArray(smoke.mesh.instanceMatrix.array, np * 16);
      const o = np * 4;
      smoke.data[o] = s.grey;
      smoke.data[o + 1] = s.alpha * Math.min(1, u * 6) * (1 - u) * (1 - u * 0.3);
      smoke.data[o + 2] = s.seed;
      smoke.data[o + 3] = s.warm * Math.max(0, 1 - u * 2.5);
      puffs[np++] = s;
    }
    puffs.length = np;
    finish(smoke, np);

    // Embers: rise with a little swirl, fade out.
    let ne = 0;
    for (let i = 0; i < sparks.length; i++) {
      const e = sparks[i]!;
      e.age += step;
      if (e.age >= e.life) continue;
      const u = e.age / e.life;
      e.vx += (Math.sin(e.age * 6 + e.seed * 30) * 0.8 + WIND_X) * step;
      e.vz += (Math.cos(e.age * 5 + e.seed * 20) * 0.8 + WIND_Z) * step;
      e.vy *= 1 - 0.6 * step;
      e.x += e.vx * step; e.y += e.vy * step; e.z += e.vz * step;
      pos.set(e.x, e.y, e.z);
      scl.setScalar(e.size * (1 - u * 0.5));
      m4.compose(pos, camQ, scl);
      m4.toArray(embers.mesh.instanceMatrix.array, ne * 16);
      const o = ne * 4;
      embers.data[o] = (1 - u) * (0.7 + 0.3 * Math.sin(e.age * 25 + e.seed * 40));
      embers.data[o + 1] = e.seed;
      embers.data[o + 2] = 0;
      embers.data[o + 3] = 0;
      sparks[ne++] = e;
    }
    sparks.length = ne;
    finish(embers, ne);
    counts.flames = nf; counts.smoke = np; counts.embers = ne; counts.scorch = ns;
  }

  function dispose(): void {
    for (const k of all) {
      scene.remove(k.mesh);
      k.mesh.geometry.dispose();
      (k.mesh.material as THREE.Material).dispose();
      k.mesh.dispose();
    }
    puffs.length = 0;
    sparks.length = 0;
    states.clear();
  }

  return { update, stats: () => ({ ...counts }), dispose };
}
