// Rival AI repairs terrain-power damage (#98).
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import { BALANCE_SEEDS } from './helpers/balanceRun';
import { formatRepairTable, runRepairScenario, unpinnedShare } from './helpers/repairRun';
import {
  AI_PERIOD, PACING, POWER_COST, SCULPT_COST, applyQueuedActions, castPower, createTerrain, createWorld, flatTilesIn,
  isEnemyTerritory, mulberry32, recordRepairJobs, repairJobsOf, stepAI, tickWorld,
} from '../src/sim';
import type { House, PlayerAction, Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });
const v = (w: WorldState, x: number, z: number) => w.terrain.heights[z * (w.terrain.size + 1) + x]!;
const setV = (w: WorldState, x: number, z: number, h: number) => { w.terrain.heights[z * (w.terrain.size + 1) + x] = h; };
const isEdit = (a: PlayerAction): a is Extract<PlayerAction, { kind: 'raise' | 'lower' }> => a.kind === 'raise' || a.kind === 'lower';

/** Height-2 plain, 4 rival houses (so the mana-saving gate applies), a spike and a crack recorded as a repair job. */
function damagedTown(): { w: WorldState; plot: [number, number] } {
  const w = mkWorld(fakeTerrain(24, () => 2));
  const houses: Array<[number, number]> = [[6, 6], [16, 6], [6, 16], [16, 16]];
  houses.forEach(([x, z], i) => w.houses.push({ id: i + 1, tribe: 1, x: x + 0.5, z: z + 0.5, level: 1 }));
  const lost: House = { id: 9, tribe: 1, x: 11.5, z: 11.5, level: 2 };
  w.houses.push(lost);
  const before = flatTilesIn(w, 8, 8, 14, 14);
  setV(w, 12, 12, 3); // spike: a corner of the plot (11,11)
  setV(w, 10, 13, 1); // crack
  recordRepairJobs(w, before);
  w.houses.splice(w.houses.indexOf(lost), 1); // removeInvalidHouses would destroy it on the next tick
  return { w, plot: [11, 11] };
}

