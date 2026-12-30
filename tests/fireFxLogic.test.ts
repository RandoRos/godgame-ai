// Pure fire VFX logic (#77): flipbook atlas maths, stage-to-intensity mapping, smoothing, LOD and the particle pool.
import { describe, expect, it } from 'vitest';
import {
  FAR_LOD, FIRE_PROFILES, FLIPBOOK, FULL_FIRES, LEVEL_KEYS, ParticlePool, approach, approachLevels, emitCount,
  fireProfile, flipbookCell, flipbookUv, lodScale, stageTargets, zeroLevels,
} from '../src/render/fireFxLogic';

describe('flipbook atlas', () => {
  it('packs the 24-frame blaze into rows 0-2 and the 8 tongues into row 3 of an 8x4 atlas', () => {
    expect(FLIPBOOK.cols * FLIPBOOK.rows).toBe(FLIPBOOK.groups[0].frames + FLIPBOOK.groups[1].frames);
    expect(flipbookCell(0, 0)).toEqual({ col: 0, row: 0 });
    expect(flipbookCell(0, 9)).toEqual({ col: 1, row: 1 });
    expect(flipbookCell(0, 23)).toEqual({ col: 7, row: 2 });
    expect(flipbookCell(1, 0)).toEqual({ col: 0, row: 3 });
    expect(flipbookCell(1, 7)).toEqual({ col: 7, row: 3 });
  });

  it('wraps frames so the loop is seamless, including negative and fractional frames', () => {
    expect(flipbookCell(0, 24)).toEqual(flipbookCell(0, 0));
    expect(flipbookCell(0, -1)).toEqual(flipbookCell(0, 23));
    expect(flipbookCell(1, 8.7)).toEqual(flipbookCell(1, 0));
  });

  it('maps quad UVs into the cell (flipY = false: image row 0 at v = 0, quad bottom at the cell bottom)', () => {
    const [u0, v0] = flipbookUv(0, 0, 0, 0);
    const [u1, v1] = flipbookUv(0, 0, 1, 1);
    expect(u0).toBeCloseTo(0); expect(u1).toBeCloseTo(1 / 8);
    expect(v0).toBeCloseTo(1 / 4); expect(v1).toBeCloseTo(0);
    const [u, v] = flipbookUv(1, 3, 0.5, 0.5);
    expect(u).toBeCloseTo(3.5 / 8); expect(v).toBeCloseTo(3.5 / 4);
  });
});

describe('fire profiles', () => {
  it('cover forest + 5 tiers, grow with the tier and clamp out-of-range levels', () => {
    expect(FIRE_PROFILES.length).toBe(6);
    for (let i = 2; i < 6; i++) expect(FIRE_PROFILES[i]!.flame).toBeGreaterThanOrEqual(FIRE_PROFILES[i - 1]!.flame);
    expect(fireProfile(9)).toBe(FIRE_PROFILES[5]);
    expect(fireProfile(-2)).toBe(FIRE_PROFILES[0]);
  });

  it('anchors the castle blaze on its walls, well below its 2.4-unit tower tops', () => {
    const c = fireProfile(5);
    expect(c.body + 0.5 * c.flame).toBeLessThan(2.4);
  });
});

describe('stage targets', () => {
  const t = zeroLevels();
  it('ignition is small, engulfed peaks, ruin is low and fades to nothing', () => {
    stageTargets(1, 0.5, t);
    const ign = { ...t };
    stageTargets(2, 0.5, t);
    const eng = { ...t };
    stageTargets(3, 0.2, t);
    const ruin = { ...t };
    expect(ign.ignite).toBeGreaterThan(0); expect(ign.engulf).toBe(0);
    expect(eng.engulf).toBe(1); expect(eng.smoke).toBe(1); expect(eng.dark).toBe(1);
    expect(eng.spark).toBeGreaterThan(ign.spark); expect(eng.smoke).toBeGreaterThan(ign.smoke);
    expect(ruin.engulf).toBe(0); expect(ruin.ruin).toBeGreaterThan(0);
    expect(ruin.smoke).toBeLessThan(eng.smoke);
    stageTargets(3, 1, t);
    expect(t.ruin).toBe(0); expect(t.spark).toBe(0);
    expect(t.scorch).toBeGreaterThan(0.5); // dark scorched ground stays
  });

  it('grows through ignition and eases off at the end of the blaze', () => {
    expect(stageTargets(1, 0, t).ignite).toBeLessThan(stageTargets(1, 1, zeroLevels()).ignite);
    expect(stageTargets(2, 1, t).engulf).toBeLessThan(1);
    expect(stageTargets(2, 0.5, t).engulf).toBe(1);
  });

  it('zeroes every level for an unknown stage and clamps progress', () => {
    stageTargets(0, 0.5, t);
    for (const k of LEVEL_KEYS) expect(t[k]).toBe(0);
    expect(stageTargets(2, 5, zeroLevels())).toEqual(stageTargets(2, 1, zeroLevels()));
  });
});

describe('smoothing', () => {
  it('approaches the target frame-rate independently (60 vs 30 fps)', () => {
    let a = 0, b = 0;
    for (let i = 0; i < 60; i++) a = approach(a, 1, 1 / 60);
    for (let i = 0; i < 30; i++) b = approach(b, 1, 1 / 30);
    expect(a).toBeCloseTo(b, 6);
    expect(a).toBeGreaterThan(0.95); // ~1 s ramp
    expect(approach(0.3, 1, 0)).toBe(0.3);
  });

  it('approachLevels snaps tiny leftovers to zero and reports the largest level', () => {
    const cur = zeroLevels(); cur.engulf = 0.0005; cur.smoke = 0.4;
    const max = approachLevels(cur, zeroLevels(), 1 / 60);
    expect(cur.engulf).toBe(0);
    expect(max).toBeCloseTo(cur.smoke);
  });
});

describe('budget', () => {
  it('gives the nearest FULL_FIRES fires full emitters and the rest FAR_LOD', () => {
    expect(lodScale(0)).toBe(1);
    expect(lodScale(FULL_FIRES - 1)).toBe(1);
    expect(lodScale(FULL_FIRES)).toBe(FAR_LOD);
    expect(FAR_LOD).toBeLessThan(1);
  });

  it('emitCount spawns whole particles and carries the remainder', () => {
    const acc = { v: 0 };
    let n = 0;
    for (let i = 0; i < 60; i++) n += emitCount(acc, 10, 1 / 60);
    expect(n).toBeGreaterThanOrEqual(9); expect(n).toBeLessThanOrEqual(10);
    expect(emitCount(acc, -5, 1)).toBe(0);
  });

  it('ParticlePool is fixed-size, zeroes new slots and swap-removes', () => {
    const p = new ParticlePool(3, 2);
    const a = p.spawn(); p.data[a] = 1;
    const b = p.spawn(); p.data[b] = 2;
    const c = p.spawn(); p.data[c] = 3;
    expect(p.spawn()).toBe(-1);
    p.kill(0);
    expect(p.count).toBe(2);
    expect(p.data[0]).toBe(3);
    const d = p.spawn();
    expect(d).toBe(4);
    expect(p.data[d]).toBe(0);
    p.clear();
    expect(p.count).toBe(0);
  });
});
