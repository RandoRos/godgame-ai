// House burning (#77): a house that falls always burns down (no capture). Attack and Defend sieges burn; settlers
// without orders burn only in the enemy heartland, and at a contested border the house holds at one defender.
// Fires run ignition -> engulfed -> ruin -> cleared on PACING.fireStageTicks; the ruin blocks building on its tile.
// Fire spread is off by default and deterministic for a seed when switched on.
import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  FOREST_TREE_THRESHOLD, GRID_SIZE, PACING, addWalker, createTerrain, createWorld, fireAt, fireTicksLeft, housePopulation,
  igniteHouse, isProvoked, mulberry32, stepFires, tickWorld,
} from '../src/sim';
import type { Fire, House, SimEvent, Terrain, Walker, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], fires: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});

/** Checkerboard land (no flat tile, so nobody settles) with flat single tiles at `flatTiles` for houses. */
function bumpyWith(size: number, flatTiles: ReadonlyArray<readonly [number, number]>): Terrain {
  return fakeTerrain(size, (x, z) => {
    for (const [tx, tz] of flatTiles) if (x >= tx && x <= tx + 1 && z >= tz && z <= tz + 1) return 1;
    return 1 + ((x + z) & 1);
  });
}

/** Run up to `ticks` ticks (calling `each` before every tick), collecting events; stops early when `until` holds. */
function run(w: WorldState, ticks: number, rng: () => number, each?: () => void, until?: () => boolean): SimEvent[] {
  const events: SimEvent[] = [];
  for (let i = 0; i < ticks && !(until?.() ?? false); i++) {
    each?.();
    tickWorld(w, rng);
    events.push(...w.events);
    w.events.length = 0;
  }
  return events;
}

/** Temporarily override PACING fields (it is `as const` for types only). */
function withPacing<T>(patch: Partial<Record<keyof typeof PACING, unknown>>, fn: () => T): T {
  const p = PACING as unknown as Record<string, unknown>;
  const old: Record<string, unknown> = {};
  for (const k of Object.keys(patch)) { old[k] = p[k]; p[k] = (patch as Record<string, unknown>)[k]; }
  try { return fn(); } finally { Object.assign(p, old); }
}

/**
 * Siege scene: a rival tent at (HX, HZ) and two pinned full-strength walkers of tribe 0 on its west and east sides
 * (together 16 >= burnMinStrength). Only the siege walkers stay on the map. `playerHouse` adds a player house
 * within territoryRadius, which makes the tile a contested border.
 */
function siegeScene(stance: 'settle' | 'attack' | 'gather', playerHouse: boolean) {
  const HX = 12, HZ = 12;
  const tiles: Array<[number, number]> = [[HX, HZ], [HX - 4, HZ], [2, 2]];
  const w = mkWorld(bumpyWith(24, tiles));
  w.stances = [stance, 'settle'];
  const house: House = { id: 1, tribe: 1, x: HX + 0.5, z: HZ + 0.5, level: 1 };
  w.houses.push(house);
  w.houses.push({ id: 2, tribe: 1, x: 2.5, z: 2.5, level: 1 }); // keeps the rival alive
  if (playerHouse) w.houses.push({ id: 3, tribe: 0, x: HX - 4 + 0.5, z: HZ + 0.5, level: 1 });
  const siege: Walker[] = [addWalker(w, 0, HX - 1, HZ, PACING.maxStrength), addWalker(w, 0, HX + 1, HZ, PACING.maxStrength)];
  const pin = () => {
    siege[0]!.x = HX - 0.5; siege[0]!.z = HZ + 0.5; siege[1]!.x = HX + 1.5; siege[1]!.z = HZ + 0.5;
    for (const k of siege) k.strength = PACING.maxStrength;
    w.walkers = w.walkers.filter((k) => siege.includes(k));
  };
  return { w, house, pin };
}

