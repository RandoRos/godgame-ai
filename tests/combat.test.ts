import { describe, expect, it } from 'vitest';
import {
  AI_MANA_SPARE_FACTOR, MAX_MANA, PACING, POWER_COST, addWalker, aiMayCastEarthquake, applyAction,
  combatPower, createTerrain, drainEvents, isRaider, mulberry32, queueAction, stepAI, tickWorld,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';
import { actionFor, actionsFor, decideInputMode } from '../src/ui/inputLogic';
import { fakeTerrain, flat } from './helpers/fakeTerrain';

const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});

describe('combatPower & high ground', () => {
  it('applies high-ground bonus (+25%/level up to +50%) and clamps downhill penalty at -25%', () => {
    expect(combatPower(4, 0)).toBe(4);
    expect(combatPower(4, 1)).toBeCloseTo(5);
    expect(combatPower(4, 2)).toBeCloseTo(6);
    expect(combatPower(4, 5)).toBeCloseTo(6); // capped at +50%
    expect(combatPower(4, -1)).toBeCloseTo(3);
    expect(combatPower(4, -5)).toBeCloseTo(3); // clamped at -25%
  });

  it('uphill fighters win significantly more duels than downhill fighters', () => {
    // Left half height 4, right half height 1 (adjacent at x=7 vs x=8).
    const t = fakeTerrain(16, (x) => (x <= 7 ? 4 : 1));
    let uphillWins = 0;
    const trials = 60;
    for (let s = 1; s <= trials; s++) {
      const w = mkWorld(t);
      w.stances = ['attack', 'attack'];
      addWalker(w, 0, 7, 8, 3); // uphill
      addWalker(w, 1, 8, 8, 3); // downhill
      const rng = mulberry32(s * 97);
      for (let i = 0; i < 200 && w.winner === null; i++) tickWorld(w, rng);
      if (w.winner === 0) uphillWins++;
    }
    expect(uphillWins).toBeGreaterThan(trials * 0.65);
  });
});

describe('walker combat & house burning', () => {
  it('adjacent enemy walkers fight, emit combatHit and walkerDied(combat), and end with a winner', () => {
    const w = mkWorld(flat(16));
    w.stances = ['attack', 'attack'];
    addWalker(w, 0, 8, 8, 5);
    addWalker(w, 1, 9, 8, 2);
    const rng = mulberry32(1);
    const evs = [];
    for (let i = 0; i < 150 && w.winner === null; i++) {
      tickWorld(w, rng);
      evs.push(...drainEvents(w));
    }
    expect(evs.some((e) => e.kind === 'combatHit')).toBe(true);
    expect(evs.some((e) => e.kind === 'walkerDied' && e.cause === 'combat')).toBe(true);
    expect(w.winner).not.toBeNull();
    expect(evs.some((e) => e.kind === 'gameOver' && e.winner === w.winner)).toBe(true);
  });

  it('attacking walkers march toward an enemy house, damage it, and burn it', () => {
    const w = mkWorld(flat(24));
    w.stances = ['attack', 'settle'];
    w.houses.push({ id: 1, tribe: 1, x: 14.5, z: 12.5, level: 1 }); // enemy tent
    addWalker(w, 0, 9, 12, 5);
    addWalker(w, 0, 9, 13, 5);
    const rng = mulberry32(7);
    let burnt = false;
    for (let i = 0; i < 600 && !burnt; i++) {
      tickWorld(w, rng);
      for (const e of drainEvents(w)) {
        if (e.kind === 'houseIgnited' && e.id === 1 && e.tribe === 1 && e.byTribe === 0) burnt = true;
      }
    }
    expect(burnt).toBe(true);
    expect(w.houses.length).toBe(0); // burnt down, not taken over (#77)
    expect(w.winner).toBe(0);
  });
});

