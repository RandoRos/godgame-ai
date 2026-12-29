import { describe, expect, it } from 'vitest';
import {
  MAX_HEIGHT, MIN_HEIGHT, WATER_LEVEL, applyAction, createTerrain, lowerTile, mulberry32, queueAction, raiseTile,
  tickWorld,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

const corners = (t: Terrain, x: number, z: number) => {
  const n = t.size + 1;
  return [t.heights[z * n + x]!, t.heights[z * n + x + 1]!, t.heights[(z + 1) * n + x]!, t.heights[(z + 1) * n + x + 1]!];
};
const spread = (c: number[]) => Math.max(...c) - Math.min(...c);

function stepRuleHolds(t: Terrain): boolean {
  const n = t.size + 1;
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++)
      for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [1, -1]] as const) {
        const nx = x + dx, nz = z + dz;
        if (nx >= n || nz < 0 || nz >= n) continue;
        if (Math.abs(t.heights[z * n + x]! - t.heights[nz * n + nx]!) > 1) return false;
      }
  return true;
}

/** First tile (row-major, away from the border) matching `pred`. */
function findTile(t: Terrain, pred: (c: number[]) => boolean): [number, number] {
  for (let z = 2; z < t.size - 2; z++) for (let x = 2; x < t.size - 2; x++) if (pred(corners(t, x, z))) return [x, z];
  throw new Error('no such tile');
}

describe('tile raise/lower', () => {
  it('a flat tile rises as a whole block (and stays flat), keeping the step rule', () => {
    const t = createTerrain(32, 1);
    const [x, z] = findTile(t, (c) => spread(c) === 0 && c[0]! > WATER_LEVEL && c[0]! < MAX_HEIGHT);
    const h = corners(t, x, z)[0]!;
    expect(raiseTile(t, x, z)).toBe(true);
    expect(corners(t, x, z)).toEqual([h + 1, h + 1, h + 1, h + 1]);
    expect(t.isFlat(x, z)).toBe(true);
    expect(stepRuleHolds(t)).toBe(true);
  });

  it('raising a sloped tile lifts only its lowest corners, so it becomes flat at the top level', () => {
    const t = createTerrain(32, 1);
    const [x, z] = findTile(t, (c) => spread(c) === 1 && Math.min(...c) > WATER_LEVEL);
    const before = corners(t, x, z);
    const top = Math.max(...before);
    raiseTile(t, x, z);
    expect(corners(t, x, z)).toEqual([top, top, top, top]); // corners already at the top did not move
    expect(t.isFlat(x, z)).toBe(true);
    expect(stepRuleHolds(t)).toBe(true);
  });

  it('lower is symmetric: a sloped tile levels down to its lowest corner, a flat tile drops as a block', () => {
    const t = createTerrain(32, 1);
    const [x, z] = findTile(t, (c) => spread(c) === 1 && Math.min(...c) > WATER_LEVEL);
    const low = Math.min(...corners(t, x, z));
    lowerTile(t, x, z);
    expect(corners(t, x, z)).toEqual([low, low, low, low]);
    lowerTile(t, x, z);
    expect(corners(t, x, z)).toEqual([low - 1, low - 1, low - 1, low - 1]);
    expect(stepRuleHolds(t)).toBe(true);
    // raise then lower restores the tile itself
    raiseTile(t, x, z);
    lowerTile(t, x, z);
    expect(corners(t, x, z)).toEqual([low - 1, low - 1, low - 1, low - 1]);
  });

  it('repeated raises and lowers keep the step rule and stop at the height limits', () => {
    const t = createTerrain(32, 3);
    for (let i = 0; i < 30; i++) {
      raiseTile(t, 16, 16);
      expect(stepRuleHolds(t), `raise ${i}`).toBe(true);
      expect(spread(corners(t, 16, 16))).toBe(0);
    }
    expect(corners(t, 16, 16)).toEqual([MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT, MAX_HEIGHT]);
    for (let i = 0; i < 40; i++) lowerTile(t, 16, 16);
    expect(corners(t, 16, 16)).toEqual([MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT, MIN_HEIGHT]);
    expect(stepRuleHolds(t)).toBe(true);
    const rng = mulberry32(4);
    for (let i = 0; i < 500; i++) {
      const x = Math.floor(rng() * 32), z = Math.floor(rng() * 32);
      if (rng() < 0.5) raiseTile(t, x, z); else lowerTile(t, x, z);
    }
    expect(stepRuleHolds(t)).toBe(true);
  });

  it('edge tiles work and off-grid / non-integer tiles are rejected without changes', () => {
    const t = createTerrain(16, 1);
    expect(raiseTile(t, 0, 0)).toBe(true);
    expect(lowerTile(t, 15, 15)).toBe(true);
    const before = Array.from(t.heights);
    for (const [x, z] of [[-1, 0], [0, -1], [16, 0], [0, 16], [NaN, 1], [1, Infinity], [2.5, 3]] as const) {
      expect(raiseTile(t, x, z)).toBe(false);
      expect(lowerTile(t, x, z)).toBe(false);
    }
    expect(Array.from(t.heights)).toEqual(before);
  });

  it('queued raise/lower actions use tile coords and apply inside tickWorld', () => {
    const w = mkWorld(createTerrain(32, 1));
    w.mana = [10, 10];
    const [x, z] = findTile(w.terrain, (c) => spread(c) === 0 && c[0]! > WATER_LEVEL && c[0]! < MAX_HEIGHT);
    const h = corners(w.terrain, x, z)[0]!;
    queueAction(w, { kind: 'raise', tribe: 0, x, z });
    expect(corners(w.terrain, x, z)[0]).toBe(h);
    tickWorld(w, mulberry32(1));
    expect(corners(w.terrain, x, z)).toEqual([h + 1, h + 1, h + 1, h + 1]);
    expect(applyAction(w, { kind: 'lower', tribe: 0, x, z }, mulberry32(1))).toBe(true);
    expect(corners(w.terrain, x, z)).toEqual([h, h, h, h]);
    expect(applyAction(w, { kind: 'lower', tribe: 0, x: 32, z }, mulberry32(1))).toBe(false);
  });
});
