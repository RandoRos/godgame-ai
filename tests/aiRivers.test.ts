// The rival AI's flattening doesn't reroute rivers onto its own houses, near or far (#61, #86).
import { describe, expect, it } from 'vitest';
import {
  addWalker, applyQueuedActions, createEmptyEcology, createTerrain, mulberry32, recomputeHydrology,
  removeInvalidHouses, stepAI, tileEditFootprint, wouldFloodTiles,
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

function lowerTo(t: Terrain, x: number, z: number, target: number): void {
  const i = z * (t.size + 1) + x;
  while (t.heights[i]! > target) t.lower(x, z);
}

/**
 * Deterministic far-away reroute fixture:
 * - Terrain starts flat at height 4.
 * - A north-south channel at tile column x=5 (vertices x=5..6, z=1..18 lowered to 3, with a north lip vertex
 *   (5, 0) left at 4 so the north outlet tile (5, 0) has avg height 3.25) drains a spring at (5, 16) north.
 * - A flat east-west valley at tile row z=12 (vertices z=12..13, x=11..24 lowered to 1; x=10 lowered to 2;
 *   x=7 and x=9 lowered to 3) runs east to the border, hosting a flat rival house tile at (18, 12) (all four
 *   corners = 1, 10 tiles east of the plug).
 * - Plug vertices (8, 12) and (8, 13) stay at height 4, so every eastbound tile across x=8 has avg >= 3.5 > 3.25;
 *   the spring therefore drains north over the 3.25 sill and (18, 12) stays dry.
 * - A rival walker stands on tile (8, 12); surrounding vertices average to height 3, so `flattenStep` ranks
 *   lowering tile (8, 12) (dropping both plug vertices (8, 12) and (8, 13) from 4 to 3) first. Once breached,
 *   the eastbound path drops to 3.0 < 3.25 and diverts the river straight through (18, 12).
 */
function buildFarBreachWorld(withHouse: boolean): { w: WorldState; houseTile: number } {
  const size = 24;
  const t = levelTerrain(size, 4);
  // North-south channel (x=5..6, z=1..18 at height 3; vertex (5, 0) stays 4 so north outlet tile (5, 0) averages 3.25).
  for (let z = 1; z <= 18; z++) { lowerTo(t, 5, z, 3); lowerTo(t, 6, z, 3); }
  lowerTo(t, 6, 0, 3);
  // Flat east-west valley to the east border (tile row z=12, x=11..23 at height 1; x=10 at 2).
  for (let x = 11; x <= size; x++) { lowerTo(t, x, 12, 1); lowerTo(t, x, 13, 1); }
  lowerTo(t, 10, 12, 2); lowerTo(t, 10, 13, 2);
  // Connect channel and valley at height 3 on both sides of the plug x=8, keeping plug vertices (8, 12) and (8, 13) at 4.
  lowerTo(t, 7, 12, 3); lowerTo(t, 7, 13, 3);
  lowerTo(t, 9, 12, 3); lowerTo(t, 9, 13, 3);
  // Lower flanking vertices in the walker's 3x3 around (8, 12) to 3 so flattenStep targets 3 and lowers (8, 12).
  lowerTo(t, 7, 11, 3); lowerTo(t, 8, 11, 3); lowerTo(t, 9, 11, 3);
  lowerTo(t, 7, 14, 3); lowerTo(t, 8, 14, 3); lowerTo(t, 9, 14, 3);

  const eco = createEmptyEcology(size);
  eco.springs = [{ x: 5, z: 16, discharge: 2 }];
  const houses = withHouse ? [{ id: 1, tribe: 1 as const, x: 18.5, z: 12.5, level: 1 }] : [];
  const w: WorldState = {
    tick: 100, terrain: t, walkers: [], houses, mana: [0, 100], actions: [], swamps: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null, ecology: eco,
  };
  addWalker(w, 1, 8, 12);
  recomputeHydrology(w, false);
  return { w, houseTile: 12 * size + 18 };
}

describe('rival AI keeps its houses out of rivers (#61, #86)', () => {
  // Before #61/#86 these seeds lost 9, 6 and 4 rival houses to rivers in the first 20 minutes of a passive game
  // (including seed (10,3), where an AI edit at 17.8 min rerouted a river onto rival houses 9+ tiles away).
  it.each([[1, 1], [7, 11], [10, 3]] as const)('seed (%i,%i): no rival house washed away in 20 min', (ts, ws) => {
    const r = runPassiveGame([ts, ws], 20 * MIN);
    expect(r.rivalHousesToWater).toBe(0);
  }, 60_000);

  it('wouldFloodTiles detects far-away reroutes without mutating terrain, ecology or events', () => {
    const { w, houseTile } = buildFarBreachWorld(true);
    const t = w.terrain;
    const eco = w.ecology!;
    expect(t.isFlat(18, 12)).toBe(true);
    expect(eco.flow[houseTile]).toBe(0);

    const heightsBefore = t.heights.slice();
    const flowBefore = eco.flow.slice();
    const flowDirBefore = eco.flowDir.slice();
    const surfaceBefore = eco.waterSurface!.slice();
    const moistureBefore = eco.moisture.slice();
    const bridgesBefore = eco.bridges!.slice();
    const hydroVerBefore = eco.hydroVersion;
    const ecoVerBefore = eco.ecoVersion;
    const eventsBefore = w.events.length;

    const verts: number[] = [];
    const newH: number[] = [];
    // Lowering tile (8, 12) drops plug vertex (8, 12) from 3 to 2, diverting the river east onto (18, 12).
    tileEditFootprint(t, 8, 12, -1, verts, newH);
    expect(verts.length).toBeGreaterThan(0);
    expect(wouldFloodTiles(w, verts, newH, [houseTile])).toBe(true);

    // Every terrain, ecology and event field must remain untouched.
    expect(t.heights).toEqual(heightsBefore);
    expect(eco.flow).toEqual(flowBefore);
    expect(eco.flowDir).toEqual(flowDirBefore);
    expect(Array.from(eco.waterSurface!)).toEqual(Array.from(surfaceBefore));
    expect(eco.moisture).toEqual(moistureBefore);
    expect(eco.bridges).toEqual(bridgesBefore);
    expect(eco.hydroVersion).toBe(hydroVerBefore);
    expect(eco.ecoVersion).toBe(ecoVerBefore);
    expect(w.events.length).toBe(eventsBefore);

    // An unrelated edit far from the river does not flood the house.
    tileEditFootprint(t, 2, 2, 1, verts, newH);
    expect(wouldFloodTiles(w, verts, newH, [houseTile])).toBe(false);
    expect(t.heights).toEqual(heightsBefore);
  });

  it('stepAI rejects a far-away breach when its own flat house lies downstream, but queues it without the house', () => {
    // Control (no house): stepAI picks the walker at (8, 12), lowers the plug, and real hydrology floods (18, 12).
    const control = buildFarBreachWorld(false);
    const rngA = mulberry32(1);
    stepAI(control.w, 1, rngA, false, false);
    const breachEdits = control.w.actions.filter((a) => a.kind === 'lower');
    expect(breachEdits.length).toBeGreaterThan(0);
    applyQueuedActions(control.w, rngA);
    expect(control.w.ecology!.flow[control.houseTile]).toBeGreaterThan(0);

    // Guarded (flat rival house 10 tiles east at (18, 12)): stepAI must refuse the breach edit and keep the house dry.
    const guarded = buildFarBreachWorld(true);
    expect(guarded.w.terrain.isFlat(18, 12)).toBe(true);
    const rngB = mulberry32(1);
    for (let step = 0; step < 20; step++) {
      guarded.w.tick += 100;
      guarded.w.mana[1] = 100;
      stepAI(guarded.w, 1, rngB, false, false);
      applyQueuedActions(guarded.w, rngB);
      removeInvalidHouses(guarded.w);
    }
    expect(guarded.w.ecology!.flow[guarded.houseTile]).toBe(0);
    expect(guarded.w.houses.length).toBe(1);
    expect(guarded.w.terrain.isFlat(18, 12)).toBe(true);
  });
});