describe('stances, banners & input', () => {
  it('gather stance prevents settling and rallies walkers toward the banner to merge', () => {
    const w = mkWorld(flat(24));
    expect(applyAction(w, { kind: 'setStance', tribe: 0, stance: 'gather' }, mulberry32(1))).toBe(true);
    expect(applyAction(w, { kind: 'placeBanner', tribe: 0, x: 14, z: 12 }, mulberry32(1))).toBe(true);
    expect(w.banners[0]).toEqual({ x: 14, z: 12 });
    const startX = 8;
    for (let i = 0; i < 4; i++) addWalker(w, 0, startX, 12, 1);
    const rng = mulberry32(4);
    for (let i = 0; i < 200; i++) tickWorld(w, rng);
    // No houses built while gathering.
    expect(w.houses.length).toBe(0);
    // Walkers moved closer to the banner at x=14 and merged.
    const avgX = w.walkers.reduce((s, k) => s + k.x, 0) / w.walkers.length;
    expect(avgX).toBeGreaterThan(startX + 3);
    expect(w.walkers.length).toBeLessThan(4);
  });

  it('rejects banners on water and clears banners if their tile becomes flooded', () => {
    const t = createTerrain(16, 1);
    t.heights.fill(1);
    const w = mkWorld(t);
    const rng = mulberry32(1);
    expect(applyAction(w, { kind: 'placeBanner', tribe: 0, x: 8, z: 8 }, rng)).toBe(true);
    expect(w.banners[0]).toEqual({ x: 8, z: 8 });
    // Flood the map so (8,8) becomes water.
    t.heights.fill(-1);
    tickWorld(w, rng);
    expect(w.banners[0]).toBeNull();
    expect(drainEvents(w).some((e) => e.kind === 'bannerCleared' && e.tribe === 0)).toBe(true);
    // Placing on water is rejected.
    expect(applyAction(w, { kind: 'placeBanner', tribe: 0, x: 8, z: 8 }, rng)).toBe(false);
  });

  it('applies an order (placeBanner + setStance) atomically: a water target changes neither', () => {
    // Left half land (height 1), right half sea (height -1).
    const t = fakeTerrain(16, (x) => (x <= 7 ? 1 : -1));
    const w = mkWorld(t);
    const rng = mulberry32(1);
    const water = { tile: { x: 12, z: 8 } };
    const mode = { kind: 'order' as const, stance: 'attack' as const };
    const pick = { vertex: water.tile, tile: water.tile, point: { x: 12.5, z: 8.5 } };
    for (const a of actionsFor(mode, pick)) queueAction(w, a);
    tickWorld(w, rng);
    expect(w.stances[0]).toBe('settle');
    expect(w.banners[0]).toBeNull();
    expect(drainEvents(w).some((e) => e.kind === 'stanceChanged' || e.kind === 'bannerPlaced')).toBe(false);

    // Same pair queued stance-first is also atomic.
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'gather' });
    queueAction(w, { kind: 'placeBanner', tribe: 0, x: 12, z: 8 });
    tickWorld(w, rng);
    expect(w.stances[0]).toBe('settle');
    expect(w.banners[0]).toBeNull();

    // A valid land target applies both, in FIFO event order.
    for (const a of actionsFor(mode, { ...pick, tile: { x: 3, z: 8 } })) queueAction(w, a);
    tickWorld(w, rng);
    expect(w.stances[0]).toBe('attack');
    expect(w.banners[0]).toEqual({ x: 3, z: 8 });
    const kinds = drainEvents(w).map((e) => e.kind).filter((k) => k === 'bannerPlaced' || k === 'stanceChanged');
    expect(kinds).toEqual(['bannerPlaced', 'stanceChanged']);

    // A lone setStance (no banner in the pair) still applies.
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'gather' });
    tickWorld(w, rng);
    expect(w.stances[0]).toBe('gather');
  });

  it('decideInputMode and actionsFor emit both placeBanner and setStance for RTS click orders', () => {
    const mode = decideInputMode({ button: 0, shiftKey: false, ctrlKey: false }, null, 'raise', 'attack');
    expect(mode).toEqual({ kind: 'order', stance: 'attack' });
    const pick = { vertex: { x: 5, z: 6 }, tile: { x: 5, z: 6 }, point: { x: 5.4, z: 6.2 } };
    expect(actionFor(mode!, pick)).toEqual({ kind: 'placeBanner', tribe: 0, x: 5, z: 6 });
    expect(actionsFor(mode!, pick)).toEqual([
      { kind: 'placeBanner', tribe: 0, x: 5, z: 6 },
      { kind: 'setStance', tribe: 0, stance: 'attack' },
    ]);
  });

  it('attack banner guides walkers to the clicked area and populated houses muster fighters', () => {
    const w = mkWorld(flat(32));
    // Give tribe 0 a populated cottage (pop 5) and place an enemy far away so banner guides initial march.
    const h = { id: 1, tribe: 0 as const, x: 6.5, z: 6.5, level: 3, pop: 5, build: 0, decay: 0 };
    w.houses.push(h);
    w.houses.push({ id: 2, tribe: 1, x: 26.5, z: 26.5, level: 1 });
    queueAction(w, { kind: 'placeBanner', tribe: 0, x: 16, z: 6 });
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'attack' });
    const rng = mulberry32(9);
    for (let i = 0; i < 220; i++) tickWorld(w, rng);
    // House mustered fighters (while keeping >= 1 caretaker at home) and they marched toward banner at x=16.
    expect(w.walkers.some((k) => k.tribe === 0 && k.x > 11)).toBe(true);
    expect((w.houses[0] as typeof h).pop).toBeGreaterThanOrEqual(1);
  });

  it('rival AI plants a visible red war banner when launching an attack wave and clears it on retreat', () => {
    const w = mkWorld(flat(32));
    w.tick = PACING.aiAttackGraceTicks;
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 2 });
    w.houses.push({ id: 2, tribe: 1, x: 24.5, z: 24.5, level: 2 });
    for (let i = 0; i < PACING.aiAttackMinWalkers; i++) addWalker(w, 1, 22, 22, 1);
    const rng = mulberry32(3);
    stepAI(w, 1, rng, false, false);
    expect(w.actions.some((a) => a.kind === 'placeBanner' && a.tribe === 1)).toBe(true);
    expect(w.actions.some((a) => a.kind === 'setStance' && a.tribe === 1 && a.stance === 'attack')).toBe(true);
    // Apply actions, then reduce AI walkers below retreat threshold -> AI clears banner and returns to settle.
    tickWorld(w, rng);
    expect(w.banners[1]).not.toBeNull();
    expect(w.stances[1]).toBe('attack');
    // Raiders are mustered from the rival's walkers; once the wave is two AI steps old and has at most
    // aiRetreatWalkers raiders left, it ends.
    expect(w.walkers.filter((k) => k.tribe === 1 && isRaider(k)).length).toBeGreaterThan(0);
    w.walkers = w.walkers.filter((k) => k.tribe !== 1).slice(0, 1);
    w.tick += 2 * PACING.aiPeriod;
    stepAI(w, 1, rng, false, false);
    expect(w.actions.some((a) => a.kind === 'clearBanner' && a.tribe === 1)).toBe(true);
    expect(w.actions.some((a) => a.kind === 'setStance' && a.tribe === 1 && a.stance === 'settle')).toBe(true);
  });
});