describe('sieges burn houses instead of capturing them', () => {
  it('an Attack-order siege burns the house: no tribe flip, the house becomes a fire', () => {
    const { w, house, pin } = siegeScene('attack', false);
    const events = run(w, 1500, mulberry32(5), pin, () => !w.houses.includes(house));
    const ign = events.find((e) => e.kind === 'houseIgnited');
    expect(ign).toMatchObject({ kind: 'houseIgnited', id: 1, tribe: 1, byTribe: 0, level: 1 });
    expect(w.houses.includes(house)).toBe(false);
    expect(house.tribe).toBe(1); // never flipped
    expect(w.houses.every((h) => h.id !== 1)).toBe(true);
    expect(w.fires).toEqual([expect.objectContaining({ id: 1, tribe: 1, stage: 1, level: 1 })]);
  });

  it('an Attack-order siege at a contested border burns and provokes the rival', () => {
    const { w, house, pin } = siegeScene('attack', true);
    run(w, 1500, mulberry32(6), pin, () => !w.houses.includes(house));
    expect(w.houses.includes(house)).toBe(false);
    expect(w.fires?.[0]?.id).toBe(1);
    expect(isProvoked(w, 1)).toBe(true); // a burn under an Attack order always provokes
  });

  it('a Defend-order siege at a contested border burns without provoking the rival', () => {
    const { w, house, pin } = siegeScene('gather', true);
    run(w, 1500, mulberry32(6), pin, () => !w.houses.includes(house));
    expect(w.houses.includes(house)).toBe(false);
    expect(isProvoked(w, 1)).toBe(false);
  });

  it('a settler siege in the enemy heartland burns the house (and provokes)', () => {
    const { w, house, pin } = siegeScene('settle', false);
    const events = run(w, 1500, mulberry32(7), pin, () => !w.houses.includes(house));
    expect(events.some((e) => e.kind === 'houseIgnited' && e.id === 1 && e.byTribe === 0)).toBe(true);
    expect(isProvoked(w, 1)).toBe(true); // heartland invasion
  });

  it('a settler siege at a contested border damages the house, but it holds at 1 defender', () => {
    const { w, house, pin } = siegeScene('settle', true);
    const events = run(w, 1500, mulberry32(7), pin);
    expect(events.filter((e) => e.kind === 'houseDamaged' && e.id === 1).length).toBeGreaterThan(10);
    expect(events.some((e) => e.kind === 'houseIgnited')).toBe(false);
    expect(w.houses.includes(house)).toBe(true);
    expect(house.tribe).toBe(1);
    expect(housePopulation(house)).toBe(1);
    expect(w.fires).toEqual([]);
    expect(isProvoked(w, 1)).toBe(false);
  });
});

describe('fire timeline', () => {
  it('runs ignition -> engulfed -> ruin -> cleared on PACING.fireStageTicks, with one event per change', () => {
    const w = mkWorld(flat(16));
    const h: House = { id: 7, tribe: 0, x: 8.5, z: 8.5, level: 3 };
    w.houses.push(h);
    w.houses.push({ id: 8, tribe: 0, x: 2.5, z: 2.5, level: 1 });
    const rng = mulberry32(1);
    const f = igniteHouse(w, h, 1)!;
    expect(f).toMatchObject({ id: 7, stage: 1, ticksLeft: PACING.fireStageTicks[1], stageTicks: PACING.fireStageTicks[1] });
    const [t1, t2, t3] = [PACING.fireStageTicks[1], PACING.fireStageTicks[2], PACING.fireStageTicks[3]];
    expect(fireTicksLeft(f)).toBe(t1 + t2);
    const seen: Array<[number, string] | [number, string, number]> = [];
    w.events.length = 0;
    const stageAt: number[] = [];
    for (let i = 1; i <= t1 + t2 + t3 + 5; i++) {
      w.tick = i;
      stepFires(w, rng);
      for (const e of w.events) {
        if (e.kind === 'houseBurning') seen.push([i, e.kind, e.stage]);
        else if (e.kind === 'houseBurnedDown' || e.kind === 'ruinCleared') seen.push([i, e.kind]);
      }
      w.events.length = 0;
      stageAt[i] = w.fires!.find((k) => k.id === 7)?.stage ?? 0;
    }
    expect(seen).toEqual([
      [t1, 'houseBurning', 2],
      [t1 + t2, 'houseBurning', 3],
      [t1 + t2, 'houseBurnedDown'],
      [t1 + t2 + t3, 'ruinCleared'],
    ]);
    expect(stageAt[t1 - 1]).toBe(1);
    expect(stageAt[t1]).toBe(2);
    expect(stageAt[t1 + t2 - 1]).toBe(2);
    expect(stageAt[t1 + t2]).toBe(3);
    expect(stageAt[t1 + t2 + t3 - 1]).toBe(3);
    expect(stageAt[t1 + t2 + t3]).toBe(0);
    expect(w.fires).toEqual([]);
  });

  it('water puts a fire out at once', () => {
    const w = mkWorld(flat(16));
    const h: House = { id: 1, tribe: 0, x: 5.5, z: 5.5, level: 1 };
    w.houses.push(h);
    igniteHouse(w, h, 1);
    for (const [x, z] of [[5, 5], [6, 5], [5, 6], [6, 6]] as const) w.terrain.heights[z * 17 + x] = 0;
    w.events.length = 0;
    stepFires(w, mulberry32(1));
    expect(w.fires).toEqual([]);
    expect(w.events.map((e) => e.kind)).toEqual(['ruinCleared']);
  });
});

