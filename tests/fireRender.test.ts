// Fire stages in render and UI (#77): charred house layers, the fire VFX layer (overlayMRT, vertex-buffer budget,
// stage-dependent instances), the flashing minimap marker and the hover card.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createEntityLayer } from '../src/render/models';
import { createFireLayer, type FireFxSource } from '../src/render/fireFx';
import { countVertexBuffers, WEBGPU_MAX_VERTEX_BUFFERS } from '../src/render/propsKit';
import { fakeTerrain } from './helpers/fakeTerrain';
import { FIRE_FLASH_MS, fireMarker } from '../src/ui/minimapLogic';
import { inspectTile } from '../src/ui/inspectLogic';
import { PACING, type Fire, type WorldState } from '../src/sim';

const BUDGET = WEBGPU_MAX_VERTEX_BUFFERS - 1;

const fire = (stage: 1 | 2 | 3, level: number, id = 5, p = 0.5): Fire => {
  const stageTicks = PACING.fireStageTicks[stage];
  return { id, tribe: 1, x: 8.5, z: 8.5, level, stage, stageTicks, ticksLeft: Math.round(stageTicks * (1 - p)) };
};

function world(fires: Fire[]): WorldState {
  return {
    tick: 0, terrain: fakeTerrain(16), walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], fires, events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null,
  };
}

function countByName(scene: THREE.Scene): Record<string, number> {
  const out: Record<string, number> = {};
  scene.traverse((o) => {
    const m = o as THREE.InstancedMesh;
    if (m.isInstancedMesh && m.count > 0) out[m.name] = (out[m.name] ?? 0) + m.count;
  });
  return out;
}

describe('burning houses in the entity layer', () => {
  it('stage 1 draws the intact house, stage 2 the burning shell, stage 3 the ruin; forest fires draw no building', () => {
    for (const [stage, prefix] of [[1, 'houses-3-red'], [2, 'houses-burning-3-red'], [3, 'houses-ruin-3-red']] as const) {
      const scene = new THREE.Scene();
      const layer = createEntityLayer(scene, 64, 64);
      layer.update(world([fire(stage, 3), fire(stage, 0, 9)]), 1 / 60, () => 1, true, true, true);
      const n = countByName(scene);
      // Each chunk has a hi and a lo LOD mesh sharing the instances.
      expect(n[prefix], `stage ${stage}`).toBeGreaterThanOrEqual(1);
      expect(Object.keys(n).filter((k) => k.startsWith('houses-')).length).toBe(1);
      layer.dispose();
    }
  });

  it('charred layers stay within the vertex-buffer budget and know their tier height', () => {
    const scene = new THREE.Scene();
    const layer = createEntityLayer(scene, 64, 64);
    const fires = [1, 2, 3, 4, 5].flatMap((l, i) => [{ ...fire(2, l, 10 + i), x: 2.5 + i * 2 }, { ...fire(3, l, 20 + i), x: 2.5 + i * 2, z: 12.5 }]);
    layer.update(world(fires), 1 / 60, () => 1, true, true, true);
    let meshes = 0;
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || !/^houses-(burning|ruin)/.test(m.name)) return;
      meshes++;
      expect(countVertexBuffers(m), m.name).toBeLessThanOrEqual(BUDGET);
      expect(m.parent!.userData.topY).toBeGreaterThan(0.3);
      expect((m.material as THREE.Material).alphaTest).toBe(0.5);
    });
    expect(meshes).toBeGreaterThanOrEqual(20);
    expect(layer.tierBounds.length).toBe(5);
    expect(layer.tierBounds[4]!.topY).toBeGreaterThan(layer.tierBounds[0]!.topY);
    layer.dispose();
  });
});

describe('fire VFX layer', () => {
  const tiers = [1, 2, 3, 4, 5].map((l) => ({ topY: 0.5 + l * 0.3, radius: 0.5 }));
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(20, 10, 20);
  cam.lookAt(8, 0, 8);
  cam.updateMatrixWorld();
  const run = (fires: FireFxSource[], frames = 90) => {
    const scene = new THREE.Scene();
    const fx = createFireLayer(scene);
    for (let i = 0; i < frames; i++) fx.update(fires, 1 / 30, () => 1, cam, tiers);
    return { scene, fx, stats: fx.stats() };
  };

  it('uses node materials with overlayMRT and stays within the vertex-buffer budget', () => {
    const { scene, fx } = run([fire(2, 3)]);
    for (const name of ['fire-flames', 'fire-smoke', 'fire-embers', 'fire-ash', 'fire-scorch', 'fire-glow']) {
      const m = scene.getObjectByName(name) as THREE.Mesh;
      expect(m, name).toBeDefined();
      expect((m.material as unknown as { isNodeMaterial: boolean }).isNodeMaterial, name).toBe(true);
      expect((m.material as unknown as { mrtNode: unknown }).mrtNode, name).toBeTruthy();
      expect(countVertexBuffers(m), name).toBeLessThanOrEqual(BUDGET);
    }
    fx.dispose();
  });

  it('engulfed fires are the biggest: more flames, smoke and embers than ignition or a late ruin', () => {
    const ign = run([fire(1, 3, 5, 0.2)]).stats;
    const eng = run([fire(2, 3)]).stats;
    const ruin = run([fire(3, 3, 5, 0.9)]).stats;
    expect(eng.flames).toBeGreaterThan(ign.flames);
    expect(eng.smoke).toBeGreaterThan(ign.smoke);
    expect(eng.embers).toBeGreaterThan(ign.embers);
    expect(ruin.flames).toBeLessThan(ign.flames + 4); // only low ember flickers are left
    expect(ruin.smoke).toBeLessThan(eng.smoke);
    for (const s of [ign, eng, ruin]) { expect(s.scorch).toBe(1); expect(s.glow).toBe(1); }
  });

  it('hides everything when the fires are gone', () => {
    const { scene, fx } = run([fire(2, 3)]);
    for (let i = 0; i < 300; i++) fx.update([], 1 / 30, () => 1, cam, tiers);
    expect(fx.stats()).toEqual({ flames: 0, smoke: 0, embers: 0, ash: 0, scorch: 0, glow: 0, fires: 0 });
    expect(fx.sounds()).toEqual([]);
    for (const name of ['fire-flames', 'fire-smoke', 'fire-embers', 'fire-ash', 'fire-scorch', 'fire-glow']) expect(scene.getObjectByName(name)!.visible).toBe(false);
    fx.dispose();
  });
});

