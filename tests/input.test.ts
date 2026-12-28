import { describe, expect, it } from 'vitest';
import type { PlayerAction, PowerId } from '../src/sim/types';
import { createInputController, type PointerLike, type RepeatTimers } from '../src/ui/brush';
import {
  actionFor, canAfford, decideInputMode, matchHotkey, toggleSelection,
} from '../src/ui/inputLogic';
import { worldToCell, type PickResult, type ScreenPos } from '../src/ui/picking';

const btn = (button: number, shiftKey = false, ctrlKey = false) => ({ button, shiftKey, ctrlKey });

describe('decideInputMode', () => {
  it('left raises, shift/ctrl+left lowers, other buttons do nothing', () => {
    expect(decideInputMode(btn(0), null)).toEqual({ kind: 'raise' });
    expect(decideInputMode(btn(0, true), null)).toEqual({ kind: 'lower' });
    expect(decideInputMode(btn(0, false, true), null)).toEqual({ kind: 'lower' });
    expect(decideInputMode(btn(1), null)).toBeNull();
    expect(decideInputMode(btn(2), 'flood')).toBeNull();
  });
  it('a selected power wins over terrain editing on left click', () => {
    expect(decideInputMode(btn(0), 'swamp')).toEqual({ kind: 'power', power: 'swamp' });
    expect(decideInputMode(btn(0, true), 'swamp')).toEqual({ kind: 'power', power: 'swamp' });
  });
});

describe('actionFor', () => {
  const pick: PickResult = { vertex: { x: 4, z: 5 }, tile: { x: 3, z: 4 }, point: { x: 3.6, z: 4.7 } };
  it('raise/lower target the vertex, powers the tile, tribe 0 by default', () => {
    expect(actionFor({ kind: 'raise' }, pick)).toEqual({ kind: 'raise', tribe: 0, x: 4, z: 5 });
    expect(actionFor({ kind: 'lower' }, pick)).toEqual({ kind: 'lower', tribe: 0, x: 4, z: 5 });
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

function setup(opts: { selected?: PowerId | null; affordable?: boolean } = {}) {
  const t = fakeTimers();
  let now = 0;
  const emitted: PlayerAction[] = [];
  // Screen x maps straight to world x, so moving the pointer moves the target.
  const pick = (p: ScreenPos): PickResult => ({
    vertex: { x: p.clientX, z: p.clientY }, tile: { x: p.clientX, z: p.clientY }, point: { x: p.clientX, z: p.clientY },
  });
  const state = { selected: opts.selected ?? null };
  const ctl = createInputController({
    pick, emit: (a) => emitted.push(a), intervalMs: 100, now: () => now, timers: t.timers,
    powers: { selected: () => state.selected, affordable: () => opts.affordable ?? true },
  });
  const ev = (x: number, z: number, pointerId = 1, button = 0, shiftKey = false): PointerLike =>
    ({ clientX: x, clientY: z, pointerId, button, shiftKey, ctrlKey: false });
  return { ctl, t, emitted, ev, state, advance: (ms: number) => { now += ms; } };
}

describe('createInputController', () => {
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
