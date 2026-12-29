// Headless tickWorld benchmark. Prints microseconds per tick for an early game and a stressed late game.
// SIM_BENCH_TICKS=<n> runs more ticks per scenario for steadier numbers (default keeps `pnpm test` fast).
import { describe, expect, it } from 'vitest';
import { flat } from './helpers/fakeTerrain';
import { GRID_SIZE, addWalker, createTerrain, createWorld, mulberry32, tickWorld } from '../src/sim';
import type { TribeId, WorldState } from '../src/sim';

const TICKS = Number(process.env.SIM_BENCH_TICKS) || 300;

/** Fresh game on the default 64x64 island: 4 walkers per tribe, no houses. */
function earlyGame(): WorldState {
  return createWorld(createTerrain(GRID_SIZE, 1), 1);
}

/**
 * Stressed late game on a flat 128x128 map: 300 houses on a 3-tile lattice (levels 1..5, both tribes),
 * 500 walkers spread over the same area, 20 swamps. The lattice leaves no free building site inside it,
 * so entity counts stay roughly constant while the benchmark runs.
 */
export function lateGame(): WorldState {
  const w: WorldState = { tick: 0, terrain: flat(128), walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null };
  let id = 1;
  for (let i = 0; i < 300; i++) {
    const x = 3 * (i % 20), z = 3 * Math.floor(i / 20);
    w.houses.push({ id: id++, tribe: (i % 2) as TribeId, x: x + 0.5, z: z + 0.5, level: 1 + (i % 5) });
  }
  const rng = mulberry32(42);
  for (let i = 0; i < 500; i++)
    addWalker(w, (i % 2) as TribeId, Math.floor(rng() * 60), Math.floor(rng() * 45), 1 + Math.floor(rng() * 5));
  for (let i = 0; i < 20; i++) w.swamps.push({ x: 70 + (i % 5), z: 10 + Math.floor(i / 5), tribe: (i % 2) as TribeId });
  return w;
}

function usPerTick(make: () => WorldState, ticks: number): number {
  const warm = make();
  const wr = mulberry32(7);
  for (let i = 0; i < Math.min(ticks, 100); i++) tickWorld(warm, wr); // JIT warm-up
  const w = make();
  const rng = mulberry32(7);
  const t0 = performance.now();
  for (let i = 0; i < ticks; i++) tickWorld(w, rng);
  return ((performance.now() - t0) * 1000) / ticks;
}

describe('sim benchmark', () => {
  it('reports tickWorld cost (us/tick) for early and late game', () => {
    const early = usPerTick(earlyGame, TICKS * 4);
    const late = usPerTick(lateGame, TICKS);
    const lw = lateGame();
    console.log(
      `[sim bench] early game (64x64, ${earlyGame().walkers.length} walkers): ${early.toFixed(1)} us/tick; ` +
      `late game (128x128, ${lw.houses.length} houses, ${lw.walkers.length} walkers): ${late.toFixed(1)} us/tick`,
    );
    // Generous budget: one 100 ms sim step must never be close to a frame's worth of work.
    expect(late).toBeLessThan(16000);
  }, 60000);
});
