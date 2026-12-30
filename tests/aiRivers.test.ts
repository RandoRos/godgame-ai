// The rival AI's flattening doesn't reroute rivers onto its own houses, near or far (#61, #86).
import { describe, expect, it } from 'vitest';
import {
  addWalker, createEmptyEcology, createTerrain, mulberry32, recomputeHydrology, stepAI, tileEditFootprint,
  wouldFloodTiles,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';
import { MIN, runPassiveGame } from './helpers/balanceRun';

/** Build a real (propagating) terrain levelled to `height` everywhere via raise/lower. */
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

describe('rival AI keeps its houses out of rivers (#61, #86)', () => {
  // Before #61/#86 these seeds lost 9, 6 and 4 rival houses to rivers in the first 20 minutes of a passive game
  // (including seed (10,3), where an AI edit at 17.8 min rerouted a river onto rival houses 9+ tiles away).
  it.each([[1, 1], [7, 11], [10, 3]] as const)('seed (%i,%i): no rival house washed away in 20 min', (ts, ws) => {
    const r = runPassiveGame([ts, ws], 20 * MIN);
    expect(r.rivalHousesToWater).toBe(0);
  }, 60_000);

  it('wouldFloodTiles detects far-away river reroutes without mutating terrain or ecology', () => {
    // River flows north (z=16 -> z=1) down a shallow channel at x=8; a rival house sits 10 tiles east at (18, 12).
    // Raising a dam inside the channel at (8, 14) diverts the river east across a sloped bench onto (18, 12).
    const size = 24;
    const t = levelTerrain(size, 3);
    // Carve an easy outlet channel north along x=8 (z=1..18) at height 2, and a secondary trough east along z=12 (x=9..22) at height 2.
    for (let z = 1; z <= 18; z++) t.lower(8, z);
    for (let x = 10; x <= 22; x++) t.lower(x, 12);
    // Keep a 1-tile lip at (9, 12) raised at height 3 so the river currently flows north, not east.
    const eco = createEmptyEcology(size);
    eco.springs = [{ x: 8, z: 16, discharge: 2 }];
    const w: WorldState = {
      tick: 0, terrain: t, walkers: [], houses: [{ id: 1, tribe: 1, x: 18.5, z: 12.5, level: 1 }],
      mana: [0, 100], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null],
      winner: null, ecology: eco,
    };
    recomputeHydrology(w, false);
    const houseTile = 12 * size + 18;
    expect(eco.flow[houseTile]).toBe(0); // dry before edit

    const heightsBefore = t.heights.slice();
    const flowBefore = eco.flow.slice();

    // Lowering the lip at (9, 12) (9 tiles away from the house at (18, 12)) breaches the channel east onto the house.
    const verts: number[] = [];
    const newH: number[] = [];
    tileEditFootprint(t, 9, 12, -1, verts, newH);
    expect(verts.length).toBeGreaterThan(0);
    expect(wouldFloodTiles(w, verts, newH, [houseTile])).toBe(true);
    // Terrain and ecology must remain byte-for-byte untouched.
    expect(t.heights).toEqual(heightsBefore);
    expect(eco.flow).toEqual(flowBefore);

    // An unrelated edit far from the river does not flood the house.
    tileEditFootprint(t, 2, 2, 1, verts, newH);
    expect(wouldFloodTiles(w, verts, newH, [houseTile])).toBe(false);
    expect(t.heights).toEqual(heightsBefore);

    // stepAI standing right next to the lip (9 tiles from the house) must not queue the flooding edit.
    addWalker(w, 1, 9, 12);
    const rng = mulberry32(7);
    for (let step = 0; step < 30; step++) {
      w.tick += 100;
      w.mana[1] = 100;
      w.actions = [];
      stepAI(w, 1, rng, false, false);
      for (const a of w.actions) {
        if (a.kind !== 'raise' && a.kind !== 'lower') continue;
        tileEditFootprint(t, a.x, a.z, a.kind === 'raise' ? 1 : -1, verts, newH);
        expect(wouldFloodTiles(w, verts, newH, [houseTile])).toBe(false);
      }
    }
  });
});
