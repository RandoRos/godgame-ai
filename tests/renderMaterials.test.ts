import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createEntityLayer, makeWalkerGeometry, stepWalkerVisual, type WalkerVis } from '../src/render/models';
import { createVegetationLayer } from '../src/render/vegetation';
import { createRiverLayer } from '../src/render/rivers';
import { createEffectsLayer } from '../src/render/effects';
import {
  countVertexBuffers, makeEntityMaterial, packEntityFlags, unpackEntityFlags, walkerSwingLocal,
  WALK_SWING, WEBGPU_MAX_VERTEX_BUFFERS,
} from '../src/render/propsKit';
import { createTerrain, createWorld } from '../src/sim';

/**
 * Assumption: three's WGSL NodeBuilder needs a WebGPU device, so it can't run under Vitest in node.
 * Instead `countVertexBuffers` counts what a mesh can bind: every geometry attribute (interleaved
 * attributes sharing one InterleavedBuffer count once) + instanceMatrix + instanceColor + the previous
 * instanceMatrix that the TRAA velocity MRT adds. That is an upper bound of what the WebGPU backend
 * binds (it only binds attributes the shader reads). Budget: 7, one below WebGPU's limit of 8.
 */
const BUDGET = WEBGPU_MAX_VERTEX_BUFFERS - 1;

function meshesIn(root: THREE.Object3D): THREE.Mesh[] {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh);
  });
  return out;
}

/**
 * Fresh seeded world (starting walkers, terrain, ecology) plus houses of every level for both
 * tribes on flat tiles so every house tier, pen animal (sheep, cow) and windmill sail mesh exists.
 */
function populatedWorld() {
  const world = createWorld(createTerrain(64, 42), 7);
  const t = world.terrain;
  const houses: typeof world.houses = [];
  let id = 1000;
  for (let z = 2; z < t.size - 2 && houses.length < 40; z += 4) {
    for (let x = 2; x < t.size - 2 && houses.length < 40; x += 4) {
      if (!t.isFlat(x, z)) continue;
      const proto = world.houses[0];
      const h = { ...(proto ?? {}), id, tribe: (id % 2) as 0 | 1, x: x + 0.5, z: z + 0.5, level: 1 + (id % 5) } as (typeof world.houses)[number];
      houses.push(h);
      id++;
    }
  }
  const walkers = [
    ...world.walkers,
    { id: 9001, tribe: 0 as const, x: world.walkers[0]!.x, z: world.walkers[0]!.z, strength: 6, soldier: true },
  ];
  return { ...world, houses, walkers };
}

