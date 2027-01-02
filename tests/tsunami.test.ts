// Tsunami power (#44): targeting, reach, travel timing, casualties, houses, AI and provocation, alerts and preview.
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import {
  GRID_SIZE, MAJOR_POWERS, PACING, POWER_COST, WATER_LEVEL, addWalker, aiMayCastPower, applyQueuedActions, castPower,
  createEmptyEcology, createTerrain, createWorld, drainEvents, housePopulation, isProvoked, mulberry32, openSeaMask,
  predictTsunami, queueAction, stepAI, stepTsunamis, tickWorld, tsunamiTarget,
} from '../src/sim';
import type { House, SimEvent, Terrain, WorldState } from '../src/sim';
import { createTsunamiPreviewCache, disasterTicks, powerAlert, tsunamiBoundaryLoops, tsunamiReticleAnchor } from '../src/ui/index';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

function house(w: WorldState, id: number, tribe: 0 | 1, tx: number, tz: number, level: number, pop: number): House {
  const h = { id, tribe, x: tx + 0.5, z: tz + 0.5, level, pop, build: 0, decay: 0, age: 0 } as House;
  w.houses.push(h);
  return h;
}

/**
 * West coast, 32x32: vertices x <= 3 at -1, x = 4 at sea level, then land at 1. Tiles x 0..3 are open sea, tile 4 is
 * the first land tile. `profile` overrides the land height per vertex column (x >= 5).
 */
function coast(profile: (x: number, z: number) => number = () => 1): Terrain {
  return fakeTerrain(32, (x, z) => (x <= 3 ? -1 : x === 4 ? WATER_LEVEL : profile(x, z)));
}
const maxCorner = (t: Terrain, x: number, z: number) =>
  Math.max(t.heightAt(x, z), t.heightAt(x + 1, z), t.heightAt(x, z + 1), t.heightAt(x + 1, z + 1));
const key = (c: { x: number; z: number }) => `${c.x},${c.z}`;

/** Run the wave to its end by advancing world.tick and calling stepTsunamis only (no people sim moving walkers). */
function runWave(w: WorldState, rng: () => number): SimEvent[] {
  const out: SimEvent[] = [];
  for (let i = 0; i < 200 && (w.tsunamis?.length ?? 0) > 0; i++) {
    w.tick++;
    stepTsunamis(w, rng);
    out.push(...drainEvents(w));
  }
  return out;
}

