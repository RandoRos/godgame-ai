import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, PRESETS } from '../src/render/settings';
import {
  SETTING_SPECS,
  createPatchThrottle,
  diffSettings,
  formatSettingValue,
  fpsTier,
  isEnabled,
  matchPreset,
  parseStoredSettings,
  presetLabel,
  pushSample,
  sanitizePatch,
  sanitizeSettings,
  sanitizeValue,
  serializeSettings,
  sparklinePath,
  specFor,
} from '../src/ui/settingsPanelLogic';

describe('settings specs', () => {
  it('cover every RenderSettings key exactly once', () => {
    const keys = SETTING_SPECS.map((s) => s.key).sort();
    expect(keys).toEqual(Object.keys(DEFAULT_SETTINGS).sort());
  });

  it('keep the look tuning values that used to be hard-coded as defaults', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({
      environmentIntensity: 0.55, shadowTint: 1, highlightTint: 1, vignette: 0.22, aoRadius: 2, aoSamples: 12,
      bloomThreshold: 1.1, bloomRadius: 0.55, godRayStrength: 1, cloudShadowDarkness: 0.45,
    });
  });

  it('upgrade settings stored before a field existed by filling it from the fallback', () => {
    const old = JSON.stringify({ exposure: 1.3 });
    const s = parseStoredSettings(old, DEFAULT_SETTINGS);
    expect(s.exposure).toBe(1.3);
    expect(s.vignette).toBe(DEFAULT_SETTINGS.vignette);
    expect(s.aoSamples).toBe(DEFAULT_SETTINGS.aoSamples);
  });

  it('accept every preset unchanged', () => {
    for (const p of Object.values(PRESETS)) expect(sanitizeSettings(p, DEFAULT_SETTINGS)).toEqual(p);
  });
});

describe('sanitizeValue', () => {
  it('clamps ranges', () => {
    expect(sanitizeValue('renderScale', 3)).toBe(1);
    expect(sanitizeValue('renderScale', 0.1)).toBe(0.5);
    expect(sanitizeValue('exposure', 1.3)).toBe(1.3);
  });

  it('wraps the sun azimuth', () => {
    expect(sanitizeValue('sunAzimuth', 2 * Math.PI + 0.5)).toBeCloseTo(0.5);
    expect(sanitizeValue('sunAzimuth', -0.5)).toBeCloseTo(2 * Math.PI - 0.5);
  });

  it('snaps choices to the nearest option', () => {
    expect(sanitizeValue('shadowMapSize', 3000)).toBe(2048);
    expect(sanitizeValue('shadowMapSize', 99999)).toBe(4096);
    expect(sanitizeValue('shadowMapSize', 0)).toBe(1024);
    expect(sanitizeValue('aoSamples', 13)).toBe(12);
    expect(sanitizeValue('aoSamples', 100)).toBe(16);
  });

  it('rejects wrong types and non-finite numbers', () => {
    expect(sanitizeValue('shadows', 1)).toBeUndefined();
    expect(sanitizeValue('shadows', false)).toBe(false);
    expect(sanitizeValue('exposure', '1')).toBeUndefined();
    expect(sanitizeValue('exposure', Number.NaN)).toBeUndefined();
    expect(sanitizeValue('exposure', Infinity)).toBeUndefined();
    expect(sanitizeValue('nope' as never, 1)).toBeUndefined();
  });
});

describe('sanitizePatch', () => {
  it('drops unknown keys and bad values, clamps the rest', () => {
    const p = sanitizePatch({ exposure: 9, shadows: 'yes', bogus: 1 } as never);
    expect(p).toEqual({ exposure: 2 });
  });
});

