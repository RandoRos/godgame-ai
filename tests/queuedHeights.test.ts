import { describe, expect, it } from 'vitest';
import {
  applyQueuedActions, createQueuedHeights, createTerrain, createWorld, drainEvents, MAX_HEIGHT, mulberry32,
  POWER_COST, powerCooldownTicks, projectQueuedHeights, queueAction, SCULPT_COST, terrainOverHeights, tickWorld,
  tileCornerHeights,
} from '../src/sim';
import type { PlayerAction, PowerId, WorldState } from '../src/sim/types';
import { createInputController, HOLD_DELAY_MS, HOLD_REPEAT_MS, type RepeatTimers } from '../src/ui/brush';
import type { PickResult } from '../src/ui/picking';

/** A real world on a real terrain built from vertex heights `fn(x, z)` (must keep the step rule). */
function gridWorld(size: number, fn: (x: number, z: number) => number): WorldState {
  const n = size + 1;
  const h = new Float32Array(n * n);
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) h[z * n + x] = fn(x, z);
  const world = createWorld(terrainOverHeights(size, h));
  world.walkers.length = 0;
  return world;
}

const corners = (h: Float32Array, size: number, x: number, z: number) => {
  const n = size + 1;
  return [h[z * n + x], h[z * n + x + 1], h[(z + 1) * n + x], h[(z + 1) * n + x + 1]];
};

describe('terrainOverHeights', () => {
  it('raise/lower behave exactly like createTerrain (propagation and limits)', () => {
    const real = createTerrain(16, 3);
    const copy = terrainOverHeights(16, Float32Array.from(real.heights));
    const rng = mulberry32(9);
    for (let i = 0; i < 400; i++) {
      const x = Math.floor(rng() * 17), z = Math.floor(rng() * 17);
      if (rng() < 0.5) { real.raise(x, z); copy.raise(x, z); } else { real.lower(x, z); copy.lower(x, z); }
    }
    expect(Array.from(copy.heights)).toEqual(Array.from(real.heights));
    expect(copy.isFlat(3, 3)).toBe(real.isFlat(3, 3));
    expect(copy.heightAt(2.4, 7.6)).toBe(real.heightAt(2.4, 7.6));
  });

  it('rejects a height array of the wrong size', () => {
    expect(() => terrainOverHeights(4, new Float32Array(10))).toThrow();
  });
});

