import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayerAction, PowerId } from '../src/sim/types';
import {
  attachInput, createInputController, DRAG_DEADZONE_PX, HOLD_DELAY_MS, HOLD_REPEAT_MS, type PointerLike, type RepeatTimers,
} from '../src/ui/brush';
import {
  actionFor, canAfford, decideInputMode, matchHotkey, toggleSelection, toggleTerrainMode, type TerrainMode,
} from '../src/ui/inputLogic';
import { formatSimCountdown, inspectTile, walkerStrengthLabel } from '../src/ui/inspectLogic';
import { createWorld, mulberry32, tickWorld } from '../src/sim';
import { flat } from './helpers/fakeTerrain';
import { worldToCell, type PickResult, type ScreenPos } from '../src/ui/picking';

const btn = (button: number, shiftKey = false, ctrlKey = false) => ({ button, shiftKey, ctrlKey });

describe('decideInputMode', () => {
  it('defaults to neutral cursor (null); when Raise/Lower is armed, Shift/Ctrl inverts it', () => {
    expect(decideInputMode(btn(0), null)).toBeNull();
    expect(decideInputMode(btn(0, true), null)).toBeNull();
    expect(decideInputMode(btn(0), null, 'raise')).toEqual({ kind: 'raise' });
    expect(decideInputMode(btn(0, true), null, 'raise')).toEqual({ kind: 'lower' });
    expect(decideInputMode(btn(0, false, true), null, 'raise')).toEqual({ kind: 'lower' });
    expect(decideInputMode(btn(0), null, 'lower')).toEqual({ kind: 'lower' });
    expect(decideInputMode(btn(0, false, true), null, 'lower')).toEqual({ kind: 'raise' });
    expect(decideInputMode(btn(1), null, 'raise')).toBeNull();
    expect(decideInputMode(btn(2), 'tsunami')).toBeNull();
  });
  it('a selected power wins over terrain editing on left click', () => {
    expect(decideInputMode(btn(0), 'swamp', 'raise')).toEqual({ kind: 'power', power: 'swamp' });
    expect(decideInputMode(btn(0, true), 'swamp', 'raise')).toEqual({ kind: 'power', power: 'swamp' });
  });
  it('toggleTerrainMode selects and deselects back to neutral cursor', () => {
    expect(toggleTerrainMode(null, 'raise')).toBe('raise');
    expect(toggleTerrainMode('raise', 'raise')).toBeNull();
    expect(toggleTerrainMode('raise', 'lower')).toBe('lower');
    expect(toggleTerrainMode('lower', 'lower')).toBeNull();
  });
});

describe('actionFor', () => {
  const pick: PickResult = { vertex: { x: 4, z: 5 }, tile: { x: 3, z: 4 }, point: { x: 3.6, z: 4.7 } };
  it('raise/lower and powers all target the tile, tribe 0 by default', () => {
    expect(actionFor({ kind: 'raise' }, pick)).toEqual({ kind: 'raise', tribe: 0, x: 3, z: 4 });
    expect(actionFor({ kind: 'lower' }, pick)).toEqual({ kind: 'lower', tribe: 0, x: 3, z: 4 });
    expect(actionFor({ kind: 'power', power: 'earthquake' }, pick))
      .toEqual({ kind: 'power', tribe: 0, power: 'earthquake', x: 3, z: 4 });
  });
});

describe('power bar logic', () => {
  it('canAfford is inclusive', () => {
    expect(canAfford(10, 10)).toBe(true);
    expect(canAfford(9.99, 10)).toBe(false);
  });
  it('toggleSelection', () => {
    expect(toggleSelection(null, 'tsunami')).toBe('tsunami');
    expect(toggleSelection('tsunami', 'tsunami')).toBeNull();
    expect(toggleSelection('swamp', 'tsunami')).toBe('tsunami');
  });
  it('matchHotkey maps keys, Esc clears, modifiers are ignored', () => {
    const powers = [{ id: 'earthquake' as PowerId, key: '1' }, { id: 'swamp' as PowerId, key: '2' }];
    const k = (key: string, mod = false) => ({ key, ctrlKey: mod, metaKey: false, altKey: false });
    expect(matchHotkey(k('2'), powers)).toEqual({ kind: 'select', id: 'swamp' });
    expect(matchHotkey(k('Escape'), powers)).toEqual({ kind: 'clear' });
    expect(matchHotkey(k('3'), powers)).toBeNull();
    expect(matchHotkey(k('1', true), powers)).toBeNull();
  });
});

