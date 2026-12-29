// Deterministic ecology simulation: living woodland forests (regrowth, settlement clearing, timber
// bonus) and organic villager-worn dirt roads (foot-traffic wear, slow decay, travel speed bonus).
// Pure TypeScript, no three.js imports.
import { createEmptyEcology, recomputeHydrology, seedSprings, tileAvgHeight, tileSlope } from './hydrology';
import { isWaterTile } from './terrain';
import type { WorldEcology, WorldState } from './types';

/** Ecology simulation step cadence (ticks). 20 ticks = 2.0 s at 1x speed. */
export const ECO_PERIOD = 20;
/** First visible footpath road-wear band (`roads >> 5 >= 1`): clears bushes and grass tufts. */
export const ROAD_CLEAR_THRESHOLD = 32;
/** Road wear threshold above which a tile counts as an established dirt road (speed, path bonus, clears trees). */
export const ROAD_THRESHOLD = 55;
/** First visible woodland density band (`forest >> 5 >= 1`): minimum density to grow trees. */
export const FOREST_TREE_THRESHOLD = 32;
/** Forest density threshold above which a tile supplies woodland/timber. */
export const FOREST_THRESHOLD = 95;
/**
 * Cadence (ticks, a multiple of ECO_PERIOD) at which slow visible ecology changes (forest growth and
 * trampling, road wear and decay, house/swamp/water clearing) are published by bumping `ecoVersion`.
 * 60 ticks = 6 s at 1x: at most 100 renderer rebuilds per 10-minute game from slow ecology (was 442
 * before coalescing). The renderer re-scatters only changed vegetation chunks, so lower values are cheap
 * but raise the publish count; higher values make tree growth/trampling show up later.
 * Terrain-edit forest clearing (actions.ts) still publishes immediately.
 */
export const ECO_PUBLISH_PERIOD = 60;

/** Note a visible roads/forest change; it is published at the next ECO_PUBLISH_PERIOD boundary. */
export function markEcoVisible(eco: WorldEcology): void {
  eco.ecoPending = true;
}

/** Publish all visible roads/forest changes now (renderers rebuild from the current arrays). */
export function bumpEcoVersion(eco: WorldEcology): void {
  eco.ecoVersion++;
  eco.ecoPending = false;
}

/**
 * True when a forest density change is visible to the renderer: the tile's density band
 * (`forest >> 5`) changes, or woodland appears/disappears. See `WorldEcology.ecoVersion`.
 */
export function forestBandChanged(prev: number, next: number): boolean {
  return (prev >> 5) !== (next >> 5) || (prev === 0) !== (next === 0);
}

/**
 * True when a road wear change is visible to the renderer: the tile's wear band (`roads >> 5`)
 * changes, or it crosses ROAD_THRESHOLD. See `WorldEcology.ecoVersion`.
 */
export function roadBandChanged(prev: number, next: number): boolean {
  return (prev >> 5) !== (next >> 5) || (prev >= ROAD_THRESHOLD) !== (next >= ROAD_THRESHOLD);
}