describe('projectQueuedHeights (#117 review)', () => {
  it('returns the live heights (no copy) when no terrain edit is queued', () => {
    const world = gridWorld(6, () => 2);
    expect(projectQueuedHeights(world)).toBe(world.terrain.heights);
    queueAction(world, { kind: 'setStance', tribe: 0, stance: 'gather' });
    expect(projectQueuedHeights(world)).toBe(world.terrain.heights);
  });

  it('applies queued edits in FIFO order without touching the world', () => {
    // Tile (1,1) corners [2,3,2,3]: raise then lower -> flat 2; lower then raise -> flat 3.
    const world = gridWorld(6, (x) => (x <= 1 ? 2 : 3));
    const before = Array.from(world.terrain.heights);
    const mana = [...world.mana];
    queueAction(world, { kind: 'raise', tribe: 0, x: 1, z: 1 });
    queueAction(world, { kind: 'lower', tribe: 0, x: 1, z: 1 });
    expect(corners(projectQueuedHeights(world), 6, 1, 1)).toEqual([2, 2, 2, 2]);
    world.actions.reverse();
    expect(corners(projectQueuedHeights(world), 6, 1, 1)).toEqual([3, 3, 3, 3]);
    expect(Array.from(world.terrain.heights)).toEqual(before);
    expect([...world.mana]).toEqual(mana);
    expect(world.actions).toHaveLength(2);
  });

  it('includes step-rule propagation and the height limits', () => {
    const world = gridWorld(6, () => 2);
    queueAction(world, { kind: 'raise', tribe: 0, x: 2, z: 2 });
    queueAction(world, { kind: 'raise', tribe: 0, x: 2, z: 2 });
    const h = projectQueuedHeights(world);
    expect(corners(h, 6, 2, 2)).toEqual([4, 4, 4, 4]);
    expect(corners(h, 6, 1, 2)).toEqual([3, 4, 3, 4]); // neighbour pushed up by propagation
    const top = gridWorld(4, () => MAX_HEIGHT);
    queueAction(top, { kind: 'raise', tribe: 0, x: 1, z: 1 });
    expect(Math.max(...projectQueuedHeights(top))).toBe(MAX_HEIGHT);
  });

  it('skips edits the sim refuses: out of mana, off-grid, enemy territory', () => {
    const world = gridWorld(12, () => 2);
    world.mana[0] = SCULPT_COST * 2;
    world.houses.push({ id: 1, tribe: 1, x: 9, z: 9, level: 1 });
    queueAction(world, { kind: 'raise', tribe: 0, x: 9, z: 9 }); // enemy house yard: refused, costs nothing
    queueAction(world, { kind: 'raise', tribe: 0, x: 20, z: 1 }); // off-grid
    queueAction(world, { kind: 'raise', tribe: 0, x: 1, z: 1 });
    queueAction(world, { kind: 'raise', tribe: 0, x: 3, z: 1 });
    queueAction(world, { kind: 'raise', tribe: 0, x: 5, z: 1 }); // mana gone
    const h = Float32Array.from(projectQueuedHeights(world));
    expect(corners(h, 12, 9, 9)).toEqual([2, 2, 2, 2]);
    expect(corners(h, 12, 1, 1)).toEqual([3, 3, 3, 3]);
    expect(corners(h, 12, 3, 1)).toEqual([3, 3, 3, 3]);
    expect(corners(h, 12, 5, 1)).toEqual([2, 2, 2, 2]);
    applyQueuedActions(world, mulberry32(1));
    expect(Array.from(world.terrain.heights)).toEqual(Array.from(h));
  });

  it('matches applyQueuedActions for random edit queues on played-in worlds (several seeds)', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const world = createWorld(createTerrain(32, seed), seed);
      const rng = mulberry32(seed);
      for (let i = 0; i < 400; i++) tickWorld(world, rng); // grow houses so territory matters
      world.actions.length = 0;
      world.mana[0] = 30; // run out part-way through the queue
      world.mana[1] = 200;
      const pick = mulberry32(seed * 7 + 1);
      const houses = world.houses;
      for (let i = 0; i < 80; i++) {
        // Half the edits near a house (territory checks), half anywhere.
        const hh = houses.length > 0 && pick() < 0.5 ? houses[Math.floor(pick() * houses.length)]! : null;
        const x = hh ? Math.floor(hh.x) + Math.floor(pick() * 9) - 4 : Math.floor(pick() * 32);
        const z = hh ? Math.floor(hh.z) + Math.floor(pick() * 9) - 4 : Math.floor(pick() * 32);
        const a: PlayerAction = { kind: pick() < 0.5 ? 'raise' : 'lower', tribe: pick() < 0.7 ? 0 : 1, x, z };
        queueAction(world, a);
      }
      const projected = Array.from(projectQueuedHeights(world));
      applyQueuedActions(world, rng);
      expect(Array.from(world.terrain.heights), `seed ${seed}`).toEqual(projected);
    }
  });
});

