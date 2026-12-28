import { WATER_LEVEL, type Terrain } from '../../src/sim/types';

/** Tile-height grid fake. heights are per-tile here; isFlat = above water and equal to all 4 neighbours. */
export function fakeTerrain(
  size: number,
  fn: (x: number, z: number) => number = () => 1,
): Terrain {
  const v = size + 1;
  const heights = new Float32Array(v * v);
  for (let z = 0; z < v; z++) for (let x = 0; x < v; x++) heights[z * v + x] = fn(x, z);
  const h = (x: number, z: number) =>
    heights[Math.min(v - 1, Math.max(0, Math.floor(z))) * v + Math.min(v - 1, Math.max(0, Math.floor(x)))]!;
  return {
    size,
    heights,
    heightAt: h,
    raise(x, z) { heights[Math.floor(z) * v + Math.floor(x)]! += 1; },
    lower(x, z) { heights[Math.floor(z) * v + Math.floor(x)]! -= 1; },
    isFlat(x, z) {
      if (x < 0 || z < 0 || x >= size || z >= size) return false;
      const a = h(x, z), b = h(x + 1, z), c = h(x, z + 1), d = h(x + 1, z + 1);
      return a > WATER_LEVEL && a === b && a === c && a === d;
    },
  };
}
export const flat = (size: number) => fakeTerrain(size, () => 1);
