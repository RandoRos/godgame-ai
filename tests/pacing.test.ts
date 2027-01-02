import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  GRID_SIZE, HOUSE_YARD_RADIUS, MAX_HOUSE_LEVEL, PACING, POWER_COST, addWalker, aiMayCastPower, createTerrain,
  createWorld, houseCapacity, houseLevelFor, housePopulation, houseStrengthBonus, houseUpgradeInfo, isSoldier,
  mulberry32, stepPeople, tickWorld, walkerCombatStrength,
} from '../src/sim';
import type { House, Terrain, WorldState } from '../src/sim';

const SEC = 10; // ticks per second at 1x
const MIN = 60 * SEC;
const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });
const SEEDS = [[1, 1], [2, 7], [42, 3], [3, 5]] as const;

/** Bumpy land (no flat tile: checkerboard vertices 1/2) with a flat 7x7-tile plateau at height 3, tiles 8..14. */
const plateau = () => fakeTerrain(24, (x, z) => (x >= 8 && x <= 15 && z >= 8 && z <= 15 ? 3 : 1 + ((x + z) % 2)));

describe('pacing: whole-game targets (10 ticks = 1 s)', () => {
  it('(a) with no player action no house exceeds cottage after 10 min', () => {
    for (const [ts, ws] of SEEDS) {
      const w = createWorld(createTerrain(GRID_SIZE, ts), ws);
      const rng = mulberry32(ws);
      for (let i = 0; i < 10 * MIN; i++) tickWorld(w, rng);
      expect(w.houses.length, `seeds ${ts},${ws}`).toBeGreaterThan(4);
      expect(Math.max(...w.houses.map((h) => h.level)), `seeds ${ts},${ws}`).toBeLessThanOrEqual(3);
    }
  }, 60000);

  it('(b) a lone house on a flat 7x7 plateau climbs one level at a time to castle in 4..15 min', () => {
    const w = mkWorld(plateau());
    addWalker(w, 0, 11, 11);
    const rng = mulberry32(1);
    const reached: number[] = [];
    let id = -1;
    for (let i = 1; i <= 15 * MIN && reached.length < MAX_HOUSE_LEVEL; i++) {
      tickWorld(w, rng);
      const h = w.houses.find((o) => o.id === id) ?? w.houses.find((o) => o.x === 11.5 && o.z === 11.5);
      if (!h) continue;
      if (id < 0) { id = h.id; reached.push(i); } // level 1 when founded
      expect(h.level).toBeLessThanOrEqual(reached.length + 1);
      if (h.level > reached.length) reached.push(i);
    }
    expect(reached.length).toBe(MAX_HOUSE_LEVEL);
    for (let l = 2; l <= MAX_HOUSE_LEVEL; l++)
      expect(reached[l - 1]! - reached[l - 2]!, `level ${l} build time`).toBeGreaterThanOrEqual(PACING.upgradeTicks[l]! - 1); // progress starts on the founding tick
    const castle = reached[MAX_HOUSE_LEVEL - 1]!;
    expect(castle).toBeGreaterThan(4 * MIN);
    expect(castle).toBeLessThan(15 * MIN);
    // Its people spilled out but none settled inside the castle's 5x5 yard.
    for (const o of w.houses) if (o.id !== id) expect(Math.max(Math.abs(o.x - 11.5), Math.abs(o.z - 11.5))).toBeGreaterThan(HOUSE_YARD_RADIUS);
  });

  it('(c) the first house appears within 60 s', () => {
    for (const [ts, ws] of SEEDS) {
      const w = createWorld(createTerrain(GRID_SIZE, ts), ws);
      const rng = mulberry32(ws);
      let i = 0;
      while (w.houses.length === 0 && i < 60 * SEC) { tickWorld(w, rng); i++; }
      expect(w.houses.length, `seeds ${ts},${ws}`).toBeGreaterThan(0);
    }
  });

  it('mana: slow ramp — Swamp after ~3-7 min, Earthquake noticeably later, Tsunami not within 10 min', () => {
    for (const [ts, ws] of SEEDS) {
      const w = createWorld(createTerrain(GRID_SIZE, ts), ws);
      const rng = mulberry32(ws);
      const at: Partial<Record<'swamp' | 'earthquake' | 'tsunami', number>> = {};
      for (let i = 1; i <= 10 * MIN; i++) {
        tickWorld(w, rng);
        for (const p of ['swamp', 'earthquake', 'tsunami'] as const) if (at[p] === undefined && w.mana[0] >= POWER_COST[p]) at[p] = i;
      }
      expect(at.swamp, `seeds ${ts},${ws}`).toBeGreaterThan(3 * MIN);
      expect(at.swamp, `seeds ${ts},${ws}`).toBeLessThan(8 * MIN);
      expect(at.earthquake! - at.swamp!, `seeds ${ts},${ws}`).toBeGreaterThan(1.5 * MIN);
      expect(at.tsunami, `seeds ${ts},${ws}`).toBeUndefined();
    }
  }, 60000);
});

