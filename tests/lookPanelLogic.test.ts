import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOOK, hexToRgb, isValidHex, normalizeHex, riverWaterPalette, seaWaterPalette, tintFromHex,
} from '../src/render/look';
import {
  LOOK_SPECS, LOOK_STORAGE_KEY, diffLook, isLookEnabled, parseLookJson, parseStoredLook,
  sanitizeLookPatch, serializeLook,
} from '../src/ui/lookPanelLogic';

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

  it('maps shadow/highlight tint hexes around neutral white without darkening', () => {
    expect(tintFromHex('#ffffff')).toEqual([1, 1, 1]);
    expect(tintFromHex('#000000')).toEqual([1, 1, 1]);
    const cool = tintFromHex(DEFAULT_LOOK.shadowTintColor);
    expect(cool[0]).toBeCloseTo(0.93, 1);
    expect(cool[1]).toBeCloseTo(0.98, 1);
    expect(cool[2]).toBeCloseTo(1.08, 1);
    const warm = tintFromHex(DEFAULT_LOOK.highlightTintColor);
    expect(warm[0]).toBeGreaterThan(warm[2]);
  });

  it('derives exact shader defaults and hue-faithful sea/river water palettes', () => {
    const seaDef = seaWaterPalette(DEFAULT_LOOK.seaWaterColor);
    expect(seaDef.shallow[0]).toBeCloseTo(Math.pow(0.08, 2.2) * 1.2, 5);
    expect(seaDef.shallow[1]).toBeCloseTo(Math.pow(0.68, 2.2) * 1.2, 5);
    expect(seaDef.deep[2]).toBeCloseTo(Math.pow(0.36, 2.2) * 1.25, 5);

    const seaEmerald = seaWaterPalette('#00e090');
    expect(seaEmerald.shallow[1]).toBeGreaterThan(seaEmerald.shallow[2]);
    expect(seaEmerald.shallow[0]).toBeCloseTo(0, 5);
    expect(seaEmerald.deep[1]).toBeLessThan(seaEmerald.shallow[1]);

    const riverDef = riverWaterPalette(DEFAULT_LOOK.riverWaterColor);
    expect(riverDef.mid[1]).toBeCloseTo(Math.pow(0.5, 2.2), 5);
    expect(riverDef.shallow[1]).toBeGreaterThan(riverDef.mid[1]);
    expect(riverDef.deep[1]).toBeLessThan(riverDef.mid[1]);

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

  it('parses pasted JSON with clear validation errors', () => {
    const ok = parseLookJson(JSON.stringify({ seaWaterColor: '#11AAEE', godRayColor: '#ffcc88', ignored: 42 }), DEFAULT_LOOK);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.appliedKeys.sort()).toEqual(['godRayColor', 'seaWaterColor']);
      expect(ok.values.seaWaterColor).toBe('#11aaee');
      expect(ok.values.godRayColor).toBe('#ffcc88');
      expect(ok.values.riverWaterColor).toBe(DEFAULT_LOOK.riverWaterColor);
    }

    expect(parseLookJson('', DEFAULT_LOOK)).toEqual({ ok: false, error: 'Clipboard is empty' });
    expect(parseLookJson('{bad', DEFAULT_LOOK)).toEqual({ ok: false, error: 'Invalid JSON' });
    expect(parseLookJson('[1,2]', DEFAULT_LOOK)).toEqual({ ok: false, error: 'Expected a JSON object' });
    expect(parseLookJson('{"foo":"#112233"}', DEFAULT_LOOK)).toEqual({ ok: false, error: 'No valid Look colours found' });
  });
});
