import { applyQueuedActions } from './actions';
import { AI_PERIOD, AI_TRIBE, aiMayCastEarthquake, aiMayCastPower, stepAI } from './ai';
import { isProvoked } from './aiState';
import { ECO_PERIOD, initEcology, stepEcology } from './ecology';
import { stepFires } from './fire';
import { featureWaterMask } from './hydrology';
import { emitEvent } from './events';
import { PACING } from './pacing';
import { addWalker, housePopulation, stepPeople } from './people';
import { mulberry32 } from './terrain';
import { stepTsunamis } from './tsunami';
import type { Terrain, TribeId, WorldState } from './types';

export const START_WALKERS = PACING.startWalkers;
/** Starting mana per tribe when a world is created. */
export const START_MANA = PACING.startMana;
/** Mana per tick per person living in a house. */
export const MANA_PER_POP = PACING.manaPerPop;
/** Mana per tick per point of walker strength. */
export const MANA_PER_WALKER = PACING.manaPerWalker;
/** Hard cap on stored mana per tribe. */
export const MAX_MANA = PACING.maxMana;

/** Chebyshev radius (tiles) of the area checked around a candidate start site. */
export const START_SITE_RADIUS = 4;
/**
 * Flat, river-free tiles a start site needs within START_SITE_RADIUS (of 81) to be picked; when no site qualifies
 * any flat tile is used. Keeps tribes off thin terrace strips and out of narrow valley floors.
 */
export const START_MIN_FLAT = 35;

/** Create a world and spawn a few walkers per tribe on roomy flat land outside rivers (tribes far apart). */
export function createWorld(terrain: Terrain, seed = 1): WorldState {
  const world: WorldState = {
    tick: 0, terrain, walkers: [], houses: [], mana: [START_MANA, START_MANA], actions: [], swamps: [], fires: [], tsunamis: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null, bothTribesActive: false,
  };
  const rng = mulberry32(seed);
  // Start sites: flat land outside the great rivers and lakes carved by map generation (computed without rng).
  const water = featureWaterMask(terrain);
  const flat: Array<[number, number]> = [];
  for (let z = 0; z < terrain.size; z++)
    for (let x = 0; x < terrain.size; x++) if (terrain.isFlat(x, z) && !water?.[z * terrain.size + x]) flat.push([x, z]);
  if (flat.length === 0) return world;
  // Prefer start sites with room to grow: at least START_MIN_FLAT such tiles within START_SITE_RADIUS.
  const free = new Uint8Array(terrain.size * terrain.size);
  for (const [x, z] of flat) free[z * terrain.size + x] = 1;
  const roomy = flat.filter(([cx, cz]) => {
    let c = 0;
    for (let z = Math.max(0, cz - START_SITE_RADIUS); z <= Math.min(terrain.size - 1, cz + START_SITE_RADIUS); z++)
      for (let x = Math.max(0, cx - START_SITE_RADIUS); x <= Math.min(terrain.size - 1, cx + START_SITE_RADIUS); x++) c += free[z * terrain.size + x]!;
    return c >= START_MIN_FLAT;
  });
  const sites = roomy.length > 0 ? roomy : flat;

  const pick = () => sites[Math.floor(rng() * sites.length)]!;
  const a = pick();
  let b = pick();
  if (roomy.length > 0) {
    // Roomy sites can be few and clustered: take the farthest one from tribe 0 so the tribes start well apart.
    for (const c of roomy) if ((c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2 > (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) b = c;
  } else {
    for (let i = 0; i < 40; i++) { // best of several samples: farthest from tribe 0
      const c = pick();
      if ((c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2 > (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) b = c;
    }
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
 * 1. drain world.actions FIFO (terrain edits, powers, stances, banners), then advance Tsunamis in flight,
 * 2. people (evictions, drown, swamps, build, move, merge, combat, raids, house growth/release),
 *    then fires (stages, ruins clearing, optional spread),
 * 3. mana regeneration (capped at MAX_MANA),
 * 4. win/loss elimination check (once both tribes have been active),
 * 5. every AI_PERIOD ticks the rival AI queues actions for the next tick.
 */
export function tickWorld(world: WorldState, rng: () => number): void {
  world.tick++;
  if (!world.bothTribesActive && tribeAlive(world, 0) && tribeAlive(world, 1)) {
    world.bothTribesActive = true;
  }
  applyQueuedActions(world, rng);
  stepTsunamis(world, rng);
  stepPeople(world, rng);
  stepFires(world, rng);
  if (world.ecology && world.tick % ECO_PERIOD === 0) {
    stepEcology(world, rng);
  }
  // Mana regenerates mostly from people living in houses, a little from walkers, capped at MAX_MANA.
  for (const w of world.walkers) world.mana[w.tribe] += MANA_PER_WALKER * w.strength;
  for (const h of world.houses) world.mana[h.tribe] += MANA_PER_POP * housePopulation(h);
  if (world.mana[0] > MAX_MANA) world.mana[0] = MAX_MANA;
  if (world.mana[1] > MAX_MANA) world.mana[1] = MAX_MANA;
  if (world.winner === null && world.bothTribesActive === true) {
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
    const provoked = isProvoked(world, AI_TRIBE);
    const mayPower = aiMayCastPower(world.tick) || (provoked && world.tick % PACING.aiPowerPeriodTicks === 0);
    const mayQuake = aiMayCastEarthquake(world.tick) || provoked;
    stepAI(world, AI_TRIBE, rng, mayPower, mayQuake);
  }
}
