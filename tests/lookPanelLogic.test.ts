import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOK, foliageLookPalette, godRayColorFromHex, hexToRgb, highlightTintFromHex, isValidHex, normalizeHex,
  riverWaterPalette, seaWaterPalette, shadowTintFromHex, terrainLookPalette, tintFromHex, type LookSettings,
  LOOK_RANGES, normalizeLookValue, shadowRadiusFor,
} from '../src/render/look';
import {
  LOOK_REBAKE_MAX_WAIT, LOOK_REBAKE_SETTLE, REBAKE_ANGLE, REBAKE_MIN_INTERVAL,
  createRebakeState, markBaked, markLookChanged, shouldRebake, type RebakeState,
} from '../src/render/envRebake';
import {
  LOOK_GROUPS, LOOK_SPECS, LOOK_STORAGE_KEY, createLookController, formatLookNumber, diffLook, formatLookPasteStatus,
  isLookEnabled, parseLookJson, parseStoredLook, sanitizeLookPatch, serializeLook,
} from '../src/ui/lookPanelLogic';

const maxDiff = (a: readonly number[], b: readonly number[]) =>
  Math.max(...a.map((v, i) => Math.abs(v - b[i])));

describe('render/look colour helpers (#83)', () => {
  it('validates and normalises 6-digit hex colours', () => {
    expect(isValidHex('#Ab12ef')).toBe(true);
    expect(isValidHex(' #123456 ')).toBe(true);
    expect(isValidHex('#fff')).toBe(false);
    expect(isValidHex('123456')).toBe(false);
    expect(isValidHex('#zzzzzz')).toBe(false);
    expect(isValidHex(123)).toBe(false);
    expect(normalizeHex(' #Ab12EF ', '#000000')).toBe('#ab12ef');
    expect(normalizeHex('bad', '#112233')).toBe('#112233');
  });

  it('decodes hex to 0..1 RGB and falls back to white on invalid input', () => {
    expect(hexToRgb('#ff8000')[0]).toBeCloseTo(1, 5);
    expect(hexToRgb('#ff8000')[1]).toBeCloseTo(128 / 255, 5);
    expect(hexToRgb('#ff8000')[2]).toBeCloseTo(0, 5);
    expect(hexToRgb('invalid')).toEqual([1, 1, 1]);
  });

  it('reproduces shipped shader constants at DEFAULT_LOOK without special-case jumps', () => {
    expect(tintFromHex('#ffffff')).toEqual([1, 1, 1]);
    expect(tintFromHex('#000000')).toEqual([1, 1, 1]);

    const shadow = shadowTintFromHex(DEFAULT_LOOK.shadowTintColor);
    expect(shadow[0]).toBeCloseTo(0.93, 5);
    expect(shadow[1]).toBeCloseTo(0.98, 5);
    expect(shadow[2]).toBeCloseTo(1.08, 5);

    const high = highlightTintFromHex(DEFAULT_LOOK.highlightTintColor);
    expect(high[0]).toBeCloseTo(1.06, 5);
    expect(high[1]).toBeCloseTo(1.0, 5);
    expect(high[2]).toBeCloseTo(0.9, 5);

    const ray = godRayColorFromHex(DEFAULT_LOOK.godRayColor);
    expect(ray[0]).toBeCloseTo(1.0, 5);
    expect(ray[1]).toBeCloseTo(0.86, 5);
    expect(ray[2]).toBeCloseTo(0.62, 5);

    const sea = seaWaterPalette(DEFAULT_LOOK.seaWaterColor);
    expect(sea.shallow[0]).toBeCloseTo(Math.pow(0.08, 2.2) * 1.2, 5);
    expect(sea.shallow[1]).toBeCloseTo(Math.pow(0.68, 2.2) * 1.2, 5);
    expect(sea.shallow[2]).toBeCloseTo(Math.pow(0.66, 2.2) * 1.2, 5);
    expect(sea.deep[0]).toBeCloseTo(Math.pow(0.032, 2.2) * 1.25, 5);
    expect(sea.deep[1]).toBeCloseTo(Math.pow(0.21, 2.2) * 1.25, 5);
    expect(sea.deep[2]).toBeCloseTo(Math.pow(0.36, 2.2) * 1.25, 5);
    expect(sea.subsurface[0]).toBeCloseTo(Math.pow(0.2, 2.2), 5);
    expect(sea.subsurface[1]).toBeCloseTo(Math.pow(0.8, 2.2), 5);
    expect(sea.subsurface[2]).toBeCloseTo(Math.pow(0.65, 2.2), 5);
    expect(sea.absorb[0]).toBeCloseTo(2.2, 5);
    expect(sea.absorb[1]).toBeCloseTo(0.42, 5);
    expect(sea.absorb[2]).toBeCloseTo(0.3, 5);

    const river = riverWaterPalette(DEFAULT_LOOK.riverWaterColor);
    expect(river.shallow[0]).toBeCloseTo(Math.pow(0.24, 2.2), 5);
    expect(river.shallow[1]).toBeCloseTo(Math.pow(0.74, 2.2), 5);
    expect(river.shallow[2]).toBeCloseTo(Math.pow(0.62, 2.2), 5);
    expect(river.mid[0]).toBeCloseTo(Math.pow(0.05, 2.2), 5);
    expect(river.mid[1]).toBeCloseTo(Math.pow(0.5, 2.2), 5);
    expect(river.mid[2]).toBeCloseTo(Math.pow(0.44, 2.2), 5);
    expect(river.deep[0]).toBeCloseTo(Math.pow(0.02, 2.2), 5);
    expect(river.deep[1]).toBeCloseTo(Math.pow(0.29, 2.2), 5);
    expect(river.deep[2]).toBeCloseTo(Math.pow(0.28, 2.2), 5);
  });

  it('is continuous at +/- 1 LSB around every default hex (no discontinuity on first nudge)', () => {
    expect(maxDiff(shadowTintFromHex('#dce7ff'), shadowTintFromHex('#dce7fe'))).toBeLessThan(0.01);
    expect(maxDiff(highlightTintFromHex('#fff1d9'), highlightTintFromHex('#fff1d8'))).toBeLessThan(0.01);
    expect(maxDiff(godRayColorFromHex('#ffdb9e'), godRayColorFromHex('#ffdb9f'))).toBeLessThan(0.01);

    const sea0 = seaWaterPalette('#14ada8');
    const sea1 = seaWaterPalette('#14ada9');
    const seaM = seaWaterPalette('#14ada7');
    for (const neighbour of [sea1, seaM]) {
      expect(maxDiff(sea0.shallow, neighbour.shallow)).toBeLessThan(0.01);
      expect(maxDiff(sea0.deep, neighbour.deep)).toBeLessThan(0.01);
      expect(maxDiff(sea0.subsurface, neighbour.subsurface)).toBeLessThan(0.01);
      expect(maxDiff(sea0.absorb, neighbour.absorb)).toBeLessThan(0.01);
    }

    const riv0 = riverWaterPalette('#0d8070');
    const riv1 = riverWaterPalette('#0d8071');
    const rivM = riverWaterPalette('#0d806f');
    for (const neighbour of [riv1, rivM]) {
      expect(maxDiff(riv0.shallow, neighbour.shallow)).toBeLessThan(0.01);
      expect(maxDiff(riv0.mid, neighbour.mid)).toBeLessThan(0.01);
      expect(maxDiff(riv0.deep, neighbour.deep)).toBeLessThan(0.01);
    }
  });

  it('tracks picked water hues faithfully and relaxes teal sea absorption for off-teal colours', () => {
    const seaEmerald = seaWaterPalette('#00e090');
    expect(seaEmerald.shallow[1]).toBeGreaterThan(seaEmerald.shallow[2]);
    expect(seaEmerald.deep[1]).toBeGreaterThan(seaEmerald.deep[2]);
    expect(seaEmerald.shallow[0]).toBeCloseTo(0, 5);

    const seaAmber = seaWaterPalette('#e06020');
    expect(seaAmber.shallow[0]).toBeGreaterThan(seaAmber.shallow[1]);
    expect(seaAmber.deep[0]).toBeGreaterThan(seaAmber.deep[1]);
    // Far from teal, absorption relaxes to achromatic ~0.83 so shallow water does not skew red.
    expect(seaAmber.absorb[0]).toBeCloseTo(0.83, 2);
    expect(seaAmber.absorb[1]).toBeCloseTo(0.83, 2);
    expect(seaAmber.absorb[2]).toBeCloseTo(0.83, 2);

    const riverCobalt = riverWaterPalette('#2088ff');
    expect(riverCobalt.mid[2]).toBeGreaterThan(riverCobalt.mid[1]);
    expect(riverCobalt.mid[1]).toBeGreaterThan(riverCobalt.mid[0]);
    expect(riverCobalt.shallow[2]).toBeGreaterThanOrEqual(riverCobalt.mid[2]);
    expect(riverCobalt.deep[2]).toBeLessThan(riverCobalt.mid[2]);
  });
});

