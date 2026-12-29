import { describe, expect, it } from 'vitest';
import { flat, fakeTerrain } from './helpers/fakeTerrain';
import { createTerrain, createWorld, mulberry32, tickWorld } from '../src/sim';
import type { WorldState } from '../src/sim';

const sim = (seed: number) => {
  const w = createWorld(flat(24), seed);
  const rng = mulberry32(seed);
  for (let i = 0; i < 400; i++) tickWorld(w, rng);
  return { tick: w.tick, walkers: w.walkers, houses: w.houses, mana: w.mana };
};

describe('world', () => {
  it('is deterministic for the same seed', () => {
    expect(sim(7)).toEqual(sim(7));
    expect(sim(7)).not.toEqual(sim(8));
  });
  it('spawns walkers for both tribes on flat land', () => {
    const w = createWorld(flat(24), 1);
    for (const t of [0, 1]) expect(w.walkers.filter((k) => k.tribe === t).length).toBeGreaterThan(0);
    for (const k of w.walkers) expect(w.terrain.isFlat(Math.floor(k.x), Math.floor(k.z))).toBe(true);
  });
  it('tick increments and mana regenerates', () => {
    const w = createWorld(flat(24), 1);
    tickWorld(w, mulberry32(1));
    expect(w.tick).toBe(1);
    expect(w.mana[0]).toBeGreaterThan(0);
  });
  it('handles a world with no flat land', () => {
    const w = createWorld(fakeTerrain(8, () => -1), 1);
    expect(w.walkers.length).toBe(0);
    tickWorld(w, mulberry32(1));
  });
  it('keeps the both-tribes-active game-over gate on WorldState so cloned worlds still declare a winner', () => {
    const w = createWorld(createTerrain(), 1);
    expect(w.bothTribesActive).toBe(false);
    const rng = mulberry32(12345);
    for (let i = 0; i < 1200; i++) tickWorld(w, rng);
    expect(w.bothTribesActive).toBe(true);
    expect(w.winner).toBeNull();
    // Terrain carries methods (not structured-cloneable); clone the rest and share the terrain.
    const clone: WorldState = { ...structuredClone({ ...w, terrain: null }), terrain: w.terrain };
    expect(clone.bothTribesActive).toBe(true);
    clone.houses = clone.houses.filter((h) => h.tribe !== 1);
    clone.walkers = clone.walkers.filter((k) => k.tribe !== 1);
    tickWorld(clone, mulberry32(1));
    expect(clone.winner).toBe(0);
    expect(clone.events.some((e) => e.kind === 'gameOver' && e.winner === 0)).toBe(true);
  });
  it('never declares a winner before both tribes were active (undefined gate counts as false)', () => {
    const w = createWorld(flat(16), 1);
    w.walkers = w.walkers.filter((k) => k.tribe === 0);
    delete w.bothTribesActive;
    tickWorld(w, mulberry32(1));
    expect(w.winner).toBeNull();
    expect(w.bothTribesActive).toBeUndefined();
  });
});
