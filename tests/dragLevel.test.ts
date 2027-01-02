import { describe, expect, it } from 'vitest';
import type { PlayerAction, WorldState } from '../src/sim/types';
import {
  applyQueuedActions, canEditTile, createQueuedHeights, createWorld, lowerTile, mulberry32, projectQueuedHeights, queueAction,
  raiseTile, SCULPT_COST, terrainOverHeights, tileCornerHeights,
} from '../src/sim';
import { brushModeOf } from '../src/ui/brushFeedback';
import { createInputController, HOLD_DELAY_MS, HOLD_REPEAT_MS, type RepeatTimers } from '../src/ui/brush';
import { MAX_HEIGHT, MIN_HEIGHT } from '../src/sim/terrain';
import { levelStepOp, levelTarget, type TerrainMode, type TileCorners } from '../src/ui/inputLogic';
import type { PickResult, ScreenPos } from '../src/ui/picking';
import { fakeTerrain } from './helpers/fakeTerrain';

/** Pixels per tile in the fake pick, so drags clear the pointer dead-zone. */
const PX = 10;
const at = (tx: number, tz = 0): ScreenPos => ({ clientX: tx * PX + 5, clientY: tz * PX + 5 });

type Op = 'raise' | 'lower';

/**
 * Drives the controller against a corner model. `apply` decides what an emitted edit does to the model
 * (immediately, like a tick that already ran, or not at all, like a still-queued action).
 */
function harness(opts: {
  corners: (x: number, z: number) => TileCorners;
  apply?: (a: PlayerAction) => void;
  terrain?: TerrainMode;
  canEdit?: (x: number, z: number, op: Op) => boolean;
}) {
  const live = new Map<number, () => void>();
  let next = 1;
  const timers: RepeatTimers = {
    set: (fn) => { live.set(next, fn); return next++; },
    clear: (h) => { live.delete(h as number); },
  };
  let now = 0;
  const emitted: PlayerAction[] = [];
  const pick = (p: ScreenPos): PickResult => {
    const tile = { x: Math.floor(p.clientX / PX), z: Math.floor(p.clientY / PX) };
    return { vertex: tile, tile, point: { x: tile.x + 0.5, z: tile.z + 0.5 } };
  };
  const ctl = createInputController({
    pick,
    emit: (a) => { emitted.push(a); opts.apply?.(a); },
    now: () => now,
    timers,
    cornerHeights: opts.corners,
    powers: {
      selected: () => null,
      terrainMode: () => (opts.terrain === undefined ? 'raise' : opts.terrain),
      canEdit: opts.canEdit,
    },
  });
  const hold = (ms: number) => { for (let i = 0; i < ms; i += 10) { now += 10; live.forEach((f) => f()); } };
  const down = (p: ScreenPos, mods: { shiftKey?: boolean; ctrlKey?: boolean } = {}) =>
    ctl.down({ ...p, pointerId: 1, button: 0, shiftKey: mods.shiftKey ?? false, ctrlKey: mods.ctrlKey ?? false });
  const ops = () => emitted.map((a) => `${a.kind}@${(a as { x: number }).x},${(a as { z: number }).z}`);
  return { ctl, emitted, hold, down, ops, live };
}

/** Fake terrain (no propagation) where emitted edits apply at once through the sim's tile edit rule. */
function terrainHarness(fn: (x: number, z: number) => number, terrain: TerrainMode = 'raise') {
  const t = fakeTerrain(8, fn);
  const h = harness({
    terrain,
    corners: (x, z) => tileCornerHeights(t, x, z),
    apply: (a) => {
      if (a.kind === 'raise') raiseTile(t, a.x, a.z);
      else if (a.kind === 'lower') lowerTile(t, a.x, a.z);
    },
  });
  return { ...h, t };
}

/** One tile step on an isolated corner model (raiseTile/lowerTile without propagation). */
function modelStep(corners: TileCorners, op: Op): number[] {
  const pick = op === 'raise' ? Math.min(...corners) : Math.max(...corners);
  return corners.map((h) => (h === pick ? h + (op === 'raise' ? 1 : -1) : h));
}

