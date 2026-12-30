import { describe, expect, it } from 'vitest';
import { flat } from './helpers/fakeTerrain';
import {
  PACING, addWalker, bridgeAxisAt, bridgeProgress, buildBridgeSpan, createEmptyEcology, findBridgeSpan,
  isBridgeTile, isLakeTile, isWaterBlocked, mulberry32, recomputeHydrology, stepPeople, tickWorld,
} from '../src/sim';
import type { WorldState } from '../src/sim';
import { inspectTile } from '../src/ui/inspectLogic';

function mkRiverWorld(size = 20): WorldState {
  const terrain = flat(size);
  const eco = createEmptyEcology(size);
  return {
    tick: 0,
    terrain,
    walkers: [],
    houses: [],
    mana: [10, 10],
    actions: [],
    swamps: [],
    events: [],
    stances: ['settle', 'settle'],
    banners: [null, null],
    winner: null,
    ecology: eco,
  };
}

/** Paint a straight N-S river column at x = colX (width = 1 or 2) flowing south (+Z, flowDir = 2). */
function paintRiverColumn(w: WorldState, colX: number, width: number, flow: number, flowDir = 2): void {
  const eco = w.ecology!;
  const s = eco.size;
  for (let z = 1; z < s - 1; z++) {
    for (let dx = 0; dx < width; dx++) {
      const ti = z * s + (colX + dx);
      eco.flow[ti] = flow;
      eco.flowDir[ti] = flowDir;
      eco.waterSurface![ti] = 1.04;
    }
  }
}

describe('river barriers, shallow fords, and lakes (#12)', () => {
  it('blocks deep rivers and lakes, while keeping shallow mountain streams passable as fords', () => {
    const w = mkRiverWorld(16);
    paintRiverColumn(w, 6, 1, 1.0, 2); // shallow stream (< riverBlockFlow)
    paintRiverColumn(w, 10, 1, 3.0, 2); // deep river (>= riverBlockFlow)
    paintRiverColumn(w, 12, 1, 0.8, -1); // shallow lake / pool (flowDir = -1)

    expect(isWaterBlocked(w, 6, 8)).toBe(false);
    expect(isWaterBlocked(w, 10, 8)).toBe(true);
    expect(isWaterBlocked(w, 12, 8)).toBe(true);
    expect(isLakeTile(w, 12, 8)).toBe(true);

    // A shallow ford lets a marching walker cross directly from x=5 across stream x=6 onto dry land x=7+.
    const k = addWalker(w, 0, 5, 8, 2);
    w.stances[0] = 'gather';
    w.banners[0] = { x: 8, z: 8 };
    const rng = mulberry32(1);
    for (let i = 0; i < 60; i++) { stepPeople(w, rng); w.tick++; }
    expect(Math.floor(k.x)).toBeGreaterThanOrEqual(7);
  });

  it('lakes cannot be bridged; marching walkers navigate around them via the flow field', () => {
    const w = mkRiverWorld(18);
    const eco = w.ecology!;
    // Paint a 3x5 lake in the middle (x=8..10, z=6..10) with dry land above and below.
    for (let z = 6; z <= 10; z++) {
      for (let x = 8; x <= 10; x++) {
        const ti = z * eco.size + x;
        eco.flow[ti] = 4.0;
        eco.flowDir[ti] = -1;
        eco.waterSurface![ti] = 1.04;
      }
    }
    expect(findBridgeSpan(w, 7, 8, 1, 0)).toBeNull();

    const k = addWalker(w, 0, 6, 8, 3);
    w.stances[0] = 'gather';
    w.banners[0] = { x: 12, z: 8 };
    const rng = mulberry32(2);
    for (let i = 0; i < 250; i++) {
      stepPeople(w, rng);
      w.tick++;
      expect(isLakeTile(w, Math.floor(k.x), Math.floor(k.z))).toBe(false);
    }
    expect(Math.floor(k.x)).toBeGreaterThanOrEqual(11);
  });
});

