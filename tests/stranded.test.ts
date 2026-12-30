// Walkers stranded on blocked water are moved to dry land or drown (#59).
import { describe, expect, it } from 'vitest';
import { flat } from './helpers/fakeTerrain';
import { PACING, addWalker, createEmptyEcology, isWaterBlocked, mulberry32, stepPeople } from '../src/sim';
import type { WorldState } from '../src/sim';

function lakeWorld(size: number, x0: number, x1: number): { w: WorldState; flood: () => void } {
  const eco = createEmptyEcology(size);
  const w: WorldState = {
    tick: 0, terrain: flat(size), walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null, ecology: eco,
  };
  const flood = () => {
    for (let z = x0; z <= x1; z++) for (let x = x0; x <= x1; x++) { eco.flow[z * size + x] = 1; eco.flowDir[z * size + x] = -1; }
  };
  return { w, flood };
}

describe('stranded walkers (#59)', () => {
  it('a walker inside a newly formed small lake wades out to dry land (issue repro)', () => {
    const { w, flood } = lakeWorld(16, 7, 9);
    const k = addWalker(w, 0, 8, 8, 1);
    flood();
    const rng = mulberry32(1);
    for (let i = 0; i < 6000; i++) { stepPeople(w, rng); w.tick++; }
    const alive = w.walkers.includes(k) || w.houses.length > 0; // it may have settled on dry land
    expect(alive).toBe(true);
    if (w.walkers.includes(k)) expect(isWaterBlocked(w, Math.floor(k.x), Math.floor(k.z))).toBe(false);
    for (const h of w.houses) expect(isWaterBlocked(w, Math.floor(h.x), Math.floor(h.z))).toBe(false);
  });

  it('is moved on the very next step, to a tile within strandedRescueRadius', () => {
    const { w, flood } = lakeWorld(16, 7, 9);
    const k = addWalker(w, 0, 8, 8, 1);
    flood();
    stepPeople(w, mulberry32(1));
    const tx = Math.floor(k.x), tz = Math.floor(k.z);
    expect(isWaterBlocked(w, tx, tz)).toBe(false);
    expect(Math.max(Math.abs(tx - 8), Math.abs(tz - 8))).toBeLessThanOrEqual(PACING.strandedRescueRadius);
  });

  it('drowns when no dry tile is within strandedRescueRadius', () => {
    const { w, flood } = lakeWorld(32, 4, 26);
    const k = addWalker(w, 1, 15, 15, 3);
    flood();
    stepPeople(w, mulberry32(1));
    expect(w.walkers.includes(k)).toBe(false);
    expect(w.events.some((e) => e.kind === 'walkerDied' && e.id === k.id && e.cause === 'drown')).toBe(true);
  });
});