describe('predictTsunami (#44)', () => {
  it('runs inland from the nearest sea, about 14 tiles wide and 8 tiles deep on low land', () => {
    const w = mkWorld(coast());
    const plan = predictTsunami(w, 6.5, 16.5)!;
    expect(plan).not.toBeNull();
    expect(plan.dirX).toBeCloseTo(1, 6);
    expect(plan.dirZ).toBeCloseTo(0, 6);
    expect(plan.originX).toBeLessThan(0); // rises out at sea, west of the map edge here
    const xs = new Set(plan.tiles.map((c) => c.x));
    const zs = new Set(plan.tiles.map((c) => c.z));
    expect([...xs].sort((a, b) => a - b)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
    expect([...zs].sort((a, b) => a - b)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect(plan.tiles.length).toBe(120);
    // The whole width runs the full depth: the band's edges start at the coast like its centre.
    for (const c of plan.tiles) expect(c.d).toBeCloseTo(c.x - 4, 9);
    // Sorted by distance, then row-major.
    for (let i = 1; i < plan.tiles.length; i++) {
      const a = plan.tiles[i - 1]!, b = plan.tiles[i]!;
      expect(a.d < b.d || (a.d === b.d && (a.z < b.z || (a.z === b.z && a.x < b.x)))).toBe(true);
    }
  });

  it('crosses land up to 2 levels above sea level only: plateaus stop it and the land behind is spared', () => {
    // Columns: x 5..7 at 1, x 8..9 at 2, x >= 10 at 3 (a plateau), full width.
    const t = coast((x) => (x <= 7 ? 1 : x <= 9 ? 2 : 3));
    const w = mkWorld(t);
    const plan = predictTsunami(w, 6.5, 16.5)!;
    for (const c of plan.tiles) expect(maxCorner(t, c.x, c.z)).toBeLessThanOrEqual(WATER_LEVEL + PACING.tsunamiMaxHeight);
    expect(Math.max(...plan.tiles.map((c) => c.x))).toBe(8); // tile 9 has a corner at 3
    // A low field behind a full-width plateau wall is never reached.
    const t2 = coast((x) => (x === 7 || x === 8 ? 3 : 1));
    const p2 = predictTsunami(mkWorld(t2), 5.5, 16.5)!;
    expect(Math.max(...p2.tiles.map((c) => c.x))).toBe(5);
  });

  it('flows around a small hill in its path but not over it', () => {
    const t = coast((x, z) => (x >= 7 && x <= 8 && z >= 16 && z <= 17 ? 3 : 1));
    const plan = predictTsunami(mkWorld(t), 6.5, 16.5)!;
    const hit = new Set(plan.tiles.map(key));
    expect(hit.has('7,16')).toBe(false); // the hill tiles (corners at 3)
    expect(hit.has('9,16')).toBe(true); // reached around the hill
  });

  it('rivers carry it a little further inland', () => {
    const w = mkWorld(coast());
    const eco = createEmptyEcology(32);
    for (let x = 4; x < 28; x++) eco.flow[16 * 32 + x] = 1;
    w.ecology = eco;
    const plan = predictTsunami(w, 6.5, 16.5)!;
    const maxX = (z: number) => Math.max(...plan.tiles.filter((c) => c.z === z).map((c) => c.x));
    expect(maxX(16)).toBe(4 + Math.ceil(PACING.tsunamiReach / PACING.tsunamiRiverCost) - 1);
    expect(maxX(13)).toBeLessThanOrEqual(12); // 3 rows from the river: about the normal 8 tiles
    expect(maxX(16)).toBeGreaterThanOrEqual(14);
    expect(maxX(16)).toBeLessThan(4 + 2 * PACING.tsunamiReach);
  });

  it('refuses inland targets, targets far out at sea, and inland basins that are not open sea', () => {
    const w = mkWorld(coast());
    expect(predictTsunami(w, 20.5, 16.5)).toBeNull();
    const sea = mkWorld(fakeTerrain(32, () => -1));
    expect(predictTsunami(sea, 16.5, 16.5)).toBeNull();
    // A sea-level pit far inland is water but not open sea.
    const pit = fakeTerrain(32, (x, z) => (x <= 3 ? -1 : x === 4 ? 0 : x >= 18 && x <= 21 && z >= 14 && z <= 17 ? 0 : 1));
    const pw = mkWorld(pit);
    expect(openSeaMask(pit)[15 * 32 + 19]).toBe(0);
    expect(openSeaMask(pit)[15 * 32 + 1]).toBe(1);
    expect(predictTsunami(pw, 22.5, 15.5)).toBeNull();
    expect(predictTsunami(w, NaN, 3)).toBeNull();
    expect(predictTsunami(w, -1, 3)).toBeNull();
  });

  it('does not change the world', () => {
    const w = mkWorld(coast());
    house(w, 1, 0, 6, 16, 2, 4);
    const before = JSON.stringify({ h: Array.from(w.terrain.heights), houses: w.houses, ev: w.events });
    predictTsunami(w, 6.5, 16.5);
    expect(JSON.stringify({ h: Array.from(w.terrain.heights), houses: w.houses, ev: w.events })).toBe(before);
  });
});

describe('casting a Tsunami (#44)', () => {
  it('an invalid (inland) target is refused without cost or events', () => {
    const w = mkWorld(coast());
    w.mana[0] = POWER_COST.tsunami;
    expect(castPower(w, 0, 'tsunami', 20.5, 16.5, mulberry32(1))).toBe(false);
    expect(w.mana[0]).toBe(POWER_COST.tsunami);
    expect(w.tsunamis ?? []).toEqual([]);
    expect(drainEvents(w)).toEqual([]);
  });

  it('costs 300 mana and is refused when unaffordable', () => {
    expect(POWER_COST.tsunami).toBe(300);
    const w = mkWorld(coast());
    w.mana[0] = POWER_COST.tsunami - 1;
    expect(castPower(w, 0, 'tsunami', 6.5, 16.5, mulberry32(1))).toBe(false);
    w.mana[0] = POWER_COST.tsunami;
    expect(castPower(w, 0, 'tsunami', 6.5, 16.5, mulberry32(1))).toBe(true);
    expect(w.mana[0]).toBe(0);
  });

  it('travels for tsunamiTravelTicks, then hits tiles in order, tsunamiTicksPerTile per tile, and recedes', () => {
    const w = mkWorld(coast());
    w.mana[0] = POWER_COST.tsunami;
    queueAction(w, { kind: 'power', tribe: 0, power: 'tsunami', x: 6.5, z: 16.5 });
    tickWorld(w, mulberry32(1)); // the action applies at tick 1
    const wave = w.tsunamis![0]!;
    const land = 1 + PACING.tsunamiTravelTicks;
    expect(wave).toMatchObject({ tribe: 0, x: 6.5, z: 16.5, castTick: 1, landfallTick: land, phase: 'incoming', next: 0 });
    expect(wave.endTick).toBe(land + Math.round(7 * PACING.tsunamiTicksPerTile));
    expect(wave.recedeTick).toBe(wave.endTick + PACING.tsunamiRecedeTicks);
    for (const c of wave.tiles) expect(c.tick).toBe(land + Math.round(c.d * PACING.tsunamiTicksPerTile));
    for (let i = 1; i < wave.tiles.length; i++) expect(wave.tiles[i]!.tick).toBeGreaterThanOrEqual(wave.tiles[i - 1]!.tick);
    const evs = drainEvents(w);
    expect(evs).toContainEqual({ kind: 'tsunamiIncoming', tick: 1, id: wave.id, tribe: 0, x: 6.5, z: 16.5, landfallTick: land });
    expect(evs).toContainEqual({ kind: 'powerCast', tick: 1, tribe: 0, power: 'tsunami', x: 6.5, z: 16.5 });
    // The preview predicted exactly these tiles.
    const plan = predictTsunami(w, 6.5, 16.5)!;
    expect(wave.tiles.map((c) => `${c.x},${c.z},${c.d}`).sort()).toEqual(plan.tiles.map((c) => `${c.x},${c.z},${c.d}`).sort());

    const rng = mulberry32(2);
    const all = runWave(w, rng);
    const hit = all.find((e) => e.kind === 'tsunamiHit');
    expect(hit).toEqual({ kind: 'tsunamiHit', tick: land, id: wave.id, tribe: 0, x: 6.5, z: 16.5 });
    const end = all.find((e) => e.kind === 'tsunamiEnded');
    expect(end).toMatchObject({ tick: wave.endTick, id: wave.id, killed: [0, 0], housesDestroyed: [0, 0] });
    expect(w.tick).toBe(wave.recedeTick);
    expect(w.tsunamis).toEqual([]);
  });

  it('destroys houses in the path when the front reaches them; a few of their people survive as walkers', () => {
    const w = mkWorld(coast((x) => (x >= 14 ? 3 : 1)));
    const h = house(w, 1, 0, 6, 16, 2, 6); // d = 2
    const safe = house(w, 2, 0, 20, 16, 2, 6); // on the plateau
    const side = house(w, 3, 1, 6, 25, 2, 6); // outside the band
    w.mana[0] = POWER_COST.tsunami;
    expect(castPower(w, 0, 'tsunami', 6.5, 16.5, mulberry32(1))).toBe(true);
    const wave = w.tsunamis![0]!;
    const due = wave.tiles.find((c) => c.x === 6 && c.z === 16)!.tick;
    const rng = mulberry32(3);
    drainEvents(w);
    while (w.tick < due - 1) { w.tick++; stepTsunamis(w, rng); }
    expect(w.houses).toContain(h);
    w.tick++;
    stepTsunamis(w, rng);
    expect(w.houses).not.toContain(h);
    const evs = drainEvents(w);
    expect(evs).toContainEqual({ kind: 'houseDestroyed', tick: due, id: 1, tribe: 0, x: 6.5, z: 16.5, level: 2 });
    // Intensity 1 - 2/8 = 0.75: share 0.75 + 0.2 x 0.75 = 0.9 of 6 -> 5 die, 1 survives as a walker.
    const spawned = evs.filter((e) => e.kind === 'walkerSpawned' && e.reason === 'evict');
    expect(spawned.reduce((s, e) => s + (e.kind === 'walkerSpawned' ? e.strength : 0), 0)).toBe(1);
    expect(w.walkers.reduce((s, k) => s + k.strength, 0)).toBe(1);
    const rest = runWave(w, rng);
    // Survivors are not hit a second time by the rest of the wave.
    expect(w.walkers.reduce((s, k) => s + k.strength, 0)).toBe(1);
    expect(w.houses).toEqual([safe, side]);
    expect(housePopulation(safe)).toBe(6);
    expect(rest.find((e) => e.kind === 'tsunamiEnded')).toMatchObject({ killed: [5, 0], housesDestroyed: [1, 0] });
  });

  it('drowns every hit walker outright, and nobody on the first land column survives (20 seeds)', () => {
    expect(PACING.tsunamiWalkerLoss[0]).toBe(PACING.maxStrength);
    expect(PACING.tsunamiWalkerHitChance[1]).toBe(1);
    for (let seed = 1; seed <= 20; seed++) {
      const w = mkWorld(coast());
      // 21 walkers of strength 1..8 on the first land column (d = 0, hit chance 1).
      for (let z = 13; z <= 19; z++) for (let i = 0; i < 3; i++) addWalker(w, 1, 4, z, 1 + ((z + i * 3) % PACING.maxStrength));
      const people = w.walkers.reduce((s, k) => s + k.strength, 0);
      w.mana[0] = POWER_COST.tsunami;
      castPower(w, 0, 'tsunami', 6.5, 16.5, mulberry32(1));
      const evs = runWave(w, mulberry32(seed));
      const end = evs.find((e) => e.kind === 'tsunamiEnded');
      expect(end && end.kind === 'tsunamiEnded' ? end.killed[1] : -1).toBe(people);
      expect(w.walkers).toEqual([]);
      const died = evs.filter((e) => e.kind === 'walkerDied');
      expect(died.length).toBe(21);
      expect(died.every((e) => e.kind === 'walkerDied' && e.cause === 'tsunami')).toBe(true);
    }
  });

  it('kills most people in its path (at least 75% over 20 seeds); survivors are mostly near the far edge', () => {
    const shares: number[] = [];
    let nearHit = 0, nearAll = 0, farHit = 0, farAll = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const w = mkWorld(coast());
      const plan = predictTsunami(w, 6.5, 16.5)!;
      // A village over the whole path: on each tile a house (pop 2..6), a walker (strength 1..8), or nothing.
      const place = mulberry32(seed * 7919);
      let id = 1000;
      const origin = new Map<number, number>(); // walker id -> d of its tile
      for (const c of plan.tiles) {
        const u = place();
        if (u < 0.3) house(w, id++, 0, c.x, c.z, 2, 2 + Math.floor(place() * 5));
        else if (u < 0.6) origin.set(addWalker(w, 0, c.x, c.z, 1 + Math.floor(place() * PACING.maxStrength)).id, c.d);
      }
      const people = w.houses.reduce((s, h) => s + housePopulation(h), 0) + w.walkers.reduce((s, k) => s + k.strength, 0);
      w.mana[0] = POWER_COST.tsunami;
      castPower(w, 0, 'tsunami', 6.5, 16.5, mulberry32(1));
      const end = runWave(w, mulberry32(seed)).find((e) => e.kind === 'tsunamiEnded');
      expect(w.houses).toEqual([]); // every house in the path is destroyed
      // All land here is dry, so every house survivor walks out: the dead are exactly the people not left walking.
      const left = w.walkers.reduce((s, k) => s + k.strength, 0);
      expect(end && end.kind === 'tsunamiEnded' ? end.killed[0] : -1).toBe(people - left);
      shares.push((people - left) / people);
      const alive = new Set(w.walkers.map((k) => k.id));
      for (const [wid, d] of origin) {
        const hit = alive.has(wid) ? 0 : 1;
        if (d < PACING.tsunamiReach / 2) { nearHit += hit; nearAll++; } else { farHit += hit; farAll++; }
      }
    }
    const mean = shares.reduce((a, b) => a + b, 0) / shares.length;
    expect(mean).toBeGreaterThanOrEqual(0.75);
    expect(mean).toBeLessThanOrEqual(0.95);
    expect(Math.min(...shares)).toBeGreaterThanOrEqual(0.65);
    // Walkers near the coast almost all drown; most walker survivors stood in the far half of the reach.
    expect(nearHit / nearAll).toBeGreaterThan(0.95);
    expect(farHit / farAll).toBeLessThan(nearHit / nearAll);
    expect(farAll - farHit).toBeGreaterThan(nearAll - nearHit);
  });

  it('is deterministic: the same world and rng replay to the same events and state', () => {
    const run = () => {
      const w = createWorld(createTerrain(GRID_SIZE, 1), 1);
      const rng = mulberry32(12345);
      for (let i = 0; i < 1200; i++) tickWorld(w, rng);
      const sea = openSeaMask(w.terrain);
      // First player house that is a valid coastal target (the default map has some).
      const target = w.houses.filter((h) => h.tribe === 0).map((h) => predictTsunami(w, h.x, h.z, sea)).find((p) => p);
      w.mana[1] = POWER_COST.tsunami;
      if (target) queueAction(w, { kind: 'power', tribe: 1, power: 'tsunami', x: target.x, z: target.z });
      const evs: SimEvent[] = [];
      for (let i = 0; i < 150; i++) { tickWorld(w, rng); evs.push(...drainEvents(w)); }
      return { target: target !== undefined, evs: JSON.stringify(evs), houses: JSON.stringify(w.houses), walkers: JSON.stringify(w.walkers) };
    };
    const a = run(), b = run();
    expect(a).toEqual(b);
  });

  it('on generated maps, every predicted tile is low land within the band (6 seeds)', () => {
    for (const [ts, ws] of [[1, 1], [2, 7], [42, 3], [3, 5], [7, 11], [10, 3]] as const) {
      const w = createWorld(createTerrain(GRID_SIZE, ts), ws);
      const sea = openSeaMask(w.terrain);
      let valid = 0;
      for (let z = 2; z < GRID_SIZE; z += 4)
        for (let x = 2; x < GRID_SIZE; x += 4) {
          const p = predictTsunami(w, x + 0.5, z + 0.5, sea);
          if (!p) continue;
          valid++;
          expect(Math.hypot(p.dirX, p.dirZ)).toBeCloseTo(1, 9);
          for (const c of p.tiles) {
            expect(sea[c.z * GRID_SIZE + c.x]).toBe(0);
            expect(maxCorner(w.terrain, c.x, c.z)).toBeLessThanOrEqual(WATER_LEVEL + PACING.tsunamiMaxHeight);
            const across = (c.x + 0.5 - p.x) * -p.dirZ + (c.z + 0.5 - p.z) * p.dirX;
            expect(Math.abs(across)).toBeLessThanOrEqual(PACING.tsunamiHalfWidth + 1e-9);
            expect(c.d).toBeLessThan(PACING.tsunamiReach);
          }
        }
      expect(valid, `seed ${ts},${ws}`).toBeGreaterThan(0);
    }
  });
});

describe('rival AI and Tsunami (#44)', () => {
  /** Player village of 4 houses on the coast, rival village on an inland plateau. */
  function coastalWorld(): WorldState {
    const w = mkWorld(coast((x) => (x >= 16 ? 3 : 1)));
    let id = 1;
    for (const [x, z] of [[5, 15], [7, 15], [5, 17], [7, 17]] as const) house(w, id++, 0, x, z, 2, 4);
    for (const [x, z] of [[22, 10], [25, 10], [22, 13]] as const) house(w, id++, 1, x, z, 2, 4);
    return w;
  }
  const isPower = (a: WorldState['actions'][number]) => a.kind === 'power';

  it('targets the coastal player village and never its own houses', () => {
    const w = coastalWorld();
    const t = tsunamiTarget(w, 1)!;
    expect(t).not.toBeNull();
    const plan = predictTsunami(w, t[0], t[1])!;
    const hit = new Set(plan.tiles.map(key));
    expect(w.houses.filter((h) => h.tribe === 0 && hit.has(key({ x: Math.floor(h.x), z: Math.floor(h.z) }))).length).toBe(4);
    // With one of its own houses in the path, the rival holds back.
    house(w, 99, 1, 9, 16, 1, 1);
    expect(tsunamiTarget(w, 1)).toBeNull();
  });

  it('needs at least aiTsunamiMinHouses player houses in the path, and a coastal village', () => {
    const w = coastalWorld();
    w.houses = w.houses.filter((h) => h.tribe === 1 || h.id <= PACING.aiTsunamiMinHouses - 1);
    expect(tsunamiTarget(w, 1)).toBeNull();
    const inland = mkWorld(coast((x) => (x >= 16 ? 3 : 1)));
    for (const [x, z] of [[20, 15], [22, 15], [20, 17], [22, 17]] as const) house(inland, x * 100 + z, 0, x, z, 2, 4);
    house(inland, 1, 1, 26, 26, 2, 4);
    expect(tsunamiTarget(inland, 1)).toBeNull();
    // With spare mana for everything, the AI falls back to Earthquake at an inland village.
    inland.mana[1] = 500;
    const rng = mulberry32(1);
    let power: WorldState['actions'][number] | undefined;
    for (let i = 0; i < 50 && !power; i++) { inland.actions = []; stepAI(inland, 1, rng); power = inland.actions.find(isPower); }
    expect(power).toMatchObject({ kind: 'power', power: 'earthquake' });
  });

  it('casts Tsunami at the coastal village once it has the mana, and not before its power grace', () => {
    expect(aiMayCastPower(PACING.aiPowerGraceTicks - 1)).toBe(false);
    expect(aiMayCastPower(PACING.aiPowerGraceTicks)).toBe(true);
    const w = coastalWorld();
    w.mana[1] = 500;
    const rng = mulberry32(5);
    let power: WorldState['actions'][number] | undefined;
    for (let i = 0; i < 50 && !power; i++) { w.actions = []; stepAI(w, 1, rng); power = w.actions.find(isPower); }
    expect(power).toMatchObject({ kind: 'power', tribe: 1, power: 'tsunami' });
    // Through tickWorld: nothing before the grace, a Tsunami within a few power periods after it.
    const g = coastalWorld();
    g.tick = PACING.aiPowerGraceTicks - 400;
    const casts: SimEvent[] = [];
    const r2 = mulberry32(9);
    while (g.tick < PACING.aiPowerGraceTicks + 8 * PACING.aiPowerPeriodTicks && !casts.some((e) => e.kind === 'tsunamiIncoming')) {
      g.mana[1] = 500;
      tickWorld(g, r2);
      for (const e of drainEvents(g)) if (e.kind === 'powerCast' || e.kind === 'tsunamiIncoming') casts.push(e);
      if (g.tick < PACING.aiPowerGraceTicks) expect(casts).toEqual([]);
    }
    expect(casts.find((e) => e.kind === 'tsunamiIncoming')).toMatchObject({ tribe: 1 });
    expect(casts[0]!.tick).toBeGreaterThanOrEqual(PACING.aiPowerGraceTicks);
  });

  it('a player Tsunami provokes the rival when it is aimed near rival houses or its path reaches one', () => {
    // Rival house 8 tiles from the target (beyond aiProvokeRadius) but on the wave's path.
    const w = mkWorld(coast());
    house(w, 1, 1, 11, 16, 1, 2);
    w.mana[0] = 1000;
    expect(Math.abs(11.5 - 3.5)).toBeGreaterThan(PACING.aiProvokeRadius);
    queueAction(w, { kind: 'power', tribe: 0, power: 'tsunami', x: 3.5, z: 16.5 });
    applyQueuedActions(w, mulberry32(1));
    expect(w.tsunamis!.length).toBe(1);
    expect(isProvoked(w, 1)).toBe(true);
    // Far from rival houses and off their path: no provocation.
    const f = mkWorld(coast());
    house(f, 1, 1, 11, 28, 1, 2);
    f.mana[0] = 1000;
    queueAction(f, { kind: 'power', tribe: 0, power: 'tsunami', x: 3.5, z: 16.5 });
    applyQueuedActions(f, mulberry32(1));
    expect(f.tsunamis!.length).toBe(1);
    expect(isProvoked(f, 1)).toBe(false);
    // A refused cast never provokes.
    const r = mkWorld(coast());
    house(r, 1, 1, 20, 16, 1, 2);
    r.mana[0] = 1000;
    queueAction(r, { kind: 'power', tribe: 0, power: 'tsunami', x: 20.5, z: 16.5 });
    applyQueuedActions(r, mulberry32(1));
    expect(isProvoked(r, 1)).toBe(false);
  });
});

describe('major-power alerts (#44)', () => {
  const cast = (tribe: 0 | 1, power: 'swamp' | 'earthquake' | 'tsunami'): SimEvent =>
    ({ kind: 'powerCast', tick: 5, tribe, power, x: 3, z: 4 });

  it('MAJOR_POWERS lists Earthquake and Tsunami, not Swamp', () => {
    expect([...MAJOR_POWERS].sort()).toEqual(['earthquake', 'tsunami']);
  });

  it('alerts on rival major powers only, in the danger style, focusable', () => {
    expect(powerAlert(cast(1, 'swamp'))).toBeNull();
    expect(powerAlert(cast(0, 'earthquake'))).toBeNull();
    expect(powerAlert(cast(1, 'earthquake'))).toEqual({ text: 'Rival deity cast Earthquake!', tone: 'danger', x: 3, z: 4 });
    // Tsunami: the warning comes from tsunamiIncoming, so its powerCast does not double it.
    expect(powerAlert(cast(1, 'tsunami'))).toBeNull();
    const inc = powerAlert({ kind: 'tsunamiIncoming', tick: 5, id: 9, tribe: 1, x: 6.5, z: 7.5, landfallTick: 35 });
    expect(inc).toMatchObject({ tone: 'danger', x: 6.5, z: 7.5 });
    expect(inc!.text).toMatch(/Tsunami/);
    const hit = powerAlert({ kind: 'tsunamiHit', tick: 35, id: 9, tribe: 1, x: 6.5, z: 7.5 });
    expect(hit).toMatchObject({ tone: 'danger', x: 6.5, z: 7.5 });
    expect(hit!.text).toMatch(/Tsunami/);
    expect(hit!.text).not.toBe(inc!.text);
    expect(powerAlert({ kind: 'tsunamiIncoming', tick: 5, id: 9, tribe: 0, x: 6.5, z: 7.5, landfallTick: 35 })).toBeNull();
    expect(powerAlert({ kind: 'tsunamiHit', tick: 35, id: 9, tribe: 0, x: 6.5, z: 7.5 })).toBeNull();
  });
});

describe('disaster damage is not reported as a raid (#44)', () => {
  it('disasterTicks lists the ticks with disasterCasualties, so their houseDamaged events skip the raid alert', () => {
    const w = mkWorld(coast());
    house(w, 1, 0, 4, 16, 2, 6);
    w.mana[1] = POWER_COST.tsunami;
    castPower(w, 1, 'tsunami', 6.5, 16.5, mulberry32(1));
    const evs = runWave(w, mulberry32(2));
    const damaged = evs.filter((e) => e.kind === 'houseDamaged');
    expect(damaged.length).toBe(1);
    expect(disasterTicks(evs).has(damaged[0]!.tick)).toBe(true);
    expect(disasterTicks([{ kind: 'houseDamaged', tick: 3, id: 1, tribe: 0, x: 1, z: 1, remainingPop: 2 }]).size).toBe(0);
  });
});

describe('Tsunami brush preview (#44)', () => {
  it('shows exactly the predicted wave for the hovered tile centre and caches per tile and tick', () => {
    const w = mkWorld(coast());
    const cache = createTsunamiPreviewCache();
    const p = cache.evaluate(w, { x: 6, z: 16 });
    expect(p).toEqual(predictTsunami(w, 6.5, 16.5));
    cache.evaluate(w, { x: 6, z: 16 });
    expect(cache.runs()).toBe(1);
    expect(cache.evaluate(w, { x: 20, z: 16 })).toBeNull(); // inland: invalid style
    expect(cache.runs()).toBe(2);
    w.tick++;
    cache.evaluate(w, { x: 20, z: 16 });
    expect(cache.runs()).toBe(3);
    expect(cache.evaluate(w, null)).toBeNull();
  });

  it('tsunamiBoundaryLoops wraps predicted tiles cleanly (outer perimeter, plateau holes, diagonal corners)', () => {
    // 3x3 ring with a 1x1 hole in the middle -> 2 closed loops (outer + inner hole).
    const ring: { x: number; z: number }[] = [];
    for (let z = 5; z <= 7; z++) for (let x = 5; x <= 7; x++) if (!(x === 6 && z === 6)) ring.push({ x, z });
    const loops = tsunamiBoundaryLoops(ring, 0);
    expect(loops).toHaveLength(2);
    const smoothed = tsunamiBoundaryLoops(ring, 2);
    expect(smoothed).toHaveLength(2);
    for (const lp of smoothed) expect(lp.length).toBeGreaterThanOrEqual(8);

    // Two diagonally touching tiles produce 2 non-crossing simple loops.
    const diag = tsunamiBoundaryLoops([{ x: 2, z: 2 }, { x: 3, z: 3 }], 0);
    expect(diag).toHaveLength(2);
    expect(tsunamiBoundaryLoops([])).toEqual([]);
  });

  it('tsunamiReticleAnchor sits offshore of the coastal entry tiles along -dir', () => {
    const w = mkWorld(coast());
    const plan = predictTsunami(w, 6.5, 16.5)!;
    const anchor = tsunamiReticleAnchor(plan);
    // Shoreline is at x = 4, dir = (+1, 0), so the reticle sits ~3.5 tiles seaward (x ~ 0.5).
    expect(anchor.cx).toBeCloseTo(0.5, 2);
    expect(anchor.cz).toBeCloseTo(16.5, 2);
  });
});

describe('Tsunami extinguishes fires in its path (#44)', () => {
  it('puts out house fires (emitting ruinCleared) and forest fires on hit tiles, sparing fires outside', () => {
    const w = mkWorld(coast());
    w.fires = [
      { id: 10, tribe: 0, x: 5.5, z: 16.5, level: 2, stage: 2, ticksLeft: 50, stageTicks: 100 }, // in path (house fire)
      { id: 11, tribe: 0, x: 6.5, z: 16.5, level: 0, stage: 1, ticksLeft: 50, stageTicks: 100 }, // in path (forest fire)
      { id: 12, tribe: 1, x: 20.5, z: 16.5, level: 3, stage: 2, ticksLeft: 50, stageTicks: 100 }, // outside reach
    ];
    w.mana[0] = POWER_COST.tsunami;
    expect(castPower(w, 0, 'tsunami', 6.5, 16.5, mulberry32(1))).toBe(true);
    const evs = runWave(w, mulberry32(2));
    expect(w.fires.map((f) => f.id)).toEqual([12]);
    const cleared = evs.filter((e) => e.kind === 'ruinCleared');
    expect(cleared).toHaveLength(1);
    expect(cleared[0]).toMatchObject({ kind: 'ruinCleared', id: 10, tribe: 0, level: 2 });
  });
});
