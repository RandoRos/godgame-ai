import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  GRID_SIZE, PACING, addWalker, aiDominance, aiMayAttack, applyQueuedActions, attackTarget, createTerrain, createWorld,
  isProvoked, isRaider, isWaterTile, mulberry32, noteProvocation, queueAction, stepAI, stepPeople, tickWorld,
} from '../src/sim';
import type { PlayerAction, Terrain, WorldState } from '../src/sim';

const MIN = 600; // ticks per game minute at 1x
const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});
const isAttackOrder = (a: PlayerAction) => a.kind === 'setStance' && a.tribe === 1 && a.stance === 'attack';

/** A rival far stronger than the player: one player tent, a rival cottage and 12 rival walkers. */
function strongRival(): WorldState {
  const w = mkWorld(flat(32));
  w.houses.push({ id: 1, tribe: 0, x: 6.5, z: 6.5, level: 1 });
  w.houses.push({ id: 2, tribe: 1, x: 25.5, z: 25.5, level: 3 });
  for (let i = 0; i < 12; i++) addWalker(w, 1, 20 + (i % 4), 20 + Math.floor(i / 4), 2);
  return w;
}

describe('rival AI grace period and provocation', () => {
  it('launches no wave before aiAttackGraceTicks, even when far stronger, and does after it', () => {
    const w = strongRival();
    expect(aiDominance(w, 1)).toBeGreaterThanOrEqual(1);
    w.tick = PACING.aiAttackGraceTicks - 1;
    stepAI(w, 1, mulberry32(1), false, false);
    expect(w.actions.some(isAttackOrder)).toBe(false);
    w.actions = [];
    w.tick = PACING.aiAttackGraceTicks;
    stepAI(w, 1, mulberry32(1), false, false);
    expect(w.actions.some(isAttackOrder)).toBe(true);
  });

  it('a player attack order ends the grace period at once', () => {
    const w = strongRival();
    w.tick = 2 * MIN;
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'attack' });
    applyQueuedActions(w, mulberry32(1));
    expect(isProvoked(w, 1)).toBe(true);
    expect(isProvoked(w, 0)).toBe(false);
    stepAI(w, 1, mulberry32(1), false, false);
    const i = w.actions.findIndex(isAttackOrder);
    expect(i).toBeGreaterThan(0);
    expect(w.actions[i - 1]).toMatchObject({ kind: 'placeBanner', tribe: 1 }); // atomic banner + stance order
  });

  it('a player power counts as provocation only near rival houses (Flood always)', () => {
    const w = strongRival();
    w.mana[0] = 1000;
    queueAction(w, { kind: 'power', tribe: 0, power: 'swamp', x: 6, z: 12 }); // far from the rival cottage
    applyQueuedActions(w, mulberry32(1));
    expect(isProvoked(w, 1)).toBe(false);
    queueAction(w, { kind: 'power', tribe: 0, power: 'swamp', x: 25.5 - PACING.aiProvokeRadius, z: 25.5 });
    applyQueuedActions(w, mulberry32(1));
    expect(isProvoked(w, 1)).toBe(true);

    const f = strongRival();
    f.mana[0] = 1000;
    queueAction(f, { kind: 'power', tribe: 0, power: 'flood', x: 2, z: 2 });
    applyQueuedActions(f, mulberry32(1));
    expect(isProvoked(f, 1)).toBe(true);
  });

  it('burning a rival house provokes the rival', () => {
    const w = mkWorld(flat(24));
    w.stances = ['attack', 'settle']; // set directly: an attack order through the queue would provoke by itself
    w.houses.push({ id: 1, tribe: 1, x: 12.5, z: 12.5, level: 1 });
    w.houses.push({ id: 2, tribe: 1, x: 2.5, z: 2.5, level: 1 });
    addWalker(w, 0, 11, 12, 5);
    addWalker(w, 0, 13, 12, 5);
    const rng = mulberry32(4);
    for (let i = 0; i < 1200 && w.houses.some((h) => h.id === 1); i++) tickWorld(w, rng);
    expect(w.houses.some((h) => h.id === 1)).toBe(false);
    expect(w.houses.every((h) => h.tribe === 1)).toBe(true); // burnt, not taken over (#77)
    expect(isProvoked(w, 1)).toBe(true);
  });

  it('noteProvocation keeps the first tick', () => {
    const w = mkWorld(flat(8));
    w.tick = 5;
    noteProvocation(w, 1);
    w.tick = 9;
    noteProvocation(w, 1);
    expect(isProvoked(w, 1)).toBe(true);
    expect(aiMayAttack(w, 1)).toBe(true);
    expect(aiMayAttack(w, 0)).toBe(false);
  });
});