describe('housing tiers', () => {
  it('houseLevelFor follows the land: tent, hut, cottage, manor, castle', () => {
    // Flat height-1 square of tiles 0..n-1 (vertices 0..n) on bumpy land; house tile at (6,6).
    const square = (lo: number, hi: number, holes: Array<[number, number]> = []) =>
      fakeTerrain(16, (x, z) => (holes.some(([hx, hz]) => hx === x && hz === z) ? 2 : x >= lo && x <= hi && z >= lo && z <= hi ? 1 : 2 + ((x + z) % 2)));
    const lvl = (t: Terrain, houses: House[] = []) => { const w = mkWorld(t); w.houses = houses; return houseLevelFor(w, 6, 6); };
    expect(lvl(square(6, 7))).toBe(1); // only its tile
    expect(lvl(square(5, 8, [[5, 5]]))).toBe(2); // 3x3 with one corner tile tilted (8 of 9)
    expect(lvl(square(5, 8))).toBe(3); // full 3x3
    expect(lvl(square(4, 9, [[4, 4]]))).toBe(4); // 5x5 with one tile tilted (24 of 25)
    expect(lvl(square(4, 9))).toBe(5); // full 5x5
    const neighbour: House = { id: 9, tribe: 1, x: 8.5, z: 8.5, level: 1 };
    expect(lvl(square(4, 9), [neighbour])).toBe(4); // another house inside the 5x5 blocks the castle
    expect(lvl(fakeTerrain(16, (x, z) => 2 + ((x + z) % 2)))).toBe(0); // not flat
  });

  it('a house downgrades one level at a time after PACING.downgradeTicks when its land is disturbed', () => {
    const w = mkWorld(flat(16));
    w.houses.push({ id: 1, tribe: 0, x: 6.5, z: 6.5, level: 3 });
    const rng = mulberry32(1);
    w.terrain.raise(5, 5); // tilts tile (5,5) of the 3x3 (vertex 5,5 is not a house corner): hut land
    for (let i = 1; i < PACING.downgradeTicks; i++) { stepPeople(w, rng); expect(w.houses[0]!.level).toBe(3); }
    stepPeople(w, rng);
    expect(w.houses[0]!.level).toBe(2);
    for (let i = 0; i < 3 * PACING.downgradeTicks; i++) stepPeople(w, rng);
    expect(w.houses[0]!.level).toBe(2); // hut land supports a hut
  });

  it('a Cottage on a flat 5x5 plateau absorbs crowding friendly tents/huts and upgrades to Castle (#54)', () => {
    const w = mkWorld(flat(16));
    const hub = { id: 1, tribe: 0 as const, x: 8.5, z: 8.5, level: 3, pop: 5, build: 0, decay: 0, age: PACING.houseMergePeriodTicks };
    const tentA = { id: 2, tribe: 0 as const, x: 6.5, z: 8.5, level: 1, pop: 2, build: 0, decay: 0, age: 0 };
    const tentB = { id: 3, tribe: 0 as const, x: 10.5, z: 8.5, level: 1, pop: 3, build: 0, decay: 0, age: 0 };
    w.houses.push(hub, tentA, tentB);
    const rng = mulberry32(5);
    const popBefore = housePopulation(hub) + housePopulation(tentA) + housePopulation(tentB);

    // Run across 2 consolidation periods so both crowding tents merge into the hub.
    for (let i = 0; i < PACING.houseMergePeriodTicks * 2 + 5; i++) tickWorld(w, rng);
    expect(w.houses.includes(tentA)).toBe(false);
    expect(w.houses.includes(tentB)).toBe(false);
    expect(w.houses.includes(hub)).toBe(true);
    const totalPeopleNow =
      w.houses.reduce((s, h) => s + housePopulation(h), 0) +
      w.walkers.reduce((s, k) => s + k.strength, 0);
    expect(totalPeopleNow).toBeGreaterThanOrEqual(popBefore); // no people lost on consolidation

    // With its 5x5 yard freed, the hub climbs to Manor and then Castle.
    for (let i = 0; i < PACING.upgradeTicks[4]! + PACING.upgradeTicks[5]! + 200; i++) {
      tickWorld(w, rng);
      if (hub.level === MAX_HOUSE_LEVEL) break;
    }
    expect(hub.level).toBe(MAX_HOUSE_LEVEL);
  });

  it('two equal Cottages crowding one flat 5x5 plateau consolidate deterministically; enemy houses are never absorbed (#54)', () => {
    const w = mkWorld(flat(16));
    const c1 = { id: 1, tribe: 0 as const, x: 8.5, z: 8.5, level: 3, pop: 6, build: 0, decay: 0, age: PACING.houseMergePeriodTicks };
    const c2 = { id: 2, tribe: 0 as const, x: 10.5, z: 8.5, level: 3, pop: 3, build: 0, decay: 0, age: PACING.houseMergePeriodTicks };
    w.houses.push(c1, c2);
    const rng = mulberry32(9);
    for (let i = 0; i < PACING.houseMergePeriodTicks + 5; i++) tickWorld(w, rng);
    expect(w.houses.includes(c1)).toBe(true);
    expect(w.houses.includes(c2)).toBe(false);

    // Hostile house inside the 5x5 yard is never absorbed by consolidation.
    const w2 = mkWorld(flat(16));
    const mine = { id: 1, tribe: 0 as const, x: 8.5, z: 8.5, level: 3, pop: 6, build: 0, decay: 0, age: PACING.houseMergePeriodTicks };
    const enemy = { id: 2, tribe: 1 as const, x: 10.5, z: 8.5, level: 1, pop: 2, build: 0, decay: 0, age: 0 };
    w2.houses.push(mine, enemy);
    for (let i = 0; i < PACING.houseMergePeriodTicks + 5; i++) tickWorld(w2, rng);
    expect(w2.houses.includes(enemy)).toBe(true);
  });
});

