// Player edit house-loss prediction (#115): editDestroysHouses / editFloodsHouses match what the sim then does.
import { describe, expect, it } from 'vitest';
import {
  applyAction, createEmptyEcology, createTerrain, createWorld, editDestroysHouses, editFloodsHouses, mulberry32,
  raiseTile, recomputeHydrology, removeInvalidHouses, tileEditFootprint, wouldFloodTiles,
} from '../src/sim';
import type { House, Terrain, TileEditOp, WorldState } from '../src/sim';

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

const mkWorld = (t: Terrain, houses: House[]): WorldState => ({
  tick: 0, terrain: t, walkers: [], houses, mana: [1000, 1000], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});
const house = (id: number, x: number, z: number, tribe: 0 | 1 = 0): House => ({ id, tribe, x: x + 0.5, z: z + 0.5, level: 2 });

/** Apply the edit the way the sim does (action + house cleanup) and return the removed tribe-0 house ids. */
function applyAndRemove(w: WorldState, op: TileEditOp, x: number, z: number): number[] {
  const before = new Map(w.houses.map((h) => [h.id, h.tribe]));
  applyAction(w, { kind: op, tribe: 0, x, z }, mulberry32(1));
  return removeInvalidHouses(w).filter((id) => before.get(id) === 0);
}

function lowerTo(t: Terrain, x: number, z: number, target: number): void {
  const i = z * (t.size + 1) + x;
  while (t.heights[i]! > target) t.lower(x, z);
}

/**
 * Far-away river reroute (same layout as tests/aiRivers.test.ts): a spring drains north down a channel at x=5; a
 * plug at x=8 keeps it out of a flat east valley holding a player house at (18, 12). Lowering tile (8, 12)
 * breaches the plug and diverts the river onto the house, 10 tiles away.
 */
function buildFarBreachWorld(): WorldState {
  const size = 24;
  const t = levelTerrain(size, 4);
  for (let z = 1; z <= 18; z++) { lowerTo(t, 5, z, 3); lowerTo(t, 6, z, 3); }
  lowerTo(t, 6, 0, 3);
  for (let x = 11; x <= size; x++) { lowerTo(t, x, 12, 1); lowerTo(t, x, 13, 1); }
  lowerTo(t, 10, 12, 2); lowerTo(t, 10, 13, 2);
  lowerTo(t, 7, 12, 3); lowerTo(t, 7, 13, 3);
  lowerTo(t, 9, 12, 3); lowerTo(t, 9, 13, 3);
  lowerTo(t, 7, 11, 3); lowerTo(t, 8, 11, 3); lowerTo(t, 9, 11, 3);
  lowerTo(t, 7, 14, 3); lowerTo(t, 8, 14, 3); lowerTo(t, 9, 14, 3);
  const eco = createEmptyEcology(size);
  eco.springs = [{ x: 5, z: 16, discharge: 2 }];
  const w = mkWorld(t, [house(1, 18, 12)]);
  w.ecology = eco;
  recomputeHydrology(w, false);
  return w;
}

describe('editDestroysHouses (#115)', () => {
  it('reports a house 1 tile away that the step-rule propagation tilts', () => {
    const t = levelTerrain(24, 2);
    raiseTile(t, 12, 10); // tile 12 at 3; house tile 10 (vertices x=10..11) still flat at 2
    const w = mkWorld(t, [house(1, 10, 10)]);
    expect(t.isFlat(10, 10)).toBe(true);
    expect(editDestroysHouses(w, 0, 12, 10, 'raise')).toEqual([1]);
    expect(applyAndRemove(w, 'raise', 12, 10)).toEqual([1]);
  });

  it('reports a house 2 tiles away that the propagation tilts', () => {
    const t = levelTerrain(24, 2);
    raiseTile(t, 12, 10);
    raiseTile(t, 12, 10); // tile 12 at 4, vertex x=11 at 3, x=10 still 2
    const w = mkWorld(t, [house(1, 9, 10), house(2, 5, 5)]);
    expect(t.isFlat(9, 10)).toBe(true);
    expect(editDestroysHouses(w, 0, 12, 10, 'raise')).toEqual([1]);
    expect(applyAndRemove(w, 'raise', 12, 10)).toEqual([1]);
  });

  it('does not report raising a flat house tile itself (it rises as a block and survives)', () => {
    const w = mkWorld(levelTerrain(24, 2), [house(1, 10, 10)]);
    expect(editDestroysHouses(w, 0, 10, 10, 'raise')).toEqual([]);
    expect(applyAndRemove(w, 'raise', 10, 10)).toEqual([]);
    expect(w.houses.map((h) => h.id)).toEqual([1]);
  });

  it('reports lowering a house tile down to water', () => {
    const w = mkWorld(levelTerrain(24, 1), [house(1, 10, 10)]);
    expect(editDestroysHouses(w, 0, 10, 10, 'lower')).toEqual([1]);
    expect(applyAndRemove(w, 'lower', 10, 10)).toEqual([1]);
  });

  it('only reports the given tribe and ignores an empty footprint', () => {
    const t = levelTerrain(24, 1);
    const w = mkWorld(t, [house(1, 10, 10, 1), house(2, 11, 10, 0)]);
    expect(editDestroysHouses(w, 0, 10, 10, 'lower')).toEqual([2]); // the shared corners tilt the neighbour
    expect(editDestroysHouses(w, 1, 10, 10, 'lower')).toEqual([1]);
    expect(editDestroysHouses(w, 0, -1, 0, 'lower')).toEqual([]);
    expect(editDestroysHouses(w, 0, 1.5, 0, 'lower')).toEqual([]);
  });

  it('matches what removeInvalidHouses removes after random edits on seeded worlds (tilt and river)', () => {
    let tiltHits = 0, floodHits = 0, edits = 0;
    for (const seed of [1, 2, 3, 7]) {
      const size = 48;
      const w = createWorld(createTerrain(size, seed), seed);
      const rng = mulberry32(seed * 977);
      w.walkers.length = 0;
      let id = 1;
      const place = () => {
        for (let z = 0; z < size; z++)
          for (let x = 0; x < size; x++) {
            if (w.houses.some((h) => Math.floor(h.x) === x && Math.floor(h.z) === z)) continue;
            if (w.terrain.isFlat(x, z) && !(w.ecology!.flow[z * size + x]! > 0) && rng() < 0.35) w.houses.push(house(id++, x, z));
          }
      };
      place();
      removeInvalidHouses(w);
      for (let i = 0; i < 150; i++) {
        if (w.houses.length < 20) place();
        w.mana[0] = 1000;
        const target = w.houses[Math.floor(rng() * w.houses.length)]!;
        const x = Math.min(size - 1, Math.max(0, Math.floor(target.x) + Math.floor(rng() * 7) - 3));
        const z = Math.min(size - 1, Math.max(0, Math.floor(target.z) + Math.floor(rng() * 7) - 3));
        const op: TileEditOp = rng() < 0.5 ? 'raise' : 'lower';
        const tilt = editDestroysHouses(w, 0, x, z, op).slice();
        const flood = editFloodsHouses(w, 0, x, z, op);
        const predicted = [...new Set([...tilt, ...flood])].sort((a, b) => a - b);
        const actual = applyAndRemove(w, op, x, z).sort((a, b) => a - b);
        expect(predicted, `seed ${seed} edit ${i}: ${op} (${x}, ${z})`).toEqual(actual);
        edits++;
        if (tilt.length > 0) tiltHits++;
        if (flood.some((f) => !tilt.includes(f))) floodHits++;
      }
    }
    expect(edits).toBe(600);
    // The sample must exercise both kinds of loss, or the parity above proves little.
    expect(tiltHits).toBeGreaterThan(50);
    expect(floodHits).toBeGreaterThan(0);
  }, 30_000);
});

