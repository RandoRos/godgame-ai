// Settlers defend themselves and their villages without orders: they engage enemy walkers and raid enemy houses
// within settleAggroRadius, answer village alarms within alarmRadius, and only provoke the rival when they fight
// inside its heartland. Captured houses can't change owner again during recaptureCooldownTicks.
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import { PACING, activeAlarms, addWalker, invadesTerritory, isProvoked, mulberry32, tickWorld } from '../src/sim';
import type { House, SimEvent, Terrain, Walker, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});

/**
 * Checkerboard land (no tile is flat, so walkers never settle) with flat single tiles at `flatTiles` for houses.
 * Vertex heights: 1 around flat tiles, else alternating 1/2.
 */
function bumpyWith(size: number, flatTiles: ReadonlyArray<readonly [number, number]>): Terrain {
  return fakeTerrain(size, (x, z) => {
    for (const [tx, tz] of flatTiles) if (x >= tx && x <= tx + 1 && z >= tz && z <= tz + 1) return 1;
    return 1 + ((x + z) & 1);
  });
}

const tileDist = (w: Walker, x: number, z: number) => Math.abs(Math.floor(w.x) - x) + Math.abs(Math.floor(w.z) - z);

/** Run `ticks` ticks, calling `each` before every tick and collecting all events. */
function run(w: WorldState, ticks: number, seed: number, each?: () => void, until?: () => boolean): SimEvent[] {
  const rng = mulberry32(seed);
  const events: SimEvent[] = [];
  for (let i = 0; i < ticks && !(until?.() ?? false); i++) {
    each?.();
    tickWorld(w, rng);
    events.push(...w.events);
    w.events.length = 0;
  }
  return events;
}

describe('scenario 1: settlers engage enemy walkers without a banner', () => {
  it('a player settler closes in on an attacking rival within settleAggroRadius and fights it', () => {
    const w = mkWorld(bumpyWith(16, []));
    w.stances = ['settle', 'settle'];
    const me = addWalker(w, 0, 5, 8, 4);
    const foe = addWalker(w, 1, 5 + PACING.settleAggroRadius, 8, 2); // exactly settleAggroRadius away
    let closest = tileDist(me, Math.floor(foe.x), Math.floor(foe.z));
    const events = run(w, 400, 3, () => {
      if (w.walkers.includes(foe)) closest = Math.min(closest, tileDist(me, Math.floor(foe.x), Math.floor(foe.z)));
    }, () => !w.walkers.includes(foe) || !w.walkers.includes(me));
    expect(closest).toBeLessThanOrEqual(1);
    expect(events.some((e) => e.kind === 'combatHit' && e.attackerTribe === 0)).toBe(true);
    expect(w.walkers.includes(foe)).toBe(false); // the stronger settler won
  });

  it('two settlers of opposing tribes seek each other out within settleAggroRadius', () => {
    const w = mkWorld(bumpyWith(16, []));
    addWalker(w, 0, 4, 8, 3);
    addWalker(w, 1, 7, 8, 3);
    const events = run(w, 300, 9, undefined, () => w.walkers.length < 2);
    expect(events.filter((e) => e.kind === 'combatHit').length).toBeGreaterThan(0);
  });
});

