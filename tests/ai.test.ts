import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  AI_MANA_SPARE_FACTOR, AI_PERIOD, AI_TRIBE, POWER_COST, addWalker, applyQueuedActions, densestSpot, mulberry32, stepAI, tickWorld,
} from '../src/sim';
import type { PlayerAction, Terrain, WorldState } from '../src/sim';

type PowerAction = Extract<PlayerAction, { kind: 'power' }>;
const isPower = (a: PlayerAction): a is PowerAction => a.kind === 'power';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [50, 50], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

/** Height-2 plain with bumps next to the house at tile (8,8). */
function bumpy(): WorldState {
  const bumps: Record<string, number> = { '7,7': 3, '10,10': 1, '10,7': 3, '7,9': 1 };
  const w = mkWorld(fakeTerrain(16, (x, z) => bumps[`${x},${z}`] ?? 2));
  w.houses.push({ id: 1, tribe: 1, x: 8.5, z: 8.5, level: 1 });
  return w;
}
const v = (w: WorldState, x: number, z: number) => w.terrain.heights[z * (w.terrain.size + 1) + x]!;

describe('rival AI', () => {
  it('only queues actions; never mutates terrain directly', () => {
    const w = bumpy();
    const before = Array.from(w.terrain.heights);
    stepAI(w, 1, mulberry32(1));
    expect(Array.from(w.terrain.heights)).toEqual(before);
    expect(w.actions.length).toBeGreaterThan(0);
    for (const a of w.actions) expect(a.tribe).toBe(1);
  });

  it('flattens the area around its house to the house height without touching house corners', () => {
    const w = bumpy();
    const rng = mulberry32(2);
    for (let i = 0; i < 20; i++) { stepAI(w, 1, rng); applyQueuedActions(w, rng); }
    for (let z = 7; z <= 10; z++) for (let x = 7; x <= 10; x++) expect(v(w, x, z), `vertex ${x},${z}`).toBe(2);
    expect(w.terrain.isFlat(8, 8)).toBe(true);
  });

  it('emits tile actions (integer tiles on the grid) that never move a house corner', () => {
    const w = bumpy();
    w.houses.push({ id: 2, tribe: 0, x: 10.5, z: 6.5, level: 1 }); // enemy house next to the yard
    const rng = mulberry32(4);
    for (let i = 0; i < 30; i++) {
      stepAI(w, 1, rng);
      for (const a of w.actions) {
        if (a.kind === 'power' || a.kind === 'setStance' || a.kind === 'clearBanner') continue;
        expect(Number.isInteger(a.x) && Number.isInteger(a.z)).toBe(true);
        expect(a.x >= 0 && a.z >= 0 && a.x < w.terrain.size && a.z < w.terrain.size).toBe(true);
      }
      const corners = () => w.houses.flatMap((h) => [[0, 0], [1, 0], [0, 1], [1, 1]].map(([dx, dz]) => v(w, Math.floor(h.x) + dx!, Math.floor(h.z) + dz!)));
      const before = corners();
      applyQueuedActions(w, rng);
      expect(corners()).toEqual(before);
    }
  });

  it('flattens toward the local mean (kept above water) around a walker', () => {
    const w = mkWorld(fakeTerrain(16, (x, z) => ((x + z) % 2 === 0 ? 2 : 1)));
    addWalker(w, 1, 8, 8);
    const rng = mulberry32(3);
    for (let i = 0; i < 20; i++) { stepAI(w, 1, rng); applyQueuedActions(w, rng); }
    const hs: number[] = [];
    for (let z = 7; z <= 10; z++) for (let x = 7; x <= 10; x++) hs.push(v(w, x, z));
    expect(new Set(hs).size).toBe(1);
    expect(hs[0]).toBeGreaterThan(0);
  });

  it('casts a power at the opponent\'s densest area when mana is spare', () => {
    const w = mkWorld(flat(32));
    w.houses.push({ id: 1, tribe: 1, x: 2.5, z: 2.5, level: 1 });
    for (const [x, z] of [[20, 20], [22, 20], [20, 22], [22, 22]]) w.houses.push({ id: 10 + x + z, tribe: 0, x: x + 0.5, z: z + 0.5, level: 2 });
    addWalker(w, 0, 28, 4);
    w.mana[1] = POWER_COST.earthquake * AI_MANA_SPARE_FACTOR;
    const rng = mulberry32(5);
    let power: PowerAction | undefined;
    for (let i = 0; i < 100 && !power; i++) { w.actions = []; stepAI(w, 1, rng); power = w.actions.find(isPower); }
    expect(power).toMatchObject({ kind: 'power', tribe: 1, power: 'earthquake' });
    expect(Math.abs(power!.x - 21) <= 2 && Math.abs(power!.z - 21) <= 2).toBe(true);
  });

  it('uses the cheaper swamp when it cannot spare earthquake mana, and nothing when poor', () => {
    const w = mkWorld(flat(32));
    w.houses.push({ id: 1, tribe: 1, x: 2.5, z: 2.5, level: 1 });
    addWalker(w, 0, 20, 20);
    const powersCast = (mana: number) => {
      w.mana[1] = mana;
      const rng = mulberry32(7);
      const out: string[] = [];
      for (let i = 0; i < 100; i++) {
        w.actions = [];
        stepAI(w, 1, rng);
        for (const a of w.actions) if (a.kind === 'power') out.push(a.power);
      }
      return out;
    };
    const mid = powersCast(POWER_COST.swamp * AI_MANA_SPARE_FACTOR);
    expect(mid.length).toBeGreaterThan(0);
    expect(new Set(mid)).toEqual(new Set(['swamp']));
    expect(powersCast(POWER_COST.swamp * AI_MANA_SPARE_FACTOR - 1)).toEqual([]);
  });

  it('is deterministic for the same rng seed', () => {
    const run = () => {
      const w = bumpy();
      w.mana[1] = 1000;
      addWalker(w, 0, 3, 3);
      const rng = mulberry32(11);
      for (let i = 0; i < 30; i++) stepAI(w, 1, rng);
      return w.actions;
    };
    expect(run()).toEqual(run());
  });

  it('tickWorld runs the AI for tribe 1 every AI_PERIOD ticks', () => {
    expect(AI_TRIBE).toBe(1);
    const w = bumpy();
    const rng = mulberry32(1);
    for (let i = 1; i < AI_PERIOD; i++) { tickWorld(w, rng); expect(w.actions).toEqual([]); }
    tickWorld(w, rng);
    expect(w.tick).toBe(AI_PERIOD);
    expect(w.actions.length).toBeGreaterThan(0);
    expect(w.actions.every((a) => a.tribe === 1)).toBe(true);
  });

  it('densestSpot picks the opponent cluster, or null with no opponents', () => {
    const w = mkWorld(flat(32));
    expect(densestSpot(w, 0)).toBeNull();
    addWalker(w, 0, 2, 2);
    for (let i = 0; i < 3; i++) addWalker(w, 0, 20 + i, 20);
    addWalker(w, 1, 21, 21, 5); // other tribe must not count
    expect(densestSpot(w, 0)).toEqual([20.5, 20.5]);
  });
});