/** Enough hold time for `steps` steps on one tile (the entry step plus steps-1 repeats), plus slack. */
const holdFor = (steps: number) => HOLD_DELAY_MS + HOLD_REPEAT_MS * Math.max(0, steps - 2) + 50;

describe('drag-to-level pure rules (#117)', () => {
  it('levelTarget uses the highest corner for raise and the lowest for lower', () => {
    expect(levelTarget([3, 3, 3, 3], 'raise')).toBe(3);
    expect(levelTarget([2, 3, 2, 3], 'raise')).toBe(3);
    expect(levelTarget([2, 3, 2, 3], 'lower')).toBe(2);
  });
  it('levelStepOp raises below, lowers above, and stops at the target', () => {
    expect(levelStepOp([2, 3, 3, 3], 3)).toBe('raise');
    expect(levelStepOp([3, 4, 3, 3], 3)).toBe('lower');
    expect(levelStepOp([2, 4, 3, 3], 3)).toBe('raise'); // below wins first, then lower
    expect(levelStepOp([3, 3, 3, 3], 3)).toBeNull();
  });
  it('levelTarget clamps to the height limits, so a drag never targets an unreachable level', () => {
    expect(levelTarget([MAX_HEIGHT + 1, MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT], 'raise')).toBe(MAX_HEIGHT);
    expect(levelTarget([MIN_HEIGHT - 1, MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT], 'lower')).toBe(MIN_HEIGHT);
  });
});

