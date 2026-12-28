import { describe, expect, it } from 'vitest';
import {
  SLIDER_STEPS, SPEED_MAX, SPEED_MIN, SPEED_SNAPS,
  advanceClock, clampSpeed, formatGameTime, formatSpeed, parseSettings, sliderToSpeed, speedToSlider, stepSnap,
} from '../src/ui/debugPanelLogic';

describe('speed slider mapping', () => {
  it('maps the ends of the slider to 0.1x and 20x', () => {
    expect(sliderToSpeed(0)).toBe(SPEED_MIN);
    expect(sliderToSpeed(SLIDER_STEPS)).toBe(SPEED_MAX);
    expect(speedToSlider(SPEED_MIN)).toBe(0);
    expect(speedToSlider(SPEED_MAX)).toBe(SLIDER_STEPS);
  });

  it('is logarithmic: each doubling covers the same slider distance', () => {
    const a = speedToSlider(1) - speedToSlider(0.5);
    const b = speedToSlider(2) - speedToSlider(1);
    const c = speedToSlider(10) - speedToSlider(5);
    expect(Math.abs(a - b)).toBeLessThanOrEqual(1);
    expect(Math.abs(a - c)).toBeLessThanOrEqual(1);
  });

  it('round-trips every snap point exactly', () => {
    for (const s of SPEED_SNAPS) expect(sliderToSpeed(speedToSlider(s))).toBe(s);
  });

  it('snaps positions near a snap point', () => {
    const one = speedToSlider(1);
    expect(sliderToSpeed(one + 20)).toBe(1);
    expect(sliderToSpeed(one - 20)).toBe(1);
    expect(sliderToSpeed(speedToSlider(5) + 25)).toBe(5);
  });

  it('gives free values with two significant digits between snap points', () => {
    const mid = Math.round((speedToSlider(1) + speedToSlider(2)) / 2);
    const m = sliderToSpeed(mid);
    expect(m).toBeGreaterThan(1);
    expect(m).toBeLessThan(2);
    expect(m).toBe(Number(m.toPrecision(2)));
    expect(m).toBeCloseTo(1.4, 5);
  });

  it('is monotonic across the whole slider', () => {
    let prev = 0;
    for (let p = 0; p <= SLIDER_STEPS; p++) {
      const m = sliderToSpeed(p);
      expect(m).toBeGreaterThanOrEqual(prev);
      prev = m;
    }
  });

  it('clamps out-of-range and garbage input', () => {
    expect(sliderToSpeed(-50)).toBe(SPEED_MIN);
    expect(sliderToSpeed(SLIDER_STEPS * 2)).toBe(SPEED_MAX);
    expect(sliderToSpeed(Number.NaN)).toBe(1);
    expect(clampSpeed(100)).toBe(SPEED_MAX);
    expect(clampSpeed(0)).toBe(SPEED_MIN);
    expect(clampSpeed(Number.NaN)).toBe(1);
    expect(speedToSlider(1000)).toBe(SLIDER_STEPS);
  });

  it('steps between snap points for keyboard control', () => {
    expect(stepSnap(1, 1)).toBe(2);
    expect(stepSnap(1, -1)).toBe(0.5);
    expect(stepSnap(1.4, 1)).toBe(2);
    expect(stepSnap(1.4, -1)).toBe(1);
    expect(stepSnap(20, 1)).toBe(20);
    expect(stepSnap(0.1, -1)).toBe(0.1);
  });

  it('formats speed labels', () => {
    expect(formatSpeed(0.25)).toBe('0.25×');
    expect(formatSpeed(1)).toBe('1×');
    expect(formatSpeed(20)).toBe('20×');
    expect(formatSpeed(1.4)).toBe('1.4×');
  });
});

describe('formatGameTime', () => {
  it('formats ticks as mm:ss at 10 ticks per second', () => {
    expect(formatGameTime(0)).toBe('00:00');
    expect(formatGameTime(9)).toBe('00:00');
    expect(formatGameTime(10)).toBe('00:01');
    expect(formatGameTime(599)).toBe('00:59');
    expect(formatGameTime(600)).toBe('01:00');
    expect(formatGameTime(6125)).toBe('10:12');
  });
  it('keeps counting minutes past an hour', () => {
    expect(formatGameTime(75 * 600 + 30)).toBe('75:03');
  });
  it('treats negative and non-finite ticks as zero', () => {
    expect(formatGameTime(-5)).toBe('00:00');
    expect(formatGameTime(Number.NaN)).toBe('00:00');
  });
  it('accepts a custom tick rate', () => {
    expect(formatGameTime(120, 2)).toBe('01:00');
  });
});

describe('parseSettings', () => {
  const fb = { open: true, speed: 1 };
  it('falls back on missing or corrupt data', () => {
    expect(parseSettings(null, fb)).toEqual(fb);
    expect(parseSettings('not json', fb)).toEqual(fb);
    expect(parseSettings('42', fb)).toEqual(fb);
    expect(parseSettings('{"open":"yes","speed":"fast"}', fb)).toEqual(fb);
  });
  it('reads valid values and clamps speed', () => {
    expect(parseSettings('{"open":false,"speed":5}', fb)).toEqual({ open: false, speed: 5 });
    expect(parseSettings('{"open":false,"speed":999}', fb)).toEqual({ open: false, speed: SPEED_MAX });
  });
});

describe('advanceClock', () => {
  const TICK = 100;
  it('runs ticks in proportion to speed', () => {
    const c = { acc: 0 };
    expect(advanceClock(c, 100, 1, false, TICK, 10).steps).toBe(1);
    expect(advanceClock(c, 100, 5, false, TICK, 10).steps).toBe(5);
    expect(advanceClock(c, 100, 0.25, false, TICK, 10).steps).toBe(0);
    expect(c.acc).toBeCloseTo(25);
  });
  it('carries fractional time across frames', () => {
    const c = { acc: 0 };
    let total = 0;
    for (let i = 0; i < 60; i++) total += advanceClock(c, 1000 / 60, 1, false, TICK, 10).steps;
    expect(total).toBe(10); // one second at 1x
  });
  it('caps steps per frame and drops the backlog', () => {
    const c = { acc: 0 };
    const r = advanceClock(c, 250, 20, false, TICK, 8); // wants 50 ticks
    expect(r).toEqual({ steps: 8, dropped: true });
    expect(c.acc).toBeLessThan(TICK);
    // Next normal frame isn't punished by the dropped backlog.
    expect(advanceClock(c, 1000 / 60, 20, false, TICK, 8).steps).toBeLessThanOrEqual(4);
  });
  it('does nothing while paused and clears the accumulator', () => {
    const c = { acc: 90 };
    expect(advanceClock(c, 500, 20, true, TICK, 8)).toEqual({ steps: 0, dropped: false });
    expect(c.acc).toBe(0);
  });
});