describe('occupants of a burning house', () => {
  it('floor(people x fireFleeShare) flee as one walker next to the house; the rest die', () => {
    const w = mkWorld(flat(16));
    const h = { id: 1, tribe: 0 as const, x: 8.5, z: 8.5, level: 3, pop: 7.6, build: 0, decay: 0, age: 0 };
    w.houses.push(h);
    igniteHouse(w, h, 1);
    const fled = Math.floor(7 * PACING.fireFleeShare);
    const ign = w.events.find((e) => e.kind === 'houseIgnited');
    expect(ign).toMatchObject({ died: 7 - fled, fled });
    expect(w.walkers.length).toBe(fled > 0 ? 1 : 0);
    if (fled > 0) {
      expect(w.walkers[0]).toMatchObject({ tribe: 0, strength: fled });
      expect(Math.max(Math.abs(w.walkers[0]!.x - 8.5), Math.abs(w.walkers[0]!.z - 8.5))).toBeLessThanOrEqual(2);
      expect(w.events.some((e) => e.kind === 'walkerSpawned' && e.reason === 'evict')).toBe(true);
    }
  });

  it('the split is deterministic and follows the setting', () => {
    const once = (share: number) => withPacing({ fireFleeShare: share }, () => {
      const w = mkWorld(flat(16));
      const h = { id: 1, tribe: 1 as const, x: 8.5, z: 8.5, level: 4, pop: 10, build: 0, decay: 0, age: 0 };
      w.houses.push(h);
      igniteHouse(w, h, 0);
      const e = w.events.find((k) => k.kind === 'houseIgnited')!;
      return [e.kind === 'houseIgnited' ? [e.died, e.fled] : [], w.walkers.map((k) => [k.x, k.z, k.strength])];
    });
    expect(once(0.5)).toEqual(once(0.5));
    expect(once(0.5)[0]).toEqual([5, 5]);
    expect(once(0)[0]).toEqual([10, 0]);
    expect(once(0)[1]).toEqual([]);
    expect(once(1)[0]).toEqual([2, PACING.maxStrength]); // one walker carries at most maxStrength people
  });
});

describe('ruins', () => {
  it('a fire and its ruin block building on the tile until the ruin clears', () => {
    const w = mkWorld(bumpyWith(16, [[8, 8]]));
    const h: House = { id: 1, tribe: 0, x: 8.5, z: 8.5, level: 1 };
    w.houses.push(h);
    w.houses.push({ id: 2, tribe: 1, x: 1.5, z: 1.5, level: 1 }); // keep a second tribe so the game goes on
    igniteHouse(w, h, 1);
    const settler = addWalker(w, 0, 8, 8, 1);
    const pin = () => {
      settler.x = 8.5; settler.z = 8.5;
      w.walkers = w.walkers.filter((k) => k === settler);
    };
    const total = PACING.fireStageTicks[1] + PACING.fireStageTicks[2] + PACING.fireStageTicks[3];
    const rng = mulberry32(3);
    const during = run(w, total - 1, rng, pin);
    expect(during.some((e) => e.kind === 'houseBuilt')).toBe(false);
    expect(fireAt(w, 8, 8)?.stage).toBe(3);
    const after = run(w, 400, rng, pin, () => w.houses.some((k) => k.tribe === 0));
    const cleared = after.find((e) => e.kind === 'ruinCleared');
    const built = after.find((e) => e.kind === 'houseBuilt');
    expect(cleared).toBeDefined();
    expect(built).toBeDefined();
    expect(built!.tick).toBeGreaterThan(cleared!.tick);
    expect(fireAt(w, 8, 8)).toBeUndefined();
    expect(w.houses.some((k) => k.tribe === 0 && k.x === 8.5 && k.z === 8.5)).toBe(true); // built again once cleared
  });
});