describe('editFloodsHouses (#115)', () => {
  it('reports a river rerouted onto a house 10 tiles away, which then really floods it', () => {
    const w = buildFarBreachWorld();
    expect(w.terrain.isFlat(18, 12)).toBe(true);
    expect(editDestroysHouses(w, 0, 8, 12, 'lower')).toEqual([]);
    expect(editFloodsHouses(w, 0, 8, 12, 'lower')).toEqual([1]);
    expect(editFloodsHouses(w, 1, 8, 12, 'lower')).toEqual([]); // not the rival's house
    expect(editFloodsHouses(w, 0, 2, 2, 'raise')).toEqual([]); // unrelated edit
    expect(applyAndRemove(w, 'lower', 8, 12)).toEqual([1]);
  });

  it('is empty without ecology or springs', () => {
    const w = mkWorld(levelTerrain(24, 2), [house(1, 10, 10)]);
    expect(editFloodsHouses(w, 0, 10, 10, 'lower')).toEqual([]);
    w.ecology = createEmptyEcology(24);
    expect(editFloodsHouses(w, 0, 10, 10, 'lower')).toEqual([]);
  });

  it('wouldFloodTiles keeps its answer and lists every flooded tile when asked', () => {
    const w = buildFarBreachWorld();
    const verts: number[] = [], newH: number[] = [];
    tileEditFootprint(w.terrain, 8, 12, -1, verts, newH);
    const tiles = [12 * 24 + 18, 12 * 24 + 20, 2 * 24 + 2];
    expect(wouldFloodTiles(w, verts, newH, tiles)).toBe(true);
    const out = [99];
    expect(wouldFloodTiles(w, verts, newH, tiles, out)).toBe(true);
    expect(out).toEqual([12 * 24 + 18, 12 * 24 + 20]);
    tileEditFootprint(w.terrain, 2, 2, 1, verts, newH);
    expect(wouldFloodTiles(w, verts, newH, tiles, out)).toBe(false);
    expect(out).toEqual([]);
  });
});

describe('edit risk helpers do not mutate the world (#115)', () => {
  it('leaves terrain, houses, ecology and events untouched', () => {
    const w = buildFarBreachWorld();
    w.houses.push(house(2, 8, 8));
    const eco = w.ecology!;
    const snap = () => JSON.stringify({
      heights: Array.from(w.terrain.heights), houses: w.houses, events: w.events, actions: w.actions, mana: w.mana,
      flow: Array.from(eco.flow), flowDir: Array.from(eco.flowDir), moisture: Array.from(eco.moisture),
      surface: Array.from(eco.waterSurface!, (v) => (Number.isNaN(v) ? null : v)), bridges: Array.from(eco.bridges ?? []),
      hydro: eco.hydroVersion, ecoV: eco.ecoVersion,
    });
    const before = snap();
    for (const op of ['raise', 'lower'] as const)
      for (let z = 0; z < 24; z += 3)
        for (let x = 0; x < 24; x += 3) {
          editDestroysHouses(w, 0, x, z, op);
          editFloodsHouses(w, 0, x, z, op);
        }
    expect(snap()).toBe(before);
  });
});