describe('parseStoredSettings', () => {
  it('falls back on null, empty, garbage and non-objects', () => {
    for (const t of [null, '', '{not json', '[1,2]', '42', 'null']) {
      expect(parseStoredSettings(t, DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    }
  });

  it('merges a partial object over the fallback', () => {
    const s = parseStoredSettings(JSON.stringify({ exposure: 1.5, bloom: false, junk: 3 }), DEFAULT_SETTINGS);
    expect(s).toEqual({ ...DEFAULT_SETTINGS, exposure: 1.5, bloom: false });
  });

  it('returns a copy, not the fallback itself', () => {
    expect(parseStoredSettings(null, DEFAULT_SETTINGS)).not.toBe(DEFAULT_SETTINGS);
  });

  it('round-trips serializeSettings', () => {
    const s = { ...PRESETS.low, exposure: 1.23456789, sunAzimuth: 1 };
    const back = parseStoredSettings(serializeSettings(s), DEFAULT_SETTINGS);
    expect(Object.keys(diffSettings(s, back))).toEqual([]);
    expect(back.exposure).toBe(1.2346);
  });
});

describe('diffSettings / matchPreset', () => {
  it('reports only changed fields, ignoring float noise', () => {
    const to = { ...DEFAULT_SETTINGS, exposure: DEFAULT_SETTINGS.exposure + 1e-6, grass: !DEFAULT_SETTINGS.grass };
    expect(diffSettings(DEFAULT_SETTINGS, to)).toEqual({ grass: to.grass });
  });

  it('names each preset and says Custom after an edit', () => {
    for (const [name, p] of Object.entries(PRESETS)) {
      const m = matchPreset(p, PRESETS);
      // Identical presets resolve to the first in order; at least the values must match.
      expect(m).not.toBeNull();
      expect(diffSettings(PRESETS[m!], p)).toEqual({});
      if (m === name) expect(presetLabel(p, PRESETS)).toMatch(/^[A-Z]/);
    }
    const edited = { ...PRESETS.high, exposure: PRESETS.high.exposure === 2 ? 1 : 2 };
    expect(matchPreset(edited, PRESETS)).toBeNull();
    expect(presetLabel(edited, PRESETS)).toBe('Custom');
  });
});

describe('isEnabled / formatSettingValue', () => {
  it('disables dependants when their parent toggle is off', () => {
    const spec = specFor('bloomStrength')!;
    expect(isEnabled(spec, { ...DEFAULT_SETTINGS, bloom: false })).toBe(false);
    expect(isEnabled(spec, { ...DEFAULT_SETTINGS, bloom: true })).toBe(true);
    expect(isEnabled(specFor('exposure')!, DEFAULT_SETTINGS)).toBe(true);
  });

  it('formats toggles, choices, percents and degrees', () => {
    expect(formatSettingValue(specFor('shadows')!, true)).toBe('On');
    expect(formatSettingValue(specFor('shadowMapSize')!, 2048)).toBe('2K');
    expect(formatSettingValue(specFor('renderScale')!, 0.7)).toBe('70%');
    expect(formatSettingValue(specFor('sunAzimuth')!, Math.PI)).toBe('180°');
  });
});

describe('createPatchThrottle', () => {
  function fakeClock() {
    let t = 0;
    const queue: { at: number; fn: () => void; id: number }[] = [];
    let nextId = 1;
    return {
      now: () => t,
      timers: {
        set(fn: () => void, ms: number) { const id = nextId++; queue.push({ at: t + ms, fn, id }); return id; },
        clear(h: unknown) { const i = queue.findIndex((q) => q.id === h); if (i >= 0) queue.splice(i, 1); },
      },
      advance(ms: number) {
        t += ms;
        for (;;) {
          queue.sort((a, b) => a.at - b.at);
          const q = queue[0];
          if (!q || q.at > t) break;
          queue.shift();
          q.fn();
        }
      },
      pending: () => queue.length,
    };
  }

  it('emits on the leading edge, coalesces, then emits the trailing merge', () => {
    const c = fakeClock();
    const out: unknown[] = [];
    const th = createPatchThrottle(33, (p) => out.push(p), c.timers, c.now);
    th.push({ exposure: 1 });
    expect(out).toEqual([{ exposure: 1 }]);
    c.advance(5);
    th.push({ exposure: 1.1 });
    c.advance(5);
    th.push({ exposure: 1.2, saturation: 0.5 });
    expect(out.length).toBe(1);
    c.advance(30);
    expect(out).toEqual([{ exposure: 1 }, { exposure: 1.2, saturation: 0.5 }]);
    expect(c.pending()).toBe(0);
  });

  it('flush emits immediately and dispose drops pending work', () => {
    const c = fakeClock();
    const out: unknown[] = [];
    const th = createPatchThrottle(33, (p) => out.push(p), c.timers, c.now);
    th.push({ fogDensity: 1 });
    th.push({ fogDensity: 1.5 });
    th.flush();
    expect(out).toEqual([{ fogDensity: 1 }, { fogDensity: 1.5 }]);
    th.push({ fogDensity: 0.2 });
    th.dispose();
    c.advance(100);
    expect(out.length).toBe(2);
    expect(c.pending()).toBe(0);
  });
});

describe('FPS helpers', () => {
  it('pushSample keeps a bounded ring and sanitises values', () => {
    const b: number[] = [];
    for (let i = 0; i < 5; i++) pushSample(b, i, 3);
    expect(b).toEqual([2, 3, 4]);
    pushSample(b, Number.NaN, 3);
    pushSample(b, -5, 3);
    expect(b).toEqual([4, 0, 0]);
  });

  it('sparklinePath anchors the newest sample at the right edge and clamps to the ceiling', () => {
    expect(sparklinePath([60], 100, 20, 75)).toBe('');
    const d = sparklinePath([0, 150], 100, 20, 75, 3);
    expect(d).toBe('M50.0 20.0L100.0 0.0');
  });

  it('fpsTier bands', () => {
    expect(fpsTier(60)).toBe('good');
    expect(fpsTier(40)).toBe('ok');
    expect(fpsTier(10)).toBe('bad');
  });
});
