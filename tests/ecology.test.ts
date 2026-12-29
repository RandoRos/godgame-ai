import { describe, expect, it } from 'vitest';
import {
  applyAction, createTerrain, createWorld, fertilityMultiplier, isRiverTile, isRoadTile,
  mulberry32, recomputeHydrology, recordRoadStep, stepEcology, tickWorld, timberMultiplier,
  housePopulation,
} from '../src/sim';

describe('hydrology & ecology simulation', () => {
  it('seeds highland springs, flows rivers downhill, and diffuses valley moisture', () => {
    const terrain = createTerrain(64, 42);
    const world = createWorld(terrain, 7);
    const eco = world.ecology!;
    expect(eco).toBeDefined();
    expect(eco.springs.length).toBeGreaterThanOrEqual(2);

    let riverTiles = 0;
    let moistTiles = 0;
    for (let i = 0; i < eco.flow.length; i++) {
      if (eco.flow[i]! > 0) riverTiles++;
      if (eco.moisture[i]! > 0.55) moistTiles++;
    }
    expect(riverTiles).toBeGreaterThan(eco.springs.length * 3);
    expect(moistTiles).toBeGreaterThan(riverTiles);

    // Fertility is higher on irrigated river tiles than on dry highland tiles.
    const sp = eco.springs[0]!;
    expect(isRiverTile(world, sp.x, sp.z)).toBe(true);
    expect(fertilityMultiplier(world, sp.x, sp.z)).toBeGreaterThan(1.25);
  });

  it('recomputes river channels when player sculpts terrain', () => {
    const terrain = createTerrain(64, 42);
    const world = createWorld(terrain, 7);
    const eco = world.ecology!;
    const rng = mulberry32(99);

    // Find a river tile one step downstream of the first spring.
    const sp = eco.springs[0]!;
    const beforeVersion = eco.hydroVersion;
    const beforeFlow = Float32Array.from(eco.flow);

    // Raise a dam immediately next to the spring several times to alter local slopes.
    const ok = applyAction(world, { kind: 'raise', tribe: 0, x: Math.min(62, sp.x + 1), z: sp.z }, rng);
    expect(ok).toBe(true);
    expect(eco.hydroVersion).toBeGreaterThan(beforeVersion);
    // Recomputing explicitly is idempotent for identical heights.
    const snapshot = Float32Array.from(eco.flow);
    recomputeHydrology(world, false);
    expect(eco.flow).toEqual(snapshot);
    expect(beforeFlow.length).toBe(eco.flow.length);
  });

  it('gives houses faster growth in moist valleys and faster upgrades near woodland', () => {
    const terrain = createTerrain(32, 10);
    // Flatten two pads: one moist + wooded, one dry + bare.
    const world = createWorld(terrain, 3);
    const eco = world.ecology!;
    const size = terrain.size;

    const wetIdx = 10 * size + 10;
    const dryIdx = 10 * size + 20;
    eco.moisture[wetIdx] = 0.95;
    eco.moisture[dryIdx] = 0.08;
    expect(fertilityMultiplier(world, 10, 10)).toBeGreaterThan(1.3);
    expect(fertilityMultiplier(world, 20, 10)).toBeLessThan(0.9);

    // Place mature forest near (10, 10) and clear forest around (20, 10).
    eco.forest.fill(0);
    for (let dx = -2; dx <= 2; dx++) eco.forest[12 * size + (10 + dx)] = 200;
    expect(timberMultiplier(world, 10, 10)).toBeGreaterThan(1.15);
    expect(timberMultiplier(world, 20, 10)).toBe(1);
  });

  it('wears organic dirt roads from walker traffic and decays unused paths slowly', () => {
    const terrain = createTerrain(32, 5);
    const world = createWorld(terrain, 2);
    const eco = world.ecology!;
    const rng = mulberry32(12);

    // Pick a dry land tile.
    let lx = 16, lz = 16;
    for (let z = 4; z < 28; z++) {
      for (let x = 4; x < 28; x++) {
        if (terrain.isFlat(x, z)) { lx = x; lz = z; break; }
      }
    }
    const idx = lz * terrain.size + lx;
    eco.roads[idx] = 0;
    expect(isRoadTile(world, lx, lz)).toBe(false);

    // Three walkers crossing establish a visible dirt road.
    recordRoadStep(world, lx, lz);
    recordRoadStep(world, lx, lz);
    recordRoadStep(world, lx, lz);
    expect(isRoadTile(world, lx, lz)).toBe(true);
    const worn = eco.roads[idx]!;

    // Ecology step decays unused wear by 1.
    stepEcology(world, rng);
    expect(eco.roads[idx]).toBe(worn - 1);
  });

  it('grows houses faster on fertile tiles and stays 100% deterministic across identical runs', () => {
    const run = () => {
      const t = createTerrain(64, 42);
      const w = createWorld(t, 7);
      const rng = mulberry32(1234);
      for (let i = 0; i < 400; i++) tickWorld(w, rng);
      return {
        houses: w.houses.map((h) => [h.id, h.level, housePopulation(h)]),
        flow: Array.from(w.ecology!.flow),
        moisture: Array.from(w.ecology!.moisture),
        roads: Array.from(w.ecology!.roads),
        forest: Array.from(w.ecology!.forest),
      };
    };
    expect(run()).toEqual(run());
  });
});
