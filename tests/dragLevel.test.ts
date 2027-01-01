import { describe, expect, it } from 'vitest';
import type { PlayerAction } from '../src/sim/types';
import { lowerTile, raiseTile, tileCornerHeights } from '../src/sim';
import { createInputController, HOLD_DELAY_MS, HOLD_REPEAT_MS, type RepeatTimers } from '../src/ui/brush';
import { MAX_HEIGHT, MIN_HEIGHT } from '../src/sim/terrain';
import { levelStepOp, levelTarget, predictTileStep, type TerrainMode, type TileCorners } from '../src/ui/inputLogic';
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
  it('predictTileStep mirrors raiseTile/lowerTile', () => {
    expect(predictTileStep([2, 2, 2, 2], 'raise')).toEqual([3, 3, 3, 3]);
    expect(predictTileStep([2, 3, 2, 3], 'raise')).toEqual([3, 3, 3, 3]);
    expect(predictTileStep([2, 3, 2, 3], 'lower')).toEqual([2, 2, 2, 2]);
    // Height limits (raiseTile/lowerTile refuse to move past them), so a drag never targets an unreachable level.
    expect(predictTileStep([MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT], 'raise')).toEqual([MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT]);
    expect(predictTileStep([MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT], 'lower')).toEqual([MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT]);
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
        model.set(k, predictTileStep(model.get(k)!, a.kind));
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
    const s = harness({
      corners: (x) => (x === 0 ? [3, 3, 3, 3] : [4, 4, 4, 4]),
      canEdit: (x, _z, op) => { asked.push(`${op}@${x}`); return true; },
    });
    s.down(at(0)); // raise: queued, model does not change
    s.ctl.move(at(1)); // predicted target 4: tile 1 is level, nothing fires
    s.ctl.move(at(2));
    expect(asked).toEqual(['raise@0']);
    const t = harness({
      corners: (x) => (x === 0 ? [3, 3, 3, 3] : [5, 5, 5, 5]),
      canEdit: (x, _z, op) => { asked.push(`${op}@${x}`); return true; },
    });
    asked.length = 0;
    t.down(at(0));
    t.ctl.move(at(1)); // target 4 (predicted), tile 1 is above it: raise mode fires a lower
    expect(asked).toEqual(['raise@0', 'lower@1']);
    expect(t.ops()).toEqual(['raise@0,0', 'lower@1,0']);
  });

  it('uses the predicted height when the first step is still queued', () => {
    // Emits never apply (queued behind the next sim tick). Flat 2 + queued raise -> target 3.
    const s = harness({ corners: () => [2, 2, 2, 2] });
    s.down(at(0));
    s.ctl.move(at(1));
    expect(s.ops()).toEqual(['raise@0,0', 'raise@1,0']);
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