describe('rival AI attack waves scale with relative strength', () => {
  it('does not attack without clearly outnumbering the player', () => {
    const w = mkWorld(flat(32));
    w.tick = PACING.aiAttackGraceTicks;
    for (let i = 0; i < 12; i++) addWalker(w, 0, 4 + (i % 4), 4 + Math.floor(i / 4), 2); // 24 player people
    for (let i = 0; i < 12; i++) addWalker(w, 1, 20 + (i % 4), 20 + Math.floor(i / 4), 2); // 24 rival people
    expect(aiDominance(w, 1)).toBeLessThan(1);
    stepAI(w, 1, mulberry32(1), false, false);
    expect(w.actions.some(isAttackOrder)).toBe(false);
  });

  it('sends a partial wave: raiders are capped, the other walkers keep settling', () => {
    const w = mkWorld(flat(48));
    w.tick = PACING.aiAttackGraceTicks;
    w.houses.push({ id: 1, tribe: 0, x: 4.5, z: 4.5, level: 1 });
    for (let i = 0; i < 40; i++) addWalker(w, 1, 30 + (i % 8), 30 + Math.floor(i / 8), 2); // 80 rival people
    const rng = mulberry32(2);
    stepAI(w, 1, rng, false, false);
    tickWorld(w, rng);
    expect(w.stances[1]).toBe('attack');
    const raiders = w.walkers.filter((k) => k.tribe === 1 && isRaider(k));
    expect(raiders.length).toBeGreaterThan(0);
    expect(raiders.length).toBeLessThanOrEqual(PACING.aiWaveMaxRaiders);
    const raidStrength = raiders.reduce((s, k) => s + k.strength, 0);
    expect(raidStrength).toBeLessThan(PACING.musterShare[1] * 80 + 2);
    // Non-raiders settle during the wave, so rival houses appear on the rival's side.
    for (let i = 0; i < 300; i++) tickWorld(w, rng);
    expect(w.houses.some((h) => h.tribe === 1 && h.x > 20 && h.z > 20)).toBe(true);
  });

  it('returns to settling after aiWaveMaxTicks and waits out the cooldown before the next wave', () => {
    const w = strongRival();
    w.tick = PACING.aiAttackGraceTicks;
    const rng = mulberry32(3);
    stepAI(w, 1, rng, false, false);
    applyQueuedActions(w, rng);
    expect(w.stances[1]).toBe('attack');
    // Keep the raiders alive and dominance at 1 by pinning the populations, then step the AI only.
    const d = aiDominance(w, 1);
    const start = w.tick;
    let ended = -1;
    for (let t = start; t <= start + 10 * PACING.aiWaveMaxTicks && ended < 0; t += PACING.aiPeriod) {
      w.tick = t;
      for (const k of w.walkers) if (k.tribe === 1) (k as { raider?: boolean }).raider = true;
      stepAI(w, 1, rng, false, false);
      applyQueuedActions(w, rng);
      if (w.stances[1] === 'settle') ended = t;
    }
    expect(ended - start).toBeGreaterThanOrEqual(PACING.aiWaveMaxTicks);
    expect(ended - start).toBeLessThanOrEqual(PACING.aiWaveMaxTicks * d + PACING.aiPeriod);
    expect(w.banners[1]).toBeNull();
    expect(aiMayAttack(w, 1)).toBe(false);
    w.tick = ended + Math.round(PACING.aiWaveCooldownTicks / d);
    expect(aiMayAttack(w, 1)).toBe(true);
  });

  it('always plants the wave banner on land, so the atomic order is not dropped', () => {
    // Water everywhere except a land block x,z in 0..9 (rival) and an island at 20..23 (player).
    const t = fakeTerrain(32, (x, z) => ((x <= 10 && z <= 10) || (x >= 20 && x <= 24 && z >= 20 && z <= 24) ? 1 : 0));
    const w = mkWorld(t);
    w.houses.push({ id: 1, tribe: 1, x: 4.5, z: 4.5, level: 1 });
    addWalker(w, 0, 18, 21); // a player walker on water (about to drown) is the nearest target
    w.houses.push({ id: 2, tribe: 0, x: 22.5, z: 22.5, level: 1 });
    const target = attackTarget(w, 1)!;
    expect(isWaterTile(t, target[0], target[1])).toBe(false);
    w.houses.pop();
    const fallback = attackTarget(w, 1)!; // only the walker on water is left: nearest land tile instead
    expect(isWaterTile(t, fallback[0], fallback[1])).toBe(false);
    expect(Math.max(Math.abs(fallback[0] - 18), Math.abs(fallback[1] - 21))).toBeLessThanOrEqual(3);
  });
});