describe('createQueuedHeights (#117 review)', () => {
  it('reuses one scratch buffer and refreshes when the queue, tick or mana changes', () => {
    const world = gridWorld(6, () => 2);
    const q = createQueuedHeights();
    expect(q.heights(world)).toBe(world.terrain.heights);
    queueAction(world, { kind: 'raise', tribe: 0, x: 1, z: 1 });
    const a = q.heights(world);
    expect(a).not.toBe(world.terrain.heights);
    expect(q.cornerHeights(world, 1, 1)).toEqual([3, 3, 3, 3]);
    queueAction(world, { kind: 'raise', tribe: 0, x: 1, z: 1 });
    expect(q.heights(world)).toBe(a); // same buffer, new content
    expect(q.cornerHeights(world, 1, 1)).toEqual([4, 4, 4, 4]);
    world.mana[0] = 0; // mana change: both edits now refused
    expect(q.cornerHeights(world, 1, 1)).toEqual([2, 2, 2, 2]);
    world.mana[0] = 100;
    tickWorld(world, mulberry32(1)); // queue drained into the live terrain
    expect(q.heights(world)).toBe(world.terrain.heights);
    expect(q.cornerHeights(world, 1, 1)).toEqual(tileCornerHeights(world.terrain, 1, 1));
    expect(q.cornerHeights(world, 1, 1)).toEqual([4, 4, 4, 4]);
  });

  it('cornerHeights clamps off-grid corners like heightAt', () => {
    const world = gridWorld(4, (x, z) => (x + z > 6 ? 3 : 2));
    const q = createQueuedHeights();
    queueAction(world, { kind: 'raise', tribe: 0, x: 0, z: 0 });
    const t = terrainOverHeights(4, Float32Array.from(q.heights(world)));
    expect(q.cornerHeights(world, 3, 3)).toEqual(tileCornerHeights(t, 3, 3));
    expect(q.cornerHeights(world, 4, 4)).toEqual(tileCornerHeights(t, 4, 4));
  });
});

