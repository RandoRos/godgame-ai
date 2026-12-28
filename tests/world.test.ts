import { describe, expect, it } from 'vitest';
import { flat, fakeTerrain } from './helpers/fakeTerrain';
import { createWorld, mulberry32, tickWorld } from '../src/sim';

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
    const w = createWorld(fakeTerrain(8, (x) => -1), 1);
    expect(w.walkers.length).toBe(0);
    tickWorld(w, mulberry32(1));
  });
});