describe('lookPanelLogic (#83)', () => {
  it('has one spec for every DEFAULT_LOOK key and a dedicated localStorage key', () => {
    expect(LOOK_STORAGE_KEY).toBe('gg.lookSettings');
    expect(LOOK_SPECS.map((s) => s.key).sort()).toEqual(Object.keys(DEFAULT_LOOK).sort());
    for (const s of LOOK_SPECS) {
      expect(s.kind).toBe(typeof DEFAULT_LOOK[s.key] === 'number' ? 'range' : 'color');
      expect(LOOK_GROUPS).toContain(s.group);
    }
  });

  it('gates visibility by dev mode or ?look URL flag', () => {
    expect(isLookEnabled(true, '')).toBe(true);
    expect(isLookEnabled(false, '')).toBe(false);
    expect(isLookEnabled(false, '?q=high')).toBe(false);
    expect(isLookEnabled(false, '?look')).toBe(true);
    expect(isLookEnabled(false, '?look=1')).toBe(true);
    expect(isLookEnabled(false, '?foo=1&look=true')).toBe(true);
    expect(isLookEnabled(false, '?look=0')).toBe(false);
    expect(isLookEnabled(false, '?look=false')).toBe(false);
  });

  it('sanitises patches, diffs changes, and round-trips storage safely', () => {
    expect(sanitizeLookPatch({ shadowTintColor: '#AABBCC', godRayColor: 'nope', unknown: '#112233' })).toEqual({
      shadowTintColor: '#aabbcc',
    });
    const next = { ...DEFAULT_LOOK, seaWaterColor: '#00aaff' };
    expect(diffLook(DEFAULT_LOOK, next)).toEqual({ seaWaterColor: '#00aaff' });
    expect(parseStoredLook(serializeLook(next), DEFAULT_LOOK)).toEqual(next);
    expect(parseStoredLook('not json', DEFAULT_LOOK)).toEqual(DEFAULT_LOOK);
    expect(parseStoredLook('[]', DEFAULT_LOOK)).toEqual(DEFAULT_LOOK);
    expect(parseStoredLook(null, DEFAULT_LOOK)).toEqual(DEFAULT_LOOK);
  });

  it('parses pasted JSON with ignored-key feedback and clear validation errors', () => {
    const ok = parseLookJson(
      JSON.stringify({ seaWaterColor: '#11AAEE', godRayColor: 'bad', junk: 42 }),
      DEFAULT_LOOK,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.appliedKeys).toEqual(['seaWaterColor']);
      expect(ok.ignoredKeys).toEqual(['godRayColor', 'junk']);
      expect(ok.values.seaWaterColor).toBe('#11aaee');
      expect(ok.values.godRayColor).toBe(DEFAULT_LOOK.godRayColor);
      expect(formatLookPasteStatus(ok.appliedKeys, ok.ignoredKeys)).toBe(
        'Applied 1, ignored 2 (godRayColor, junk)',
      );
    }
    expect(formatLookPasteStatus(['seaWaterColor', 'riverWaterColor'], [])).toBe('Applied 2 values');
    expect(formatLookPasteStatus(['seaWaterColor'], ['a', 'b', 'c', 'd'])).toBe(
      'Applied 1, ignored 4 (a, b, c +1)',
    );

    expect(parseLookJson('', DEFAULT_LOOK)).toEqual({ ok: false, error: 'Clipboard is empty' });
    expect(parseLookJson('{bad', DEFAULT_LOOK)).toEqual({ ok: false, error: 'Invalid JSON' });
    expect(parseLookJson('[1,2]', DEFAULT_LOOK)).toEqual({ ok: false, error: 'Expected a JSON object' });
    expect(parseLookJson('{"foo":"#112233"}', DEFAULT_LOOK)).toEqual({ ok: false, error: 'No valid Look values found' });
  });

  it('drives restore, paste -> diff -> onChange, debounced storage, reset, and flush-on-dispose', () => {
    let stored: string | null = serializeLook({ ...DEFAULT_LOOK, seaWaterColor: '#00cc88' });
    const writes: string[] = [];
    const patches: Array<Partial<LookSettings>> = [];
    let renders = 0;
    let nextId = 1;
    const pending = new Map<number, () => void>();
    const timer = {
      set(fn: () => void) {
        const id = nextId++;
        pending.set(id, fn);
        return id;
      },
      clear(id: unknown) {
        pending.delete(id as number);
      },
    };

    const ctrl = createLookController({
      initial: DEFAULT_LOOK,
      readStore: () => stored,
      writeStore: (raw) => {
        stored = raw;
        writes.push(raw);
      },
      onChange: (patch) => patches.push(patch),
      onRender: () => { renders++; },
      timer,
    });

    // Restored stored override fires onChange once with only the changed key.
    expect(patches).toEqual([{ seaWaterColor: '#00cc88' }]);
    expect(ctrl.isModified()).toBe(true);
    expect(writes).toHaveLength(0);

    // Paste applies valid keys, ignores invalid/unknown keys, emits diff, and schedules one debounced save.
    const pasted = ctrl.pasteText(JSON.stringify({ riverWaterColor: '#2088ff', godRayColor: 'nope', extra: 1 }));
    expect(pasted.ok).toBe(true);
    if (pasted.ok) {
      expect(pasted.message).toBe('Applied 1, ignored 2 (godRayColor, extra)');
      expect(pasted.diff).toEqual({ riverWaterColor: '#2088ff' });
    }
    expect(patches).toEqual([{ seaWaterColor: '#00cc88' }, { riverWaterColor: '#2088ff' }]);
    expect(renders).toBe(1);
    expect(writes).toHaveLength(0);
    expect(pending.size).toBe(1);

    // A second edit before the timer fires coalesces into one pending write.
    ctrl.commit({ godRayColor: '#ffaa55' });
    expect(pending.size).toBe(1);
    expect(writes).toHaveLength(0);

    // Firing the timer writes the latest state once.
    for (const fn of [...pending.values()]) fn();
    pending.clear();
    expect(writes).toHaveLength(1);
    expect(parseStoredLook(stored)).toEqual({
      ...DEFAULT_LOOK,
      seaWaterColor: '#00cc88',
      riverWaterColor: '#2088ff',
      godRayColor: '#ffaa55',
    });

    // Reset restores defaults and dispose() flushes the pending debounced write immediately.
    const resetDiff = ctrl.reset();
    expect(resetDiff).toEqual({
      seaWaterColor: DEFAULT_LOOK.seaWaterColor,
      riverWaterColor: DEFAULT_LOOK.riverWaterColor,
      godRayColor: DEFAULT_LOOK.godRayColor,
    });
    expect(ctrl.isModified()).toBe(false);
    expect(writes).toHaveLength(1);
    ctrl.dispose();
    expect(writes).toHaveLength(2);
    expect(parseStoredLook(stored)).toEqual(DEFAULT_LOOK);
    expect(pending.size).toBe(0);
  });
});