describe('createInputController drag-to-level (#117)', () => {
  it('a single click still emits exactly one edit', () => {
    const s = terrainHarness(() => 2);
    s.down(at(2));
    s.hold(150);
    s.ctl.end(1);
    s.hold(1000);
    expect(s.ops()).toEqual(['raise@2,0']);
  });

  it('holding on the first tile repeats the armed op', () => {
    const s = terrainHarness(() => 2);
    s.down(at(2));
    s.hold(HOLD_DELAY_MS + HOLD_REPEAT_MS);
    expect(s.ops()).toEqual(['raise@2,0', 'raise@2,0', 'raise@2,0']);
    expect(tileCornerHeights(s.t, 2, 0)).toEqual([5, 5, 5, 5]);
  });

  it('a drag raises a downhill slope to the first tile height and no further', () => {
    // Slope down along x: vertex heights 5, 4, 3, 2, 1, 1, ...
    const s = terrainHarness((x) => Math.max(1, 5 - x));
    s.down(at(0)); // tile 0 corners 5,4 -> raise lifts the low side to 5: flat at 5
    expect(tileCornerHeights(s.t, 0, 0)).toEqual([5, 5, 5, 5]);
    for (let x = 1; x <= 4; x++) {
      s.ctl.move(at(x));
      s.hold(holdFor(5)); // hold long enough to reach the target, then keep holding
    }
    s.ctl.end(1);
    for (let x = 0; x <= 4; x++) expect(tileCornerHeights(s.t, x, 0)).toEqual([5, 5, 5, 5]);
    expect(s.emitted.every((a) => a.kind === 'raise')).toBe(true);
    // Vertex x+1 climbs from max(1, 4 - x) to 5, one level per step.
    const steps = [1, 2, 3, 4, 4].reduce((a, b) => a + b, 0);
    expect(s.emitted).toHaveLength(steps);
  });

  it('each tile entered gets only one step per entry', () => {
    const s = terrainHarness((x) => Math.max(1, 5 - x));
    s.down(at(0));
    s.ctl.move(at(1));
    s.ctl.move(at(2));
    s.ctl.move(at(3));
    s.ctl.end(1);
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0', 'raise@2,0', 'raise@3,0']);
  });

  it('a tile already at the target gets no edit, even when held', () => {
    // Tile 0 corners 2,3 -> raise makes it flat at 3; tile 1 is already flat at 3.
    const s = terrainHarness((x) => (x === 0 ? 2 : 3));
    s.down(at(0));
    s.ctl.move(at(1));
    s.hold(2000);
    s.ctl.move(at(2));
    s.hold(2000);
    expect(s.ops()).toEqual(['raise@0,0']);
  });

  it('a lower-mode drag lowers an uphill slope to the first tile height', () => {
    // Slope up along x: vertex heights 1, 2, 3, 4, 4, ...
    const s = terrainHarness((x) => Math.min(4, 1 + x), 'lower');
    s.down(at(0)); // tile 0 corners 1,2 -> lower drops the high side: flat at 1
    for (let x = 1; x <= 3; x++) {
      s.ctl.move(at(x));
      s.hold(holdFor(4));
    }
    for (let x = 0; x <= 3; x++) expect(tileCornerHeights(s.t, x, 0)).toEqual([1, 1, 1, 1]);
    expect(s.emitted.every((a) => a.kind === 'lower')).toBe(true);
  });

  it('levels in both directions: a raise drag lowers tiles above the target', () => {
    // Tile 0 flat at 2 (raised to 3 by the click), tile 2 sits on a 5-high bump.
    const s = terrainHarness((x) => (x >= 3 && x <= 4 ? 5 : x === 2 || x === 5 ? 4 : 2));
    s.down(at(0));
    s.ctl.move(at(1)); s.hold(holdFor(3));
    s.ctl.move(at(2)); s.hold(holdFor(3));
    s.ctl.move(at(3)); s.hold(holdFor(3));
    expect(s.emitted.some((a) => a.kind === 'lower')).toBe(true);
    for (let x = 0; x <= 3; x++) expect(tileCornerHeights(s.t, x, 0)).toEqual([3, 3, 3, 3]);
  });

  it('holding on a later tile stops once it reaches the target', () => {
    const s = terrainHarness((x) => (x <= 1 ? 4 : 1)); // tile 0 flat at 4, tile 1 corners 4,1
    s.down(at(0)); // -> 5
    s.ctl.move(at(1));
    s.hold(5000);
    const onTile1 = s.emitted.filter((a) => (a as { x: number }).x === 1);
    expect(tileCornerHeights(s.t, 1, 0)).toEqual([5, 5, 5, 5]);
    expect(onTile1).toHaveLength(4); // the click already lifted shared vertex x=1; x=2 climbs 1 -> 5
  });

  it('a straddling tile (corners above and below the target) converges and stops', () => {
    const model = new Map<string, number[]>([['0,0', [2, 3, 3, 3]], ['1,0', [2, 4, 3, 3]]]);
    const s = harness({
      corners: (x, z) => model.get(`${x},${z}`) ?? [0, 0, 0, 0],
      apply: (a) => {
        if (a.kind !== 'raise' && a.kind !== 'lower') return;
        const k = `${a.x},${a.z}`;
        model.set(k, modelStep(model.get(k)!, a.kind));
      },
    });
    s.down(at(0)); // [2,3,3,3] -> [3,3,3,3]
    s.ctl.move(at(1)); // target 3: raise the low corner first
    s.hold(3000);
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0', 'lower@1,0']);
    expect(model.get('1,0')).toEqual([3, 3, 3, 3]);
  });

  it('Shift/Ctrl inversion picks the target corner for the effective op', () => {
    // First tile [2,3,3,3] is refused, so its corners stay as they are when the target is captured.
    const run = (mods: { shiftKey?: boolean; ctrlKey?: boolean }) => {
      const s = harness({
        corners: (x) => (x === 0 ? [2, 3, 3, 3] : [3, 3, 3, 3]),
        canEdit: (x) => x !== 0,
      });
      s.down(at(0), mods);
      s.ctl.move(at(1));
      return s.ops();
    };
    expect(run({})).toEqual([]); // raise: target = highest corner 3, tile 1 already level
    expect(run({ shiftKey: true })).toEqual(['lower@1,0']); // lower: target = lowest corner 2
    expect(run({ ctrlKey: true })).toEqual(['lower@1,0']);
  });

  it('asks canEdit about the op that actually fires', () => {
    const asked: string[] = [];
    const run = (other: number) => {
      const model = new Map<number, number[]>([[0, [3, 3, 3, 3]]]);
      const s = harness({
        corners: (x) => model.get(x) ?? [other, other, other, other],
        apply: (a) => { if (a.kind === 'raise' || a.kind === 'lower') model.set(a.x, modelStep(model.get(a.x) ?? [other, other, other, other], a.kind)); },
        canEdit: (x, _z, op) => { asked.push(`${op}@${x}`); return true; },
      });
      asked.length = 0;
      s.down(at(0)); // raise: tile 0 -> 4, the target
      s.ctl.move(at(1));
      s.ctl.move(at(2));
      return s.ops();
    };
    expect(run(4)).toEqual(['raise@0,0']); // tiles 1, 2 already level at 4: nothing fires, canEdit not asked
    expect(asked).toEqual(['raise@0']);
    expect(run(5)).toEqual(['raise@0,0', 'lower@1,0', 'lower@2,0']); // above the target: raise mode fires lowers
    expect(asked).toEqual(['raise@0', 'lower@1', 'lower@2']);
  });

  it('re-entering a tile counts as entering a new tile', () => {
    const s = terrainHarness((x) => Math.max(1, 5 - x));
    s.down(at(0));
    s.ctl.move(at(1)); // vertex 1: 4 -> 5
    s.ctl.move(at(2)); // vertex 2: 3 -> 4
    s.ctl.move(at(1)); // tile 1 now corners 5,4: raise again
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0', 'raise@2,0', 'raise@1,0']);
  });

  it('without cornerHeights every tile in a drag gets the armed op (part 1 behaviour)', () => {
    const live = new Map<number, () => void>();
    const out: PlayerAction[] = [];
    const ctl = createInputController({
      pick: (p) => ({ vertex: { x: 0, z: 0 }, tile: { x: Math.floor(p.clientX / PX), z: 0 }, point: { x: 0, z: 0 } }),
      emit: (a) => out.push(a),
      now: () => 0,
      timers: { set: (fn) => { live.set(1, fn); return 1; }, clear: () => live.clear() },
      powers: { selected: () => null, terrainMode: () => 'raise' },
    });
    ctl.down({ ...at(0), pointerId: 1, button: 0, shiftKey: false, ctrlKey: false });
    ctl.move(at(1));
    ctl.move(at(2));
    expect(out.map((a) => a.kind)).toEqual(['raise', 'raise', 'raise']);
  });
});

