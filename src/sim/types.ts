// Shared simulation contracts. NO three.js imports anywhere in src/sim.
export const GRID_SIZE = 64;
export const WATER_LEVEL = 0;

export type TribeId = 0 | 1; // 0 = player, 1 = enemy

export interface Terrain {
  readonly size: number;
  /** Vertex heights, (size+1)*(size+1), row-major. */
  readonly heights: Float32Array;
  heightAt(x: number, z: number): number;
  raise(x: number, z: number): void;
  lower(x: number, z: number): void;
  /** True if the tile at (x,z) is flat and above water (buildable). */
  isFlat(x: number, z: number): boolean;
}

export interface Walker {
  id: number;
  tribe: TribeId;
  x: number;
  z: number;
  strength: number;
}

export interface House {
  id: number;
  tribe: TribeId;
  x: number;
  z: number;
  level: number;
}

export interface WorldState {
  tick: number;
  terrain: Terrain;
  walkers: Walker[];
  houses: House[];
  mana: [number, number];
}
