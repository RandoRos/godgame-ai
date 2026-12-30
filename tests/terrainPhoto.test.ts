import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, PRESETS } from '../src/render/settings';
import {
  PHOTO_PARAMS,
  derivePhotoLayer,
  gradeAlbedo,
  heightFromAlbedo,
  loadPhotoLayers,
  packPhotoLayer,
  photoDetailUrl,
  photoUrl,
} from '../src/render/terrainPhoto';
import { TERRAIN_LAYERS, createTerrainTextures } from '../src/render/texturesTerrain';
import { parseStoredSettings, sanitizeValue, specFor } from '../src/ui/settingsPanelLogic';

const N = 32;

function image(f: (x: number, y: number) => number): Uint8Array {
  const a = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const v = Math.round(f(x, y));
      const i = (y * N + x) * 4;
      a[i] = v; a[i + 1] = v; a[i + 2] = v; a[i + 3] = 255;
    }
  }
  return a;
}

/** A periodic bump field so the wrap-aware filters see a tileable input. */
const bumps = (x: number, y: number) => 128 + 60 * Math.sin((x / N) * Math.PI * 8) * Math.cos((y / N) * Math.PI * 6);

describe('heightFromAlbedo', () => {
  it('returns one value per texel in 0..1 and spans the range', () => {
    const h = heightFromAlbedo(image(bumps), N);
    expect(h.length).toBe(N * N);
    let lo = 1, hi = 0;
    for (const v of h) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    expect(lo).toBeGreaterThanOrEqual(0);
    expect(hi).toBeLessThanOrEqual(1);
    expect(hi - lo).toBeGreaterThan(0.8);
  });

  it('is finite on a flat image', () => {
    const h = heightFromAlbedo(image(() => 100), N);
    for (const v of h) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('packPhotoLayer', () => {
  it('packs pre-baked albedo RGB and detail (normal XY + height) into layer textures without blurring', () => {
    const n = 4;
    const alb = new Uint8Array(n * n * 4);
    const det = new Uint8Array(n * n * 4);
    for (let i = 0; i < n * n; i++) {
      alb[i * 4] = 90; alb[i * 4 + 1] = 130; alb[i * 4 + 2] = 40; alb[i * 4 + 3] = 255;
      // Pixel 0: height 0; pixel 1: height 255.
      det[i * 4] = 120; det[i * 4 + 1] = 140; det[i * 4 + 2] = i === 0 ? 0 : 255; det[i * 4 + 3] = 255;
    }
    const packed = packPhotoLayer(alb, det, n, PHOTO_PARAMS.grass);
    expect(packed.albedo[0]).toBe(90);
    expect(packed.albedo[1]).toBe(130);
    expect(packed.albedo[2]).toBe(40);
    expect(packed.albedo[3]).toBe(0);
    expect(packed.albedo[7]).toBe(255);
    expect(packed.detail[0]).toBe(120);
    expect(packed.detail[1]).toBe(140);
    expect(packed.detail[2]).toBe(Math.round(PHOTO_PARAMS.grass.roughLo * 255));
    expect(packed.detail[3]).toBe(Math.round(PHOTO_PARAMS.grass.cavLo * 255));
    expect(packed.detail[6]).toBe(Math.round(PHOTO_PARAMS.grass.roughHi * 255));
    expect(packed.detail[7]).toBe(Math.round(PHOTO_PARAMS.grass.cavHi * 255));
  });

  it('rejects mismatched buffer sizes', () => {
    expect(() => packPhotoLayer(new Uint8Array(4), new Uint8Array(16), 2, PHOTO_PARAMS.dirt)).toThrow(RangeError);
  });
});

describe('derivePhotoLayer', () => {
  it('gives a flat normal (0.5, 0.5) and in-range height alpha for a flat image', () => {
    const { albedo, detail } = derivePhotoLayer(image(() => 120), N, PHOTO_PARAMS.grass);
    expect(albedo.length).toBe(N * N * 4);
    expect(detail.length).toBe(N * N * 4);
    for (let i = 0; i < N * N; i++) {
      expect(Math.abs(detail[i * 4]! - 128)).toBeLessThanOrEqual(1);
      expect(Math.abs(detail[i * 4 + 1]! - 128)).toBeLessThanOrEqual(1);
      // Albedo alpha carries the derived height (used for height-aware blends).
      expect(albedo[i * 4 + 3]).toBeGreaterThanOrEqual(0);
      expect(albedo[i * 4 + 3]).toBeLessThanOrEqual(255);
      expect(albedo[i * 4]).toBe(albedo[0]);
    }
  });

  it('tilts the normal away from rising height', () => {
    // One bright vertical stripe: left of it height rises with +x, so the x normal must point to -x (< 0.5).
    const { detail } = derivePhotoLayer(image((x) => (x === 16 ? 255 : 40)), N, PHOTO_PARAMS.dirt);
    const at = (x: number, y: number) => detail[(y * N + x) * 4];
    expect(at(15, 8)).toBeLessThan(128);
    expect(at(17, 8)).toBeGreaterThan(128);
  });

  it('rejects a buffer of the wrong size', () => {
    expect(() => derivePhotoLayer(new Uint8Array(10), N, PHOTO_PARAMS.grass)).toThrow(RangeError);
  });
});

describe('gradeAlbedo', () => {
  it('pulls both dark and bright sides toward mid grey when contrast < 1', () => {
    const out = gradeAlbedo(image((x) => (x < N / 2 ? 20 : 235)), N, { contrast: 0.5, saturation: 1, gain: 1 });
    // gradeAlbedo returns RGB8 (3 bytes per pixel); x = 0 is dark (20), x = N - 1 on row 0 is bright (235).
    expect(out[0]).toBeGreaterThan(20);
    expect(out[(N - 1) * 3]).toBeLessThan(235);
    expect(out[(N - 1) * 3]).toBeGreaterThan(128);
  });
});

describe('photoUrl / photoDetailUrl', () => {
  it('joins the Vite base and the layer name', () => {
    expect(photoUrl('grass', '/')).toBe('/textures/terrain/grass.webp');
    expect(photoUrl('dirt', '/godgame/')).toBe('/godgame/textures/terrain/dirt.webp');
    expect(photoDetailUrl('grass', '/')).toBe('/textures/terrain/grass-detail.webp');
    expect(photoDetailUrl('dirt', '/godgame/')).toBe('/godgame/textures/terrain/dirt-detail.webp');
  });
});

describe('TerrainTextures readLayer / writeLayer / skipLayers', () => {
  it('round-trips one layer and leaves the others alone', () => {
    const tex = createTerrainTextures(16);
    const sand = tex.readLayer(TERRAIN_LAYERS.sand);
    const a = new Uint8Array(16 * 16 * 4).fill(7);
    const d = new Uint8Array(16 * 16 * 4).fill(9);
    tex.writeLayer(TERRAIN_LAYERS.dirt, a, d);
    expect(tex.readLayer(TERRAIN_LAYERS.dirt)).toEqual({ albedo: a, detail: d });
    expect(tex.readLayer(TERRAIN_LAYERS.sand)).toEqual(sand);
    expect(() => tex.writeLayer(9, a, d)).toThrow(RangeError);
    expect(() => tex.writeLayer(0, new Uint8Array(4), d)).toThrow(RangeError);
    tex.dispose();
  });

  it('defers skipped layers until written or baked procedurally on demand', () => {
    const full = createTerrainTextures(16);
    const skipped = createTerrainTextures(16, new Set([TERRAIN_LAYERS.grass, TERRAIN_LAYERS.dirt]));
    expect(skipped.isPopulated(TERRAIN_LAYERS.grass)).toBe(false);
    expect(skipped.isPopulated(TERRAIN_LAYERS.dirt)).toBe(false);
    expect(skipped.isPopulated(TERRAIN_LAYERS.sand)).toBe(true);
    expect(skipped.bakeProcedural(TERRAIN_LAYERS.grass)).toEqual(full.readLayer(TERRAIN_LAYERS.grass));
    expect(skipped.bakeProcedural(TERRAIN_LAYERS.dirt)).toEqual(full.readLayer(TERRAIN_LAYERS.dirt));
    full.dispose();
    skipped.dispose();
  });
});

describe('loadPhotoLayers', () => {
  it('falls back to procedural with a warning when a layer fails, and toggles the loaded one', async () => {
    const n = 16;
    const tex = createTerrainTextures(n, new Set([TERRAIN_LAYERS.grass, TERRAIN_LAYERS.dirt]));
    const procGrass = tex.bakeProcedural(TERRAIN_LAYERS.grass);
    const procDirt = tex.bakeProcedural(TERRAIN_LAYERS.dirt);
    const warn = vi.fn();
    const progress: number[] = [];
    const alb = new Uint8ClampedArray(n * n * 4).fill(200);
    const det = new Uint8ClampedArray(n * n * 4).fill(128);
    const photo = await loadPhotoLayers(tex, {
      warn,
      onProgress: (p) => progress.push(p),
      loadRgba: async (layer) => {
        if (layer === 'dirt') throw new Error('HTTP 404');
        return alb;
      },
      loadDetailRgba: async () => det,
    });
    expect(photo.loaded).toEqual({ grass: true, dirt: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/dirt.*procedural/);
    expect(progress.at(-1)).toBe(1);
    // Failed skipped layer was populated with procedural fallback immediately.
    expect(tex.isPopulated(TERRAIN_LAYERS.dirt)).toBe(true);
    expect(tex.readLayer(TERRAIN_LAYERS.dirt)).toEqual(procDirt);

    expect(photo.setEnabled(true)).toEqual({ grass: true, dirt: false });
    expect(tex.readLayer(TERRAIN_LAYERS.grass)).not.toEqual(procGrass);
    expect(tex.readLayer(TERRAIN_LAYERS.dirt)).toEqual(procDirt);

    expect(photo.setEnabled(false)).toEqual({ grass: false, dirt: false });
    expect(tex.readLayer(TERRAIN_LAYERS.grass)).toEqual(procGrass);
    tex.dispose();
  });

  it('populates skipped layers procedurally if setEnabled(false) is called before enabling photos', async () => {
    const n = 16;
    const tex = createTerrainTextures(n, new Set([TERRAIN_LAYERS.grass, TERRAIN_LAYERS.dirt]));
    const expectedGrass = tex.bakeProcedural(TERRAIN_LAYERS.grass);
    const alb = new Uint8ClampedArray(n * n * 4).fill(180);
    const det = new Uint8ClampedArray(n * n * 4).fill(128);
    const photo = await loadPhotoLayers(tex, {
      loadRgba: async () => alb,
      loadDetailRgba: async () => det,
    });
    expect(tex.isPopulated(TERRAIN_LAYERS.grass)).toBe(false);
    expect(photo.setEnabled(false)).toEqual({ grass: false, dirt: false });
    expect(tex.isPopulated(TERRAIN_LAYERS.grass)).toBe(true);
    expect(tex.readLayer(TERRAIN_LAYERS.grass)).toEqual(expectedGrass);
    tex.dispose();
  });

  it('never rejects when every layer fails', async () => {
    const tex = createTerrainTextures(16);
    const warn = vi.fn();
    const photo = await loadPhotoLayers(tex, { warn, loadRgba: async () => { throw new Error('offline'); } });
    expect(photo.loaded).toEqual({ grass: false, dirt: false });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(photo.setEnabled(true)).toEqual({ grass: false, dirt: false });
    tex.dispose();
  });
});

describe('terrainPhotoTextures setting', () => {
  it('defaults on in every preset and has a World toggle spec', () => {
    for (const p of Object.values(PRESETS)) expect(p.terrainPhotoTextures).toBe(true);
    const spec = specFor('terrainPhotoTextures');
    expect(spec?.group).toBe('World');
    expect(spec?.kind).toBe('toggle');
  });

  it('sanitises to a boolean and survives a stored round trip', () => {
    expect(sanitizeValue('terrainPhotoTextures', false)).toBe(false);
    const s = parseStoredSettings(JSON.stringify({ terrainPhotoTextures: false }), DEFAULT_SETTINGS);
    expect(s.terrainPhotoTextures).toBe(false);
    expect(parseStoredSettings(JSON.stringify({}), DEFAULT_SETTINGS).terrainPhotoTextures).toBe(true);
  });
});