/** A real world on a real terrain built from vertex heights `fn(x, z)` (must keep the step rule). */
function gridWorld(size: number, fn: (x: number, z: number) => number): WorldState {
  const n = size + 1;
  const h = new Float32Array(n * n);
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) h[z * n + x] = fn(x, z);
  const world = createWorld(terrainOverHeights(size, h));
  world.walkers.length = 0;
  return world;
}

/**
 * Drives the controller against a real world the way main.ts does: emits go to the action queue,
 * cornerHeights reads the projection of the queue, canEdit is the sim's check on the live world.
 * Nothing applies until the test calls `tick()` (applyQueuedActions), like a paused or slow sim.
 */
function worldHarness(world: WorldState, terrain: TerrainMode = 'raise') {
  const queued = createQueuedHeights();
  const h = harness({
    terrain,
    corners: (x, z) => queued.cornerHeights(world, x, z),
    apply: (a) => queueAction(world, a),
    canEdit: (x, z, op) => canEditTile(world, 0, x, z, op).ok,
  });
  const rng = mulberry32(1);
  const tick = () => {
    const mana = world.mana[0];
    world.events.length = 0;
    applyQueuedActions(world, rng);
    const edits = world.events.filter((e) => e.kind === 'tileEdited').length;
    return { spent: mana - world.mana[0], edits };
  };
  const corners = (x: number, z = 0) => tileCornerHeights(world.terrain, x, z);
  const maxHeight = () => Math.max(...world.terrain.heights);
  return { ...h, tick, corners, maxHeight };
}

