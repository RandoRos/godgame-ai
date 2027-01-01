// Raise/lower house-loss warning UI logic (#115): op inversion, tooltip text and the flood-check cache.
import { describe, expect, it } from 'vitest';
import { createEmptyEcology, createTerrain } from '../src/sim';
import type { House, Terrain, WorldState } from '../src/sim';
import { brushModeOf, createEditWarningCache, decideInputMode, editWarningText, effectiveTerrainOp, houseLoss } from '../src/ui';
import type { FloodPredictor } from '../src/ui';

function levelTerrain(size: number, height: number): Terrain {
  const t = createTerrain(size, 3);
  for (let pass = 0; pass < 40; pass++)
    for (let z = 0; z <= size; z++)
      for (let x = 0; x <= size; x++) {
        const h = t.heights[z * (size + 1) + x]!;
        if (h < height) t.raise(x, z);
        else if (h > height) t.lower(x, z);
      }
  return t;
}
const house = (id: number, x: number, z: number, level = 2, tribe: 0 | 1 = 0): House => ({ id, tribe, x: x + 0.5, z: z + 0.5, level });
const mkWorld = (houses: House[]): WorldState => ({
  tick: 0, terrain: levelTerrain(24, 1), walkers: [], houses, mana: [1000, 1000], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null, ecology: createEmptyEcology(24),
});

describe('effectiveTerrainOp', () => {
  it('fires the selected tool, inverted while Shift/Ctrl is held, matching decideInputMode', () => {
    for (const mode of ['raise', 'lower', null] as const)
      for (const invert of [false, true]) {
        const click = decideInputMode({ button: 0, shiftKey: invert, ctrlKey: false }, null, mode);
        expect(effectiveTerrainOp(mode, invert)).toBe(click ? click.kind : null);
      }
    expect(effectiveTerrainOp('lower', true)).toBe('raise');
    expect(effectiveTerrainOp('raise', true)).toBe('lower');
  });
});

describe('editWarningText', () => {
  const none = { houses: 0, people: 0 };
  it('is null when no house is at risk', () => {
    expect(editWarningText('lower', none, none)).toBeNull();
  });
  it('uses singular and plural forms', () => {
    expect(editWarningText('lower', { houses: 1, people: 3 }, none)).toBe('Lowering here destroys 1 house (3 people leave)');
    expect(editWarningText('raise', { houses: 2, people: 1 }, none)).toBe('Raising here destroys 2 houses (1 person leaves)');
    expect(editWarningText('raise', none, { houses: 1, people: 2 })).toBe('Raising here may flood 1 house (2 people leave)');
    expect(editWarningText('lower', none, { houses: 3, people: 9 })).toBe('Lowering here may flood 3 houses (9 people leave)');
  });
  it('combines destroyed and flooded houses', () => {
    expect(editWarningText('lower', { houses: 1, people: 3 }, { houses: 2, people: 4 }))
      .toBe('Lowering here destroys 1 house (3 people leave) and may flood 2 more (4 people leave)');
  });
});

describe('houseLoss', () => {
  it('counts listed houses and at least one person per house', () => {
    // HouseState fields (pop, build, decay, age) are sim-private extras on the House object.
    const withPop = (h: House, pop: number) => ({ ...h, pop, build: 0, decay: 0, age: 0 }) as House;
    const w = mkWorld([withPop(house(1, 2, 2, 1), 0), withPop(house(2, 4, 4, 3), 5), withPop(house(3, 6, 6, 3), 4)]);
    expect(houseLoss(w, [1, 2, 99])).toEqual({ houses: 2, people: 6 });
  });
});

describe('brushModeOf warn', () => {
  const src = { selected: () => null, terrainMode: () => 'lower' as const };
  it('marks the terrain brush as a warning unless the edit is blocked', () => {
    expect(brushModeOf(src, false, null, true)).toEqual({ kind: 'lower', blocked: false, warn: true });
    expect(brushModeOf(src, true, null, true)).toEqual({ kind: 'lower', blocked: true });
    expect(brushModeOf(src, false)).toEqual({ kind: 'lower', blocked: false });
  });
});

describe('createEditWarningCache', () => {
  function counting(result: number[]): { fn: FloodPredictor; calls: () => number } {
    let n = 0;
    return { fn: () => { n++; return result; }, calls: () => n };
  }

  it('skips the flood predictor and its run count when the tribe has no houses', () => {
    const w = mkWorld([]);
    const p = counting([]);
    const cache = createEditWarningCache(p.fn);
    expect(cache.evaluate(w, 0, 3, 3, 'raise')).toBeNull();
    expect(p.calls()).toBe(0);
    expect(cache.floodRuns()).toBe(0);
  });

  it('runs the flood predictor only when tile, op, hydrology or the house set changes', () => {
    const w = mkWorld([house(1, 10, 10), house(2, 20, 20)]);
    const p = counting([2]);
    const cache = createEditWarningCache(p.fn);
    const a = cache.evaluate(w, 0, 3, 3, 'raise');
    for (let i = 0; i < 10; i++) cache.evaluate(w, 0, 3, 3, 'raise');
    expect(p.calls()).toBe(1);
    expect(cache.floodRuns()).toBe(1);
    expect(a?.text).toBe('Raising here may flood 1 house (1 person leaves)');
    expect(a?.tiles).toEqual([{ x: 20, z: 20 }]);
    cache.evaluate(w, 0, 4, 3, 'raise');
    expect(p.calls()).toBe(2);
    cache.evaluate(w, 0, 4, 3, 'lower');
    expect(p.calls()).toBe(3);
    w.ecology!.hydroVersion++;
    cache.evaluate(w, 0, 4, 3, 'lower');
    expect(p.calls()).toBe(4);
    w.houses.push(house(3, 15, 15));
    cache.evaluate(w, 0, 4, 3, 'lower');
    expect(p.calls()).toBe(5);
    w.houses[0]!.level = 3; // upgrades don't move houses: no rerun
    cache.evaluate(w, 0, 4, 3, 'lower');
    expect(p.calls()).toBe(5);
  });

  it('merges tilt and flood losses without double counting, and is null when safe', () => {
    const w = mkWorld([house(1, 10, 10), house(2, 20, 20)]);
    // Lowering the house tile at height 1 sinks it to water; the fake predictor also lists it as flooded.
    const cache = createEditWarningCache(() => [1, 2]);
    const r = cache.evaluate(w, 0, 10, 10, 'lower');
    expect(r?.destroyed).toEqual([1]);
    expect(r?.flooded).toEqual([2]);
    expect(r?.text).toBe('Lowering here destroys 1 house (1 person leaves) and may flood 1 more (1 person leaves)');
    expect(r?.tiles).toEqual([{ x: 10, z: 10 }, { x: 20, z: 20 }]);
    const safe = createEditWarningCache(() => []);
    expect(safe.evaluate(w, 0, 3, 3, 'raise')).toBeNull();
    expect(safe.evaluate(w, 0, 10, 10, 'raise')).toBeNull(); // raising the flat house tile keeps it
  });

  it('skips the flood predictor when the tribe has no houses', () => {
    const w = mkWorld([house(1, 10, 10, 2, 1)]);
    const p = counting([1]);
    expect(createEditWarningCache(p.fn).evaluate(w, 0, 10, 10, 'lower')).toBeNull();
    expect(p.calls()).toBe(0);
  });
});