describe('a wave is a fixed draft, not a stream', () => {
  it('fallen raiders are not replaced: a wave drafts at most musterShare of its starting people and aiWaveMaxRaiders walkers', () => {
    const w = mkWorld(flat(48));
    w.stances = ['settle', 'attack'];
    w.houses.push({ id: 1, tribe: 0, x: 4.5, z: 4.5, level: 1 });
    // Rival: six full manors (12 people each) that keep mustering, and no walkers out.
    for (let i = 0; i < 6; i++) {
      const h = { id: 10 + i, tribe: 1 as const, x: 26.5 + 4 * (i % 3), z: 30.5 + 4 * Math.floor(i / 3), level: 4, pop: 12 };
      w.houses.push(h);
    }
    const start = 6 * 12;
    const rng = mulberry32(8);
    const drafted = new Map<number, number>();
    for (let i = 0; i < 4 * MIN; i++) {
      w.tick++;
      stepPeople(w, rng); // people only: no AI step, so the rival never ends its wave
      for (const k of w.walkers) if (k.tribe === 1 && isRaider(k) && !drafted.has(k.id)) drafted.set(k.id, k.strength);
      w.walkers = w.walkers.filter((k) => !(k.tribe === 1 && isRaider(k))); // every raider falls at once
    }
    const total = [...drafted.values()].reduce((a, b) => a + b, 0);
    expect(drafted.size).toBeGreaterThan(0);
    expect(drafted.size).toBeLessThanOrEqual(PACING.aiWaveMaxRaiders);
    expect(total).toBeLessThan(PACING.musterShare[1] * start + PACING.maxStrength);
  });

  it('the wave length is set by the dominance at launch, not by the player bleeding during the wave', () => {
    const w = mkWorld(flat(32));
    w.tick = PACING.aiAttackGraceTicks;
    for (let i = 0; i < 12; i++) addWalker(w, 0, 2 + (i % 4), 2 + Math.floor(i / 4), 2); // 24 player people
    for (let i = 0; i < 12; i++) addWalker(w, 1, 20 + (i % 4), 20 + Math.floor(i / 4), 3); // 36 rival people
    const d0 = aiDominance(w, 1);
    expect(d0).toBeGreaterThanOrEqual(1);
    expect(d0).toBeLessThan(PACING.aiMaxDominance);
    const rng = mulberry32(3);
    stepAI(w, 1, rng, false, false);
    applyQueuedActions(w, rng);
    expect(w.stances[1]).toBe('attack');
    w.walkers = w.walkers.filter((k) => k.tribe === 1 || k.id === w.walkers.find((p) => p.tribe === 0)!.id);
    expect(aiDominance(w, 1)).toBe(PACING.aiMaxDominance); // the player has all but collapsed
    const start = w.tick;
    let ended = -1;
    for (let t = start; t <= start + 10 * PACING.aiWaveMaxTicks && ended < 0; t += PACING.aiPeriod) {
      w.tick = t;
      for (const k of w.walkers) if (k.tribe === 1) (k as { raider?: boolean }).raider = true;
      stepAI(w, 1, rng, false, false);
      applyQueuedActions(w, rng);
      if (w.stances[1] === 'settle') ended = t;
    }
    expect(ended - start).toBeLessThanOrEqual(PACING.aiWaveMaxTicks * d0 + PACING.aiPeriod);
  });
});