describe('fire spread', () => {
  /** Row of tents 2 tiles apart (the closest the sim spaces houses) on flat land; the first one is lit. */
  function row(n: number) {
    const w = mkWorld(flat(24));
    for (let i = 0; i < n; i++) w.houses.push({ id: i + 1, tribe: (i % 2) as 0 | 1, x: 3.5 + 2 * i, z: 10.5, level: 2 });
    igniteHouse(w, w.houses[0]!, 1);
    return w;
  }
  const igniteLog = (w: WorldState, ticks: number, seed: number) => {
    const rng = mulberry32(seed);
    const log: Array<[number, number]> = [];
    for (let i = 0; i < ticks; i++) {
      w.tick++;
      stepFires(w, rng);
      for (const e of w.events) if (e.kind === 'houseIgnited') log.push([w.tick, e.id]);
      w.events.length = 0;
    }
    return log;
  };

  it('is off by default: a burning house never sets its neighbours alight', () => {
    expect(PACING.fireSpread).toBe(false);
    const w = row(6);
    w.events.length = 0;
    const log = withPacing({ fireSpreadHouseChance: 1, fireSpreadForestChance: 1 }, () => igniteLog(w, 2000, 9));
    expect(log).toEqual([]);
    expect(w.houses.length).toBe(5);
  });

  it('when on, spreads to houses within fireSpreadRadius, deterministically for a seed', () => {
    const on = { fireSpread: true, fireSpreadHouseChance: 0.02 };
    const a = withPacing(on, () => { const w = row(6); w.events.length = 0; return [igniteLog(w, 600, 21), w.fires!.map((f) => f.id)]; });
    const b = withPacing(on, () => { const w = row(6); w.events.length = 0; return [igniteLog(w, 600, 21), w.fires!.map((f) => f.id)]; });
    expect(a).toEqual(b);
    const log = a[0] as Array<[number, number]>;
    expect(log.length).toBeGreaterThan(0);
    // Fire jumps one house (2 tiles) at a time along the row, in order.
    expect(log.map(([, id]) => id)).toEqual(log.map((_, i) => i + 2));
    const c = withPacing(on, () => { const w = row(6); w.events.length = 0; return igniteLog(w, 600, 22); });
    expect(c).not.toEqual(log); // another seed, another spread
  });

  it('when on, water is a firebreak unless fireWaterBreak is off', () => {
    // Houses on tiles x=2 and x=7; vertices x=4..6 are sea, so tiles 4 and 5 are water across the whole map.
    const mk = () => {
      const w = mkWorld(fakeTerrain(12, (x) => (x >= 4 && x <= 6 ? 0 : 1)));
      w.houses.push({ id: 1, tribe: 0, x: 2.5, z: 6.5, level: 1 }, { id: 2, tribe: 1, x: 7.5, z: 6.5, level: 1 });
      igniteHouse(w, w.houses[0]!, 1);
      w.events.length = 0;
      return w;
    };
    const base = { fireSpread: true, fireSpreadHouseChance: 1, fireSpreadRadius: 5 };
    expect(withPacing({ ...base, fireWaterBreak: true }, () => igniteLog(mk(), 50, 1))).toEqual([]);
    expect(withPacing({ ...base, fireWaterBreak: false }, () => igniteLog(mk(), 50, 1))).toEqual([[1, 2]]);
  });

  it('when on, spreads into forest and burns it away; deterministic for a seed', () => {
    const scene = () => {
      const w = createWorld(createTerrain(GRID_SIZE, 1), 1);
      const eco = w.ecology!;
      let t = -1;
      for (let i = 0; i < eco.forest.length && t < 0; i++) {
        const x = i % eco.size, z = (i - x) / eco.size;
        if (x > 2 && z > 2 && x < eco.size - 3 && z < eco.size - 3 && eco.forest[i]! >= FOREST_TREE_THRESHOLD
          && eco.forest[i + 1]! >= FOREST_TREE_THRESHOLD && w.terrain.isFlat(x, z)) t = i;
      }
      expect(t).toBeGreaterThanOrEqual(0);
      const x = t % eco.size, z = (t - x) / eco.size;
      const f: Fire = { id: 9999, tribe: 0, x: x + 0.5, z: z + 0.5, level: 0, stage: 1, ticksLeft: 5, stageTicks: 5 };
      w.fires = [f];
      return { w, next: t + 1 };
    };
    const on = { fireSpread: true, fireSpreadForestChance: 0.05, fireSpreadRadius: 1 };
    const go = () => withPacing(on, () => {
      const { w, next } = scene();
      const rng = mulberry32(4);
      let caughtNext = false;
      for (let i = 0; i < 400; i++) {
        w.tick++;
        stepFires(w, rng);
        if (fireAt(w, next % w.ecology!.size, Math.floor(next / w.ecology!.size))) caughtNext = true;
      }
      return { fires: w.fires!.map((k) => [k.id, k.x, k.z, k.stage, k.ticksLeft]), forest: Array.from(w.ecology!.forest), caughtNext, w, next };
    });
    const a = go(), b = go();
    expect(a.fires).toEqual(b.fires);
    expect(a.forest).toEqual(b.forest);
    expect(a.fires.length).toBeGreaterThan(1); // it spread
    expect(a.caughtNext).toBe(true);
    // The first fire burnt out: the wooded tile under it lost its forest.
    expect(a.forest[a.next - 1]).toBe(0);
  });
});
