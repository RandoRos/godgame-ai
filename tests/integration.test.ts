import { describe, expect, it } from 'vitest';
import {
  GRID_SIZE, MIN_HOUSE_SPACING, POWER_COST, SCULPT_COST, createTerrain, createWorld, isWaterTile, mulberry32, queueAction, tickWorld,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';

function run(terrainSeed: number, worldSeed: number, ticks: number, each?: (w: WorldState, t: number) => void) {
  const terrain = createTerrain(GRID_SIZE, terrainSeed);
  const world = createWorld(terrain, worldSeed);
  const rng = mulberry32(worldSeed);
  for (let i = 0; i < ticks; i++) {
    tickWorld(world, rng);
    each?.(world, i);
  }
  return world;
}

const snapshot = (w: WorldState) =>
  JSON.stringify({
    tick: w.tick, walkers: w.walkers, houses: w.houses, mana: w.mana, swamps: w.swamps, actions: w.actions, events: w.events,
    stances: w.stances, banners: w.banners, winner: w.winner, bothTribesActive: w.bothTribesActive,
    heights: Array.from(w.terrain.heights),
    ecology: w.ecology && {
      forest: Array.from(w.ecology.forest), roads: Array.from(w.ecology.roads),
      flow: Array.from(w.ecology.flow), moisture: Array.from(w.ecology.moisture),
      flowDir: Array.from(w.ecology.flowDir), springs: w.ecology.springs,
      ecoVersion: w.ecology.ecoVersion, hydroVersion: w.ecology.hydroVersion,
    },
  });

function stepRuleHolds(t: Terrain): boolean {
  const n = t.size + 1;
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++)
      for (let dz = -1; dz <= 1; dz++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
          if (Math.abs(t.heights[z * n + x]! - t.heights[nz * n + nx]!) > 1) return false;
        }
  return true;
}