describe('local auto-engage & defend stance (#48)', () => {
  /** No tile is flat on a checkerboard, so walkers wander and never settle. */
  const bumpy = () => fakeTerrain(16, (x, z) => 1 + ((x + z) & 1));

  // Settlers fight any enemy walker they meet; there is no diplomacy (the passive #56 rule was reverted).
  it('settlers of both tribes fight when they meet', () => {
    const w = mkWorld(bumpy());
    w.stances = ['settle', 'settle'];
    addWalker(w, 0, 6, 8, 4);
    addWalker(w, 1, 7, 8, 3); // adjacent
    const rng = mulberry32(6);
    let hits = 0;
    for (let i = 0; i < 600 && w.walkers.length === 2; i++) {
      tickWorld(w, rng);
      for (const e of w.events) if (e.kind === 'combatHit') hits++;
      w.events.length = 0;
    }
    expect(hits).toBeGreaterThan(0);
    expect(w.walkers.length).toBe(1);
  });

  it('a settler attacked by a walker under an Attack order stands and fights back', () => {
    const w = mkWorld(bumpy());
    w.stances = ['attack', 'settle']; // set directly: the player attacks, the rival settles
    const a = addWalker(w, 0, 6, 8, 3);
    const b = addWalker(w, 1, 9, 8, 3);
    const rng = mulberry32(6);
    let hits = 0, returned = 0, bMovedWhileAdjacent = false;
    for (let i = 0; i < 400 && w.walkers.includes(a) && w.walkers.includes(b); i++) {
      const adjacent = Math.abs(Math.floor(a.x) - Math.floor(b.x)) + Math.abs(Math.floor(a.z) - Math.floor(b.z)) <= 1;
      const bx = b.x, bz = b.z;
      tickWorld(w, rng);
      if (adjacent && (b.x !== bx || b.z !== bz)) bMovedWhileAdjacent = true;
      for (const e of w.events) if (e.kind === 'combatHit') { hits++; if (e.attackerTribe === 1) returned++; }
      w.events.length = 0;
    }
    expect(hits).toBeGreaterThan(0);
    expect(returned).toBeGreaterThan(0); // the settler lands blows too
    expect(bMovedWhileAdjacent).toBe(false);
    expect(w.walkers.length).toBe(1);
  });

  it('settlers raid an adjacent enemy house, but a lone one cannot burn it', () => {
    const run = (stance: 'settle' | 'attack') => {
      const w = mkWorld(flat(16));
      w.stances = [stance, 'settle'];
      w.houses.push({ id: 1, tribe: 1, x: 8.5, z: 8.5, level: 1 });
      const lone = addWalker(w, 0, 7, 8, PACING.maxStrength);
      const rng = mulberry32(5);
      let damaged = 0;
      for (let i = 0; i < 300; i++) {
        lone.strength = PACING.maxStrength;
        lone.x = 7.5; lone.z = 8.5; // pinned next to the house
        w.walkers = w.walkers.filter((k) => k === lone);
        w.houses = w.houses.filter((h) => h.id === 1);
        tickWorld(w, rng);
        for (const e of w.events) if (e.kind === 'houseDamaged' || e.kind === 'houseIgnited') damaged++;
        w.events.length = 0;
      }
      return { damaged, w };
    };
    for (const stance of ['settle', 'attack'] as const) {
      const r = run(stance);
      expect(r.damaged).toBeGreaterThan(0);
      expect(r.w.houses[0]?.tribe).toBe(1); // a lone raider cannot burn it below burnMinStrength
    }
  });

  it('a burn by a Defend squad on a contested border does not provoke the rival', () => {
    const w = mkWorld(flat(24));
    w.stances = ['gather', 'settle'];
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 12.5, level: 1 });
    w.houses.push({ id: 2, tribe: 1, x: 12.5, z: 12.5, level: 1 });
    w.houses.push({ id: 3, tribe: 1, x: 22.5, z: 22.5, level: 1 });
    const rng = mulberry32(4);
    for (let i = 0; i < 1500 && w.houses.some((h) => h.id === 2); i++) {
      w.walkers = w.walkers.filter((k) => k.tribe === 0);
      if (w.walkers.length === 0) { addWalker(w, 0, 11, 12, 5); addWalker(w, 0, 13, 12, 5); }
      for (const k of w.walkers) k.strength = 5;
      w.walkers[0]!.x = 11.5; w.walkers[0]!.z = 12.5;
      if (w.walkers[1]) { w.walkers[1].x = 13.5; w.walkers[1].z = 12.5; }
      tickWorld(w, rng);
    }
    expect(w.houses.some((h) => h.id === 2)).toBe(false);
    expect(w.fires?.some((f) => f.id === 2)).toBe(true);
    expect(isProvoked(w, 1)).toBe(false);
  });

  it('defend (gather) squads sally out to intercept approaching attackers and stay within defendLeashRadius', () => {
    const w = mkWorld(fakeTerrain(32, (x, z) => 1 + ((x + z) & 1)));
    w.stances = ['gather', 'settle'];
    w.banners[0] = { x: 10, z: 16 };
    // Bumpy land so the settling foe can't found a tent and keeps wandering into the defenders' range.
    // Defender starts at the Defend banner; enemy approaches within defendAggroRadius & defendLeashRadius.
    const def = addWalker(w, 0, 10, 16, 6);
    const foe = addWalker(w, 1, 16, 16, 2); // 6 tiles east (< defendAggroRadius=8, < defendLeashRadius=10)
    const rng = mulberry32(11);
    let hits = 0;
    for (let i = 0; i < 250 && w.walkers.includes(foe); i++) {
      tickWorld(w, rng);
      for (const e of w.events) if (e.kind === 'combatHit') hits++;
      w.events.length = 0;
    }
    expect(hits).toBeGreaterThan(0);
    expect(w.walkers.includes(foe)).toBe(false);
    expect(w.walkers.includes(def)).toBe(true);

    // Once the threat is gone, a distant enemy far outside defendLeashRadius is ignored and the defender regroups.
    const farFoe = addWalker(w, 1, 28, 16, 2);
    for (let i = 0; i < 160; i++) {
      farFoe.x = 28.5; farFoe.z = 16.5;
      tickWorld(w, rng);
      w.events.length = 0;
    }
    expect(Math.abs(Math.floor(def.x) - 10) + Math.abs(Math.floor(def.z) - 16)).toBeLessThanOrEqual(2);
  });

  it('recall home pulls distant walkers back to their home village without settling mid-map', () => {
    const w = mkWorld(flat(32));
    w.houses.push({ id: 1, tribe: 0, x: 6.5, z: 16.5, level: 3 });
    const far = addWalker(w, 0, 24, 16, 3);
    w.stances[0] = 'attack';
    w.banners[0] = { x: 26, z: 16 };
    const rng = mulberry32(8);
    // Issue Recall Home (clearBanner + setStance 'settle').
    queueAction(w, { kind: 'clearBanner', tribe: 0 });
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'settle' });
    for (let i = 0; i < 200; i++) tickWorld(w, rng);
    // Walker marched all the way back toward home (x=6) without founding a tent out at x=24.
    expect(w.houses.every((h) => h.x < 14)).toBe(true);
    expect(far.x).toBeLessThan(14);
  });

  it('expand banner sends pioneers to a new location to found a new village while home keeps growing', () => {
    const w = mkWorld(flat(32));
    // Populated home cottage at (6, 16) with 6 occupants (no wandering walkers yet).
    const home = { id: 1, tribe: 0 as const, x: 6.5, z: 16.5, level: 3, pop: 6, build: 0, decay: 0 };
    w.houses.push(home);
    queueAction(w, { kind: 'placeBanner', tribe: 0, x: 22, z: 16 });
    queueAction(w, { kind: 'setStance', tribe: 0, stance: 'settle' });
    const rng = mulberry32(14);
    for (let i = 0; i < 450; i++) tickWorld(w, rng);
    // Pioneers mustered from home, marched across to x=22 without settling mid-way, and founded a new house there.
    expect(w.houses.some((h) => h.id !== 1 && Math.abs(h.x - 22.5) + Math.abs(h.z - 16.5) <= PACING.expandSettleRadius + 1)).toBe(true);
    expect(home.pop).toBeGreaterThanOrEqual(2);
  });
});