describe('scenario 2: village alarm', () => {
  it('an enemy raid on an outlying house calls settlers within alarmRadius, not those beyond it', () => {
    const HX = 10, HZ = 4;
    const w = mkWorld(bumpyWith(32, [[HX, HZ]]));
    const house: House = { id: 1, tribe: 0, x: HX + 0.5, z: HZ + 0.5, level: 1 };
    w.houses.push(house);
    const raider = addWalker(w, 1, HX + 1, HZ, PACING.maxStrength); // a rival settler next to the house raids it
    const near = addWalker(w, 0, HX - 2, HZ + 5, 3); // Manhattan 7 from the house (<= alarmRadius)
    const far = addWalker(w, 0, HX - 2, HZ + 10, 3); // Manhattan 12 (> alarmRadius)
    expect(tileDist(near, HX, HZ)).toBeLessThanOrEqual(PACING.alarmRadius);
    expect(tileDist(far, HX, HZ)).toBeGreaterThan(PACING.alarmRadius);
    // Keep the raid going and the scene small: the raider is pinned, the tent releases nobody.
    const keep = () => {
      raider.strength = PACING.maxStrength; raider.x = HX + 1.5; raider.z = HZ + 0.5;
      w.walkers = w.walkers.filter((k) => k === raider || k === near || k === far);
      w.houses = [house];
      house.tribe = 0;
    };
    let nearMin = Infinity, farMin = Infinity, alarmed = false;
    run(w, 90, 4, () => {
      keep();
      if (activeAlarms(w, 0).length > 0) alarmed = true;
      nearMin = Math.min(nearMin, tileDist(near, HX, HZ));
      farMin = Math.min(farMin, tileDist(far, HX, HZ));
    });
    expect(alarmed).toBe(true);
    // The near settler marches to the house (it reaches the raider's range and fights); the far one only wanders.
    expect(nearMin).toBeLessThanOrEqual(2);
    expect(farMin).toBeGreaterThan(PACING.settleAggroRadius + 2);
  });

  it('a hit on a settler sounds its tribe\u2019s alarm, which expires after alarmTicks', () => {
    const w = mkWorld(bumpyWith(16, []));
    w.stances = ['settle', 'settle'];
    addWalker(w, 0, 6, 8, 1);
    addWalker(w, 1, 7, 8, PACING.maxStrength);
    let alarmTick = -1;
    run(w, 100, 2, undefined, () => {
      if (alarmTick < 0 && activeAlarms(w, 0).length > 0) alarmTick = w.tick;
      return alarmTick >= 0;
    });
    expect(alarmTick).toBeGreaterThan(0);
    w.walkers = []; // nobody left to fight
    run(w, PACING.alarmTicks + 1, 2);
    expect(activeAlarms(w, 0).length).toBe(0);
  });
});

describe('scenario 3: settlers inside enemy territory', () => {
  it('engage enemy walkers within settleAggroRadius, raid an adjacent enemy house, and provoke the rival', () => {
    const HX = 12, HZ = 12;
    const w = mkWorld(bumpyWith(24, [[HX, HZ], [3, 3]]));
    w.houses.push({ id: 1, tribe: 1, x: HX + 0.5, z: HZ + 0.5, level: 1 });
    w.houses.push({ id: 2, tribe: 0, x: 3.5, z: 3.5, level: 1 }); // the player's village, far away
    const a = addWalker(w, 0, HX - 2, HZ, 5);
    const b = addWalker(w, 0, HX, HZ - 2, 5);
    expect(invadesTerritory(w, 0, HX - 2, HZ)).toBe(true);
    const foe = addWalker(w, 1, HX + 2, HZ + 1, 1); // within settleAggroRadius of the house corner
    const events = run(w, 600, 8, () => {
      w.walkers = w.walkers.filter((k) => k === a || k === b || k === foe); // no reinforcements from the houses
    });
    expect(events.some((e) => e.kind === 'walkerDied' && e.id === foe.id)).toBe(true);
    // Together the two settlers are a siege (10 >= captureMinStrength), so the tent falls at the first successful blow.
    expect(events.some((e) => (e.kind === 'houseDamaged' || e.kind === 'houseCaptured') && e.id === 1)).toBe(true);
    expect(w.houses.find((h) => h.id === 1)!.tribe).toBe(0);
    expect(isProvoked(w, 1)).toBe(true);
    expect(w.stances).toEqual(['settle', 'settle']); // no banner or order was involved
  });
});