describe('worldToCell', () => {
  it('floors and clamps to 0..size-1', () => {
    expect(worldToCell(3.9, 0.1, 64)).toEqual({ x: 3, z: 0 });
    expect(worldToCell(-2, 64, 64)).toEqual({ x: 0, z: 63 });
  });
});

/** Fake timers we can step by hand and count, to catch leaks. */
function fakeTimers() {
  const live = new Map<number, () => void>();
  let next = 1;
  const timers: RepeatTimers = {
    set: (fn) => { live.set(next, fn); return next++; },
    clear: (h) => { live.delete(h as number); },
  };
  return { timers, live, fire: () => [...live.values()].forEach((f) => f()) };
}

function setup(opts: {
  selected?: PowerId | null; affordable?: boolean; terrain?: TerrainMode; canEdit?: boolean | ((op: 'raise' | 'lower') => boolean);
  /** Override the pick, e.g. to model the surface shifting under a still cursor. */
  pick?: (p: ScreenPos) => PickResult;
} = {}) {
  const t = fakeTimers();
  let now = 0;
  const emitted: PlayerAction[] = [];
  // Screen x maps straight to world x, so moving the pointer moves the target.
  const pick = opts.pick ?? ((p: ScreenPos): PickResult => ({
    vertex: { x: p.clientX, z: p.clientY }, tile: { x: p.clientX, z: p.clientY }, point: { x: p.clientX, z: p.clientY },
  }));
  const state = { selected: opts.selected ?? null, terrain: opts.terrain !== undefined ? opts.terrain : 'raise' as TerrainMode };
  const ctl = createInputController({
    pick, emit: (a) => emitted.push(a), now: () => now, timers: t.timers,
    powers: {
      selected: () => state.selected,
      affordable: () => opts.affordable ?? true,
      terrainMode: () => state.terrain,
      canEdit: (_x, _z, op) => (typeof opts.canEdit === 'function' ? opts.canEdit(op) : opts.canEdit ?? true),
    },
  });
  const ev = (x: number, z: number, pointerId = 1, button = 0, shiftKey = false): PointerLike =>
    ({ clientX: x, clientY: z, pointerId, button, shiftKey, ctrlKey: false });
  /** Advance the clock in 10 ms steps, firing the poll timer at each step like a real setInterval. */
  const hold = (ms: number) => { for (let i = 0; i < ms; i += 10) { now += 10; t.fire(); } };
  return { ctl, t, emitted, ev, state, hold, advance: (ms: number) => { now += ms; } };
}