describe('burning a house needs a siege', () => {
  it('a lone raider (even one that never tires) cannot burn a tent; a siege of burnMinStrength people can', () => {
    expect(PACING.burnMinStrength).toBeGreaterThan(PACING.maxStrength); // one walker is never a siege
    const lone = mkWorld(flat(16));
    lone.houses.push({ id: 1, tribe: 1, x: 8.5, z: 8.5, level: 1 });
    const raider = addWalker(lone, 0, 7, 8, PACING.maxStrength);
    lone.stances = ['attack', 'settle'];
    const rng = mulberry32(5);
    let damaged = 0;
    for (let i = 0; i < 600; i++) {
      raider.strength = PACING.maxStrength;
      raider.x = 7.5; raider.z = 8.5;
      lone.walkers = lone.walkers.filter((k) => k === raider); // no rival walkers released from the tent
      tickWorld(lone, rng);
      for (const e of lone.events) if (e.kind === 'houseDamaged') damaged++;
      lone.events.length = 0;
    }
    expect(damaged).toBeGreaterThan(0); // the raid happened...
    expect(lone.houses[0]!.tribe).toBe(1); // ...but the last defender held

    const siege = mkWorld(flat(16));
    siege.houses.push({ id: 1, tribe: 1, x: 8.5, z: 8.5, level: 1 });
    addWalker(siege, 0, 7, 8, PACING.maxStrength);
    addWalker(siege, 0, 9, 8, PACING.maxStrength);
    siege.stances = ['attack', 'settle'];
    const rng2 = mulberry32(5);
    for (let i = 0; i < 1200 && siege.houses.some((h) => h.id === 1); i++) tickWorld(siege, rng2);
    expect(siege.houses.some((h) => h.id === 1)).toBe(false);
    expect(siege.houses.some((h) => h.tribe === 0)).toBe(false); // burnt, not captured
  });
});