describe('settler-built wooden bridges (#12)', () => {
  it('marching walkers build a multi-tile bridge across a 2-tile wide deep river and cross it', () => {
    const w = mkRiverWorld(20);
    // River spans x=9..10 across the entire map (z=0..19) so there is no dry land detour.
    const eco = w.ecology!;
    for (let z = 0; z < 20; z++) {
      for (const x of [9, 10]) {
        const ti = z * 20 + x;
        eco.flow[ti] = 4.5;
        eco.flowDir[ti] = 2;
        eco.waterSurface![ti] = 1.04;
      }
    }
    const v0 = eco.hydroVersion;
    const k = addWalker(w, 0, 8, 10, 4);
    w.stances[0] = 'gather';
    w.banners[0] = { x: 13, z: 10 };
    const rng = mulberry32(7);

    for (let i = 0; i < 200; i++) { stepPeople(w, rng); w.tick++; }

    expect(eco.hydroVersion).toBeGreaterThan(v0);
    expect(isBridgeTile(w, 9, 10)).toBe(true);
    expect(isBridgeTile(w, 10, 10)).toBe(true);
    expect(bridgeAxisAt(w, 9, 10)).toBe(1); // E-W crossing
    expect(isWaterBlocked(w, 9, 10)).toBe(false);
    expect(Math.floor(k.x)).toBeGreaterThanOrEqual(12);
  });

  it('enforces bridgeMinSpacing and prevents houses from being built directly on bridge approaches', () => {
    const w = mkRiverWorld(20);
    paintRiverColumn(w, 9, 1, 4.0, 2);
    const span = findBridgeSpan(w, 8, 10, 1, 0);
    expect(span).toEqual([10 * 20 + 9]);
    buildBridgeSpan(w, span!, 1);

    // Too close to (9, 10) -> rejected.
    expect(findBridgeSpan(w, 8, 12, 1, 0)).toBeNull();
    // Beyond bridgeMinSpacing -> allowed.
    expect(findBridgeSpan(w, 8, 10 + PACING.bridgeMinSpacing + 1, 1, 0)).not.toBeNull();

    // Settler standing directly on the west approach tile (8, 10) must not settle a house blocking the bridge.
    const rng = mulberry32(3);
    addWalker(w, 0, 8, 10, 2);
    for (let i = 0; i < 80; i++) { stepPeople(w, rng); w.tick++; }
    expect(w.houses.some((h) => Math.floor(h.x) === 8 && Math.floor(h.z) === 10)).toBe(false);
    expect(w.houses.some((h) => Math.floor(h.x) === 10 && Math.floor(h.z) === 10)).toBe(false);
  });

  it('destroys a bridge span on recomputeHydrology when the river dries up or loses its flow', () => {
    const w = mkRiverWorld(16);
    paintRiverColumn(w, 8, 2, 4.0, 2);
    const span = findBridgeSpan(w, 7, 8, 1, 0)!;
    expect(span.length).toBe(2);
    buildBridgeSpan(w, span, 1);
    expect(isBridgeTile(w, 8, 8)).toBe(true);
    expect(isBridgeTile(w, 9, 8)).toBe(true);

    // No springs -> recomputeHydrology dries the river and clears the entire bridge span.
    recomputeHydrology(w, false);
    expect(isBridgeTile(w, 8, 8)).toBe(false);
    expect(isBridgeTile(w, 9, 8)).toBe(false);
  });

  it('inspectTile identifies wooden bridges with axis while prioritizing walkers above bridges', () => {
    const w = mkRiverWorld(16);
    paintRiverColumn(w, 8, 1, 4.0, 2);
    const span = findBridgeSpan(w, 7, 8, 1, 0)!;
    buildBridgeSpan(w, span, 1);

    const onBridge = inspectTile(w, 8, 8);
    expect(onBridge).toEqual({ kind: 'bridge', x: 8, z: 8, axis: 1 });

    addWalker(w, 0, 8, 8, 3);
    const withWalker = inspectTile(w, 8, 8);
    expect(withWalker?.kind).toBe('walker');
  });
});

describe('slower mana gathering (#43)', () => {
  it('gathers mana at the reduced PACING rates', () => {
    expect(PACING.manaPerPop).toBeLessThan(0.001);
    expect(PACING.manaPerWalker).toBeLessThan(0.0002);
    const w = mkRiverWorld(16);
    w.mana = [0, 0];
    w.houses.push({ id: 1, tribe: 0, x: 4.5, z: 4.5, level: 1 });
    addWalker(w, 0, 12, 12, 2);
    tickWorld(w, mulberry32(1));
    expect(w.mana[0]).toBeCloseTo(PACING.manaPerPop * 1 + PACING.manaPerWalker * 2, 9);
  });
});

describe('bridge progress survives unrelated hydrology changes (#62)', () => {
  /** A 2-wide deep river along x = 9..10 and one strength-1 worker on the west bank under a Defend banner. */
  function site(): { w: WorldState; tick: () => void } {
    const w = mkRiverWorld(20);
    const eco = w.ecology!;
    for (let z = 0; z < 20; z++) for (const x of [9, 10]) { eco.flow[z * 20 + x] = 4.5; eco.flowDir[z * 20 + x] = 2; }
    addWalker(w, 0, 8, 10, 1);
    w.stances[0] = 'gather';
    w.banners[0] = { x: 13, z: 10 };
    const rng = mulberry32(7);
    return { w, tick: () => { const k = w.walkers[0]!; k.x = 8.5; k.z = 10.5; stepPeople(w, rng); w.tick++; } };
  }
  const workUntil = (s: ReturnType<typeof site>, p: number) => {
    for (let i = 0; i < 400 && bridgeProgress(s.w, 8, 10) < p; i++) s.tick();
  };

  it('keeps progress when the river changes far from the site', () => {
    const s = site();
    workUntil(s, 0.4);
    const p0 = bridgeProgress(s.w, 8, 10);
    expect(p0).toBeGreaterThan(0);
    expect(p0).toBeLessThan(1);
    const eco = s.w.ecology!;
    eco.flow[2 * 20 + 2] = 1; eco.flowDir[2 * 20 + 2] = 2; // a new stream far away
    eco.hydroVersion++;
    expect(bridgeProgress(s.w, 8, 10)).toBe(p0);
    workUntil(s, 1);
    expect(isBridgeTile(s.w, 9, 10)).toBe(true);
  });

  it('resets progress when the river or banks next to the site change', () => {
    const s = site();
    workUntil(s, 0.4);
    expect(bridgeProgress(s.w, 8, 10)).toBeGreaterThan(0);
    const eco = s.w.ecology!;
    eco.flow[12 * 20 + 9] = 2.5; // the river narrows next to the site
    eco.hydroVersion++;
    expect(bridgeProgress(s.w, 8, 10)).toBe(0);
  });

  it('resets progress when terrain next to the site moves', () => {
    const s = site();
    workUntil(s, 0.4);
    s.w.terrain.raise(7, 11);
    s.w.ecology!.hydroVersion++;
    expect(bridgeProgress(s.w, 8, 10)).toBe(0);
  });
});