describe('recapture cooldown', () => {
  it('a captured house cannot change owner again for recaptureCooldownTicks', () => {
    const HX = 8, HZ = 8;
    const w = mkWorld(bumpyWith(16, [[HX, HZ]]));
    const house: House = { id: 1, tribe: 1, x: HX + 0.5, z: HZ + 0.5, level: 1 };
    w.houses.push(house);
    // Two full-strength settlers on opposite sides: together a siege of 16 >= captureMinStrength.
    let siege = [addWalker(w, 0, HX - 1, HZ, PACING.maxStrength), addWalker(w, 0, HX + 1, HZ, PACING.maxStrength)];
    const pin = () => {
      siege[0]!.x = HX - 0.5; siege[0]!.z = HZ + 0.5; siege[1]!.x = HX + 1.5; siege[1]!.z = HZ + 0.5;
      for (const k of siege) k.strength = PACING.maxStrength;
      w.walkers = w.walkers.filter((k) => siege.includes(k));
    };
    let firstCapture = -1;
    run(w, 1500, 5, pin, () => { if (house.tribe === 0) firstCapture = w.tick; return firstCapture >= 0; });
    expect(firstCapture).toBeGreaterThan(0);

    // The rival lays siege at once with the same strength.
    siege = [addWalker(w, 1, HX - 1, HZ, PACING.maxStrength), addWalker(w, 1, HX + 1, HZ, PACING.maxStrength)];
    let damagedDuringCooldown = 0, recapture = -1;
    const events = run(w, PACING.recaptureCooldownTicks + 600, 6, pin, () => {
      if (house.tribe === 1) recapture = w.tick;
      return recapture >= 0;
    });
    for (const e of events) if (e.kind === 'houseDamaged' && e.tick - firstCapture < PACING.recaptureCooldownTicks) damagedDuringCooldown++;
    expect(damagedDuringCooldown).toBeGreaterThan(0); // the house is still raided...
    expect(recapture - firstCapture).toBeGreaterThanOrEqual(PACING.recaptureCooldownTicks); // ...but holds until the cooldown ends
    expect(recapture - firstCapture).toBeLessThan(PACING.recaptureCooldownTicks + 300);
  });
});

describe('provocation by settlers', () => {
  it('invadesTerritory: only the enemy heartland counts, not own land, contested borders or neutral land', () => {
    const w = mkWorld(fakeTerrain(32));
    w.houses.push({ id: 1, tribe: 0, x: 6.5, z: 6.5, level: 1 });
    w.houses.push({ id: 2, tribe: 1, x: 12.5, z: 6.5, level: 1 });
    w.houses.push({ id: 3, tribe: 1, x: 25.5, z: 25.5, level: 1 });
    expect(invadesTerritory(w, 0, 7, 6)).toBe(false); // own village
    expect(invadesTerritory(w, 0, 9, 6)).toBe(false); // border: both tribes have a house within territoryRadius
    expect(invadesTerritory(w, 0, 18, 18)).toBe(false); // neutral
    expect(invadesTerritory(w, 0, 24, 25)).toBe(true); // next to a lone rival house
    expect(invadesTerritory(w, 1, 6, 8)).toBe(true); // symmetric: the rival invading the player's village
  });

  it('settlers defending their own village against an attack do not provoke the rival', () => {
    const w = mkWorld(bumpyWith(32, [[6, 8], [28, 28]]));
    w.houses.push({ id: 1, tribe: 0, x: 6.5, z: 8.5, level: 1 });
    w.houses.push({ id: 2, tribe: 1, x: 28.5, z: 28.5, level: 1 });
    w.stances = ['settle', 'attack'];
    const raider = addWalker(w, 1, 9, 8, 3);
    const defenders = [addWalker(w, 0, 6, 10, 4), addWalker(w, 0, 5, 7, 4)];
    const events = run(w, 600, 11, () => {
      w.walkers = w.walkers.filter((k) => k === raider || defenders.includes(k));
      w.stances[1] = 'attack';
    }, () => !w.walkers.includes(raider));
    expect(events.some((e) => e.kind === 'combatHit' && e.attackerTribe === 0)).toBe(true);
    expect(w.walkers.includes(raider)).toBe(false);
    expect(isProvoked(w, 1)).toBe(false);
  });
});
