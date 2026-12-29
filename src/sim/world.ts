import { applyQueuedActions } from './actions';
import { AI_PERIOD, AI_TRIBE, aiMayCastEarthquake, aiMayCastPower, stepAI } from './ai';
import { ECO_PERIOD, initEcology, stepEcology } from './ecology';
import { emitEvent } from './events';
import { PACING } from './pacing';
import { addWalker, housePopulation, stepPeople } from './people';
import { peekIndex } from './spatial';
import { mulberry32 } from './terrain';
import type { Terrain, TribeId, WorldState } from './types';

export const START_WALKERS = PACING.startWalkers;
/** Mana per tick per person living in a house. */
export const MANA_PER_POP = PACING.manaPerPop;
/** Mana per tick per point of walker strength. */
export const MANA_PER_WALKER = PACING.manaPerWalker;
/** Hard cap on stored mana per tribe. */
export const MAX_MANA = PACING.maxMana;

/** Create a world and spawn a few walkers per tribe on flat land (tribes far apart when possible). */
export function createWorld(terrain: Terrain, seed = 1): WorldState {
  const world: WorldState = {
    tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null,
  };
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
  initEcology(world, rng, seed * 31 + 17);
  return world;
}

function tribeAlive(world: WorldState, tribe: TribeId): boolean {
  for (const h of world.houses) if (h.tribe === tribe) return true;
  for (const w of world.walkers) if (w.tribe === tribe) return true;
  return false;
}

/**
 * Advance one fixed tick:
 * 1. drain world.actions FIFO (terrain edits, powers, stances, banners),
 * 2. people (evictions, drown, swamps, build, move, merge, combat, raids, house growth/release),
 * 3. mana regeneration (capped at MAX_MANA),
 * 4. win/loss elimination check (once both tribes have been active),
 * 5. every AI_PERIOD ticks the rival AI queues actions for the next tick.
 */
export function tickWorld(world: WorldState, rng: () => number): void {
  world.tick++;
  const ix = peekIndex(world);
  if (!ix.bothTribesActive && tribeAlive(world, 0) && tribeAlive(world, 1)) {
    ix.bothTribesActive = true;
  }
  applyQueuedActions(world, rng);
  stepPeople(world, rng);
  if (world.ecology && world.tick % ECO_PERIOD === 0) {
    stepEcology(world, rng);
  }
  // Mana regenerates mostly from people living in houses, a little from walkers, capped at MAX_MANA.
  for (const w of world.walkers) world.mana[w.tribe] += MANA_PER_WALKER * w.strength;
  for (const h of world.houses) world.mana[h.tribe] += MANA_PER_POP * housePopulation(h);
  if (world.mana[0] > MAX_MANA) world.mana[0] = MAX_MANA;
  if (world.mana[1] > MAX_MANA) world.mana[1] = MAX_MANA;
  if (world.winner === null && ix.bothTribesActive) {
    const a0 = tribeAlive(world, 0);
    const a1 = tribeAlive(world, 1);
    if (a0 && !a1) {
      world.winner = 0;
      emitEvent(world, { kind: 'gameOver', tick: world.tick, winner: 0 });
    } else if (a1 && !a0) {
      world.winner = 1;
      emitEvent(world, { kind: 'gameOver', tick: world.tick, winner: 1 });
    }
  }
  if (world.winner === null && world.tick % AI_PERIOD === 0) {
    stepAI(world, AI_TRIBE, rng, aiMayCastPower(world.tick), aiMayCastEarthquake(world.tick));
  }
}
