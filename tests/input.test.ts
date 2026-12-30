import { describe, expect, it } from 'vitest';
import type { PlayerAction, PowerId } from '../src/sim/types';
import { createInputController, type PointerLike, type RepeatTimers } from '../src/ui/brush';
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
    expect(decideInputMode(btn(2), 'flood')).toBeNull();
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
    expect(toggleSelection(null, 'flood')).toBe('flood');
    expect(toggleSelection('flood', 'flood')).toBeNull();
    expect(toggleSelection('swamp', 'flood')).toBe('flood');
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
} = {}) {
  const t = fakeTimers();
  let now = 0;
  const emitted: PlayerAction[] = [];
  // Screen x maps straight to world x, so moving the pointer moves the target.
  const pick = (p: ScreenPos): PickResult => ({
    vertex: { x: p.clientX, z: p.clientY }, tile: { x: p.clientX, z: p.clientY }, point: { x: p.clientX, z: p.clientY },
  });
  const state = { selected: opts.selected ?? null, terrain: opts.terrain !== undefined ? opts.terrain : 'raise' as TerrainMode };
  const ctl = createInputController({
    pick, emit: (a) => emitted.push(a), intervalMs: 100, now: () => now, timers: t.timers,
    powers: {
      selected: () => state.selected,
      affordable: () => opts.affordable ?? true,
      terrainMode: () => state.terrain,
      canEdit: (_x, _z, op) => (typeof opts.canEdit === 'function' ? opts.canEdit(op) : opts.canEdit ?? true),
    },
  });
  const ev = (x: number, z: number, pointerId = 1, button = 0, shiftKey = false): PointerLike =>
    ({ clientX: x, clientY: z, pointerId, button, shiftKey, ctrlKey: false });
  return { ctl, t, emitted, ev, state, advance: (ms: number) => { now += ms; } };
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

  it('repeat is throttled and re-picks at the last pointer position', () => {
    const s = setup();
    s.ctl.down(s.ev(1, 1));
    expect(s.emitted).toEqual([{ kind: 'raise', tribe: 0, x: 1, z: 1 }]);
    s.advance(50); s.t.fire();
    expect(s.emitted).toHaveLength(1); // throttled
    s.advance(10); s.ctl.move({ clientX: 5, clientY: 6 }); // still throttled, but position recorded
    expect(s.emitted).toHaveLength(1);
    s.advance(40); s.t.fire();
    expect(s.emitted[1]).toEqual({ kind: 'raise', tribe: 0, x: 5, z: 6 });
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
    const s = setup({ selected: 'flood' });
    expect(s.ctl.down(s.ev(3, 4))).toBe(false);
    expect(s.emitted).toEqual([{ kind: 'power', tribe: 0, power: 'flood', x: 3, z: 4 }]);
    expect(s.t.live.size).toBe(0);
  });

  it('an unaffordable power does not cast and does not fall back to raise', () => {
    const s = setup({ selected: 'swamp', affordable: false });
    s.ctl.down(s.ev(3, 4));
    expect(s.emitted).toEqual([]);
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