describe('population', () => {
  it('a house releases a walker only when full, carrying half its capacity', () => {
    const w = mkWorld(fakeTerrain(16, (x, z) => (x >= 6 && x <= 7 && z >= 6 && z <= 7 ? 1 : 2 + ((x + z) % 2))));
    w.houses.push({ id: 1, tribe: 0, x: 6.5, z: 6.5, level: 1 });
    const rng = mulberry32(1);
    const cap = houseCapacity(1);
    let ticks = 0;
    while (w.walkers.length === 0 && ticks < 10 * MIN) {
      expect(housePopulation(w.houses[0]!)).toBeLessThan(cap);
      stepPeople(w, rng); ticks++;
    }
    expect(w.walkers.length).toBe(1);
    // #58: the walker carries exactly the people that left; the veteran bonus is combat-only on top.
    const half = Math.max(1, Math.floor(cap / 2));
    expect(w.walkers[0]!.strength).toBe(half);
    expect(walkerCombatStrength(w.walkers[0]!)).toBe(Math.min(PACING.maxStrength, half + houseStrengthBonus(w.houses[0]!)));
    expect(ticks).toBeGreaterThanOrEqual((cap - 1) * PACING.growthTicks[1]! - 1); // starts with 1 person
  });

  it('houses train stronger settlers the longer they stand, up to tier & maxStrength caps (#40)', () => {
    const w = mkWorld(flat(16));
    const h: House = { id: 1, tribe: 0, x: 8.5, z: 8.5, level: 3 };
    w.houses.push(h);
    const rng = mulberry32(1);
    expect(houseStrengthBonus(h)).toBe(0);
    for (let i = 0; i < PACING.houseVeteranTicks; i++) stepPeople(w, rng);
    expect(houseStrengthBonus(h)).toBe(1);
    for (let i = 0; i < PACING.houseVeteranTicks * 6; i++) stepPeople(w, rng);
    const cap = PACING.houseMaxBonus[h.level]!;
    expect(houseStrengthBonus(h)).toBe(cap);
    const info = houseUpgradeInfo(w, h);
    expect(info.veteranBonus).toBe(cap);
    expect(info.nextVeteranTicks).toBeNull();
    for (const wk of w.walkers) expect(wk.strength).toBeLessThanOrEqual(PACING.maxStrength);
  });

  it('castles spawn walkers marked as soldiers, while lower-tier houses spawn regular settlers (#41)', () => {
    const w = mkWorld(flat(16));
    const castle = { id: 1, tribe: 0 as const, x: 8.5, z: 8.5, level: MAX_HOUSE_LEVEL, pop: houseCapacity(MAX_HOUSE_LEVEL) };
    const tent = { id: 2, tribe: 1 as const, x: 2.5, z: 2.5, level: 1, pop: houseCapacity(1) };
    w.houses.push(castle, tent);
    stepPeople(w, mulberry32(1));
    const blue = w.walkers.find((k) => k.tribe === 0);
    const red = w.walkers.find((k) => k.tribe === 1);
    expect(blue).toBeDefined();
    expect(red).toBeDefined();
    expect(isSoldier(blue!)).toBe(true);
    expect(isSoldier(red!)).toBe(false);
  });

  it('walkers move at most one tile per PACING.walkerMoveTicks', () => {
    const w = mkWorld(fakeTerrain(24, (x, z) => 1 + ((x + z) % 2))); // land, nowhere to settle
    const k = addWalker(w, 0, 12, 12);
    const rng = mulberry32(3);
    let moves = 0, last = [k.x, k.z];
    for (let i = 0; i < 20 * PACING.walkerMoveTicks; i++) {
      stepPeople(w, rng);
      w.tick++;
      const d = Math.abs(k.x - last[0]!) + Math.abs(k.z - last[1]!);
      expect(d).toBeLessThanOrEqual(1);
      if (d) moves++;
      last = [k.x, k.z];
    }
    expect(moves).toBeLessThanOrEqual(20);
    expect(moves).toBeGreaterThan(10);
  });

  it('walkers never settle inside the 5x5 yard of a cottage', () => {
    const w = mkWorld(flat(16));
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 3 });
    const rng = mulberry32(4);
    for (let i = 0; i < 30; i++) addWalker(w, 0, 6 + (i % 5), 6 + Math.floor(i / 5) % 5);
    for (let i = 0; i < 2 * MIN; i++) { stepPeople(w, rng); w.tick++; }
    for (const h of w.houses) if (h.id !== 1) expect(Math.max(Math.abs(h.x - 8.5), Math.abs(h.z - 8.5))).toBeGreaterThan(HOUSE_YARD_RADIUS);
    expect(w.houses.length).toBeGreaterThan(1);
  });

  it('house population feeds mana', () => {
    const w = mkWorld(flat(16));
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 1 });
    tickWorld(w, mulberry32(1));
    expect(w.mana[0]).toBeCloseTo(PACING.manaPerPop * housePopulation(w.houses[0]!), 9);
  });
});

describe('rival AI pacing', () => {
  it('casts no power during the grace period, then only once per power period', () => {
    expect(aiMayCastPower(0)).toBe(false);
    expect(aiMayCastPower(PACING.aiPowerGraceTicks - 1)).toBe(false);
    let n = 0;
    for (let t = PACING.aiPowerGraceTicks; t < PACING.aiPowerGraceTicks + 10 * PACING.aiPowerPeriodTicks; t++) if (aiMayCastPower(t)) n++;
    expect(n).toBe(10);
  });

  it('no power is queued in the first PACING.aiPowerGraceTicks even with plenty of mana', () => {
    const w = createWorld(createTerrain(GRID_SIZE, 1), 1);
    const rng = mulberry32(1);
    for (let i = 0; i < PACING.aiPowerGraceTicks - 1; i++) {
      w.mana[1] = 10000;
      tickWorld(w, rng);
      expect(w.actions.some((a) => a.kind === 'power')).toBe(false);
    }
  }, 30000);
});