describe('calmer mana cap & staggered AI earthquake grace', () => {
  it('caps mana at MAX_MANA', () => {
    const w = mkWorld(flat(16));
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 5 });
    w.mana[0] = MAX_MANA - PACING.manaPerPop * 0.5;
    tickWorld(w, mulberry32(1));
    expect(w.mana[0]).toBe(MAX_MANA);
  });

  it('AI does not cast Earthquake before PACING.aiEarthquakeGraceTicks (uses Swamp only)', () => {
    expect(aiMayCastEarthquake(PACING.aiPowerGraceTicks)).toBe(false);
    expect(aiMayCastEarthquake(PACING.aiEarthquakeGraceTicks - 1)).toBe(false);
    expect(aiMayCastEarthquake(PACING.aiEarthquakeGraceTicks)).toBe(true);

    const w = mkWorld(flat(32));
    w.houses.push({ id: 1, tribe: 1, x: 2.5, z: 2.5, level: 1 });
    w.houses.push({ id: 2, tribe: 0, x: 20.5, z: 20.5, level: 3 });
    w.mana[1] = POWER_COST.earthquake * AI_MANA_SPARE_FACTOR * 2;
    const rng = mulberry32(5);
    const cast: string[] = [];
    for (let i = 0; i < 60; i++) {
      w.actions = [];
      stepAI(w, 1, rng, true, false); // allowPower=true, allowEarthquake=false
      for (const a of w.actions) if (a.kind === 'power') cast.push(a.power);
    }
    expect(cast.length).toBeGreaterThan(0);
    expect(cast.every((p) => p === 'swamp')).toBe(true);
  });

  it('single-tribe worlds never falsely trigger gameOver', () => {
    const w = mkWorld(flat(16));
    addWalker(w, 0, 8, 8);
    const rng = mulberry32(1);
    for (let i = 0; i < 50; i++) tickWorld(w, rng);
    expect(w.winner).toBeNull();
  });

  it('queues stance & banner actions through tickWorld cleanly', () => {
    const w = mkWorld(flat(16));
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'attack' });
    queueAction(w, { kind: 'placeBanner', tribe: 0, x: 4, z: 4 });
    tickWorld(w, mulberry32(1));
    expect(w.stances[0]).toBe('attack');
    expect(w.banners[0]).toEqual({ x: 4, z: 4 });
    queueAction(w, { kind: 'clearBanner', tribe: 0 });
    tickWorld(w, mulberry32(2));
    expect(w.banners[0]).toBeNull();
  });
});
