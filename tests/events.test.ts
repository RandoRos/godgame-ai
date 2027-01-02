import { describe, expect, it } from 'vitest';
import {
  MAX_HEIGHT, MAX_PENDING_EVENTS, PACING, POWER_COST, addWalker, applyAction, castPower, createTerrain,
  createWorld, drainEvents, emitEvent, mulberry32, queueAction, removeInvalidHouses, tickWorld,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';
import { fakeTerrain, flat } from './helpers/fakeTerrain';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

describe('sim events', () => {
  it('drainEvents returns events FIFO and clears the buffer', () => {
    const w = mkWorld(flat(16));
    expect(drainEvents(w)).toEqual([]);
    emitEvent(w, { kind: 'tileEdited', tick: 1, tribe: 0, op: 'raise', x: 3, z: 4 });
    emitEvent(w, { kind: 'tileEdited', tick: 2, tribe: 1, op: 'lower', x: 5, z: 6 });
    const drained = drainEvents(w);
    expect(drained.map((e) => e.tick)).toEqual([1, 2]);
    expect(w.events).toEqual([]);
    expect(drainEvents(w)).toEqual([]);
  });

  it('caps undrained events deterministically at MAX_PENDING_EVENTS', () => {
    const w = mkWorld(flat(8));
    for (let i = 0; i < MAX_PENDING_EVENTS + 10; i++) {
      emitEvent(w, { kind: 'tileEdited', tick: i, tribe: 0, op: 'raise', x: 1, z: 1 });
    }
    expect(w.events.length).toBeLessThanOrEqual(MAX_PENDING_EVENTS);
    expect(w.events[w.events.length - 1]!.tick).toBe(MAX_PENDING_EVENTS + 9);
    expect(w.events[0]!.tick).toBe(MAX_PENDING_EVENTS >> 1);
  });

  it('emits tileEdited on actual height changes, not on off-grid or clamped no-ops', () => {
    const t = createTerrain(16, 1);
    t.heights.fill(2);
    const w = mkWorld(t);
    w.mana = [10, 10];
    const rng = mulberry32(1);

    queueAction(w, { kind: 'raise', tribe: 0, x: 4, z: 5 });
    queueAction(w, { kind: 'lower', tribe: 1, x: 4, z: 5 });
    queueAction(w, { kind: 'raise', tribe: 0, x: 99, z: 99 }); // invalid
    tickWorld(w, rng);

    const tileEvs = drainEvents(w).filter((e) => e.kind === 'tileEdited');
    expect(tileEvs).toEqual([
      { kind: 'tileEdited', tick: 1, tribe: 0, op: 'raise', x: 4, z: 5 },
      { kind: 'tileEdited', tick: 1, tribe: 1, op: 'lower', x: 4, z: 5 },
    ]);

    // Clamped at MAX_HEIGHT: no corner moved -> returns false, no event, no mana spent.
    const manaBefore = w.mana[0];
    t.heights.fill(MAX_HEIGHT);
    expect(applyAction(w, { kind: 'raise', tribe: 0, x: 4, z: 5 }, rng)).toBe(false);
    expect(w.mana[0]).toBe(manaBefore);
    expect(drainEvents(w)).toEqual([]);
  });

  it('emits powerCast and swampCreated for powers, and nothing on rejected casts', () => {
    const t = createTerrain(24, 1);
    t.heights.fill(3);
    const w = mkWorld(t);
    const rng = mulberry32(7);

    // Unaffordable cast emits nothing.
    expect(castPower(w, 0, 'swamp', 10.5, 10.5, rng)).toBe(false);
    expect(drainEvents(w)).toEqual([]);

    w.mana[0] = POWER_COST.swamp + POWER_COST.earthquake + POWER_COST.tsunami;
    expect(castPower(w, 0, 'swamp', 10.5, 10.5, rng)).toBe(true);
    const swampEvs = drainEvents(w);
    expect(swampEvs.filter((e) => e.kind === 'swampCreated').length).toBe(w.swamps.length);
    expect(swampEvs.some((e) => e.kind === 'powerCast' && e.power === 'swamp' && e.tribe === 0)).toBe(true);

    expect(castPower(w, 0, 'earthquake', 10.5, 10.5, rng)).toBe(true);
    expect(drainEvents(w)).toEqual([
      { kind: 'powerCast', tick: 0, tribe: 0, power: 'earthquake', x: 10.5, z: 10.5 },
    ]);

    // No sea on this map: a Tsunami has no coastal target, so it is refused and emits nothing (see tsunami.test.ts).
    expect(castPower(w, 0, 'tsunami', 10.5, 10.5, rng)).toBe(false);
    expect(drainEvents(w)).toEqual([]);
  });

  it('emits walkerDied (drown & swamp), swampConsumed (triggered & flooded), and walkerMerged', () => {
    const t = fakeTerrain(16, (x) => (x < 4 ? -1 : 2));
    const w = mkWorld(t);
    const rng = mulberry32(3);

    // Drowning walker + swamp trap + flooded swamp.
    const drowner = addWalker(w, 0, 1, 5);
    const victim = addWalker(w, 0, 8, 8);
    w.swamps.push({ x: 8, z: 8, tribe: 1 });
    w.swamps.push({ x: 2, z: 2, tribe: 1 });

    tickWorld(w, rng);
    const evs = drainEvents(w);
    expect(evs).toContainEqual({ kind: 'swampConsumed', tick: 1, tribe: 1, x: 2, z: 2, reason: 'flooded' });
    expect(evs).toContainEqual({ kind: 'walkerDied', tick: 1, id: drowner.id, tribe: 0, x: drowner.x, z: drowner.z, cause: 'drown' });
    expect(evs).toContainEqual({ kind: 'swampConsumed', tick: 1, tribe: 1, x: 8, z: 8, reason: 'triggered' });
    expect(evs).toContainEqual({ kind: 'walkerDied', tick: 1, id: victim.id, tribe: 0, x: victim.x, z: victim.z, cause: 'swamp' });

    // Merge on sloped (non-buildable) tile so walkers don't settle before merging.
    const sloped = fakeTerrain(16, (x) => x + 1);
    const wm = mkWorld(sloped);
    for (let i = 0; i < 6; i++) addWalker(wm, 0, 5, 5, 1);
    let sawMerge = false;
    const rng2 = mulberry32(11);
    for (let i = 0; i < 30 && !sawMerge; i++) {
      tickWorld(wm, rng2);
      if (drainEvents(wm).some((e) => e.kind === 'walkerMerged')) sawMerge = true;
    }
    expect(sawMerge).toBe(true);
  });

  it('emits house lifecycle events: built, upgraded, downgraded, destroyed, and walkerSpawned', () => {
    const t = createTerrain(24, 1);
    t.heights.fill(2);
    const w = mkWorld(t);
    const rng = mulberry32(5);

    // 1. Settle into a tent -> houseBuilt.
    addWalker(w, 0, 12, 12, 1);
    let builtId = -1;
    for (let i = 0; i < 200 && builtId < 0; i++) {
      tickWorld(w, rng);
      const b = drainEvents(w).find((e) => e.kind === 'houseBuilt');
      if (b) builtId = b.id;
    }
    expect(builtId).toBeGreaterThan(0);

    // 2. Advance until the house upgrades (1 -> 2) and fills to capacity to release a walker.
    let sawUpgrade = false;
    let sawRelease = false;
    for (let i = 0; i < 6000; i++) {
      tickWorld(w, rng);
      for (const e of drainEvents(w)) {
        if (e.kind === 'houseUpgraded' && e.id === builtId && e.from === 1 && e.to === 2) sawUpgrade = true;
        if (e.kind === 'walkerSpawned' && e.reason === 'release') sawRelease = true;
      }
      if (sawUpgrade && sawRelease) break;
    }
    expect(sawUpgrade).toBe(true);
    expect(sawRelease).toBe(true);

    // 3. Restrict land around the house so it downgrades by one level.
    const h = w.houses.find((x) => x.id === builtId)!;
    const prevLevel = h.level;
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dz === 0) continue;
        w.swamps.push({ x: hx + dx, z: hz + dz, tribe: 0 });
      }
    }
    let sawDowngrade = false;
    for (let i = 0; i < PACING.downgradeTicks + 5 && !sawDowngrade; i++) {
      tickWorld(w, rng);
      if (drainEvents(w).some((e) => e.kind === 'houseDowngraded' && e.id === builtId && e.from === prevLevel && e.to === prevLevel - 1)) {
        sawDowngrade = true;
      }
    }
    expect(sawDowngrade).toBe(true);

    // 4. Tilt the house tile -> houseDestroyed + walkerSpawned(evict).
    w.swamps = [];
    t.raise(hx, hz);
    removeInvalidHouses(w);
    const evictEvs = drainEvents(w);
    expect(evictEvs.some((e) => e.kind === 'houseDestroyed' && e.id === builtId)).toBe(true);
    expect(evictEvs.some((e) => e.kind === 'walkerSpawned' && e.reason === 'evict')).toBe(true);
  });

  it('is fully deterministic across seeded runs', () => {
    const runEvents = (seed: number) => {
      const w = createWorld(createTerrain(32, seed), seed);
      const rng = mulberry32(seed);
      const all = [];
      for (let i = 0; i < 600; i++) {
        tickWorld(w, rng);
        all.push(...drainEvents(w));
      }
      return all;
    };
    const a = runEvents(13);
    const b = runEvents(13);
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });
});