describe('default game pacing (main.ts seeds: terrain 1, world 1, tick rng 12345)', () => {
  // Active rival AI (#11): respects grace period, casts Swamp/Earthquake and launches waves,
  // gives a player comfortable opening time, and eventually defeats a completely AFK player.
  it('respects grace period, casts skills and waves actively, and defeats a completely passive player after mid-game', () => {
    const w = createWorld(createTerrain(GRID_SIZE, 1), 1);
    const rng = mulberry32(12345);
    let firstAttack = -1, burnedBeforeGrace = 0, aliveAt15 = false, aiPowers = 0;
    while (w.tick < 45 * MIN && w.winner === null) {
      tickWorld(w, rng);
      for (const e of w.events) {
        if (e.kind === 'houseIgnited' && e.tribe === 0 && w.tick < PACING.aiAttackGraceTicks) burnedBeforeGrace++;
        if (e.kind === 'powerCast' && e.tribe === 1) aiPowers++;
      }
      w.events.length = 0;
      if (firstAttack < 0 && w.stances[1] === 'attack') firstAttack = w.tick;
      if (w.tick === 15 * MIN) aliveAt15 = w.houses.some((h) => h.tribe === 0);
    }
    expect(aliveAt15).toBe(true);
    expect(firstAttack).toBeGreaterThanOrEqual(PACING.aiAttackGraceTicks);
    expect(burnedBeforeGrace).toBe(0);
    expect(aiPowers).toBeGreaterThanOrEqual(2);
    expect(w.winner).toBe(1);
  }, 60000);
});