describe('sun, ambient, sky and fog Look values (#84)', () => {
  it('defaults equal the constants envLight.ts / envSky.ts shipped before #84', () => {
    // Literal values from main ccfdf80, asserted independently of any code path.
    expect(DEFAULT_LOOK.sunIntensity).toBe(3.5);
    expect(DEFAULT_LOOK.sunColorLow).toBe('#ff9a52');
    expect(DEFAULT_LOOK.sunColorMid).toBe('#ffd3a0');
    expect(DEFAULT_LOOK.sunColorHigh).toBe('#fff1d6');
    expect(DEFAULT_LOOK.shadowSoftness).toBe(2.0);
    expect(DEFAULT_LOOK.hemiSkyColor).toBe('#88b2e0');
    expect(DEFAULT_LOOK.hemiGroundColor).toBe('#6b5a3a');
    expect(DEFAULT_LOOK.hemiBase).toBe(0.12);
    expect(DEFAULT_LOOK.hemiRange).toBe(0.13);
    expect(DEFAULT_LOOK.skyGain).toBe(0.22);
    expect(DEFAULT_LOOK.skyHorizonDay).toBe('#9ec4e6');
    expect(DEFAULT_LOOK.skyHorizonDusk).toBe('#c98862');
    expect(DEFAULT_LOOK.skyZenithDay).toBe('#1d5ca8');
    expect(DEFAULT_LOOK.skyZenithDusk).toBe('#203864');
    // Fog followed the horizon colour untinted.
    expect(DEFAULT_LOOK.fogTint).toBe('#ffffff');
    expect(tintFromHex(DEFAULT_LOOK.fogTint)).toEqual([1, 1, 1]);
  });

  it('reproduces the old per-tier shadow radius 2.0 / 1.5 / 1.0 and scales continuously', () => {
    expect(shadowRadiusFor(2048, DEFAULT_LOOK.shadowSoftness)).toBe(2.0);
    expect(shadowRadiusFor(1024, DEFAULT_LOOK.shadowSoftness)).toBe(1.5);
    expect(shadowRadiusFor(512, DEFAULT_LOOK.shadowSoftness)).toBe(1.0);
    expect(shadowRadiusFor(2048, 3)).toBe(3);
    expect(shadowRadiusFor(2048, 0)).toBe(0);
  });

  it('keeps every numeric default inside its range and on its step grid', () => {
    for (const s of LOOK_SPECS) {
      if (s.kind !== 'range') continue;
      const v = DEFAULT_LOOK[s.key];
      expect(LOOK_RANGES[s.key]).toEqual({ min: s.min, max: s.max, step: s.step });
      expect(s.min).toBeLessThan(s.max);
      expect(v).toBeGreaterThanOrEqual(s.min);
      expect(v).toBeLessThanOrEqual(s.max);
      const steps = (v - s.min) / s.step;
      expect(Math.abs(steps - Math.round(steps))).toBeLessThan(1e-6);
      expect(Number(formatLookNumber(s, v))).toBeCloseTo(v, 10);
    }
  });

  it('sanitises numbers by type and range, and colours by hex', () => {
    expect(sanitizeLookPatch({
      sunIntensity: 99, hemiBase: -1, skyGain: 0.3, shadowSoftness: '2', hemiRange: Number.NaN,
      sunColorLow: '#FFAA00', fogTint: 12, skyZenithDay: 'blue',
    })).toEqual({ sunIntensity: 8, hemiBase: 0, skyGain: 0.3, sunColorLow: '#ffaa00' });
    expect(normalizeLookValue('sunIntensity', 'x', 3.5)).toBe(3.5);
    expect(normalizeLookValue('sunIntensity', 0.1, 3.5)).toBe(0.5);
    expect(normalizeLookValue('fogTint', '#ABCDEF', '#ffffff')).toBe('#abcdef');
    expect(normalizeLookValue('fogTint', 7, '#ffffff')).toBe('#ffffff');
  });

  it('loads an old #83 stored look (colours only) with the new keys at their defaults', () => {
    const old = JSON.stringify({
      shadowTintColor: '#dce7ff', highlightTintColor: '#fff1d9', godRayColor: '#ffdb9e',
      seaWaterColor: '#1188aa', riverWaterColor: '#0d8070',
    });
    expect(parseStoredLook(old, DEFAULT_LOOK)).toEqual({ ...DEFAULT_LOOK, seaWaterColor: '#1188aa' });
  });

  it('round-trips numeric values through copy/paste and storage', () => {
    const tuned: LookSettings = { ...DEFAULT_LOOK, sunIntensity: 3.9, hemiBase: 0.08, skyHorizonDusk: '#d09060' };
    expect(parseStoredLook(serializeLook(tuned), DEFAULT_LOOK)).toEqual(tuned);
    const res = parseLookJson(JSON.stringify({ sunIntensity: 4.2, hemiRange: 0.05, fogTint: 'nope' }), DEFAULT_LOOK);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.values).toEqual({ ...DEFAULT_LOOK, sunIntensity: 4.2, hemiRange: 0.05 });
      expect(res.appliedKeys.sort()).toEqual(['hemiRange', 'sunIntensity']);
      expect(res.ignoredKeys).toEqual(['fogTint']);
    }
    expect(parseLookJson('{"sunIntensity":"4"}', DEFAULT_LOOK)).toEqual({ ok: false, error: 'No valid Look values found' });
  });

  it('controller emits numeric diffs and reset restores numeric defaults', () => {
    const patches: Array<Partial<LookSettings>> = [];
    const ctrl = createLookController({
      initial: DEFAULT_LOOK, readStore: () => null, writeStore: () => {}, onChange: (p) => patches.push(p),
      timer: { set: () => 0, clear: () => {} },
    });
    ctrl.commit({ skyGain: 0.3 });
    ctrl.commit({ skyGain: 0.3 });
    ctrl.commit({ sunIntensity: 100 });
    expect(patches).toEqual([{ skyGain: 0.3 }, { sunIntensity: 8 }]);
    expect(ctrl.reset()).toEqual({ skyGain: DEFAULT_LOOK.skyGain, sunIntensity: DEFAULT_LOOK.sunIntensity });
  });
});