describe('drag-to-level against the queued sim (#117 review)', () => {
  it('a fast drag onto an adjacent slope before the tick does not overshoot', () => {
    // Tile (0,0) flat at 2; tile (1,0) corners [2,3,2,3] shares its low edge with (0,0).
    const world = gridWorld(8, (x) => (x <= 1 ? 2 : 3));
    const s = worldHarness(world);
    s.down(at(0)); // queues raise@0,0, which will also flatten (1,0) at 3
    s.hold(40);
    s.ctl.move(at(1)); // target 3: (1,0) is level once the queue applies
    s.hold(40);
    expect(s.ops()).toEqual(['raise@0,0']);
    const { spent, edits } = s.tick();
    expect(s.corners(0)).toEqual([3, 3, 3, 3]);
    expect(s.corners(1)).toEqual([3, 3, 3, 3]);
    expect(s.maxHeight()).toBe(3);
    expect(edits).toBe(1);
    expect(spent).toBe(edits * SCULPT_COST);
  });

  it('holding on a sloped tile with no tick queues only the steps it needs', () => {
    // Tile 0 flat at 4, then a slope down to 1: tile 1 corners [4,3] ... needs several steps.
    const world = gridWorld(8, (x) => Math.max(1, x <= 1 ? 4 : 5 - x));
    const s = worldHarness(world);
    s.down(at(0)); // raise tile 0 -> 5 (queued)
    s.ctl.move(at(1));
    s.hold(5000); // paused: nothing applies while holding
    const steps = s.emitted.length;
    const { spent, edits } = s.tick();
    expect(s.corners(0)).toEqual([5, 5, 5, 5]);
    expect(s.corners(1)).toEqual([5, 5, 5, 5]);
    expect(s.maxHeight()).toBe(5);
    expect(edits).toBe(steps); // every queued step changed the terrain: none wasted
    expect(spent).toBe(steps * SCULPT_COST);
    s.hold(2000);
    expect(s.emitted).toHaveLength(steps); // still level after the tick: no more steps
  });

  it('a fast drag across several tiles before any tick levels them', () => {
    // Vertex heights along x: 2, 2, 3, 3, 2, 2 ... Raising tile 0 to 3 also levels tile 1; tile 2 is flat at 3.
    const world = gridWorld(8, (x) => (x === 2 || x === 3 ? 3 : 2));
    const s = worldHarness(world);
    s.down(at(0));
    s.ctl.move(at(1));
    s.ctl.move(at(2));
    s.ctl.move(at(3));
    expect(s.ops()).toEqual(['raise@0,0', 'raise@3,0']);
    const { spent, edits } = s.tick();
    for (let x = 0; x <= 3; x++) expect(s.corners(x)).toEqual([3, 3, 3, 3]);
    expect(s.maxHeight()).toBe(3);
    expect(edits).toBe(2);
    expect(spent).toBe(2 * SCULPT_COST);
  });

  it('a queued edit the sim will refuse (out of mana) is not projected as applied', () => {
    const world = gridWorld(8, () => 2);
    world.mana[0] = SCULPT_COST; // enough for exactly one edit
    const s = worldHarness(world);
    s.down(at(0)); // raise@0,0 (projected mana now 0)
    s.ctl.move(at(1)); // live mana still allows it, so canEdit passes and raise@1,0 is queued
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0']);
    const projected = Array.from(projectQueuedHeights(world));
    s.tick();
    expect(Array.from(world.terrain.heights)).toEqual(projected); // the sim refused raise@1,0 too
    expect(s.corners(1)).toEqual([3, 2, 3, 2]);
  });

  it('levelOp reports the levelling op for the hovered tile, level at the target, null otherwise', () => {
    // Vertex heights along x: 2, 2, 3, 2, 2 ... Tile 0 is raised to 3, which levels tile 1; tile 2 needs one raise.
    const world = gridWorld(8, (x) => (x <= 1 ? 2 : x === 2 ? 3 : 2));
    const s = worldHarness(world);
    expect(s.ctl.levelOp()).toBeNull();
    s.down(at(0));
    expect(s.ctl.levelOp()).toBeNull(); // first tile: the armed op applies
    s.ctl.move(at(1)); // corners [3,3] after the queued raise: level already, nothing fires
    expect(s.ctl.levelOp()).toBe('level');
    s.ctl.move(at(2)); // corners [3,2]: raise fired; projection now shows it level
    expect(s.ops()).toEqual(['raise@0,0', 'raise@2,0']);
    expect(s.ctl.levelOp()).toBe('level');
    s.ctl.end(1);
    expect(s.ctl.levelOp()).toBeNull();
    // A Raise drag onto a bump two levels above the target reports 'lower' until the queued steps level it.
    const bumpH = [2, 2, 3, 4, 5, 5, 4, 3, 2];
    const bump = gridWorld(8, (x) => bumpH[x]!);
    const q = worldHarness(bump);
    q.down(at(0)); // target 3
    q.ctl.move(at(4)); // tile 4 flat at 5: lower fires, projected 4, one more lower to go
    expect(q.ops()).toEqual(['raise@0,0', 'lower@4,0']);
    expect(q.ctl.levelOp()).toBe('lower');
    q.hold(HOLD_DELAY_MS + 10); // repeat: second lower queued
    expect(q.ops()).toEqual(['raise@0,0', 'lower@4,0', 'lower@4,0']);
    expect(q.ctl.levelOp()).toBe('level');
    q.tick();
    expect(q.corners(4)).toEqual([3, 3, 3, 3]);
  });
});

