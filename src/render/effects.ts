import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { overlayMRT } from './sceneNormals';
import type { SimEvent, WorldState } from '../sim/types';

export interface EffectsLayer {
  /** Spawn pooled particles and ground pings for discrete simulation events. */
  onEvents(events: readonly SimEvent[], world: WorldState, ground: (x: number, z: number) => number): void;
  /** Advance active particles and rings. Call once per frame with seconds. */
  update(dt: number): void;
  dispose(): void;
}

const MAX_PARTICLES = 512;
const MAX_RINGS = 48;

interface Particle {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  age: number; life: number; size: number; gravity: number;
  r: number; g: number; b: number;
}

interface Ring {
  x: number; y: number; z: number;
  age: number; life: number; r0: number; r1: number;
  r: number; g: number; b: number;
}

const C_BLUE = new THREE.Color('#4ca8ff');
const C_RED = new THREE.Color('#ff4f3d');
const C_GOLD = new THREE.Color('#ffd45a');
const C_SPARK = new THREE.Color('#fff0b5');
const C_SMOKE = new THREE.Color('#5a544c');
const C_WATER = new THREE.Color('#7ee8ff');
const C_SWAMP = new THREE.Color('#6de042');
const C_DUST = new THREE.Color('#c49862');
const C_EMBER = new THREE.Color('#ff8a2a');

/**
 * Lightweight pooled VFX layer (2 draw calls total: 1 particle InstancedMesh + 1 ring InstancedMesh).
 * Driven purely by drained `SimEvent`s — never mutates sim state.
 */