describe('env re-bake throttle (#84)', () => {
  const at = (over: Partial<RebakeState>): RebakeState => ({ ...createRebakeState(), first: false, bakedAt: 10, ...over });

  it('keeps the pre-#84 sun rule: first bake, then angle > 2 degrees and > 0.5 s', () => {
    expect(REBAKE_ANGLE).toBeCloseTo(Math.PI / 90, 12);
    expect(REBAKE_MIN_INTERVAL).toBe(0.5);
    expect(shouldRebake(createRebakeState(), 0)).toBe(true);
    expect(shouldRebake(at({}), 20)).toBe(false);
    expect(shouldRebake(at({ sunAngle: REBAKE_ANGLE * 2 }), 10.4)).toBe(false);
    expect(shouldRebake(at({ sunAngle: REBAKE_ANGLE * 2 }), 10.6)).toBe(true);
    expect(shouldRebake(at({ sunAngle: REBAKE_ANGLE * 0.5 }), 30)).toBe(false);
  });

  it('bakes a single Look change once it has settled', () => {
    const s = at({});
    markLookChanged(s, 20);
    expect(shouldRebake(s, 20 + LOOK_REBAKE_SETTLE / 2)).toBe(false);
    expect(shouldRebake(s, 20 + LOOK_REBAKE_SETTLE + 0.001)).toBe(true);
    markBaked(s, 20.2);
    expect(shouldRebake(s, 25)).toBe(false);
  });

  it('coalesces a continuous drag into one bake per LOOK_REBAKE_MAX_WAIT, plus a trailing bake', () => {
    // A 3 s drag at 60 fps with the slider moving every frame, then release.
    const s = at({});
    const bakes: number[] = [];
    let lastChange = 0;
    for (let f = 0; f <= 300; f++) {
      const t = 5 + f / 60;
      if (f <= 180) { markLookChanged(s, t); lastChange = t; }
      if (shouldRebake(s, t)) { bakes.push(t); markBaked(s, t); }
    }
    for (let i = 1; i < bakes.length; i++) expect(bakes[i]! - bakes[i - 1]!).toBeGreaterThanOrEqual(LOOK_REBAKE_SETTLE - 1e-9);
    const during = bakes.filter((t) => t <= 8);
    expect(during.length).toBeLessThanOrEqual(Math.ceil(3 / LOOK_REBAKE_MAX_WAIT));
    expect(during.length).toBeGreaterThanOrEqual(Math.floor(3 / LOOK_REBAKE_MAX_WAIT) - 1);
    // The final value is baked once the slider rests: within the settle time plus one frame.
    const last = bakes[bakes.length - 1]!;
    expect(last).toBeGreaterThan(lastChange);
    expect(last).toBeLessThanOrEqual(lastChange + LOOK_REBAKE_SETTLE + 1 / 60 + 1e-9);
    expect(s.lookDirty).toBe(false);
  });

  it('a sun bake also clears a pending Look change', () => {
    const s = at({ sunAngle: REBAKE_ANGLE * 3 });
    markLookChanged(s, 10.55);
    expect(shouldRebake(s, 10.6)).toBe(true);
    markBaked(s, 10.6);
    s.sunAngle = 0;
    expect(shouldRebake(s, 11)).toBe(false);
  });
});