describe('repair jobs (#98)', () => {
  it('records the damaged tiles in WorldState with the house plots first, as plain data', () => {
    const { w } = damagedTown();
    expect(w.repairs?.length).toBe(1);
    const job = w.repairs![0]!;
    expect(job.tribe).toBe(1);
    expect(job.until).toBe(PACING.aiRepairJobTicks);
    expect(job.tiles[0]).toEqual({ x: 11, z: 11, h: 2, plot: true });
    expect(job.tiles.filter((c) => c.plot).length).toBe(1);
    // The spike tilts the 4 tiles around vertex (12,12), the crack the 4 around (10,13).
    expect(job.tiles.length).toBe(8);
    expect(structuredClone(w.repairs)).toEqual(w.repairs);
  });

  it('a player Earthquake on the rival town opens a rival job; one far from any house opens none', () => {
    const w = createWorld(createTerrain(64, 2), 7);
    const rng = mulberry32(5);
    for (let i = 0; i < 9000; i++) tickWorld(w, rng);
    w.mana[0] = 2 * POWER_COST.earthquake;
    const rival = w.houses.find((h) => h.tribe === 1)!;
    expect(castPower(w, 0, 'earthquake', rival.x, rival.z, rng)).toBe(true);
    expect(repairJobsOf(w, 1).length).toBe(1);
    expect(repairJobsOf(w, 1)[0]!.tiles.length).toBeGreaterThan(5);
    const far = (x: number, z: number) => w.houses.every((h) => Math.max(Math.abs(h.x - x), Math.abs(h.z - z)) > 9);
    let spot: [number, number] | null = null;
    for (let z = 5; z < 60 && !spot; z += 2) for (let x = 5; x < 60 && !spot; x += 2) if (far(x, z)) spot = [x, z];
    const n = w.repairs!.length;
    castPower(w, 0, 'earthquake', spot![0], spot![1], rng);
    expect(w.repairs!.length).toBe(n);
  }, 60_000);

  it('repairs first, several edits per step, even while the mana-saving gate holds back normal flattening', () => {
    const { w } = damagedTown();
    w.mana[1] = 10; // < swamp x spare factor: normal flattening would wait for even steps
    w.tick = AI_PERIOD; // an odd step
    stepAI(w, 1, mulberry32(1), false);
    const edits = w.actions.filter(isEdit);
    // Both damage spots in one step (the 4 tiles around the spike share one edit, so they don't count twice).
    expect(edits.length).toBe(2);
    expect(PACING.aiRepairEditsPerStep).toBeGreaterThanOrEqual(2);
    const tiles = new Set(w.repairs![0]!.tiles.map((c) => `${c.x},${c.z}`));
    for (const e of edits) expect(tiles.has(`${e.x},${e.z}`)).toBe(true);
    expect(edits[0]).toMatchObject({ kind: 'lower', x: 11, z: 11 }); // the house plot first
  });

  it('lowers the spike and fills the crack back to the plateau, then the job closes', () => {
    const { w } = damagedTown();
    w.mana[1] = 20;
    const rng = mulberry32(2);
    for (let i = 0; i < 10 && (w.repairs?.length ?? 0) > 0; i++) {
      w.tick += AI_PERIOD;
      stepAI(w, 1, rng, false);
      applyQueuedActions(w, rng);
    }
    expect(v(w, 12, 12)).toBe(2);
    expect(v(w, 10, 13)).toBe(2);
    for (let z = 9; z <= 13; z++) for (let x = 9; x <= 13; x++) expect(w.terrain.isFlat(x, z)).toBe(true);
    expect(repairJobsOf(w, 1).length).toBe(0);
    expect(w.mana[1]).toBe(20 - 2 * SCULPT_COST);
  });

  it('never moves a house corner or edits the player territory while repairing', () => {
    const { w } = damagedTown();
    // A rival house next to the spike and a player house near the crack.
    w.houses.push({ id: 20, tribe: 1, x: 12.5, z: 12.5, level: 1 });
    setV(w, 13, 12, 3); setV(w, 12, 13, 3); setV(w, 13, 13, 3); // keep the house tile (12,12) flat at 3
    w.houses.push({ id: 21, tribe: 0, x: 7.5, z: 13.5, level: 1 });
    const before = Array.from(w.terrain.heights);
    w.mana[1] = 50;
    const rng = mulberry32(3);
    for (let i = 0; i < 10; i++) {
      w.tick += AI_PERIOD;
      stepAI(w, 1, rng, false);
      for (const a of w.actions.filter(isEdit)) expect(isEnemyTerritory(w, 1, a.x, a.z)).toBe(false);
      applyQueuedActions(w, rng);
    }
    for (const [x, z] of [[12, 12], [13, 12], [12, 13], [13, 13]] as const) expect(v(w, x, z)).toBe(3);
    // The crack at (10,13) is in the player's territory: untouched.
    expect(v(w, 10, 13)).toBe(before[13 * 25 + 10]);
  });

  it('is deterministic', () => {
    const run = () => {
      const { w } = damagedTown();
      w.mana[1] = 20;
      const rng = mulberry32(4);
      for (let i = 0; i < 6; i++) { w.tick += AI_PERIOD; stepAI(w, 1, rng, false); applyQueuedActions(w, rng); }
      return { h: Array.from(w.terrain.heights), r: structuredClone(w.repairs) };
    };
    expect(run()).toEqual(run());
  });
});

describe('repair speed after a player Earthquake on the rival town (#98, headless)', () => {
  it('flattens most damaged tiles it may edit within 3 game minutes on every balance seed', () => {
    const rows = BALANCE_SEEDS.map((s) => runRepairScenario(s));
    console.log(`\n[repair] player quake on the rival town at 12 min, rng mulberry32(12345)\n${formatRepairTable(rows)}\n`);
    const mean = (f: (r: (typeof rows)[number]) => number) => rows.reduce((a, r) => a + f(r), 0) / rows.length;
    // Tiles pinned by houses or the player's territory can't be edited; of the rest, ~80% are flat after 3 min.
    expect(mean(unpinnedShare)).toBeGreaterThan(0.75);
    for (const r of rows) expect(unpinnedShare(r), `seed ${r.seed}`).toBeGreaterThan(0.6);
    expect(mean((r) => r.flatShare[5]!)).toBeGreaterThan(0.5);
  }, 120_000);
});