describe('createInputController', () => {
  it('neutral cursor (terrain = null) does not sculpt on left click', () => {
    const s = setup({ terrain: null });
    expect(s.ctl.down(s.ev(2, 2))).toBe(false);
    expect(s.emitted).toEqual([]);
    expect(s.t.live.size).toBe(0);
  });

  it('blocked tile (canEdit = false) does not emit sculpt actions', () => {
    const s = setup({ terrain: 'raise', canEdit: false });
    expect(s.ctl.down(s.ev(2, 2))).toBe(true);
    expect(s.emitted).toEqual([]);
    s.ctl.end(1);
  });

  it('asks canEdit about the edit being made (raise or lower), not both', () => {
    const asked: string[] = [];
    const s = setup({ terrain: 'lower', canEdit: (op) => { asked.push(op); return op === 'lower'; } });
    expect(s.ctl.down(s.ev(2, 2))).toBe(true);
    expect(asked).toEqual(['lower']);
    expect(s.emitted.map((a) => a.kind)).toEqual(['lower']);
    s.ctl.end(1);
  });

  it('a second pointerdown does not leak the repeat timer', () => {
    const s = setup();
    expect(s.ctl.down(s.ev(1, 1))).toBe(true);
    s.ctl.down(s.ev(2, 2, 2));
    expect(s.t.live.size).toBe(1);
    s.ctl.end(1); // stale pointer id: gesture belongs to the second down
    expect(s.ctl.isActive()).toBe(true);
    s.ctl.end(2);
    expect(s.t.live.size).toBe(0);
  });

  it('hold repeats re-pick at the last pointer position', () => {
    const s = setup();
    s.ctl.down(s.ev(1, 1));
    expect(s.emitted).toEqual([{ kind: 'raise', tribe: 0, x: 1, z: 1 }]);
    s.hold(HOLD_DELAY_MS - 10);
    expect(s.emitted).toHaveLength(1); // still inside the hold delay
    s.ctl.move({ clientX: 5, clientY: 6 }); // new tile: immediate edit
    expect(s.emitted[1]).toEqual({ kind: 'raise', tribe: 0, x: 5, z: 6 });
    s.hold(HOLD_DELAY_MS);
    expect(s.emitted[2]).toEqual({ kind: 'raise', tribe: 0, x: 5, z: 6 });
  });

  it('end, cancel and lostpointercapture-style end stop repeats', () => {
    const s = setup();
    s.ctl.down(s.ev(1, 1, 7, 0, true));
    expect(s.emitted[0]!.kind).toBe('lower');
    s.ctl.end(7);
    expect(s.ctl.isActive()).toBe(false);
    expect(s.t.live.size).toBe(0);
    s.advance(1000); s.t.fire();
    expect(s.emitted).toHaveLength(1);
  });

  it('a selected power casts once on click and starts no repeat', () => {
    const s = setup({ selected: 'tsunami' });
    expect(s.ctl.down(s.ev(3, 4))).toBe(false);
    expect(s.emitted).toEqual([{ kind: 'power', tribe: 0, power: 'tsunami', x: 3, z: 4 }]);
    expect(s.t.live.size).toBe(0);
  });

  it('an unaffordable power does not cast and does not fall back to raise', () => {
    const s = setup({ selected: 'swamp', affordable: false });
    s.ctl.down(s.ev(3, 4));
    expect(s.emitted).toEqual([]);
  });

  it('a quick click (shorter than the hold delay) edits exactly once (#116)', () => {
    const s = setup();
    s.ctl.down(s.ev(3, 3));
    s.hold(180);
    s.ctl.end(1);
    s.hold(1000);
    expect(s.emitted).toEqual([{ kind: 'raise', tribe: 0, x: 3, z: 3 }]);
  });

  it('holding edits once, waits HOLD_DELAY_MS, then repeats every HOLD_REPEAT_MS (#116)', () => {
    const times: number[] = [];
    const s = setup();
    s.ctl.down(s.ev(3, 3));
    times.push(0);
    for (let clock = 10; clock <= 1000; clock += 10) {
      const before = s.emitted.length;
      s.hold(10);
      if (s.emitted.length > before) times.push(clock);
    }
    expect(times).toEqual([0, 330, 530, 730, 930]);
    expect(HOLD_DELAY_MS).toBe(330);
    expect(HOLD_REPEAT_MS).toBe(200);
  });

  it('moving onto a new tile edits it at once and restarts the hold delay (#116)', () => {
    const s = setup();
    s.ctl.down(s.ev(10, 10));
    s.hold(HOLD_DELAY_MS + 50); // one repeat on the first tile
    expect(s.emitted).toHaveLength(2);
    s.ctl.move({ clientX: 20, clientY: 10 });
    expect(s.emitted).toHaveLength(3);
    expect(s.emitted[2]).toMatchObject({ x: 20, z: 10 });
    s.hold(HOLD_DELAY_MS - 10);
    expect(s.emitted).toHaveLength(3); // the new tile waits the full delay again
    s.hold(10);
    expect(s.emitted).toHaveLength(4);
  });

  it('moving within the same tile edits nothing (#116)', () => {
    // Tiles are 10 px wide in this fake pick.
    const s = setup({ pick: (p) => ({ vertex: { x: 0, z: 0 }, tile: { x: Math.floor(p.clientX / 10), z: 0 }, point: { x: 0, z: 0 } }) });
    s.ctl.down(s.ev(1, 0));
    for (let x = 2; x < 10; x++) s.ctl.move({ clientX: x, clientY: 0 });
    expect(s.emitted).toHaveLength(1);
    s.ctl.move({ clientX: 12, clientY: 0 });
    expect(s.emitted.map((a) => (a as { x: number }).x)).toEqual([0, 1]);
  });

  it('a repeat re-pick that lands on a neighbour does not fire an extra immediate edit (#116)', () => {
    // The surface rises under a still cursor: after the first step the same screen position picks tile 6.
    let shifted = false;
    const s = setup({ pick: (p) => {
      const x = shifted ? p.clientX + 1 : p.clientX;
      return { vertex: { x, z: 0 }, tile: { x, z: 0 }, point: { x, z: 0 } };
    } });
    s.ctl.down(s.ev(5, 0));
    shifted = true;
    s.hold(HOLD_DELAY_MS);
    expect(s.emitted.map((a) => (a as { x: number }).x)).toEqual([5, 6]);
    s.hold(HOLD_REPEAT_MS - 10);
    expect(s.emitted).toHaveLength(2); // the neighbour kept the repeat cadence, no immediate step
    s.hold(10);
    expect(s.emitted).toHaveLength(3);
  });

  it('pointer jitter inside the dead-zone does not count as a new tile (#116)', () => {
    // Edge of a raised tile: a 1 px move flips the pick between tiles 5 and 6.
    const s = setup({ pick: (p) => {
      const x = p.clientX >= 100 ? 6 : 5;
      return { vertex: { x, z: 0 }, tile: { x, z: 0 }, point: { x, z: 0 } };
    } });
    s.ctl.down(s.ev(99, 0));
    s.ctl.move({ clientX: 100, clientY: 0 });
    s.ctl.move({ clientX: 99, clientY: 0 });
    s.ctl.move({ clientX: 100, clientY: 1 });
    expect(s.emitted).toHaveLength(1);
    s.ctl.move({ clientX: 99 + DRAG_DEADZONE_PX, clientY: 0 }); // a real move onto tile 6
    expect(s.emitted.map((a) => (a as { x: number }).x)).toEqual([5, 6]);
  });

  it('refused edits do not use up timing (#116)', () => {
    let allowed = false;
    const s = setup({ canEdit: () => allowed });
    s.ctl.down(s.ev(3, 3));
    s.hold(500);
    expect(s.emitted).toHaveLength(0);
    allowed = true; // e.g. mana arrives
    s.hold(10);
    expect(s.emitted).toHaveLength(1); // the pending first step fires on the next poll
    s.hold(HOLD_DELAY_MS - 10);
    expect(s.emitted).toHaveLength(1);
    s.hold(10);
    expect(s.emitted).toHaveLength(2);
    allowed = false;
    s.hold(HOLD_REPEAT_MS * 2);
    expect(s.emitted).toHaveLength(2);
    allowed = true;
    s.hold(10);
    expect(s.emitted).toHaveLength(3); // refused repeat retried, not skipped
  });

  it('a second pointerdown cancels the old timer and restarts the hold delay (#116)', () => {
    const s = setup();
    s.ctl.down(s.ev(1, 1));
    s.hold(100);
    expect(s.emitted).toHaveLength(1);
    s.ctl.down(s.ev(2, 2, 2)); // second pointerdown cancels the old timer and starts a fresh delay
    expect(s.t.live.size).toBe(1);
    expect(s.emitted).toHaveLength(2);
    s.hold(HOLD_DELAY_MS - 10);
    expect(s.emitted).toHaveLength(2);
    s.hold(10);
    expect(s.emitted).toHaveLength(3);
    expect(s.emitted[2]).toMatchObject({ x: 2, z: 2 });
  });

  it('middle/right buttons are ignored', () => {
    const s = setup();
    expect(s.ctl.down(s.ev(1, 1, 1, 2))).toBe(false);
    expect(s.emitted).toEqual([]);
  });
});

