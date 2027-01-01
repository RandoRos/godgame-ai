// #114: idle settlers must not stay trapped on a flattened plateau that has no free building site left.
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import { HOUSE_YARD_RADIUS, MIN_HOUSE_SPACING, addWalker, mulberry32, tickWorld } from '../src/sim';
import type { TribeId, WorldState } from '../src/sim';

const SIZE = 24;
const P0 = 4, P1 = 9; // plateau tiles P0..P1 on both axes (6x6), at height 3
const onPlateau = (x: number, z: number) => x >= P0 && x <= P1 && z >= P0 && z <= P1;

/**
 * A 6x6 plateau at height 3 (vertices 4..10), a one-level ring of slope around it, and flat level-1 land from two
 * tiles off its edge. A level-1 tent at the centre has its whole 5x5 free, so it claims a yard; tents along the
 * far row and column block the rest of the plateau by house spacing. One idle settler of tribe 0 stands inside the yard.
 */
function plateauWorld(): WorldState {
  const t = fakeTerrain(SIZE, (x, z) => {
    const d = Math.max(P0 - x, x - (P1 + 1), P0 - z, z - (P1 + 1), 0); // Chebyshev distance from the plateau's vertices
    return Math.max(1, 3 - d);
  });
  const w: WorldState = {
    tick: 0, terrain: t, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], fires: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null,
  };
  const tents: Array<[number, number]> = [[6, 6], [9, 5], [9, 8], [4, 9], [7, 9]];
  let id = 1;
  for (const [x, z] of tents) w.houses.push({ id: id++, tribe: 0 as TribeId, x: x + 0.5, z: z + 0.5, level: 1 });
  addWalker(w, 0, 7, 7);
  return w;
}

describe('settlers on a full plateau (#114)', () => {
  it('the fixture leaves no free building site on the plateau', () => {
    const w = plateauWorld();
    for (let z = P0; z <= P1; z++) for (let x = P0; x <= P1; x++) {
      expect(w.terrain.isFlat(x, z)).toBe(true);
      const inYard = Math.abs(x - 6) <= HOUSE_YARD_RADIUS && Math.abs(z - 6) <= HOUSE_YARD_RADIUS;
      const spaced = w.houses.some((h) => Math.max(Math.abs(Math.floor(h.x) - x), Math.abs(Math.floor(h.z) - z)) <= MIN_HOUSE_SPACING - 1);
      expect(inYard || spaced).toBe(true);
    }
    // Free flat land two tiles off the plateau edge.
    expect(w.terrain.isFlat(P1 + 3, 6)).toBe(true);
    expect(w.terrain.isFlat(P1 + 1, 6)).toBe(false);
  });

  it('an idle settle-stance settler leaves the plateau and founds a house on free land', () => {
    const LIMIT = 1500; // 2.5 game minutes; with the fix, seeds 1..20 found a house in 110..799 ticks
    for (const seed of [1, 2, 3, 4, 5]) {
      const w = plateauWorld();
      const rng = mulberry32(seed);
      const start = w.houses.length;
      let builtAt = -1;
      for (let i = 0; i < LIMIT && builtAt < 0; i++) {
        tickWorld(w, rng);
        const fresh = w.houses.slice(start);
        for (const h of fresh) expect(onPlateau(Math.floor(h.x), Math.floor(h.z))).toBe(false);
        if (fresh.length > 0) builtAt = w.tick;
      }
      expect(builtAt, `seed ${seed}: no house founded within ${LIMIT} ticks`).toBeGreaterThan(0);
    }
  });
});
