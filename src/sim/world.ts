import { applyQueuedActions } from './actions';
import { AI_PERIOD, AI_TRIBE, aiMayCastPower, stepAI } from './ai';
import { PACING } from './pacing';
import { addWalker, housePopulation, stepPeople } from './people';
import { mulberry32 } from './terrain';
import type { Terrain, TribeId, WorldState } from './types';

export const START_WALKERS = PACING.startWalkers;
/** Mana per tick per person living in a house. */
export const MANA_PER_POP = PACING.manaPerPop;
/** Mana per tick per point of walker strength. */
export const MANA_PER_WALKER = PACING.manaPerWalker;

/** Create a world and spawn a few walkers per tribe on flat land (tribes far apart when possible). */
export function createWorld(terrain: Terrain, seed = 1): WorldState {
  const world: WorldState = { tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [] };
  const rng = mulberry32(seed);
  const flat: Array<[number, number]> = [];
  for (let z = 0; z < terrain.size; z++)
    for (let x = 0; x < terrain.size; x++) if (terrain.isFlat(x, z)) flat.push([x, z]);
  if (flat.length === 0) return world;

  const pick = () => flat[Math.floor(rng() * flat.length)]!;
  const a = pick();
  let b = pick();
  for (let i = 0; i < 40; i++) { // best of several samples: farthest from tribe 0
    const c = pick();
    if ((c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2 > (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) b = c;
  }
  ([[0, a], [1, b]] as Array<[TribeId, [number, number]]>).forEach(([tribe, [cx, cz]]) => {
    const near = flat.filter(([x, z]) => Math.abs(x - cx) <= 3 && Math.abs(z - cz) <= 3);
    for (let i = 0; i < START_WALKERS; i++) {
      const [x, z] = near[Math.floor(rng() * near.length)]!;
      addWalker(world, tribe, x, z);
    }
  });
  return world;
}

/**
 * Advance one fixed tick:
 * 1. drain world.actions FIFO (terrain edits, powers; power casts are the only mana spending),
 * 2. people (destroy houses on unflat land, drown, swamps, build, move, merge, spawn),
 * 3. mana regeneration (never negative),
 * 4. every AI_PERIOD ticks the rival AI queues actions for the next tick (powers only when aiMayCastPower).
 */
export function tickWorld(world: WorldState, rng: () => number): void {
  world.tick++;
  applyQueuedActions(world, rng);
  stepPeople(world, rng);
  // Mana regenerates mostly from people living in houses, a little from walkers.
  for (const w of world.walkers) world.mana[w.tribe] += MANA_PER_WALKER * w.strength;
  for (const h of world.houses) world.mana[h.tribe] += MANA_PER_POP * housePopulation(h);
  if (world.tick % AI_PERIOD === 0) stepAI(world, AI_TRIBE, rng, aiMayCastPower(world.tick));
}