describe('render materials: WebGPU vertex-buffer budget', () => {
  it('keeps every house, walker, prop, animal, vegetation, river and effect mesh at <= 7 vertex buffers', () => {
    const scene = new THREE.Scene();
    const world = populatedWorld();
    expect(world.houses.length).toBeGreaterThan(0);
    expect(world.walkers.length).toBeGreaterThan(0);

    const entities = createEntityLayer(scene, 512, 512);
    entities.update(world, 1 / 60, () => 1, true, true, true);
    const veg = createVegetationLayer(scene);
    veg.update(world, true, 0);
    const rivers = createRiverLayer(scene);
    rivers.update(world, 0.5);
    const effects = createEffectsLayer(scene);

    const meshes = meshesIn(scene);
    const names = new Set(meshes.map((m) => m.parent?.name || m.name));
    // Sanity: the layers this budget is about actually produced meshes.
    const required = [
      ...[1, 2, 3, 4, 5].flatMap((l) => [`houses-${l}-blue`, `houses-${l}-red`]),
      'walkers-0', 'walkers-1', 'walkers-2', 'props-field', 'props-small', 'props-tall', 'props-sheep', 'props-cow', 'props-sails',
      'veg-conifer', 'veg-oak', 'veg-rock', 'veg-tuft', 'rivers', 'river-props', 'vfx-particles', 'vfx-rings',
    ];
    for (const n of required) expect(names.has(n), n).toBe(true);
    expect(meshes.some((m) => (m as THREE.InstancedMesh).isInstancedMesh)).toBe(true);
    // Avoid BatchedMesh on WebGPU where it expands into per-instance draw calls (#6, #29).
    expect(meshes.some((m) => (m as unknown as THREE.BatchedMesh).isBatchedMesh)).toBe(false);

    const over = meshes
      .map((m) => ({ name: `${m.parent?.name ?? ''}/${m.name}`, n: countVertexBuffers(m) }))
      .filter((r) => r.n > BUDGET);
    expect(over).toEqual([]);

    effects.dispose();
    rivers.dispose();
    veg.dispose();
    entities.dispose();
  });

  it('walker instances carry tribe in aWalk and no instanceColor buffer', () => {
    const scene = new THREE.Scene();
    const world = populatedWorld();
    const entities = createEntityLayer(scene, 512, 512);
    entities.update(world, 1 / 60, () => 1, true, true, true);
    const walkers = meshesIn(scene).filter((m) => (m.parent?.name ?? '').startsWith('walkers-')) as THREE.InstancedMesh[];
    expect(walkers.length).toBeGreaterThan(0);
    for (const w of walkers) {
      expect(w.instanceColor).toBeNull();
      const aWalk = w.geometry.getAttribute('aWalk');
      expect(aWalk.itemSize).toBe(4);
      expect(countVertexBuffers(w)).toBeLessThanOrEqual(BUDGET);
    }
    const tribes = new Set<number>();
    for (const w of walkers) {
      const a = w.geometry.getAttribute('aWalk');
      for (let i = 0; i < w.count; i++) tribes.add(a.getZ(i));
    }
    for (const t of tribes) expect([0, 1]).toContain(t);
    entities.dispose();
  });

  it('castle soldier geometry (variant 2) builds within WebGPU budget and has limbs swinging (#41)', () => {
    const hi = makeWalkerGeometry(2, false);
    const lo = makeWalkerGeometry(2, true);
    expect(Object.keys(hi.attributes).sort()).toEqual(['aMat', 'color', 'normal', 'position']);
    expect(hi.index!.count).toBeGreaterThan(lo.index!.count);
    const aMat = hi.getAttribute('aMat');
    const signs = new Set<number>();
    for (let i = 0; i < aMat.count; i++) signs.add(unpackEntityFlags(aMat.getY(i)).swingSign);
    expect([...signs].sort()).toEqual([-1, 0, 1]);
    hi.dispose();
    lo.dispose();
  });

  it('stepWalkerVisual glides at steady velocity across tiles instead of lunging and pausing (#39)', () => {
    const v: WalkerVis = {
      x: 5.5, z: 5.5, simX: 5.5, simZ: 5.5, fromX: 5.5, fromZ: 5.5,
      t: 1, sinceStep: -1, stepDur: 1.5, yaw: 0, phase: 0, bob: 0, seen: 0,
    };
    // Sim moves 1 tile at t = 0; sample 3 equal 0.4s windows during the 1.44s glide.
    const dts = [0.4, 0.4, 0.4];
    const deltas: number[] = [];
    for (const dt of dts) {
      const prevX = v.x;
      stepWalkerVisual(v, 6.5, 5.5, dt);
      deltas.push(v.x - prevX);
    }
    // Constant velocity: every 0.4s window covers essentially identical distance (~0.278 tiles).
    expect(deltas[0]!).toBeCloseTo(deltas[1]!, 3);
    expect(deltas[1]!).toBeCloseTo(deltas[2]!, 3);
    expect(deltas[0]!).toBeGreaterThan(0.2);
    expect(v.x).toBeLessThan(6.5); // hasn't lunged to destination after 1.2s of a 1.5s step
    // Finish the step and verify bob settles toward 0 when stationary.
    for (let i = 0; i < 15; i++) stepWalkerVisual(v, 6.5, 5.5, 0.1);
    expect(v.x).toBeCloseTo(6.5, 4);
    expect(v.bob).toBeLessThan(0.05);
  });
});