describe('hold polling on a level tile (#117 review, B3)', () => {
  it('waits HOLD_REPEAT_MS between checks instead of re-picking every poll', () => {
    let picks = 0;
    const live = new Map<number, () => void>();
    let now = 0;
    const ctl = createInputController({
      pick: (p) => {
        picks++;
        const tile = { x: Math.floor(p.clientX / PX), z: 0 };
        return { vertex: tile, tile, point: { x: tile.x + 0.5, z: 0.5 } };
      },
      emit: () => {},
      now: () => now,
      timers: { set: (fn) => { live.set(1, fn); return 1; }, clear: () => live.clear() },
      cornerHeights: () => [3, 3, 3, 3],
      powers: { selected: () => null, terrainMode: () => 'raise' },
    });
    ctl.down({ ...at(0), pointerId: 1, button: 0, shiftKey: false, ctrlKey: false });
    ctl.move(at(1)); // target 3, tile 1 level
    picks = 0;
    for (let i = 0; i < 100; i++) { now += 10; live.forEach((f) => f()); } // 1 s of 10 ms polls
    expect(picks).toBeLessThanOrEqual(Math.ceil(1000 / HOLD_REPEAT_MS));
    expect(picks).toBeGreaterThan(0); // still re-checked, so a landing queued edit is noticed
  });

  it('a level tile that becomes unlevel is stepped on the next check', () => {
    let h = [3, 3, 3, 3];
    const s = harness({ corners: (x) => (x === 0 ? [3, 3, 3, 3] : h) });
    s.down(at(0)); // armed raise; corners are static, so the target is 3
    s.ctl.move(at(1));
    expect(s.ops()).toEqual(['raise@0,0']);
    h = [2, 3, 3, 3]; // e.g. a propagated edit lowered a corner
    s.hold(HOLD_REPEAT_MS + 10);
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0']);
  });

  it('a canEdit refusal is still retried on the next poll (#116)', () => {
    let allow = false;
    const s = harness({ corners: (x) => (x === 0 ? [3, 3, 3, 3] : [2, 2, 2, 2]), canEdit: (x) => x === 0 || allow });
    s.down(at(0));
    s.ctl.move(at(1)); // refused
    expect(s.ops()).toEqual(['raise@0,0']);
    allow = true;
    s.hold(20); // two polls
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0']);
  });
});

describe('brushModeOf during a drag-to-level (#117 review, B2)', () => {
  const raiseArmed = { selected: () => null, terrainMode: () => 'raise' as const };
  it('shows the levelling op exactly (no Shift preview), or the idle column when level', () => {
    expect(brushModeOf(raiseArmed)).toEqual({ kind: 'raise', blocked: false });
    expect(brushModeOf(raiseArmed, false, null)).toEqual({ kind: 'raise', blocked: false });
    expect(brushModeOf(raiseArmed, false, 'lower')).toEqual({ kind: 'lower', blocked: false, exact: true });
    expect(brushModeOf(raiseArmed, true, 'raise')).toEqual({ kind: 'raise', blocked: true, exact: true });
    expect(brushModeOf(raiseArmed, false, 'level')).toEqual({ kind: 'raise', exact: true, idle: true });
    expect(brushModeOf({ selected: () => 'tsunami' as const }, false, 'lower').kind).toBe('power');
  });
});