describe('terrain & foliage Look palettes (#85)', () => {
  it('reproduces every shipped terrainLook.ts and foliage baseline constant at DEFAULT_LOOK', () => {
    const t = terrainLookPalette(DEFAULT_LOOK);
    expect(maxDiff(t.procBase, [1.1, 1.12, 0.62])).toBeLessThan(1e-5);
    expect(maxDiff(t.procMeadow, [1.5, 1.22, 0.4])).toBeLessThan(1e-5);
    expect(maxDiff(t.procMoist, [0.62, 1.18, 0.48])).toBeLessThan(1e-5);
    expect(maxDiff(t.procDry, [1.25, 1.05, 0.56])).toBeLessThan(1e-5);
    expect(maxDiff(t.procHigh, [0.85, 0.86, 0.66])).toBeLessThan(1e-5);
    expect(maxDiff(t.photoBase, [1.0, 1.13, 0.94])).toBeLessThan(1e-5);
    expect(maxDiff(t.photoMeadow, [1.3, 1.25, 0.72])).toBeLessThan(1e-5);
    expect(maxDiff(t.photoMoist, [0.78, 1.2, 0.8])).toBeLessThan(1e-5);
    expect(maxDiff(t.photoDry, [1.18, 1.08, 0.82])).toBeLessThan(1e-5);
    expect(maxDiff(t.photoHigh, [0.94, 1.0, 0.88])).toBeLessThan(1e-5);
    expect(maxDiff(t.cliffDark, [0.36, 0.22, 0.12])).toBeLessThan(1e-5);
    expect(maxDiff(t.cliffShadow, [0.25, 0.16, 0.1])).toBeLessThan(1e-5);
    expect(maxDiff(t.cliffWarm, [0.56, 0.38, 0.19])).toBeLessThan(1e-5);
    expect(maxDiff(t.cliffPale, [0.6, 0.49, 0.34])).toBeLessThan(1e-5);
    expect(maxDiff(t.peakLight, [0.42, 0.37, 0.31])).toBeLessThan(1e-5);
    expect(maxDiff(t.peakDark, [0.3, 0.25, 0.2])).toBeLessThan(1e-5);
    expect(maxDiff(t.pebbleLight, [0.64, 0.58, 0.47])).toBeLessThan(1e-5);
    expect(maxDiff(t.pebbleDark, [0.38, 0.36, 0.32])).toBeLessThan(1e-5);
    expect(maxDiff(t.siltLight, [0.54, 0.49, 0.37])).toBeLessThan(1e-5);
    expect(maxDiff(t.siltDark, [0.38, 0.39, 0.29])).toBeLessThan(1e-5);

    const f = foliageLookPalette(DEFAULT_LOOK);
    expect(f.broadleaf).toEqual([1, 1, 1]);
    expect(f.bush).toEqual([1, 1, 1]);
    expect(f.conifer).toEqual([1, 1, 1]);
    expect(f.trunk).toEqual([1, 1, 1]);
  });

  it('scales terrain and foliage palettes continuously without discontinuities', () => {
    const t0 = terrainLookPalette(DEFAULT_LOOK);
    const t1 = terrainLookPalette({ ...DEFAULT_LOOK, terrainGrassBase: '#9ab079', terrainCliffDark: '#5c3820' });
    expect(maxDiff(t0.photoBase, t1.photoBase)).toBeLessThan(0.02);
    expect(maxDiff(t0.cliffDark, t1.cliffDark)).toBeLessThan(0.02);
    expect(t1.photoBase[2]).toBeGreaterThan(t0.photoBase[2]);

    const fDark = foliageLookPalette({ ...DEFAULT_LOOK, foliageBroadleafTint: '#80a080', foliageTrunkTint: '#806050' });
    expect(fDark.broadleaf[1]).toBeGreaterThan(fDark.broadleaf[0]);
    expect(fDark.broadleaf[0]).toBeLessThan(0.3);
    expect(fDark.trunk[0]).toBeGreaterThan(fDark.trunk[2]);
  });
});
