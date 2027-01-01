// Earthquake casualties and stronger shaking (#99).
import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  EARTHQUAKE_RADIUS, MAX_STRENGTH, PACING, POWER_COST, QUAKE_CASUALTIES, addWalker, applyDisasterCasualties, canCast, castPower, powerCooldownLeft,
  createTerrain, createWorld, drainEvents, housePopulation, mulberry32, removeInvalidHouses, tickWorld,
} from '../src/sim';
import type { House, Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

/** A house with `pop` people (HouseState fields are sim-private extras on the House object). */
function house(w: WorldState, id: number, tribe: 0 | 1, tx: number, tz: number, level: number, pop: number): House {
  const h = { id, tribe, x: tx + 0.5, z: tz + 0.5, level, pop, build: 0, decay: 0, age: 0 } as House;
  w.houses.push(h);
  return h;
}
const peopleOf = (w: WorldState) => {
  let n = 0;
  for (const h of w.houses) n += housePopulation(h);
  for (const k of w.walkers) n += k.strength;
  return n;
};
/** Quake intensity used by `earthquake`: 1 at (cx, cz), 0 at EARTHQUAKE_RADIUS, -1 outside. */
const disc = (cx: number, cz: number) => (x: number, z: number) => {
  const d = Math.hypot(x - cx, z - cz);
  return d > EARTHQUAKE_RADIUS ? -1 : 1 - d / EARTHQUAKE_RADIUS;
};

describe('earthquake casualties (#99)', () => {
  it('never kills more than quakeMaxKillShare of the people in the radius', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const w = mkWorld(flat(24));
      for (let i = 0; i < 6; i++) addWalker(w, 0, 10 + (i % 3), 10 + Math.floor(i / 3), MAX_STRENGTH);
      house(w, 100, 0, 12, 12, 4, 12);
      addWalker(w, 1, 1, 1, 5); // outside the radius: untouched
      const inside = peopleOf(w) - 5;
      const all = { ...QUAKE_CASUALTIES, walkerHitChance: [1, 1] as const, walkerLoss: [8, 8] as const };
      const killed = applyDisasterCasualties(w, 11, 11, disc(11, 11), all, mulberry32(seed));
      expect(killed[0]).toBe(Math.floor(PACING.quakeMaxKillShare * inside));
      expect(killed[1]).toBe(0);
      expect(peopleOf(w)).toBe(inside + 5 - killed[0]);
      expect(w.walkers.find((k) => k.tribe === 1)!.strength).toBe(5);
    }
  });

  it('hits walkers near the epicentre more often than at the edge', () => {
    let centre = 0, edge = 0;
    for (let seed = 1; seed <= 400; seed++) {
      const w = mkWorld(flat(24));
      const a = addWalker(w, 0, 12, 12, MAX_STRENGTH); // centre (12.5, 12.5)
      const b = addWalker(w, 0, 15, 12, MAX_STRENGTH); // 3.5 tiles away
      applyDisasterCasualties(w, 12.5, 12.5, disc(12.5, 12.5), QUAKE_CASUALTIES, mulberry32(seed));
      if (a.strength < MAX_STRENGTH) centre++;
      if (b.strength < MAX_STRENGTH) edge++;
    }
    // Expected hit rates: 0.5 at the centre, 0.1 + 0.4 x 0.125 = 0.15 at 3.5 tiles.
    expect(centre / 400).toBeGreaterThan(0.4);
    expect(centre / 400).toBeLessThan(0.6);
    expect(edge / 400).toBeGreaterThan(0.08);
    expect(edge / 400).toBeLessThan(0.23);
  });

  it('kills walkers whose strength reaches 0 with cause quake and reports the losses', () => {
    const w = mkWorld(flat(24));
    const k = addWalker(w, 1, 12, 12, 1);
    addWalker(w, 1, 12, 13, MAX_STRENGTH);
    const sure = { ...QUAKE_CASUALTIES, walkerHitChance: [1, 1] as const };
    applyDisasterCasualties(w, 12.5, 12.5, disc(12.5, 12.5), sure, mulberry32(1));
    expect(w.walkers.includes(k)).toBe(false);
    const evs = drainEvents(w);
    expect(evs).toContainEqual({ kind: 'walkerDied', tick: 0, id: k.id, tribe: 1, x: k.x, z: k.z, cause: 'quake' });
    const sum = evs.find((e) => e.kind === 'disasterCasualties');
    expect(sum).toMatchObject({ cause: 'quake', x: 12.5, z: 12.5 });
    expect(sum && sum.kind === 'disasterCasualties' && sum.killed[1]).toBe(9 - peopleOf(w));
  });

  it('flat houses in the radius lose people and drop one level', () => {
    const w = mkWorld(flat(24));
    const h = house(w, 1, 0, 12, 12, 4, 10); // at the epicentre: loses 40%
    const far = house(w, 2, 0, 15, 12, 3, 8); // 3 tiles out: share 0.2 + 0.2 x 0.25 = 25%
    applyDisasterCasualties(w, 12.5, 12.5, disc(12.5, 12.5), QUAKE_CASUALTIES, mulberry32(1));
    expect(housePopulation(h)).toBe(6);
    expect(h.level).toBe(3);
    // round(8 x 0.25) = 2 wanted, but the cap floor(0.3 x 18) = 5 leaves 1 after the centre house's 4.
    expect(housePopulation(far)).toBe(7);
    expect(far.level).toBe(2);
    const evs = drainEvents(w);
    expect(evs).toContainEqual({ kind: 'houseDamaged', tick: 0, id: 1, tribe: 0, x: 12.5, z: 12.5, remainingPop: 6 });
    expect(evs).toContainEqual({ kind: 'houseDowngraded', tick: 0, id: 1, tribe: 0, x: 12.5, z: 12.5, from: 4, to: 3 });
    // A tent keeps its level and at least one person.
    const w2 = mkWorld(flat(24));
    const tent = house(w2, 1, 0, 12, 12, 1, 1);
    applyDisasterCasualties(w2, 12.5, 12.5, disc(12.5, 12.5), QUAKE_CASUALTIES, mulberry32(1));
    expect(tent.level).toBe(1);
    expect(housePopulation(tent)).toBe(1);
  });

  it('houses destroyed by tilting lose the same share and release every survivor', () => {
    const w = mkWorld(fakeTerrain(24, (x, z) => (x === 13 && z === 13 ? 2 : 1))); // tile (12,12) is tilted
    const castle = house(w, 1, 1, 12, 12, 5, 18);
    applyDisasterCasualties(w, 12.5, 12.5, disc(12.5, 12.5), QUAKE_CASUALTIES, mulberry32(1));
    // 40% of 18 = 7 wanted, the cap allows floor(0.3 x 18) = 5.
    expect(housePopulation(castle)).toBe(13);
    expect(castle.level).toBe(5); // tilted: no level drop, it is destroyed instead
    removeInvalidHouses(w);
    expect(w.houses.length).toBe(0);
    expect(w.walkers.map((k) => k.strength)).toEqual([8, 5]);
    expect(w.walkers.every((k) => k.tribe === 1)).toBe(true);
  });

  it('eviction never drops people above MAX_STRENGTH (no quake)', () => {
    const w = mkWorld(fakeTerrain(24, (x, z) => (x === 13 && z === 13 ? 2 : 1)));
    house(w, 1, 0, 12, 12, 5, 18);
    removeInvalidHouses(w);
    expect(w.walkers.map((k) => k.strength)).toEqual([8, 8, 2]);
    const spawned = drainEvents(w).filter((e) => e.kind === 'walkerSpawned');
    expect(spawned.length).toBe(3);
  });
});

