import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOK, godRayColorFromHex, hexToRgb, highlightTintFromHex, isValidHex, normalizeHex,
  riverWaterPalette, seaWaterPalette, shadowTintFromHex, tintFromHex, type LookSettings,
} from '../src/render/look';
import {
  LOOK_SPECS, LOOK_STORAGE_KEY, createLookController, diffLook, formatLookPasteStatus,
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
  it('has one color spec for every DEFAULT_LOOK key and a dedicated localStorage key', () => {
    expect(LOOK_STORAGE_KEY).toBe('gg.lookSettings');
    expect(LOOK_SPECS.map((s) => s.key).sort()).toEqual(Object.keys(DEFAULT_LOOK).sort());
    for (const s of LOOK_SPECS) expect(s.kind).toBe('color');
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
    expect(parseLookJson('{"foo":"#112233"}', DEFAULT_LOOK)).toEqual({ ok: false, error: 'No valid Look colours found' });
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
