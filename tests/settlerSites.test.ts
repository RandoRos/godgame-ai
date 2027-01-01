// #114 retune: settlers prefer building sites with room to grow and found cramped ones reluctantly.
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import { PACING, addWalker, houseLevelFor, mulberry32, tickWorld } from '../src/sim';
import type { TribeId, WorldState } from '../src/sim';

const SIZE = 32;
const CRAMPED: readonly [number, number] = [6, 10]; // an isolated flat tile: its land only holds a tent
const HOME_Z = 26; // vertices z >= HOME_Z are flat land at height 1, where the established tribe's tents stand
const onPlateau = (x: number, z: number) => x >= 10 && x <= 16 && z >= 7 && z <= 13;

/**
 * Bumpy land (checkerboard vertices 1/2, no flat tile) with the isolated flat tile CRAMPED, optionally a flat 7x7
 * plateau at height 2 three tiles east of it (tiles 10..16 x 7..13), and flat home land along the far edge. One idle
 * settler of tribe 0 stands next to CRAMPED. With `established`, tribe 0 already has settleChoosyHouses tents at home.
 */
function sitesWorld(plateau: boolean, established: boolean): WorldState {
  const [cx, cz] = CRAMPED;
  const t = fakeTerrain(SIZE, (x, z) => {
    if (z >= HOME_Z) return 1;
    if (x >= cx && x <= cx + 1 && z >= cz && z <= cz + 1) return 2;
    if (plateau && x >= 10 && x <= 17 && z >= 7 && z <= 14) return 2;
    return 1 + ((x + z) % 2);
  });
  const w: WorldState = {
    tick: 0, terrain: t, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], fires: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null,
  };
  if (established) {
    for (let i = 0; i < PACING.settleChoosyHouses; i++)
      w.houses.push({ id: i + 1, tribe: 0 as TribeId, x: 1 + 3 * i + 0.5, z: HOME_Z + 2.5, level: 1 });
  }
  addWalker(w, 0, cx + 1, cz);
  return w;
}

/** Run `ticks` ticks and return the tiles of the houses founded away from the home land. */
function foundings(w: WorldState, seed: number, ticks: number): Array<[number, number]> {
  const rng = mulberry32(seed);
  const start = w.houses.length;
  for (let i = 0; i < ticks; i++) tickWorld(w, rng);
  return w.houses.slice(start)
    .map((h) => [Math.floor(h.x), Math.floor(h.z)] as [number, number])
    .filter(([, z]) => z < HOME_Z - 2);
}

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);
const LIMIT = 1200; // 2 game minutes, before the home tents release walkers of their own

describe('settlers prefer room to grow (#114)', () => {
  it('the fixture: CRAMPED supports only a tent, the plateau centre a castle', () => {
    const w = sitesWorld(true, true);
    expect(w.terrain.isFlat(CRAMPED[0], CRAMPED[1])).toBe(true);
    expect(houseLevelFor(w, CRAMPED[0], CRAMPED[1])).toBe(1);
    expect(houseLevelFor(w, 13, 10)).toBe(5);
    expect(w.terrain.isFlat(CRAMPED[0] + 1, CRAMPED[1])).toBe(false);
  });

  it('an established settler passes the cramped site by and founds on the roomy plateau', () => {
    let onPlateauCount = 0;
    for (const seed of SEEDS) {
      const built = foundings(sitesWorld(true, true), seed, LIMIT);
      for (const [x, z] of built) expect(onPlateau(x, z), `seed ${seed}: house at ${x},${z}`).toBe(true);
      if (built.length > 0) onPlateauCount++;
    }
    // With the fix, 16 of 20 seeds found on the plateau within 2 min; the rest are still looking.
    expect(onPlateauCount).toBeGreaterThanOrEqual(14);
  });

  it('with only cramped land, an established settler rarely founds but a young tribe settles it at once', () => {
    let established = 0, young = 0;
    for (const seed of SEEDS) {
      if (foundings(sitesWorld(false, true), seed, LIMIT).length > 0) established++;
      if (foundings(sitesWorld(false, false), seed, LIMIT).length > 0) young++;
    }
    expect(established).toBeLessThanOrEqual(2);
    expect(young).toBeGreaterThanOrEqual(15);
  });

  it('is deterministic', () => {
    const run = () => {
      const w = sitesWorld(true, true);
      foundings(w, 7, LIMIT);
      return JSON.stringify({ h: w.houses, w: w.walkers });
    };
    expect(run()).toBe(run());
  });

  it('Expand pioneers of an established tribe found on cramped land at their banner without waiting', () => {
    let founded = 0;
    for (const seed of SEEDS) {
      const w = sitesWorld(false, true);
      w.banners[0] = { x: CRAMPED[0], z: CRAMPED[1] };
      (w.walkers[0] as { pioneer?: boolean }).pioneer = true;
      const built = foundings(w, seed, LIMIT);
      if (built.some(([x, z]) => x === CRAMPED[0] && z === CRAMPED[1])) founded++;
    }
    expect(founded).toBeGreaterThanOrEqual(18);
  });
});