describe('paused mana & power projection (#135)', () => {
  function fakeClock() {
    let t = 0;
    let cb: (() => void) | null = null;
    const timers: RepeatTimers = {
      set(fn) { cb = fn; return 1; },
      clear() { cb = null; },
    };
    const advance = (ms: number, stepMs = 20) => {
      const end = t + ms;
      while (t < end) {
        t = Math.min(end, t + stepMs);
        cb?.();
      }
    };
    return { now: () => t, timers, advance };
  }

  it('held brush while paused stops once queued edits exhaust mana and drops zero actions on unpause', () => {
    const world = gridWorld(10, () => 2);
    world.mana[0] = SCULPT_COST * 3.5; // exact #135 repro: 3.5 mana covers 3 edits
    const q = createQueuedHeights();
    const clk = fakeClock();
    const hit: PickResult = { tile: { x: 4, z: 4 }, vertex: { x: 4, z: 4 }, point: { x: 4.5, z: 4.5 } };
    let pulses = 0;
    const ctl = createInputController({
      pick: () => hit,
      emit(a) { pulses++; queueAction(world, a); },
      powers: {
        selected: () => null,
        terrainMode: () => 'raise',
        canEdit: (x, z, op) => q.canEdit(world, 0, x, z, op).ok,
      },
      cornerHeights: (x, z) => q.cornerHeights(world, x, z),
      now: clk.now,
      timers: clk.timers,
    });

    ctl.down({ clientX: 50, clientY: 50, button: 0, shiftKey: false, ctrlKey: false, pointerId: 1 });
    clk.advance(HOLD_DELAY_MS + HOLD_REPEAT_MS * 15); // hold ~3.3 s while paused
    ctl.end(1);

    expect(pulses).toBe(3);
    expect(world.actions).toHaveLength(3);
    expect(q.mana(world, 0)).toBeCloseTo(SCULPT_COST * 0.5);
    expect(q.canEdit(world, 0, 4, 4, 'raise')).toEqual({ ok: false, reason: 'mana' });

    // Unpause: every queued action applies, zero dropped.
    drainEvents(world);
    applyQueuedActions(world, mulberry32(1));
    const edited = drainEvents(world).filter((e) => e.kind === 'tileEdited');
    expect(edited).toHaveLength(3);
    expect(world.mana[0]).toBeCloseTo(SCULPT_COST * 0.5);
    expect(q.mana(world, 0)).toBeCloseTo(SCULPT_COST * 0.5);
  });

  it('power casts while paused deduct projected mana and start projected cooldowns', () => {
    const world = gridWorld(12, () => 2);
    world.mana[0] = POWER_COST.earthquake + SCULPT_COST * 2;
    const q = createQueuedHeights();

    expect(q.canAffordPower(world, 0, 'earthquake')).toBe(true);
    queueAction(world, { kind: 'power', tribe: 0, power: 'earthquake', x: 5.5, z: 5.5 });

    // Remaining mana covers 2 sculpt edits, not a second earthquake.
    expect(q.mana(world, 0)).toBe(SCULPT_COST * 2);
    expect(q.canAffordPower(world, 0, 'earthquake')).toBe(false);
    expect(q.canEdit(world, 0, 2, 2, 'raise')).toEqual({ ok: true });
    queueAction(world, { kind: 'raise', tribe: 0, x: 2, z: 2 });
    queueAction(world, { kind: 'raise', tribe: 0, x: 2, z: 2 });
    expect(q.mana(world, 0)).toBe(0);
    expect(q.canEdit(world, 0, 2, 2, 'raise')).toEqual({ ok: false, reason: 'mana' });

    // Heights still return the live array when only powers are queued (no copy).
    const powerOnly = gridWorld(8, () => 2);
    powerOnly.mana[0] = POWER_COST.swamp;
    queueAction(powerOnly, { kind: 'power', tribe: 0, power: 'swamp', x: 4.5, z: 4.5 });
    expect(q.heights(powerOnly)).toBe(powerOnly.terrain.heights);
    expect(q.canAffordPower(powerOnly, 0, 'swamp')).toBe(false);
  });

  it('earthquake cooldown and tsunami coastal check work accurately while paused', () => {
    // Earthquake has a 600-tick cooldown: even with 2x mana, queuing one blocks a second while paused.
    const qWorld = gridWorld(12, () => 2);
    qWorld.mana[0] = POWER_COST.earthquake * 2;
    const q = createQueuedHeights();
    queueAction(qWorld, { kind: 'power', tribe: 0, power: 'earthquake', x: 5.5, z: 5.5 });
    const eqCd = powerCooldownTicks('earthquake');
    expect(eqCd).toBeGreaterThan(0);
    expect(q.mana(qWorld, 0)).toBe(POWER_COST.earthquake);
    expect(q.powerCooldownLeft(qWorld, 0, 'earthquake')).toBe(eqCd);
    expect(q.canAffordPower(qWorld, 0, 'earthquake')).toBe(false);

    // Inland tsunami target (no reachable sea) does not deduct mana.
    const inland = gridWorld(10, () => 2);
    inland.mana[0] = POWER_COST.tsunami;
    queueAction(inland, { kind: 'power', tribe: 0, power: 'tsunami', x: 5.5, z: 5.5 });
    expect(q.mana(inland, 0)).toBe(POWER_COST.tsunami);

    // Valid coastal tsunami deducts mana and blocks a second click while paused.
    const coast = gridWorld(14, (x) => (x <= 3 ? 0 : x === 4 ? 1 : 2));
    coast.mana[0] = POWER_COST.tsunami;
    queueAction(coast, { kind: 'power', tribe: 0, power: 'tsunami', x: 5.5, z: 7.5 });
    expect(q.mana(coast, 0)).toBe(0);
    expect(q.canAffordPower(coast, 0, 'tsunami')).toBe(false);

    let casts = 0;
    let selected: PowerId | null = 'tsunami';
    const ctl = createInputController({
      pick: () => ({ tile: { x: 5, z: 7 }, vertex: { x: 5, z: 7 }, point: { x: 5.5, z: 7.5 } }),
      emit(a) { casts++; queueAction(coast, a); },
      powers: {
        selected: () => selected,
        affordable: (id) => q.canAffordPower(coast, 0, id),
      },
    });
    ctl.down({ clientX: 50, clientY: 50, button: 0, shiftKey: false, ctrlKey: false, pointerId: 2 });
    ctl.end(2);
    expect(casts).toBe(0);
    selected = null;
  });

  it('no-op edits at MAX_HEIGHT do not consume projected mana', () => {
    const world = gridWorld(6, () => MAX_HEIGHT);
    world.mana[0] = SCULPT_COST;
    const q = createQueuedHeights();
    queueAction(world, { kind: 'raise', tribe: 0, x: 2, z: 2 });
    expect(q.mana(world, 0)).toBe(SCULPT_COST);
    expect(q.canEdit(world, 0, 2, 2, 'lower')).toEqual({ ok: true });
  });
});
