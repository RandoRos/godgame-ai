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

/**
 * Housing tiers, 1..HOUSE_LEVELS. A house's level is limited by the flat land around it,
 * so the player must flatten terrain to let settlements grow.
 * 1 tent, 2 hut, 3 cottage, 4 manor, 5 castle.
 */
export const HOUSE_LEVELS = 5;

export interface House {
  id: number;
  tribe: TribeId;
  x: number;
  z: number;
  level: number;
}

export type PowerId = 'earthquake' | 'swamp' | 'flood';

/**
 * Player or AI intent. Queued in WorldState.actions and applied only inside tickWorld.
 * raise/lower target a TILE (x, z integer tile coords, 0..size-1), not a vertex:
 * raise lifts the tile's lowest corners by one level (a flat tile rises as a whole block),
 * lower drops the tile's highest corners by one level. The neighbour step rule still holds.
 * power targets a continuous world point.
 */
export type PlayerAction =
  | { kind: 'raise'; tribe: TribeId; x: number; z: number }
  | { kind: 'lower'; tribe: TribeId; x: number; z: number }
  | { kind: 'power'; tribe: TribeId; power: PowerId; x: number; z: number };

/** A swamp tile: walkers of other tribes that step on it die. */
export interface Swamp {
  x: number;
  z: number;
  tribe: TribeId;
}

export interface WorldState {
  tick: number;
  terrain: Terrain;
  walkers: Walker[];
  houses: House[];
  mana: [number, number];
  /** FIFO queue drained at the start of each tick. */
  actions: PlayerAction[];
  swamps: Swamp[];
}
