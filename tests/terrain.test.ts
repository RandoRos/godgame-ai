import { describe, expect, it } from 'vitest';
import { GRID_SIZE, WATER_LEVEL } from '../src/sim';
import { createTerrain, tileCornerHeights, MIN_HEIGHT, MAX_HEIGHT } from '../src/sim/terrain';
import type { Terrain } from '../src/sim';

function stepOk(t: Terrain): boolean {
  const n = t.size + 1;
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++)
      for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [1, -1]] as const) {
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
        if (Math.abs(t.heights[z * n + x] - t.heights[nz * n + nx]) > 1) return false;
      }
  return true;
}

describe('terrain', () => {
  it('has correct size and integer heights', () => {
    const t = createTerrain();
    expect(t.size).toBe(GRID_SIZE);
    expect(t.heights.length).toBe((GRID_SIZE + 1) ** 2);
    expect(t.heights.every(Number.isInteger)).toBe(true);
  });

  it('is deterministic per seed and differs across seeds', () => {
    const a = createTerrain(32, 7), b = createTerrain(32, 7), c = createTerrain(32, 8);
    expect(Array.from(a.heights)).toEqual(Array.from(b.heights));
    expect(Array.from(a.heights)).not.toEqual(Array.from(c.heights));
  });

  it('generates sea at edges, land inside, flat tiles, valid steps', () => {
    const t = createTerrain();
    const n = t.size;
    for (let i = 0; i <= n; i++) {
      expect(t.heightAt(i, 0)).toBeLessThan(WATER_LEVEL);
      expect(t.heightAt(0, i)).toBeLessThan(WATER_LEVEL);
      expect(t.heightAt(i, n)).toBeLessThan(WATER_LEVEL);
      expect(t.heightAt(n, i)).toBeLessThan(WATER_LEVEL);
    }
    let flat = 0;
    for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) if (t.isFlat(x, z)) flat++;
    expect(flat).toBeGreaterThan(20);
    expect(stepOk(t)).toBe(true);
  });

  it('keeps neighbor-step invariant and bounds after many random ops', () => {
    const t = createTerrain(24, 3);
    let s = 12345;
    const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < 3000; i++) {
      const x = Math.floor(rnd() * 25), z = Math.floor(rnd() * 25);
      if (rnd() < 0.5) t.raise(x, z); else t.lower(x, z);
      if (i % 100 === 0) expect(stepOk(t)).toBe(true);
    }
    expect(stepOk(t)).toBe(true);
    for (const h of t.heights) {
      expect(h).toBeGreaterThanOrEqual(MIN_HEIGHT);
      expect(h).toBeLessThanOrEqual(MAX_HEIGHT);
    }
  });

  it('raise/lower change the vertex by one step', () => {
    const t = createTerrain(16, 2);
    const h = t.heightAt(8, 8);
    t.raise(8, 8);
    expect(t.heightAt(8, 8)).toBe(h + 1);
    t.lower(8, 8);
    expect(t.heightAt(8, 8)).toBe(h);
  });

  it('clamps at min/max height', () => {
    const t = createTerrain(8, 1);
    for (let i = 0; i < 40; i++) t.raise(4, 4);
    expect(t.heightAt(4, 4)).toBe(MAX_HEIGHT);
    for (let i = 0; i < 80; i++) t.lower(4, 4);
    expect(t.heightAt(4, 4)).toBe(MIN_HEIGHT);
    expect(stepOk(t)).toBe(true);
  });

  it('heightAt clamps out-of-range coordinates; ops out of range are no-ops', () => {
    const t = createTerrain(8, 1);
    const before = Array.from(t.heights);
    expect(t.heightAt(-5, -5)).toBe(t.heightAt(0, 0));
    expect(t.heightAt(100, 100)).toBe(t.heightAt(8, 8));
    expect(t.heightAt(-3, 4)).toBe(t.heightAt(0, 4));
    t.raise(-1, 3); t.lower(99, 99);
    expect(Array.from(t.heights)).toEqual(before);
  });

  it('isFlat cases', () => {
    const t = createTerrain(8, 1);
    t.heights.fill(2);
    expect(t.isFlat(3, 3)).toBe(true);
    expect(tileCornerHeights(t, 3, 3)).toEqual([2, 2, 2, 2]);
    t.heights[4 * 9 + 4] = 3; // corner of tile (3,3)
    expect(t.isFlat(3, 3)).toBe(false);
    expect(tileCornerHeights(t, 3, 3)).toEqual([2, 2, 2, 3]);
    t.heights.fill(WATER_LEVEL);
    expect(t.isFlat(3, 3)).toBe(false); // flat but not above water
    t.heights.fill(-2);
    expect(t.isFlat(3, 3)).toBe(false);
    expect(t.isFlat(-1, 0)).toBe(false);
    expect(t.isFlat(8, 8)).toBe(false);
  });
});