function hash2(x: number, z: number, seed: number): number {
  let h = Math.imul(x + 374761393, 668265263) ^ Math.imul(z + 1274126177, 2246822519) ^ Math.imul(seed, 3266489917);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothNoise(x: number, z: number, seed: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(x0, z0, seed), b = hash2(x0 + 1, z0, seed);
  const c = hash2(x0, z0 + 1, seed), d = hash2(x0 + 1, z0 + 1, seed);
  return (a + (b - a) * ux) * (1 - uz) + (c + (d - c) * ux) * uz;
}

/**
 * Initialize `world.ecology` with highland springs, computed rivers/moisture, and clustered natural woodland.
 * Called once by `createWorld` (and safe to call on any world with a deterministic rng).
 */
export function initEcology(world: WorldState, rng: () => number, forestSeed = 17): WorldEcology {
  const size = world.terrain.size;
  const eco = createEmptyEcology(size);
  world.ecology = eco;
  eco.springs = seedSprings(world.terrain, rng);
  recomputeHydrology(world, false);
  seedForest(world, forestSeed);
  return eco;
}

/** Seed natural clustered forests on moist mid-elevation slopes and meadows, avoiding spawn sites. */
export function seedForest(world: WorldState, seed = 17): void {
  const eco = world.ecology;
  if (!eco) return;
  const t = world.terrain;
  const size = t.size;
  const { forest, moisture, flow } = eco;
  forest.fill(0);

  for (let z = 0; z < size; z++) {
    for (let x = 0; x < size; x++) {
      if (isWaterTile(t, x, z)) continue;
      const idx = z * size + x;
      if (flow[idx]! > 0) continue;
      const h = tileAvgHeight(t, x, z);
      const sl = tileSlope(t, x, z);
      if (h < 0.7 || h > 7.8 || sl > 1.0) continue;
      // Clustered woodland groves; moister valleys support richer canopies.
      const n = smoothNoise(x * 0.14, z * 0.14, seed) * 0.65 + smoothNoise(x * 0.35 + 4, z * 0.35 - 3, seed + 5) * 0.35;
      const moistBoost = (moisture[idx]! - 0.3) * 0.35;
      const v = n + moistBoost;
      if (v > 0.56) {
        const d = Math.min(1, (v - 0.56) / 0.32);
        forest[idx] = Math.round(90 + d * 165);
      }
    }
  }

  // Clear immediate starting walker spawn areas (radius 2) so first tents have breathing room.
  for (const w of world.walkers) {
    clearForestAround(eco, Math.floor(w.x), Math.floor(w.z), 2);
  }
  bumpEcoVersion(eco);
}

/** Clear forest within Chebyshev radius `r` around tile (cx, cz). */
export function clearForestAround(eco: WorldEcology, cx: number, cz: number, r: number): boolean {
  const size = eco.size;
  let changed = false;
  for (let dz = -r; dz <= r; dz++) {
    const z = cz + dz;
    if (z < 0 || z >= size) continue;
    for (let dx = -r; dx <= r; dx++) {
      const x = cx + dx;
      if (x < 0 || x >= size) continue;
      const idx = z * size + x;
      if (eco.forest[idx]! > 0) {
        eco.forest[idx] = 0;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Record foot traffic on tile (tx, tz): wears an organic dirt path and trims light brush/saplings.
 */
export function recordRoadStep(world: WorldState, tx: number, tz: number): void {
  const eco = world.ecology;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return;
  const size = eco.size;
  const idx = tz * size + tx;
  const { roads, forest } = eco;
  let visible = false;
  const wear = (i: number, amount: number) => {
    const p = roads[i]!;
    const n = Math.min(255, p + amount);
    roads[i] = n;
    if (roadBandChanged(p, n)) visible = true;
  };
  wear(idx, 24);
  // Softly blend shoulders on orthogonal neighbours so multi-walker paths merge smoothly.
  if (tx > 0) wear(idx - 1, 3);
  if (tx + 1 < size) wear(idx + 1, 3);
  if (tz > 0) wear(idx - size, 3);
  if (tz + 1 < size) wear(idx + size, 3);
  // Heavy traffic wears clear paths through saplings/woodland.
  const prevF = forest[idx]!;
  if (prevF > 0) {
    const nextF = Math.max(0, prevF - 24);
    forest[idx] = nextF;
    if (forestBandChanged(prevF, nextF)) visible = true;
  }
  if (visible) markEcoVisible(eco);
}

/** True when tile (tx, tz) has enough foot traffic to act as an established dirt road. */
export function isRoadTile(world: WorldState, tx: number, tz: number): boolean {
  const eco = world.ecology;
  if (!eco || tx < 0 || tz < 0 || tx >= eco.size || tz >= eco.size) return false;
  return eco.roads[tz * eco.size + tx]! >= ROAD_THRESHOLD;
}

/**
 * Timber build-speed multiplier for a house at (tx, tz):
 * - Nearby woodland (within 3 tiles, >= FOREST_THRESHOLD) grants up to +20% faster upgrades.
 */
export function timberMultiplier(world: WorldState, tx: number, tz: number): number {
  const eco = world.ecology;
  if (!eco) return 1;
  const size = eco.size;
  const { forest } = eco;
  let woodTiles = 0;
  for (let dz = -3; dz <= 3; dz++) {
    const z = tz + dz;
    if (z < 0 || z >= size) continue;
    for (let dx = -3; dx <= 3; dx++) {
      const x = tx + dx;
      if (x < 0 || x >= size) continue;
      if (forest[z * size + x]! >= FOREST_THRESHOLD) woodTiles++;
    }
  }
  if (woodTiles === 0) return 1;
  return 1 + Math.min(1, woodTiles / 5) * 0.2;
}

/**
 * Periodic ecology tick (called every `ECO_PERIOD` ticks from `tickWorld`):
 * 1. Houses clear forest in their immediate yards; swamps, rivers and water clear forest on their tiles.
 * 2. Unused dirt roads slowly grass back over (-1 wear per step).
 * 3. Moist, open tiles next to mature trees slowly grow saplings into new woodland.
 * 4. Visible changes (see `forestBandChanged`/`roadBandChanged`) are published via `ecoVersion` every
 *    ECO_PUBLISH_PERIOD ticks.
 */
export function stepEcology(world: WorldState, rng: () => number): void {
  const eco = world.ecology;
  if (!eco) return;
  const t = world.terrain;
  const size = eco.size;
  const { forest, roads, moisture, flow } = eco;
  let changed = false;

  // 1. Settlement & hazard clearing.
  for (const h of world.houses) {
    const r = 1 + Math.floor(h.level / 3);
    if (clearForestAround(eco, Math.floor(h.x), Math.floor(h.z), r)) changed = true;
  }
  for (const s of world.swamps) {
    if (s.x >= 0 && s.z >= 0 && s.x < size && s.z < size) {
      const idx = s.z * size + s.x;
      if (forest[idx]! > 0) { forest[idx] = 0; changed = true; }
    }
  }

  // 2. Road decay, underwater clearing, and natural forest regrowth.
  // Snapshot mature forest positions before spreading so growth doesn't cascade in one tick.
  const prevForest = new Uint8Array(forest);
  for (let z = 0; z < size; z++) {
    const row = z * size;
    for (let x = 0; x < size; x++) {
      const idx = row + x;
      const water = isWaterTile(t, x, z);
      if (water) {
        if (roads[idx]! > 0) { if (roadBandChanged(roads[idx]!, 0)) changed = true; roads[idx] = 0; }
        if (forest[idx]! > 0) { forest[idx] = 0; changed = true; }
        continue;
      }
      const road = roads[idx]!;
      if (road > 0) {
        // Unused roads grass back over by one unit per step; only band crossings are visible.
        roads[idx] = road - 1;
        if (roadBandChanged(road, road - 1)) changed = true;
      }
      if (flow[idx]! > 0) {
        if (forest[idx]! > 0) { forest[idx] = 0; changed = true; }
        continue;
      }

      const cur = prevForest[idx]!;
      if (cur > 0 && cur < 255 && roads[idx]! < ROAD_THRESHOLD) {
        // Existing saplings mature faster on moist soil.
        const grow = Math.round(4 + moisture[idx]! * 8);
        const prevF = forest[idx]!;
        const nextF = Math.min(255, cur + grow);
        forest[idx] = nextF;
        if (forestBandChanged(prevF, nextF)) changed = true;
      } else if (cur === 0 && roads[idx]! < 25) {
        // Check if adjacent to a mature grove for natural seed spread.
        const hasSeedSource =
          (x > 0 && prevForest[idx - 1]! >= 160) ||
          (x + 1 < size && prevForest[idx + 1]! >= 160) ||
          (z > 0 && prevForest[idx - size]! >= 160) ||
          (z + 1 < size && prevForest[idx + size]! >= 160);
        if (hasSeedSource) {
          const h = tileAvgHeight(t, x, z);
          const sl = tileSlope(t, x, z);
          if (h >= 0.8 && h <= 7.5 && sl <= 1.0) {
            const chance = 0.015 + moisture[idx]! * 0.045;
            if (rng() < chance) {
              forest[idx] = 50;
              changed = true;
            }
          }
        }
      }
    }
  }

  // Coalesce visible changes and publish them on a fixed cadence: one bump per ECO_PUBLISH_PERIOD at most.
  if (changed) markEcoVisible(eco);
  if (world.tick % ECO_PUBLISH_PERIOD === 0 && eco.ecoPending !== false) bumpEcoVersion(eco);
}