describe('integration (real terrain + world)', () => {
  it('is deterministic after 2000 ticks', () => {
    expect(snapshot(run(1, 1, 2000))).toBe(snapshot(run(1, 1, 2000)));
    expect(snapshot(run(3, 5, 2000))).toBe(snapshot(run(3, 5, 2000)));
    expect(snapshot(run(1, 1, 500))).not.toBe(snapshot(run(2, 1, 500)));
  });

  it('is deterministic through combat (stances, banners, fights, ecology) over a 10-minute game', () => {
    // The rival AI waits PACING.aiAttackGraceTicks (20 min) unless provoked, so the player orders an attack at
    // 2 min; that ends the grace period and the rival counter-attacks (first wave near tick 5300) within 6000 ticks.
    const provoke = (w: WorldState, t: number) => {
      if (t === 1200) queueAction(w, { kind: 'setStance', tribe: 0, stance: 'attack' });
    };
    let combatHits = 0, attackTicks = 0, bannerTicks = 0;
    const a = run(1, 1, 6000, (w, t) => {
      provoke(w, t);
      for (const e of w.events) if (e.kind === 'combatHit') combatHits++;
      w.events.length = 0;
      if (w.stances[1] === 'attack') attackTicks++;
      if (w.banners[1] !== null) bannerTicks++;
    });
    const b = run(1, 1, 6000, (w, t) => { provoke(w, t); w.events.length = 0; });
    expect(combatHits).toBeGreaterThan(0);
    expect(attackTicks).toBeGreaterThan(0);
    expect(bannerTicks).toBeGreaterThan(0);
    expect(snapshot(a)).toBe(snapshot(b));
  }, 60000);

  for (const [ts, ws] of [[1, 1], [2, 7], [42, 3]] as const) {
    it(`holds invariants over 3000 ticks (terrain ${ts}, world ${ws})`, () => {
      let prevMana: [number, number] = [0, 0];
      // Mana may only drop by the cost of power actions pending (queued before) the tick.
      let pendingSpend: [number, number] = [0, 0];
      const bad: string[] = [];
      const chk = (c: boolean, m: string) => { if (!c && bad.length < 5) bad.push(m); };
      const final = run(ts, ws, 3000, (w) => {
        const ids = new Set<number>();
        const n = w.terrain.size;
        for (const k of w.walkers) {
          const tx = Math.floor(k.x), tz = Math.floor(k.z);
          chk(Number.isFinite(k.x) && Number.isFinite(k.z) && Number.isFinite(k.strength), `walker NaN @${w.tick}`);
          const inb = tx >= 0 && tz >= 0 && tx < n && tz < n;
          chk(inb, `walker ${k.id} off grid @${w.tick}`);
          chk(inb && !isWaterTile(w.terrain, tx, tz), `walker ${k.id} on water @${w.tick}`);
          chk(!ids.has(k.id), `dup id ${k.id} @${w.tick}`);
          ids.add(k.id);
        }
        for (const h of w.houses) {
          const tx = Math.floor(h.x), tz = Math.floor(h.z);
          chk(tx >= 0 && tz >= 0 && tx < n && tz < n, `house ${h.id} off grid @${w.tick}`);
          chk(w.terrain.isFlat(tx, tz), `house ${h.id} not on flat land @${w.tick}`);
          chk(Number.isFinite(h.level), `house level NaN @${w.tick}`);
          chk(!ids.has(h.id), `dup id ${h.id} @${w.tick}`);
          ids.add(h.id);
        }
        for (let i = 0; i < w.houses.length; i++)
          for (let j = i + 1; j < w.houses.length; j++) {
            const a = w.houses[i]!, b = w.houses[j]!;
            const d = Math.max(Math.abs(Math.floor(a.x) - Math.floor(b.x)), Math.abs(Math.floor(a.z) - Math.floor(b.z)));
            chk(d >= MIN_HOUSE_SPACING, `houses ${a.id}/${b.id} too close (${d}) @${w.tick}`);
          }
        for (const t of [0, 1] as const) {
          chk(!Number.isNaN(w.mana[t]), `mana NaN @${w.tick}`);
          chk(w.mana[t] >= 0, `mana negative tribe ${t} @${w.tick}`);
          chk(w.mana[t] >= prevMana[t] - pendingSpend[t] - 1e-9, `mana decreased beyond power spend tribe ${t} @${w.tick}`);
        }
        prevMana = [w.mana[0], w.mana[1]];
        pendingSpend = [0, 0];
        for (const a of w.actions) {
          if (a.kind === 'power') pendingSpend[a.tribe] += POWER_COST[a.power];
          else if (a.kind === 'raise' || a.kind === 'lower') pendingSpend[a.tribe] += SCULPT_COST;
        }
      });
      expect(bad).toEqual([]);
      expect(final.tick).toBe(3000);
    });
  }

  it('both tribes build at least one house', () => {
    for (const [ts, ws] of [[1, 1], [2, 7], [42, 3]] as const) {
      const w = run(ts, ws, 3000);
      for (const t of [0, 1]) expect(w.houses.filter((h) => h.tribe === t).length, `tribe ${t} (seeds ${ts},${ws})`).toBeGreaterThan(0);
    }
  });

  it('keeps neighbor-step rule and stays NaN-free while the player raises/lowers tiles mid-run', () => {
    const rngEdit = mulberry32(99);
    const w = run(1, 1, 2000, (world, i) => {
      if (i % 5 === 0) {
        const x = Math.floor(rngEdit() * GRID_SIZE), z = Math.floor(rngEdit() * GRID_SIZE);
        queueAction(world, { kind: rngEdit() < 0.5 ? 'raise' : 'lower', tribe: 0, x, z });
        if (i % 100 === 0) expect(stepRuleHolds(world.terrain)).toBe(true);
      }
    });
    expect(stepRuleHolds(w.terrain)).toBe(true);
    for (const k of w.walkers) expect(Number.isFinite(k.x + k.z)).toBe(true);
    expect(Number.isNaN(w.mana[0] + w.mana[1])).toBe(false);
  });

  it('terrain edits at bounds / invalid input are safe', () => {
    const t = createTerrain(GRID_SIZE, 1);
    t.raise(-5, 3); t.lower(1000, 1000); t.raise(NaN, 2); t.lower(Infinity, 0);
    for (let i = 0; i < 40; i++) t.raise(32, 32);
    for (let i = 0; i < 60; i++) t.lower(0, 0);
    expect(stepRuleHolds(t)).toBe(true);
  });

  it('perf: 2000 ticks finish within a generous budget', () => {
    const t0 = performance.now();
    run(1, 1, 2000);
    expect(performance.now() - t0).toBeLessThan(10000);
  });
});