describe('earthquake shaking (#99)', () => {
  it('cracks only 1-2 vertices 2 deep at a jittered epicentre; the rest of the ring moves at most 1', () => {
    const offsets = new Set<string>();
    for (let seed = 1; seed <= 20; seed++) {
      // fakeTerrain has no step-rule propagation, so every change is the quake's own.
      const w = mkWorld(fakeTerrain(24, () => 5));
      w.mana[0] = POWER_COST.earthquake;
      expect(castPower(w, 0, 'earthquake', 12, 12, mulberry32(seed))).toBe(true);
      const n = 25;
      const deep: Array<[number, number]> = [];
      for (let i = 0; i < n * n; i++) {
        const vx = i % n, vz = Math.floor(i / n);
        const dh = w.terrain.heights[i]! - 5;
        if (Math.hypot(vx - 12, vz - 12) > EARTHQUAKE_RADIUS) { expect(dh).toBe(0); continue; }
        if (dh === -PACING.quakeCoreSteps) deep.push([vx, vz]);
        else expect([-1, 0, 1]).toContain(dh);
      }
      expect(deep.length).toBeGreaterThanOrEqual(PACING.quakeCoreVertices[0]);
      expect(deep.length).toBeLessThanOrEqual(PACING.quakeCoreVertices[1]);
      for (const [vx, vz] of deep) expect(Math.hypot(vx - 12, vz - 12)).toBeLessThanOrEqual(PACING.quakeEpicentreJitter + 1.5);
      offsets.add(deep.map((d) => d.join(',')).join(';'));
    }
    // The epicentre is not always under the cursor.
    expect(offsets.size).toBeGreaterThan(5);
  });

  it('keeps the step rule on real terrain and is deterministic, casualties included', () => {
    const run = () => {
      const w = createWorld(createTerrain(64, 2), 7);
      const rng = mulberry32(5);
      for (let i = 0; i < 9000; i++) tickWorld(w, rng); // a grown rival town
      w.mana[0] = POWER_COST.earthquake;
      const rival = w.houses.find((h) => h.tribe === 1)!;
      castPower(w, 0, 'earthquake', rival.x, rival.z, rng);
      for (let i = 0; i < 50; i++) tickWorld(w, rng);
      return {
        heights: Array.from(w.terrain.heights),
        walkers: w.walkers.map((k) => [k.id, k.x, k.z, k.strength]),
        houses: w.houses.map((h) => [h.id, h.level, housePopulation(h)]),
        events: drainEvents(w).filter((e) => e.kind === 'disasterCasualties' || e.kind === 'walkerDied'),
      };
    };
    const a = run();
    expect(run()).toEqual(a);
    const n = 65;
    for (let z = 0; z < n; z++)
      for (let x = 0; x + 1 < n; x++) expect(Math.abs(a.heights[z * n + x]! - a.heights[z * n + x + 1]!)).toBeLessThanOrEqual(1);
    expect(a.events.some((e) => e.kind === 'disasterCasualties')).toBe(true);
  }, 60_000);
});

describe('power cooldown', () => {
  it('blocks a second Earthquake for powerCooldownTicks, per tribe, and leaves Swamp alone', () => {
    const w = mkWorld(fakeTerrain(24, () => 5));
    w.mana = [1000, 1000];
    expect(castPower(w, 0, 'earthquake', 12, 12, mulberry32(1))).toBe(true);
    const cd = PACING.powerCooldownTicks.earthquake;
    expect(powerCooldownLeft(w, 0, 'earthquake')).toBe(cd);
    expect(castPower(w, 0, 'earthquake', 12, 12, mulberry32(2))).toBe(false);
    expect(powerCooldownLeft(w, 1, 'earthquake')).toBe(0); // the other tribe is not affected
    w.tick += cd - 1;
    expect(canCast(w, 0, 'earthquake', 12, 12)).toBe(false);
    w.tick += 1;
    expect(canCast(w, 0, 'earthquake', 12, 12)).toBe(true);
    expect(JSON.parse(JSON.stringify(w.powerReadyAt))).toEqual(w.powerReadyAt); // plain data
  });
});
