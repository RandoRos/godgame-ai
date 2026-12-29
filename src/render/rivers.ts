import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import type { Node } from 'three/webgpu';
import {
  Fn, uniform, attribute, uv, vec2, vec3, vec4, float, floor, fract, dot, mix, smoothstep,
  clamp, sin, max,
} from 'three/tsl';
import { FLOW_DIRS } from '../sim/hydrology';
import type { WorldState } from '../sim/types';
import { groundY } from './terrainMesh';

export interface RiverLayer {
  mesh: THREE.Mesh;
  /** Rebuilds river ribbon geometry when `world.ecology.hydroVersion` changes and advances flow animation. */
  update(world: WorldState, timeSec: number): void;
  dispose(): void;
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

/**
 * Animated TSL flowing river & highland spring pool renderer (`MeshStandardNodeMaterial`).
 * Hugs `groundY(terrain, x, z)` along every active stream segment, scales channel width by
 * discharge `flow`, and generates scrolling ripples + white-water waterfall foam on steep drops.
 */
export function createRiverLayer(scene: THREE.Scene): RiverLayer {
  const uTime = uniform(0);
  const aSteep = attribute('aSteep', 'float');
  const aFlow = attribute('aFlow', 'float');

  const riverShade = Fn(() => {
    const vUv = uv();
    const speed = float(1.15).add(aSteep.mul(2.4)).add(clamp(aFlow.mul(0.25), 0.0, 0.8));
    const flowY = vUv.y.sub(uTime.mul(speed));
    const n1 = rNoise(vec2(vUv.x.mul(5.0), flowY.mul(3.6)));
    const n2 = rNoise(vec2(vUv.x.mul(10.0).add(3.1), flowY.mul(7.2).sub(uTime.mul(0.6))));
    const ripple = n1.mul(0.6).add(n2.mul(0.4));

    // Soft feathered riverbank mask: full opacity in center, tapering gently at banks.
    const bank = smoothstep(0.0, 0.24, vUv.x).mul(smoothstep(1.0, 0.76, vUv.x));
    const center = sin(vUv.x.mul(3.14159));

    // Deep turquoise center -> bright aqua edges, sparkling with scrolling highlights.
    const deepCol = vec3(0.06, 0.42, 0.54);
    const shallowCol = vec3(0.18, 0.68, 0.7);
    const baseCol = mix(shallowCol, deepCol, center.mul(0.75)).toVar();
    baseCol.addAssign(vec3(0.18, 0.3, 0.34).mul(smoothstep(0.55, 0.9, ripple)));

    // White-water rapids & waterfalls on steep slopes, plus gentle bank froth.
    const rapidFoam = smoothstep(0.28, 0.85, ripple.add(aSteep.mul(0.45))).mul(smoothstep(0.18, 0.65, aSteep));
    const bankFroth = float(1.0).sub(smoothstep(0.08, 0.3, center)).mul(smoothstep(0.55, 0.88, n2)).mul(0.45);
    const foam = clamp(max(rapidFoam, bankFroth), 0.0, 1.0);
    const col = mix(baseCol, vec3(0.92, 0.96, 0.98), foam);
    const alpha = clamp(bank.mul(float(0.78).add(center.mul(0.16))).add(foam.mul(0.22)), 0.0, 0.96);
    return vec4(col, alpha);
  })();

  const mat = new MeshStandardNodeMaterial({
    transparent: true,
    depthWrite: false,
    roughness: 0.14,
    metalness: 0.08,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -3,
  });
  mat.colorNode = riverShade.rgb;
  mat.opacityNode = riverShade.a;

  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  mesh.name = 'rivers';
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 2;
  mesh.raycast = () => {};
  mesh.visible = false;
  scene.add(mesh);

  let builtVersion = -1;
  let builtSize = -1;

  function rebuild(world: WorldState): void {
    const eco = world.ecology;
    if (!eco) {
      mesh.visible = false;
      return;
    }
    const t = world.terrain;
    const size = eco.size;
    const { flow, flowDir } = eco;

    const pos: number[] = [];
    const nrm: number[] = [];
    const uvs: number[] = [];
    const steepArr: number[] = [];
    const flowArr: number[] = [];
    const idx: number[] = [];

    const SUB = 5; // length subdivisions per tile segment so ribbons hug cliffs/waterfalls smoothly
    const ACROSS = 3; // left bank, center, right bank

    const pushVertex = (x: number, y: number, z: number, u: number, v: number, st: number, fl: number): number => {
      const vi = pos.length / 3;
      pos.push(x, y, z);
      nrm.push(0, 1, 0);
      uvs.push(u, v);
      steepArr.push(st);
      flowArr.push(fl);
      return vi;
    };

    // 1. Flowing ribbon segments from each river tile to its downstream neighbour.
    for (let tz = 0; tz < size; tz++) {
      for (let tx = 0; tx < size; tx++) {
        const ti = tz * size + tx;
        const fl = flow[ti]!;
        if (fl <= 0) continue;
        const dirIdx = flowDir[ti]!;
        if (dirIdx < 0) continue;
        const [dx, dz, segLen] = FLOW_DIRS[dirIdx]!;
        const x0 = tx + 0.5, z0 = tz + 0.5;
        const halfW0 = Math.min(0.46, 0.19 + Math.sqrt(fl) * 0.11);
        const nx = tx + dx, nz = tz + dz;
        const nFl = (nx >= 0 && nz >= 0 && nx < size && nz < size) ? Math.max(fl, flow[nz * size + nx]!) : fl;
        const halfW1 = Math.min(0.48, 0.19 + Math.sqrt(nFl) * 0.11);

        // Perpendicular right vector across stream width.
        const px = -dz / segLen;
        const pz = dx / segLen;
        // Extend slightly past tile centers so adjacent segments overlap cleanly at bends.
        const base = pos.length / 3;
        const vPhase = (tx * 0.73 + tz * 0.91) % 4;
        for (let s = 0; s <= SUB; s++) {
          const frac = -0.06 + (s / SUB) * 1.12;
          const cx = x0 + dx * frac;
          const cz = z0 + dz * frac;
          const hw = halfW0 + (halfW1 - halfW0) * Math.max(0, Math.min(1, frac));
          const yPrev = groundY(t, cx - dx * 0.08, cz - dz * 0.08);
          const yNext = groundY(t, cx + dx * 0.08, cz + dz * 0.08);
          const drop = Math.max(0, (yPrev - yNext) / (0.16 * segLen));
          const steep = Math.min(1, drop * 0.9);
          for (let a = 0; a < ACROSS; a++) {
            const u = a / (ACROSS - 1); // 0, 0.5, 1
            const side = (u - 0.5) * 2; // -1, 0, +1
            const wx = cx + px * hw * side;
            const wz = cz + pz * hw * side;
            const lift = (a === 1 ? 0.075 : 0.045) + steep * 0.045;
            const wy = groundY(t, wx, wz) + lift;
            pushVertex(wx, wy, wz, u, vPhase + frac * segLen, steep, fl);
          }
        }
        for (let s = 0; s < SUB; s++) {
          for (let a = 0; a < ACROSS - 1; a++) {
            const v00 = base + s * ACROSS + a;
            const v10 = v00 + 1;
            const v01 = v00 + ACROSS;
            const v11 = v01 + 1;
            idx.push(v00, v01, v11, v00, v11, v10);
          }
        }
      }
    }

    // 2. Bubbling spring pools & closed-basin highland ponds.
    const addPool = (cx: number, cz: number, radius: number, steepVal: number, fl: number): void => {
      const segs = 10;
      const cy = groundY(t, cx, cz) + 0.075;
      const centerVi = pushVertex(cx, cy, cz, 0.5, 0.5, steepVal, fl);
      const ringBase = pos.length / 3;
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const wx = cx + Math.cos(ang) * radius;
        const wz = cz + Math.sin(ang) * radius;
        const wy = groundY(t, wx, wz) + 0.045;
        pushVertex(wx, wy, wz, 0.02, 0.5 + i * 0.15, steepVal * 0.5, fl);
      }
      for (let i = 0; i < segs; i++) {
        const next = (i + 1) % segs;
        idx.push(centerVi, ringBase + next, ringBase + i);
      }
    };

    for (const sp of eco.springs) {
      if (sp.x >= 0 && sp.z >= 0 && sp.x < size && sp.z < size && flow[sp.z * size + sp.x]! > 0) {
        addPool(sp.x + 0.5, sp.z + 0.5, 0.34, 0.45, 1.5);
      }
    }
    for (let tz = 0; tz < size; tz++) {
      for (let tx = 0; tx < size; tx++) {
        const ti = tz * size + tx;
        if (flow[ti]! > 1.2 && flowDir[ti] === -1) {
          addPool(tx + 0.5, tz + 0.5, Math.min(0.62, 0.38 + Math.sqrt(flow[ti]!) * 0.08), 0.15, flow[ti]!);
        }
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setAttribute('aSteep', new THREE.Float32BufferAttribute(steepArr, 1));
    geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flowArr, 1));
    geo.setIndex(idx);
    if (pos.length > 0) geo.computeVertexNormals();
    mesh.geometry.dispose();
    mesh.geometry = geo;
    mesh.visible = idx.length > 0;
  }

  return {
    mesh,
    update(world, timeSec) {
      uTime.value = timeSec;
      const eco = world.ecology;
      if (!eco) {
        mesh.visible = false;
        return;
      }
      if (eco.hydroVersion !== builtVersion || eco.size !== builtSize) {
        builtVersion = eco.hydroVersion;
        builtSize = eco.size;
        rebuild(world);
      }
    },
    dispose() {
      scene.remove(mesh);
      mesh.geometry.dispose();
      mat.dispose();
    },
  };
}
