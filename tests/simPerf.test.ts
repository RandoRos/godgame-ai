// Headless tickWorld benchmark. Prints microseconds per tick for an early game and a stressed late game.
// SIM_BENCH_TICKS=<n> runs more ticks per scenario for steadier numbers (default keeps `pnpm test` fast).
import { describe, expect, it } from 'vitest';
import { flat } from './helpers/fakeTerrain';
import { GRID_SIZE, PACING, addWalker, createTerrain, createWorld, mulberry32, queueAction, tickWorld } from '../src/sim';
import type { TribeId, WorldState } from '../src/sim';

// No @types/node in this project: read the env var through a typed view of globalThis.
const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env ?? {};
const TICKS = Number(env.SIM_BENCH_TICKS) || 300;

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

/**
 * War game on the default 64x64 island with hydrology/ecology running: the default game is played to the end of
 * the AI's attack grace period, then both tribes are ordered to attack, so walkers fight, raid houses and wear roads.
 */
function warGame(): WorldState {
  const w = createWorld(createTerrain(GRID_SIZE, 1), 1);
  const rng = mulberry32(12345);
  while (w.tick < PACING.aiAttackGraceTicks) tickWorld(w, rng);
  queueAction(w, { kind: 'setStance', tribe: 0, stance: 'attack' });
  queueAction(w, { kind: 'setStance', tribe: 1, stance: 'attack' });
  return w;
}

/**
 * Crowded late game on a flat 64x64 map (#60): 76 houses and 160 walkers per tribe on its own half, so settlers of
 * both tribes crowd a shared border. `stance` sets tribe 0's order ('gather' = Defend without a banner: every
 * defender heads for its own nearest hub, which used to rebuild the flow field on every move).
 */
export function crowdedGame(stance: 'settle' | 'gather'): WorldState {
  const w: WorldState = { tick: 0, terrain: flat(64), walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: [stance, 'settle'], banners: [null, null], winner: null };
  let id = 1;
  for (let i = 0; i < 152; i++) {
    const tribe = (i % 2) as TribeId;
    const k = i >> 1;
    const x = 3 * (k % 8) + (tribe === 0 ? 1 : 39), z = 3 * Math.floor(k / 8) + 3;
    w.houses.push({ id: id++, tribe, x: x + 0.5, z: z + 0.5, level: 1 + (k % 3) });
  }
  const rng = mulberry32(42);
  for (let i = 0; i < 320; i++) {
    const tribe = (i % 2) as TribeId;
    const x = tribe === 0 ? Math.floor(rng() * 32) : 32 + Math.floor(rng() * 32);
    addWalker(w, tribe, x, 2 + Math.floor(rng() * 60), 1 + Math.floor(rng() * 4));
  }
  return w;
}

function usPerTick(make: () => WorldState, ticks: number, each?: (w: WorldState) => void): number {
  const warm = make();
  const wr = mulberry32(7);
  for (let i = 0; i < Math.min(ticks, 100); i++) tickWorld(warm, wr); // JIT warm-up
  const w = make();
  const rng = mulberry32(7);
  let total = 0;
  for (let i = 0; i < ticks; i++) {
    const t0 = performance.now();
    tickWorld(w, rng);
    total += performance.now() - t0;
    each?.(w);
  }
  return (total * 1000) / ticks;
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

  it('reports tickWorld cost (us/tick) for a war game with ecology and combat running', () => {
    // The war (default seed) is decided ~850 ticks after the attack order, so measure the fighting only.
    const WAR_TICKS = 800;
    let hits = 0, ecoBumps = 0, lastEco = -1, walkers = 0;
    const war = usPerTick(warGame, WAR_TICKS, (w) => {
      for (const e of w.events) if (e.kind === 'combatHit') hits++;
      w.events.length = 0;
      const v = w.ecology!.ecoVersion;
      if (lastEco !== -1 && v !== lastEco) ecoBumps++;
      lastEco = v;
      walkers = Math.max(walkers, w.walkers.length);
    });
    console.log(
      `[sim bench] war game (64x64, ecology on, both tribes attacking, up to ${walkers} walkers, ${hits} combat hits, ` +
      `${ecoBumps} ecoVersion bumps over ${WAR_TICKS} ticks): ${war.toFixed(1)} us/tick`,
    );
    expect(hits).toBeGreaterThan(0);
    expect(walkers).toBeGreaterThan(20);
    expect(war).toBeLessThan(16000);
  }, 60000);

  it('reports tickWorld cost (us/tick) for a crowded 64x64 border game in Settle and Defend (#60)', () => {
    const settle = usPerTick(() => crowdedGame('settle'), TICKS);
    const defend = usPerTick(() => crowdedGame('gather'), TICKS);
    console.log(
      `[sim bench] crowded border game (64x64, 152 houses, 320 walkers): settle ${settle.toFixed(1)} us/tick; ` +
      `player Defend ${defend.toFixed(1)} us/tick`,
    );
    expect(settle).toBeLessThan(16000);
    expect(defend).toBeLessThan(16000);
  }, 60000);
});