describe('fire VFX layer: transitions, budget and sound sources', () => {
  const tiers = [1, 2, 3, 4, 5].map((l) => ({ topY: 0.5 + l * 0.3, radius: 0.5 }));
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(20, 10, 20);
  cam.lookAt(8, 0, 8);
  cam.updateMatrixWorld();

  it('ramps a stage change over about a second instead of popping', () => {
    const fx = createFireLayer(new THREE.Scene());
    const f = fire(1, 3, 5, 0.9);
    for (let i = 0; i < 120; i++) fx.update([f], 1 / 60, () => 1, cam, tiers);
    const before = fx.sounds()[0]!.engulf;
    const g = fire(2, 3, 5, 0.3);
    fx.update([g], 1 / 60, () => 1, cam, tiers);
    const step1 = fx.sounds()[0]!.engulf;
    expect(before).toBeLessThan(0.01);
    expect(step1).toBeLessThan(0.1); // one frame later: barely started
    for (let i = 0; i < 60; i++) fx.update([g], 1 / 60, () => 1, cam, tiers);
    expect(fx.sounds()[0]!.engulf).toBeGreaterThan(0.9); // after 1 s: there
    fx.dispose();
  });

  it('keeps a removed fire fading out for a moment, then drops it', () => {
    const fx = createFireLayer(new THREE.Scene());
    for (let i = 0; i < 60; i++) fx.update([fire(2, 3)], 1 / 60, () => 1, cam, tiers);
    fx.update([], 1 / 60, () => 1, cam, tiers);
    expect(fx.stats().fires).toBe(1);
    expect(fx.stats().flames).toBeGreaterThan(0);
    for (let i = 0; i < 240; i++) fx.update([], 1 / 60, () => 1, cam, tiers);
    expect(fx.stats().fires).toBe(0);
    fx.dispose();
  });

  it('stays within its global caps with 40 engulfed fires', () => {
    const fx = createFireLayer(new THREE.Scene());
    const many = Array.from({ length: 40 }, (_, i) => ({ ...fire(2, 1 + (i % 5), 100 + i), x: 2 + (i % 8) * 2, z: 2 + Math.floor(i / 8) * 2 }));
    for (let i = 0; i < 300; i++) fx.update(many, 1 / 30, () => 1, cam, tiers);
    const s = fx.stats();
    expect(s.fires).toBe(40);
    expect(s.flames).toBeLessThanOrEqual(768);
    expect(s.embers).toBeLessThanOrEqual(1024);
    expect(s.smoke).toBeLessThanOrEqual(640);
    expect(s.scorch).toBe(40);
    fx.dispose();
  });
});

describe('fire UI', () => {
  it('minimap: burning houses flash every FIRE_FLASH_MS / 2, ruins are a steady dark dot', () => {
    const a = fireMarker(2, 3, 0)!, b = fireMarker(2, 3, FIRE_FLASH_MS / 2)!;
    expect(a.fill).not.toBe(b.fill);
    expect(fireMarker(1, 3, FIRE_FLASH_MS)).toEqual(a);
    expect(fireMarker(3, 3, 0)).toEqual(fireMarker(3, 3, FIRE_FLASH_MS / 2));
    expect(fireMarker(3, 0, 0)).toBeNull(); // burnt-out forest leaves no marker
  });

  it('hover card shows the burning stage and the time left', () => {
    const w = world([fire(1, 3, 5, 0)]);
    const card = inspectTile(w, 8, 8);
    expect(card?.kind).toBe('fire');
    if (card?.kind !== 'fire') return;
    expect(card.name).toBe('Burning Cottage');
    expect(card.stageName).toBe('Ignition');
    const secs = Math.ceil((PACING.fireStageTicks[1] + PACING.fireStageTicks[2]) / 10);
    expect(card.timeLabel).toBe(`Burns down in ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`);
    w.fires = [fire(3, 3, 5, 0)];
    const ruin = inspectTile(w, 8, 8);
    expect(ruin?.kind === 'fire' && ruin.name).toBe('Cottage ruin');
    expect(ruin?.kind === 'fire' && ruin.timeLabel.startsWith('Clears in ')).toBe(true);
  });
});
