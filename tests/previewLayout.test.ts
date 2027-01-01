import { describe, expect, it } from 'vitest';
import { createRiverFixture } from '../src/render/freshwaterFixture';
import { forestCanopy, hash01, packVillages, pickFires } from '../src/render/previewLayout';
import { ENDGOAL_FIRES, ENDGOAL_TIERS, buildHouses, wetTile } from '../src/render/preview';
import type { Terrain } from '../src/sim/types';

/** Flat square map at level 2, no water. */
function flatTerrain(size: number): Terrain {
  const n = size + 1;
  return {
    size, heights: new Float32Array(n * n).fill(2),
    heightAt: () => 2, raise() {}, lower() {},
    isFlat: (x, z) => x >= 0 && z >= 0 && x < size && z < size,
  };
}

const cheb = (a: { x: number; z: number }, b: { x: number; z: number }): number => Math.max(Math.abs(a.x - b.x), Math.abs(a.z - b.z));

describe('end-goal preview layout (#109)', () => {
  it('packs the asked tiers and keeps the sim spacing and yard rules', () => {
    const t = flatTerrain(40);
    const tiers = [20, 10, 5, 2, 1];
    const h = packVillages(t, () => false, [{ cx: 20, cz: 20, tribe: 0, tiers }]);
    expect([1, 2, 3, 4, 5].map((l) => h.filter((q) => q.level === l).length)).toEqual(tiers);
    for (let i = 0; i < h.length; i++) {
      for (let j = i + 1; j < h.length; j++) {
        const d = cheb(h[i]!, h[j]!);
        expect(d).toBeGreaterThanOrEqual(2);
        if (h[i]!.level >= 3 || h[j]!.level >= 3) expect(d).toBeGreaterThan(2);
        if (h[i]!.level >= 4 && h[j]!.level >= 4) expect(d).toBeGreaterThan(4);
      }
    }
  });

  it('stops when the land runs out and never uses blocked tiles', () => {
    const t = flatTerrain(8);
    const blocked = (x: number): boolean => x >= 4;
    const h = packVillages(t, blocked, [{ cx: 2, cz: 4, tribe: 1, tiers: [100] }]);
    expect(h.length).toBeGreaterThan(0);
    expect(h.length).toBeLessThan(100);
    expect(h.every((q) => q.x < 4 && q.tribe === 1 && q.village === 0)).toBe(true);
  });

  it('end-goal preset: 210 plots (180 standing + 30 fires) over all five tiers, both tribes, off the water', () => {
    const f = createRiverFixture();
    const h = buildHouses(true, f);
    const perVillage = ENDGOAL_TIERS.reduce((a, b) => a + b, 0);
    expect(h.length).toBe(2 * perVillage);
    expect(h.length - ENDGOAL_FIRES).toBe(180);
    for (const tribe of [0, 1] as const) {
      expect([1, 2, 3, 4, 5].map((l) => h.filter((q) => q.tribe === tribe && q.level === l).length)).toEqual([...ENDGOAL_TIERS]);
    }
    const wet = wetTile(f);
    expect(h.every((q) => f.terrain.isFlat(q.x, q.z) && !wet(q.x, q.z))).toBe(true);
    // Blue north of the river, red south of it.
    expect(h.filter((q) => q.tribe === 0).every((q) => q.z < 33)).toBe(true);
    expect(h.filter((q) => q.tribe === 1).every((q) => q.z >= 33)).toBe(true);
  });

  it('is deterministic', () => {
    expect(buildHouses(true, createRiverFixture())).toEqual(buildHouses(true, createRiverFixture()));
    const f = createRiverFixture();
    const h = buildHouses(true, f);
    expect(forestCanopy(64, h, wetTile(f))).toEqual(forestCanopy(64, h, wetTile(f)));
  });

  it('forest: dense canopy on free land, clear of houses and water', () => {
    const f = createRiverFixture();
    const h = buildHouses(true, f);
    const wet = wetTile(f);
    const forest = forestCanopy(64, h, wet);
    let trees = 0;
    for (let z = 0; z < 64; z++) {
      for (let x = 0; x < 64; x++) {
        if (!forest[z * 64 + x]) continue;
        trees++;
        expect(wet(x, z)).toBe(false);
        expect(h.every((q) => cheb(q, { x, z }) >= 3)).toBe(true);
      }
    }
    expect(trees).toBeGreaterThan(500);
  });

  it('fires: n picks spread over the list, stages 1-3 in equal shares', () => {
    const p = pickFires(210, ENDGOAL_FIRES);
    expect(p).toHaveLength(30);
    expect(new Set(p.map((q) => q.index)).size).toBe(30);
    expect(p.every((q) => q.index >= 0 && q.index < 210)).toBe(true);
    expect([1, 2, 3].map((s) => p.filter((q) => q.stage === s).length)).toEqual([10, 10, 10]);
    expect(pickFires(5, 30)).toHaveLength(5);
    expect(hash01(3, 4, 5)).toBe(hash01(3, 4, 5));
  });
});