export function createEffectsLayer(scene: THREE.Scene): EffectsLayer {
  const pGeo = new THREE.OctahedronGeometry(0.08, 0);
  const pMat = new THREE.MeshBasicMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.92,
    depthWrite: false,
  });
  const pMesh = new THREE.InstancedMesh(pGeo, pMat, MAX_PARTICLES);
  pMesh.name = 'vfx-particles';
  pMesh.frustumCulled = false;
  pMesh.count = 0;
  pMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  pMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PARTICLES * 3), 3);
  pMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(pMesh);

  const rGeo = new THREE.RingGeometry(0.78, 1.0, 28);
  rGeo.rotateX(-Math.PI / 2);
  const rMat = new MeshBasicNodeMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  rMat.mrtNode = overlayMRT(); // additive: keep the ground's normal and velocity for GTAO/TRAA
  const rMesh = new THREE.InstancedMesh(rGeo, rMat, MAX_RINGS);
  rMesh.name = 'vfx-rings';
  rMesh.frustumCulled = false;
  rMesh.count = 0;
  rMesh.renderOrder = 2;
  rMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  rMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_RINGS * 3), 3);
  rMesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(rMesh);

  const particles: Particle[] = [];
  const rings: Ring[] = [];
  let rngState = 0x9e3779b9;
  const rnd = (): number => {
    rngState = (Math.imul(rngState, 1664525) + 1013904223) >>> 0;
    return rngState / 4294967296;
  };

  function spawnBurst(
    x: number, y: number, z: number,
    count: number, speed: number, lift: number, life: number, size: number, gravity: number,
    col: THREE.Color,
  ): void {
    for (let i = 0; i < count; i++) {
      if (particles.length >= MAX_PARTICLES) particles.shift();
      const ang = rnd() * Math.PI * 2;
      const spd = speed * (0.45 + 0.75 * rnd());
      particles.push({
        x, y, z,
        vx: Math.cos(ang) * spd,
        vy: lift * (0.6 + 0.7 * rnd()),
        vz: Math.sin(ang) * spd,
        age: 0,
        life: life * (0.7 + 0.6 * rnd()),
        size: size * (0.7 + 0.6 * rnd()),
        gravity,
        r: col.r, g: col.g, b: col.b,
      });
    }
  }

  function spawnRing(x: number, y: number, z: number, r0: number, r1: number, life: number, col: THREE.Color): void {
    if (rings.length >= MAX_RINGS) rings.shift();
    rings.push({ x, y: y + 0.08, z, age: 0, life, r0, r1, r: col.r, g: col.g, b: col.b });
  }

  const m4 = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scl = new THREE.Vector3();
  const col = new THREE.Color();

  function onEvents(events: readonly SimEvent[], world: WorldState, ground: (x: number, z: number) => number): void {
    for (let i = 0; i < events.length; i++) {
      const e = events[i]!;
      switch (e.kind) {
        case 'combatHit': {
          const y = ground(e.x, e.z);
          spawnBurst(e.x, y + 0.28, e.z, e.highGround ? 12 : 7, 1.8, 1.9, 0.42, e.highGround ? 1.15 : 0.85, 5.5, e.highGround ? C_GOLD : C_SPARK);
          spawnRing(e.x, y, e.z, 0.12, e.highGround ? 0.62 : 0.42, 0.34, e.attackerTribe === 0 ? C_BLUE : C_RED);
          break;
        }
        case 'walkerDied': {
          const y = ground(e.x, e.z);
          if (e.cause === 'combat') {
            spawnBurst(e.x, y + 0.25, e.z, 12, 1.6, 2.2, 0.55, 1.0, 4.5, e.tribe === 0 ? C_BLUE : C_RED);
          } else if (e.cause === 'drown' || e.cause === 'tsunami') {
            spawnBurst(e.x, Math.max(y, 0.2), e.z, 10, 1.4, 2.0, 0.5, 0.95, 5.0, C_WATER);
          } else {
            spawnBurst(e.x, y + 0.2, e.z, 10, 1.2, 1.8, 0.6, 1.1, 2.2, C_SWAMP);
          }
          break;
        }
        case 'houseDamaged': {
          const y = ground(e.x, e.z);
          spawnBurst(e.x, y + 0.45, e.z, 9, 1.4, 2.0, 0.65, 1.3, 1.8, C_SMOKE);
          spawnBurst(e.x, y + 0.4, e.z, 5, 1.6, 2.2, 0.45, 0.85, 5.0, C_GOLD);
          spawnRing(e.x, y, e.z, 0.25, 0.85, 0.45, C_RED);
          break;
        }
        case 'houseIgnited': {
          const y = ground(e.x, e.z);
          spawnBurst(e.x, y + 0.5, e.z, 16, 1.8, 2.6, 0.8, 1.1, 2.5, C_EMBER);
          spawnRing(e.x, y, e.z, 0.3, 1.4, 0.7, e.tribe === 0 ? C_BLUE : C_RED);
          break;
        }
        case 'houseDestroyed': {
          const y = ground(e.x, e.z);
          spawnBurst(e.x, y + 0.35, e.z, 16, 2.0, 2.5, 0.8, 1.5, 3.2, C_SMOKE);
          break;
        }
        case 'bannerPlaced': {
          const bx = e.x + 0.5, bz = e.z + 0.5;
          const y = ground(bx, bz);
          const isAtk = world.stances[e.tribe] === 'attack';
          const c = e.tribe === 1 ? C_RED : isAtk ? C_GOLD : C_BLUE;
          spawnRing(bx, y, bz, 0.2, 1.45, 0.7, c);
          spawnRing(bx, y, bz, 0.1, 0.85, 0.45, C_SPARK);
          spawnBurst(bx, y + 0.5, bz, 10, 1.5, 2.1, 0.55, 0.9, 3.5, c);
          break;
        }
        case 'powerCast': {
          const y = ground(e.x, e.z);
          if (e.power === 'earthquake') {
            spawnRing(e.x, y, e.z, 0.4, 4.4, 0.85, C_DUST);
            spawnBurst(e.x, y + 0.3, e.z, 24, 3.2, 3.4, 0.9, 1.6, 5.5, C_DUST);
          } else if (e.power === 'swamp') {
            spawnRing(e.x, y, e.z, 0.3, 2.4, 0.7, C_SWAMP);
            spawnBurst(e.x, y + 0.2, e.z, 16, 1.8, 1.9, 0.8, 1.2, 2.0, C_SWAMP);
          }
          break;
        }
        case 'tsunamiHit': {
          // Placeholder landfall splash (#44) until the wave visual lands: a water ring and spray at the target.
          const y = Math.max(ground(e.x, e.z), 0.25);
          spawnRing(e.x, y, e.z, 0.6, 5.0, 0.9, C_WATER);
          spawnBurst(e.x, y + 0.3, e.z, 24, 3.0, 3.2, 0.8, 1.4, 5.0, C_WATER);
          break;
        }
      }
    }
  }

  function update(dt: number): void {
    const step = Math.min(0.05, Math.max(0, dt));
    // Update particles.
    let pw = 0;
    for (let i = 0; i < particles.length; i++) {
      const p = particles[i]!;
      p.age += step;
      if (p.age >= p.life) continue;
      p.vy -= p.gravity * step;
      p.x += p.vx * step;
      p.y += p.vy * step;
      p.z += p.vz * step;
      const t = 1 - p.age / p.life;
      const s = p.size * t;
      pos.set(p.x, p.y, p.z);
      scl.set(s, s, s);
      m4.compose(pos, quat, scl);
      pMesh.setMatrixAt(pw, m4);
      col.setRGB(p.r * t, p.g * t, p.b * t);
      pMesh.setColorAt(pw, col);
      particles[pw++] = p;
    }
    particles.length = pw;
    if (pw > 0 || pMesh.count > 0) {
      pMesh.count = pw;
      pMesh.instanceMatrix.clearUpdateRanges();
      pMesh.instanceMatrix.addUpdateRange(0, pw * 16);
      pMesh.instanceMatrix.needsUpdate = true;
      if (pMesh.instanceColor) {
        pMesh.instanceColor.clearUpdateRanges();
        pMesh.instanceColor.addUpdateRange(0, pw * 3);
        pMesh.instanceColor.needsUpdate = true;
      }
    }

    // Update rings.
    let rw = 0;
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i]!;
      r.age += step;
      if (r.age >= r.life) continue;
      const u = r.age / r.life;
      const ease = 1 - (1 - u) * (1 - u);
      const rad = r.r0 + (r.r1 - r.r0) * ease;
      const fade = 1 - u;
      pos.set(r.x, r.y, r.z);
      scl.set(rad, 1, rad);
      m4.compose(pos, quat, scl);
      rMesh.setMatrixAt(rw, m4);
      col.setRGB(r.r * fade, r.g * fade, r.b * fade);
      rMesh.setColorAt(rw, col);
      rings[rw++] = r;
    }
    rings.length = rw;
    if (rw > 0 || rMesh.count > 0) {
      rMesh.count = rw;
      rMesh.instanceMatrix.clearUpdateRanges();
      rMesh.instanceMatrix.addUpdateRange(0, rw * 16);
      rMesh.instanceMatrix.needsUpdate = true;
      if (rMesh.instanceColor) {
        rMesh.instanceColor.clearUpdateRanges();
        rMesh.instanceColor.addUpdateRange(0, rw * 3);
        rMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function dispose(): void {
    scene.remove(pMesh, rMesh);
    pGeo.dispose();
    pMat.dispose();
    pMesh.dispose();
    rGeo.dispose();
    rMat.dispose();
    rMesh.dispose();
  }

  return { onEvents, update, dispose };
}