describe('render materials: entity attribute packing', () => {
  it('round-trips tribe flag and swing sign', () => {
    for (const tribe of [false, true]) {
      for (const s of [-1, 0, 1]) {
        expect(unpackEntityFlags(packEntityFlags(tribe, s))).toEqual({ tribe, swingSign: s });
      }
    }
  });

  it('walker geometry packs swing data: limbs swing, torso does not', () => {
    const g = makeWalkerGeometry(0);
    expect(Object.keys(g.attributes).sort()).toEqual(['aMat', 'color', 'normal', 'position']);
    const aMat = g.getAttribute('aMat');
    const signs = new Set<number>();
    for (let i = 0; i < aMat.count; i++) signs.add(unpackEntityFlags(aMat.getY(i)).swingSign);
    expect([...signs].sort()).toEqual([-1, 0, 1]);
    g.dispose();
  });
});

describe('render materials: walker limb swing is local-space', () => {
  const instance = (x: number, y: number, z: number, yaw: number, s: number) =>
    new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(s, s, s));

  it('displacement relative to the instance is independent of where the instance stands', () => {
    const foot = new THREE.Vector3(0.024, 0.0, 0.01);
    const pivot = 0.09;
    const phase = Math.PI / 2; // peak swing
    const near = instance(0, 0, 0, 0.7, 1.1);
    const far = instance(200, 9, -150, 0.7, 1.1);
    const swung = walkerSwingLocal(foot, 1, pivot, phase, 1);
    const wNear = swung.clone().applyMatrix4(near);
    const wFar = swung.clone().applyMatrix4(far);
    const oNear = new THREE.Vector3().setFromMatrixPosition(near);
    const oFar = new THREE.Vector3().setFromMatrixPosition(far);
    expect(wFar.clone().sub(oFar).distanceTo(wNear.clone().sub(oNear))).toBeLessThan(1e-9);
    // The limb stays attached: within a walker's size of the instance origin.
    expect(wFar.distanceTo(oFar)).toBeLessThan(0.3);
  });

  it('rotates about the local X axis through the pivot (pivot fixed, lengths kept)', () => {
    const pivot = 0.09;
    const p = new THREE.Vector3(0.02, 0.0, 0.0);
    const out = walkerSwingLocal(p, -1, pivot, Math.PI / 2, 1);
    expect(out.x).toBeCloseTo(p.x, 12);
    const r0 = Math.hypot(p.y - pivot, p.z);
    const r1 = Math.hypot(out.y - pivot, out.z);
    expect(r1).toBeCloseTo(r0, 12);
    const angle = Math.atan2(out.z, -(out.y - pivot));
    expect(angle).toBeCloseTo(WALK_SWING, 9); // sign -1 * rotation -> foot forward along +Z by WALK_SWING
    const atPivot = walkerSwingLocal(new THREE.Vector3(0, pivot, 0), 1, pivot, 1.0, 1);
    expect(atPivot.y).toBeCloseTo(pivot, 12);
    expect(atPivot.z).toBeCloseTo(0, 12);
    // Rigid parts (sign 0) and standing walkers (amount 0) are untouched.
    expect(walkerSwingLocal(p, 0, pivot, 1.3, 1).equals(p)).toBe(true);
    expect(walkerSwingLocal(p, 1, pivot, 1.3, 0).equals(p)).toBe(true);
  });

  it('walker material swings before instancing (setupPosition hook), not via positionNode', () => {
    const m = makeEntityMaterial('walker');
    // positionNode runs after three's instance transform in r188; using it would swing in mesh space.
    expect(m.positionNode).toBeNull();
    expect(Object.getPrototypeOf(m).hasOwnProperty('setupPosition')).toBe(true);
    m.dispose();
  });
});

