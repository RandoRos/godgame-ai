// The veteran bonus is combat-only and never creates people (#58).
import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  PACING, addWalker, houseCapacity, housePopulation, houseStrengthBonus, mulberry32, removeInvalidHouses, stepPeople,
  tickWorld, tribePopulation, walkerCombatStrength, walkerVeteranBonus,
} from '../src/sim';
import type { House, Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});
type Vet = House & { pop: number; age: number; build: number; decay: number };
const veteranHouse = (id: number, x: number, z: number, level: number): Vet =>
  ({ id, tribe: 0, x: x + 0.5, z: z + 0.5, level, pop: houseCapacity(level), age: 10 * PACING.houseVeteranTicks, build: 0, decay: 0 });

describe('veteran bonus conserves people (#58)', () => {
  it('a full veteran house releases a walker without adding people', () => {
    // A lone flat tile on bumpy ground: the tent can't upgrade, and released walkers can't settle nearby.
    const w = mkWorld(fakeTerrain(16, (x, z) => (x >= 6 && x <= 7 && z >= 6 && z <= 7 ? 1 : 2 + ((x + z) % 2))));
    const h = veteranHouse(1, 6, 6, 1);
    w.houses.push(h);
    expect(houseStrengthBonus(h)).toBe(PACING.houseMaxBonus[1]);
    const before = tribePopulation(w, 0);
    stepPeople(w, mulberry32(1));
    expect(w.walkers.length).toBe(1);
    const k = w.walkers[0]!;
    expect(tribePopulation(w, 0)).toBe(before);
    expect(walkerVeteranBonus(k)).toBe(PACING.houseMaxBonus[1]);
    expect(walkerCombatStrength(k)).toBe(k.strength + PACING.houseMaxBonus[1]);
  });

  it('over a long run, releases and settling never raise total people above births', () => {
    // Births only happen through house growth; count them from the fractional pop each tick and compare.
    const w = mkWorld(flat(32));
    for (let i = 0; i < 6; i++) w.houses.push(veteranHouse(i + 1, 4 + 5 * (i % 3), 4 + 8 * Math.floor(i / 3), 3));
    const exact = () => {
      let n = 0;
      for (const h of w.houses) n += (h as Vet).pop;
      for (const k of w.walkers) n += k.strength;
      return n;
    };
    const rng = mulberry32(2);
    let prev = exact();
    let released = 0;
    for (let t = 0; t < 6000; t++) {
      // Growth per tick per house is at most fertility(<= 1.35) / growthTicks; anything above that is created people.
      const maxGrowth = w.houses.length * 1.35 / Math.min(...PACING.growthTicks.slice(1));
      stepPeople(w, rng);
      for (const e of w.events) if (e.kind === 'walkerSpawned') released++;
      w.events.length = 0;
      const now = exact();
      expect(now).toBeLessThanOrEqual(prev + maxGrowth + 1e-6);
      prev = now;
    }
    expect(released).toBeGreaterThan(0);
  });

  it('settling drops the bonus: the tent gets the walker\'s people only', () => {
    const w = mkWorld(flat(16));
    const k = addWalker(w, 0, 8, 8, 2);
    (k as { veteran?: number }).veteran = 3;
    const rng = mulberry32(3);
    for (let i = 0; i < 400 && w.houses.length === 0; i++) stepPeople(w, rng);
    expect(w.houses.length).toBe(1);
    expect(housePopulation(w.houses[0]!)).toBe(2);
    expect(w.walkers.length).toBe(0);
  });

  it('a destroyed veteran house evicts its people with a combat-only bonus', () => {
    const t = flat(16);
    const w = mkWorld(t);
    const h = veteranHouse(1, 8, 8, 2);
    w.houses.push(h);
    t.raise(8, 8); // tilt the tile
    removeInvalidHouses(w);
    expect(w.walkers.length).toBe(1);
    expect(w.walkers[0]!.strength).toBe(houseCapacity(2));
    expect(walkerVeteranBonus(w.walkers[0]!)).toBe(Math.min(PACING.houseMaxBonus[2], PACING.maxStrength - houseCapacity(2)));
  });

  it('the bonus absorbs lost exchanges before people fall', () => {
    const w = mkWorld(fakeTerrain(16, (x, z) => 1 + ((x + z) & 1)));
    w.stances = ['attack', 'attack'];
    const vet = addWalker(w, 0, 8, 8, 2);
    (vet as { veteran?: number }).veteran = 4;
    const foe = addWalker(w, 1, 8, 8, 6);
    const rng = mulberry32(5);
    let firstLossAt = -1, hitsTaken = 0;
    for (let i = 0; i < 400 && w.walkers.includes(vet) && w.walkers.includes(foe); i++) {
      vet.x = foe.x = 8.5; vet.z = foe.z = 8.5; // pinned together, same height
      tickWorld(w, rng);
      for (const e of w.events) if (e.kind === 'combatHit' && e.defenderId === vet.id) {
        hitsTaken++;
        if (vet.strength < 2 && firstLossAt < 0) firstLossAt = hitsTaken;
      }
      w.events.length = 0;
    }
    expect(hitsTaken).toBeGreaterThan(4);
    expect(firstLossAt).toBe(5); // four hits on the bonus, the fifth costs a person
  });
});
