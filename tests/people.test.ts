import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import { addWalker, createWorld, mulberry32, tickWorld, tribePopulation } from '../src/sim';
import type { WorldState } from '../src/sim';

const run = (w: WorldState, n: number, seed = 5) => {
  const rng = mulberry32(seed);
  for (let i = 0; i < n; i++) tickWorld(w, rng);
};

describe('people', () => {
  it('walkers settle and build houses on flat land', () => {
    const w = createWorld(flat(16), 1);
    run(w, 300);
    expect(w.houses.length).toBeGreaterThan(0);
    for (const h of w.houses) expect(w.terrain.isFlat(Math.floor(h.x), Math.floor(h.z))).toBe(true);
  });

  it('never builds on water or slopes', () => {
    // Left half water, a slope band in the middle, flat plateau on the right.
    const t = fakeTerrain(32, (x) => (x < 10 ? -1 : x < 16 ? x - 10 : 8));
    const w = createWorld(t, 3);
    for (let i = 0; i < 6; i++) addWalker(w, 0, 5 + i, 10); // some in water, some on slope
    run(w, 600);
    for (const h of w.houses) {
      expect(t.isFlat(Math.floor(h.x), Math.floor(h.z))).toBe(true);
      expect(Math.floor(h.x)).toBeGreaterThanOrEqual(16);
    }
  });

  it('walkers on water drown', () => {
    const t = fakeTerrain(16, (x) => (x < 8 ? -1 : 1));
    const w: WorldState = { tick: 0, terrain: t, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null };
    addWalker(w, 0, 2, 2);
    addWalker(w, 1, 4, 9);
    run(w, 1);
    expect(w.walkers.length).toBe(0);
  });

  it('population grows on a big plateau (slowly: 10 min of game time)', () => {
    const w = createWorld(flat(48), 2);
    const start = tribePopulation(w, 0) + tribePopulation(w, 1);
    run(w, 6000);
    expect(tribePopulation(w, 0) + tribePopulation(w, 1)).toBeGreaterThan(start * 3);
    expect(w.houses.length).toBeGreaterThan(start);
    expect(w.houses.some((h) => h.level >= 3)).toBe(true);
  });

  it('merges same-tribe walkers without exceeding max strength', () => {
    const w = createWorld(fakeTerrain(8, () => 1), 1);
    w.walkers = []; w.houses = [];
    for (let i = 0; i < 3; i++) addWalker(w, 0, 0, 0, 2);
    run(w, 200);
    for (const k of w.walkers) expect(k.strength).toBeLessThanOrEqual(5);
  });
});