describe('inspectTile hover info (#35)', () => {
  it('formats sim tick countdowns and reports house upgrade progress and requirements', () => {
    expect(formatSimCountdown(450)).toBe('0:45');
    expect(formatSimCountdown(1255)).toBe('2:06');

    const w = createWorld(flat(16), 1);
    w.walkers = [];
    w.houses = [{ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 1 }];
    const rng = mulberry32(1);
    for (let i = 0; i < 100; i++) tickWorld(w, rng);

    const info = inspectTile(w, 8, 8);
    expect(info?.kind).toBe('house');
    if (info?.kind === 'house') {
      expect(info.name).toBe('Tent');
      expect(info.nextName).toBe('Hut');
      expect(info.info.level).toBe(1);
      expect(info.info.progress).toBeGreaterThan(0);
      expect(info.info.remainingTicks).not.toBeNull();
      expect(info.upgradeLabel).toContain('Upgrading to Hut');
    }

    // Max level castle reports max level reached.
    w.houses = [{ id: 2, tribe: 1, x: 8.5, z: 8.5, level: 5 }];
    const castle = inspectTile(w, 8, 8);
    expect(castle?.kind).toBe('house');
    if (castle?.kind === 'house') {
      expect(castle.name).toBe('Castle');
      expect(castle.upgradeLabel).toBe('Max level reached');
      expect(castle.info.remainingTicks).toBeNull();
    }

    // Empty ground returns null; walker tile returns walker info.
    expect(inspectTile(w, 2, 2)).toBeNull();
    w.walkers = [{ id: 9, tribe: 0, x: 2.5, z: 2.5, strength: 3 }];
    const wk = inspectTile(w, 2, 2);
    expect(wk?.kind).toBe('walker');
    if (wk?.kind === 'walker') {
      expect(wk.strength).toBe(3);
      expect(wk.veteran).toBe(0);
      expect(walkerStrengthLabel(wk)).toBe('Str 3');
    }
  });

  it('walker card picks the strongest fighter and shows its veteran bonus (#58)', () => {
    const w = createWorld(flat(16), 1);
    const plain = { id: 1, tribe: 0 as const, x: 2.5, z: 2.5, strength: 4 };
    const veteran = Object.assign({ id: 2, tribe: 0 as const, x: 2.5, z: 2.5, strength: 3 }, { veteran: 2 }); // fights as 5
    w.walkers = [plain, veteran];
    const wk = inspectTile(w, 2, 2);
    expect(wk?.kind).toBe('walker');
    if (wk?.kind === 'walker') {
      expect(wk.walker).toBe(veteran);
      expect(wk.strength).toBe(3);
      expect(wk.veteran).toBe(2);
      expect(walkerStrengthLabel(wk)).toBe('Str 3 (+2)');
    }
  });
});

