import { describe, expect, it } from 'vitest';
import { flat } from './helpers/fakeTerrain';
import {
  ECO_PERIOD, ECO_PUBLISH_PERIOD, FOREST_TREE_THRESHOLD, ROAD_CLEAR_THRESHOLD, ROAD_THRESHOLD, bumpEcoVersion, createEmptyEcology, forestBandChanged, roadBandChanged,
  applyAction, createTerrain, createWorld, fertilityMultiplier, isRiverTile, isRoadTile,
  mulberry32, recomputeHydrology, recordRoadStep, stepEcology, tickWorld, timberMultiplier,
  housePopulation,
} from '../src/sim';
import { scatterVegetation, vegetationTileSignatures } from '../src/render/vegetation';
import { layoutSettlements } from '../src/render/props';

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

/** FNV-1a over byte arrays, chained. */
const fnv = (h: number, a: Uint8Array) => {
  for (let i = 0; i < a.length; i++) h = Math.imul(h ^ a[i]!, 16777619) >>> 0;
  return h;
};

describe('ecoVersion bumps only on visible changes', () => {
  it('classifies forest and road band crossings', () => {
    expect(forestBandChanged(40, 44)).toBe(false); // same band (40 >> 5 === 44 >> 5)
    expect(forestBandChanged(60, 64)).toBe(true); // band 1 -> 2
    expect(forestBandChanged(0, 5)).toBe(true); // sapling appears
    expect(forestBandChanged(5, 0)).toBe(true); // cleared
    expect(roadBandChanged(100, 99)).toBe(false);
    expect(roadBandChanged(96, 95)).toBe(true);
    expect(roadBandChanged(ROAD_THRESHOLD, ROAD_THRESHOLD - 1)).toBe(true); // threshold inside band 1
    expect(roadBandChanged(3, 6)).toBe(false);
  });

  it('ignores in-band decay and publishes band crossings on the ECO_PUBLISH_PERIOD cadence', () => {
    expect(ECO_PUBLISH_PERIOD % ECO_PERIOD).toBe(0);
    const t = flat(8);
    const w = createWorld(t, 1);
    w.walkers = [];
    const eco = createEmptyEcology(8);
    w.ecology = eco;
    bumpEcoVersion(eco); // publish: nothing pending
    const v0 = eco.ecoVersion;
    const idx = 3 * 8 + 3;
    const rng = mulberry32(1);

    eco.roads[idx] = 100;
    w.tick = ECO_PUBLISH_PERIOD;
    stepEcology(w, rng); // 100 -> 99: same band, publish tick, nothing visible
    expect(eco.roads[idx]).toBe(99);
    expect(eco.ecoVersion).toBe(v0);

    eco.roads[idx] = 96;
    w.tick = ECO_PUBLISH_PERIOD + ECO_PERIOD;
    stepEcology(w, rng); // 96 -> 95: band crossing, but not a publish tick
    expect(eco.ecoVersion).toBe(v0);
    w.tick = 2 * ECO_PUBLISH_PERIOD;
    stepEcology(w, rng);
    expect(eco.ecoVersion).toBe(v0 + 1);

    // Foot traffic that crosses ROAD_THRESHOLD is pending until the next publish tick.
    recordRoadStep(w, 5, 5);
    recordRoadStep(w, 5, 5);
    recordRoadStep(w, 5, 5);
    expect(isRoadTile(w, 5, 5)).toBe(true);
    expect(eco.ecoVersion).toBe(v0 + 1);
    w.tick = 3 * ECO_PUBLISH_PERIOD;
    stepEcology(w, rng);
    expect(eco.ecoVersion).toBe(v0 + 2);
  });

  it('bumps far less over a 10-minute game while forest/roads stay byte-identical', () => {
    // Default game (main.ts): createTerrain(), createWorld(terrain) with seed 1, tick rng mulberry32(12345).
    const w = createWorld(createTerrain(), 1);
    const rng = mulberry32(12345);
    const eco = w.ecology!;
    const v0 = eco.ecoVersion;
    let edits = 0;
    for (let i = 0; i < 6000; i++) {
      tickWorld(w, rng);
      for (const e of w.events) if (e.kind === 'tileEdited') edits++;
      w.events.length = 0;
    }
    const bumps = eco.ecoVersion - v0;
    // Before this change: 442 bumps. Now: at most one per ECO_PUBLISH_PERIOD (100 in 6000 ticks at 60)
    // plus immediate bumps when a terrain edit clears a tree.
    expect(bumps).toBeLessThanOrEqual(6000 / ECO_PUBLISH_PERIOD + edits);
    expect(bumps).toBeLessThan(442 / 3);
    // Hash of forest + roads after 6000 ticks: a lock on the default game's ecology. First computed with the
    // pre-publish-cadence code (9f45868, '260ebf9d'); re-recorded when map generation gained great rivers/lakes,
    // organic lakes (#3), active rival AI pacing (#11), river barriers/bridges + slower mana (#12, #43),
    // settler local auto-engage (#48), friendly house consolidation + Castle pacing (#54), and settlers no longer
    // starting fights or raids in peacetime (#56: walkers wander and settle differently near the border), and the
    // veteran bonus becoming combat-only (#58: fewer people, so fewer and smaller walkers wear roads), and stranded
    // walkers wading out of lakes and deep rivers (#59), and the rival AI no longer reshaping rivers next to its own
    // houses (#61: different terrain edits, so different hydrology, forest and roads), and settlers no longer
    // drawn to flat land without a free building site (#114: they leave full villages, so roads and clearings move),
    // and settlers preferring building sites with room to grow and founding cramped ones reluctantly (#114 retune).
    expect(fnv(fnv(2166136261, eco.forest), eco.roads).toString(16)).toBe('49e86f8a');
  }, 60000);

  it('vegetation forest and road thresholds align with sim ecoVersion bands (#13)', () => {
    // Crossing FOREST_TREE_THRESHOLD (32) triggers forestBandChanged.
    expect(forestBandChanged(FOREST_TREE_THRESHOLD - 1, FOREST_TREE_THRESHOLD)).toBe(true);
    // Crossing ROAD_CLEAR_THRESHOLD (32) and ROAD_THRESHOLD (55) trigger roadBandChanged.
    expect(roadBandChanged(ROAD_CLEAR_THRESHOLD - 1, ROAD_CLEAR_THRESHOLD)).toBe(true);
    expect(roadBandChanged(ROAD_THRESHOLD - 1, ROAD_THRESHOLD)).toBe(true);

    // Transitions inside a band between 32..54 leave vegetation signatures unchanged.
    const w = createWorld(createTerrain(32, 7), 1);
    const eco = w.ecology!;
    const layout = layoutSettlements(w);
    const ti = 16 * 32 + 16;
    eco.flow[ti] = 0;
    eco.forest[ti] = 35;
    eco.roads[ti] = 35;
    const s0 = vegetationTileSignatures(w, layout);
    eco.forest[ti] = 50; // same forest >> 5 band (1)
    eco.roads[ti] = 50;  // between ROAD_CLEAR_THRESHOLD (32) and ROAD_THRESHOLD (55)
    const s1 = vegetationTileSignatures(w, layout);
    expect(s1[ti]).toBe(s0[ti]);

    // Crossing ROAD_THRESHOLD (55) or dropping below FOREST_TREE_THRESHOLD (32) flips the signature.
    eco.roads[ti] = ROAD_THRESHOLD;
    const s2 = vegetationTileSignatures(w, layout);
    expect(s2[ti]).not.toBe(s1[ti]);

    eco.forest[ti] = FOREST_TREE_THRESHOLD - 1;
    const s3 = vegetationTileSignatures(w, layout);
    expect(s3[ti]).not.toBe(s2[ti]);

    // Scatter produces zero trees below FOREST_TREE_THRESHOLD or at ROAD_THRESHOLD.
    const treesAt = (forest: number, road: number): number => {
      eco.forest[ti] = forest;
      eco.roads[ti] = road;
      let n = 0;
      scatterVegetation(w, (p) => {
        if ((p.kind === 'oak' || p.kind === 'birch' || p.kind === 'conifer') && Math.floor(p.x) === 16 && Math.floor(p.z) === 16) n++;
      }, { x0: 15, z0: 15, x1: 18, z1: 18 }, layout);
      return n;
    };
    expect(treesAt(FOREST_TREE_THRESHOLD - 1, 0)).toBe(0);
    expect(treesAt(255, ROAD_THRESHOLD)).toBe(0);
  });
});