describe('postPipeline bloom lifecycle', () => {
  it('disposes the previous BloomNode on every graph rebuild and on dispose()', async () => {
    vi.resetModules();
    const created: { dispose: ReturnType<typeof vi.fn> }[] = [];
    vi.doMock('three/examples/jsm/tsl/display/BloomNode.js', async (orig) => {
      const mod = await orig<typeof import('three/examples/jsm/tsl/display/BloomNode.js')>();
      return {
        ...mod,
        bloom: (...args: Parameters<typeof mod.bloom>) => {
          const node = mod.bloom(...args);
          const spy = vi.fn(node.dispose.bind(node));
          node.dispose = spy;
          created.push({ dispose: spy });
          return node;
        },
      };
    });
    const { createPostPipeline } = await import('../src/render/postPipeline');
    const renderer = { isRenderer: true } as never;
    const post = createPostPipeline(renderer, new THREE.Scene(), new THREE.PerspectiveCamera());
    const base = {
      ao: true, aoIntensity: 1, aoRadius: 2, aoSamples: 12, contactShadows: true, bloom: true, bloomStrength: 0.35,
      bloomThreshold: 1.1, bloomRadius: 0.55, godRays: true, godRayStrength: 1, clouds: true, cloudShadows: true,
      cloudShadowDarkness: 0.45, antialias: true, saturation: 1, shadowTint: 1, highlightTint: 1, vignette: 0.22,
    };
    expect(created.length).toBe(1);
    post.applySettings({ ...base, ao: false });
    post.applySettings({ ...base, antialias: false });
    post.applySettings({ ...base, bloom: false });
    expect(created.length).toBe(3);
    // Two were replaced by rebuilds and the third freed when bloom was switched off.
    expect(created.every((c) => c.dispose.mock.calls.length === 1)).toBe(true);
    post.applySettings(base);
    expect(created.length).toBe(4);
    post.dispose();
    expect(created[3]!.dispose).toHaveBeenCalledTimes(1);
    vi.doUnmock('three/examples/jsm/tsl/display/BloomNode.js');
  });

  it('applies bloom threshold and radius live and carries them into rebuilt bloom nodes', async () => {
    vi.resetModules();
    const nodes: Array<{ threshold: { value: number }; radius: { value: number } }> = [];
    vi.doMock('three/examples/jsm/tsl/display/BloomNode.js', async (orig) => {
      const mod = await orig<typeof import('three/examples/jsm/tsl/display/BloomNode.js')>();
      return {
        ...mod,
        bloom: (...args: Parameters<typeof mod.bloom>) => {
          const node = mod.bloom(...args);
          nodes.push(node as unknown as (typeof nodes)[number]);
          return node;
        },
      };
    });
    const { createPostPipeline } = await import('../src/render/postPipeline');
    const { DEFAULT_SETTINGS } = await import('../src/render/settings');
    const post = createPostPipeline({ isRenderer: true } as never, new THREE.Scene(), new THREE.PerspectiveCamera());
    const s = { ...DEFAULT_SETTINGS, bloomThreshold: 0.4, bloomRadius: 0.9 };
    post.applySettings(s);
    expect(nodes.length).toBe(1);
    expect(nodes[0]!.threshold.value).toBeCloseTo(0.4);
    expect(nodes[0]!.radius.value).toBeCloseTo(0.9);
    post.applySettings({ ...s, ao: false }); // graph rebuild -> new bloom node
    expect(nodes.length).toBe(2);
    expect(nodes[1]!.threshold.value).toBeCloseTo(0.4);
    expect(nodes[1]!.radius.value).toBeCloseTo(0.9);
    post.dispose();
    vi.doUnmock('three/examples/jsm/tsl/display/BloomNode.js');
  });
});