describe('attachInput options (#116 review)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  /** Minimal EventTarget stand-in: attachInput only adds/removes listeners and captures the pointer. */
  const fakeTarget = () => {
    const ls = new Map<string, Set<(e: unknown) => void>>();
    return {
      addEventListener: (k: string, f: (e: unknown) => void) => { if (!ls.has(k)) ls.set(k, new Set()); ls.get(k)!.add(f); },
      removeEventListener: (k: string, f: (e: unknown) => void) => { ls.get(k)?.delete(f); },
      setPointerCapture: () => {},
      fire: (k: string, e: unknown) => { for (const f of ls.get(k) ?? []) f(e); },
    };
  };

  it('forwards holdDelayMs and intervalMs to the controller', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'performance'] });
    vi.stubGlobal('window', fakeTarget());
    const dom = fakeTarget();
    const emitted: PlayerAction[] = [];
    const pick = (p: ScreenPos): PickResult => ({
      tile: { x: p.clientX, z: p.clientY }, vertex: { x: p.clientX, z: p.clientY }, point: { x: 0, z: 0 },
    });
    const handle = attachInput(dom as unknown as HTMLElement, { pick } as never, { selected: () => null, terrainMode: () => 'raise' },
      (a) => emitted.push(a), { holdDelayMs: 1000, intervalMs: 500 });
    dom.fire('pointerdown', { clientX: 2, clientY: 2, pointerId: 1, button: 0, shiftKey: false, ctrlKey: false });
    expect(emitted).toHaveLength(1);
    vi.advanceTimersByTime(HOLD_DELAY_MS + 100); // the default delay has passed, the custom one hasn't
    expect(emitted).toHaveLength(1);
    vi.advanceTimersByTime(1000 - HOLD_DELAY_MS); // t = 1100: first repeat
    expect(emitted).toHaveLength(2);
    vi.advanceTimersByTime(500); // t = 1600: second repeat after intervalMs
    expect(emitted).toHaveLength(3);
    handle.dispose();
  });
});
