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

/** Fire stages (#77): 1 ignition, 2 fully engulfed, 3 smoldering ruin. */
export type FireStage = 1 | 2 | 3;

/**
 * A fire on one tile (#77). A house that falls to a siege leaves `world.houses` at once and becomes a fire:
 * it burns through ignition and engulfed, then leaves a smoldering ruin that blocks building on its tile until
 * it clears. With fire spread on (PACING.fireSpread), fires can also catch on forest tiles (`level` 0).
 */
export interface Fire {
  /** The burnt house's id; a forest fire gets a fresh id. */
  id: number;
  /** Owner of the burnt house; for a forest fire, the owner of the fire it spread from. */
  tribe: TribeId;
  /** Tile centre in world coords, like houses. */
  x: number;
  z: number;
  /** Level of the burnt house (1..HOUSE_LEVELS), or 0 for a forest fire. */
  level: number;
  stage: FireStage;
  /** Ticks left in the current stage. */
  ticksLeft: number;
  /** Length of the current stage in ticks. */
  stageTicks: number;
}

export type PowerId = 'earthquake' | 'swamp' | 'tsunami';

/** One land tile a Tsunami reaches (#44), integer tile coords. */
export interface TsunamiTile {
  x: number;
  z: number;
  /** Distance the wave ran inland to reach the tile, in tiles (0 = first land; river tiles count less). */
  d: number;
  /** Tick the wave front reaches the tile. */
  tick: number;
}

/**
 * A Tsunami in flight (#44). Created by the cast, advanced by tickWorld, dropped at `recedeTick`. Plain data.
 * Phases: 'incoming' (castTick..landfallTick, rolling in from `origin`), 'landed' (tiles are hit in order until
 * endTick), 'receding' (endTick..recedeTick, the water drains back). Terrain is never changed.
 */
export interface Tsunami {
  id: number;
  /** Caster. */
  tribe: TribeId;
  /** Target point (world coords). */
  x: number;
  z: number;
  /** Where the wave rises at sea at castTick (world coords). */
  originX: number;
  originZ: number;
  /** Unit travel direction on the ground plane, from the sea inland. */
  dirX: number;
  dirZ: number;
  castTick: number;
  /** Tick the front reaches the first land tile (`tsunamiHit`). */
  landfallTick: number;
  /** Tick the last tile is reached (`tsunamiEnded`). */
  endTick: number;
  /** Tick the water has drained back; the wave is removed from `world.tsunamis` then. */
  recedeTick: number;
  phase: 'incoming' | 'landed' | 'receding';
  /** Land tiles reached, in hit order (tick, then d, then row-major). */
  tiles: TsunamiTile[];
  /** Sim bookkeeping: index of the next tile to hit. */
  next: number;
  /** Sim bookkeeping: walkers already hit (each walker is hit once per wave). */
  hitWalkers: number[];
  /** People killed so far, per tribe. */
  killed: [number, number];
  /** Houses destroyed so far, per tribe. */
  housesDestroyed: [number, number];
}

/** Tribe-wide behaviour directive (Populous-style). */
export type TribeStance = 'settle' | 'gather' | 'attack';

/** Tribe rally banner placed on a land tile (integer tile coords, 0..size-1). */
export interface Banner {
  x: number;
  z: number;
}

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
  | { kind: 'power'; tribe: TribeId; power: PowerId; x: number; z: number }
  | { kind: 'setStance'; tribe: TribeId; stance: TribeStance }
  | { kind: 'placeBanner'; tribe: TribeId; x: number; z: number }
  | { kind: 'clearBanner'; tribe: TribeId };

/** Natural highland spring feeding a river (integer tile coords, 0..size-1). */
export interface Spring {
  x: number;
  z: number;
  /**
   * Relative discharge: 1 = mountain stream (default when undefined). Great rivers use larger values
   * (e.g. 4..10); hydrology scales `flow` by it and renderers widen the channel from `flow`.
   */
  discharge?: number;
}

/**
 * Living world hydrology & ecology state (pure simulation data, deterministic).
 * All arrays are row-major `size * size` (tile index `z * size + x`).
 */
export interface WorldEcology {
  readonly size: number;
  /** Natural highland springs feeding rivers (tile coords). */
  springs: Spring[];
  /** River water discharge per tile (0 = dry land, >0 = stream/river/pool). */
  flow: Float32Array;
  /** Downstream flow direction index into 8-neighbour dirs (0..7), or -1 if none/pool. */
  flowDir: Int8Array;
  /** Soil moisture & fertility per tile in [0, 1]. */
  moisture: Float32Array;
  /** Villager-worn dirt road traffic per tile (0..255). */
  roads: Uint8Array;
  /** Living woodland canopy density per tile (0..255). */
  forest: Uint8Array;
  /** Monotonic counter bumped whenever rivers/moisture are recomputed. */
  hydroVersion: number;
  /**
   * Monotonic counter bumped only on VISIBLE roads/forest changes: a tile's forest crossing a
   * render density band (forest >> 5 changes, or appearing/disappearing) or a road crossing a
   * render wear band (roads >> 5 changes, or ROAD_THRESHOLD). Slow per-unit decay/growth inside a
   * band must NOT bump it; renderers rebuild vegetation/rivers/ground splat when it changes.
   */
  ecoVersion: number;
  /**
   * True while a visible roads/forest change waits for the next ECO_PUBLISH_PERIOD bump of ecoVersion.
   * Render bookkeeping only (never affects sim results). Undefined counts as pending, so cloned or
   * hand-built ecologies never lose a change; worst case is one extra bump.
   */
  ecoPending?: boolean;
  /**
   * Absolute freshwater surface height per tile (same units as terrain heights), NaN where dry.
   * Rivers slope downstream; ponds/lakes (pooled basins, flowDir -1) share one flat level.
   * Recomputed with hydroVersion. Optional: renderers fall back to terrain height + offset.
   */
  waterSurface?: Float32Array;
  /**
   * Settler-built wooden bridges over calm flowing rivers: 0 = none, 1 = E-W crossing (along X),
   * 2 = N-S crossing (along Z). Cleared on `recomputeHydrology` if the underlying river dries up,
   * floods into a lake/sea, steepens into a cascade, or loses a dry bank.
   */
  bridges?: Uint8Array;
}

/** A swamp tile: walkers of other tribes that step on it die. */
export interface Swamp {
  x: number;
  z: number;
  tribe: TribeId;
}

/**
 * Discrete simulation events emitted during tickWorld (and direct sim calls).
 * Consumers (render, audio, UI) drain `world.events` via `drainEvents(world)`.
 * Tile edits, banners and swamps use integer tile coords (0..size-1); houses, walkers and powers use world coords.
 */
export type SimEvent =
  | { kind: 'tileEdited'; tick: number; tribe: TribeId; op: 'raise' | 'lower'; x: number; z: number }
  | { kind: 'powerCast'; tick: number; tribe: TribeId; power: PowerId; x: number; z: number }
  | { kind: 'stanceChanged'; tick: number; tribe: TribeId; stance: TribeStance }
  | { kind: 'bannerPlaced'; tick: number; tribe: TribeId; x: number; z: number }
  | { kind: 'bannerCleared'; tick: number; tribe: TribeId }
  | { kind: 'houseBuilt'; tick: number; id: number; tribe: TribeId; x: number; z: number; level: number }
  | { kind: 'houseUpgraded'; tick: number; id: number; tribe: TribeId; x: number; z: number; from: number; to: number }
  | { kind: 'houseDowngraded'; tick: number; id: number; tribe: TribeId; x: number; z: number; from: number; to: number }
  | { kind: 'houseDestroyed'; tick: number; id: number; tribe: TribeId; x: number; z: number; level: number }
  | { kind: 'houseDamaged'; tick: number; id: number; tribe: TribeId; x: number; z: number; remainingPop: number }
  /** A house fell and caught fire (`byTribe` null when fire spread to it). Its people died or fled as a walker. */
  | { kind: 'houseIgnited'; tick: number; id: number; tribe: TribeId; byTribe: TribeId | null; x: number; z: number; level: number; died: number; fled: number }
  /** A house fire moved to `stage` (2 engulfed, 3 ruin). */
  | { kind: 'houseBurning'; tick: number; id: number; tribe: TribeId; x: number; z: number; level: number; stage: FireStage }
  /** A house fire burned out into a smoldering ruin (same tick as `houseBurning` stage 3). */
  | { kind: 'houseBurnedDown'; tick: number; id: number; tribe: TribeId; x: number; z: number; level: number }
  /** A ruin cleared; its tile is free to build on again. */
  | { kind: 'ruinCleared'; tick: number; id: number; tribe: TribeId; x: number; z: number; level: number }
  | { kind: 'walkerSpawned'; tick: number; id: number; tribe: TribeId; x: number; z: number; strength: number; reason: 'release' | 'evict' }
  | { kind: 'walkerMerged'; tick: number; survivorId: number; absorbedId: number; tribe: TribeId; x: number; z: number; strength: number }
  | { kind: 'walkerDied'; tick: number; id: number; tribe: TribeId; x: number; z: number; cause: 'drown' | 'swamp' | 'combat' | 'quake' | 'tsunami' }
  | { kind: 'combatHit'; tick: number; attackerId: number; defenderId: number; attackerTribe: TribeId; x: number; z: number; damage: number; highGround: boolean }
  | { kind: 'swampCreated'; tick: number; tribe: TribeId; x: number; z: number }
  | { kind: 'swampConsumed'; tick: number; tribe: TribeId; x: number; z: number; reason: 'triggered' | 'flooded' }
  /** A disaster (Earthquake, Tsunami) killed people at (x, z): `killed[tribe]` = people lost (walker strength + house population). */
  | { kind: 'disasterCasualties'; tick: number; cause: 'quake' | 'tsunami'; x: number; z: number; killed: [number, number] }
  /** A Tsunami was cast (#44); it reaches land at `landfallTick`. Full state in `world.tsunamis` (same `id`). */
  | { kind: 'tsunamiIncoming'; tick: number; id: number; tribe: TribeId; x: number; z: number; landfallTick: number }
  /** A Tsunami reached land (at its landfall tick). (x, z) is the target. */
  | { kind: 'tsunamiHit'; tick: number; id: number; tribe: TribeId; x: number; z: number }
  /** A Tsunami reached its last tile; it drains back until its `recedeTick`. Totals for the whole wave. */
  | { kind: 'tsunamiEnded'; tick: number; id: number; tribe: TribeId; x: number; z: number; killed: [number, number]; housesDestroyed: [number, number] }
  | { kind: 'riversUpdated'; tick: number }
  | { kind: 'gameOver'; tick: number; winner: TribeId };

/** A tile a terrain power left non-flat, with the height it was flat at before (integer tile coords). */
export interface RepairTile {
  x: number;
  z: number;
  /** Height the tile was flat at before the damage. */
  h: number;
  /** True when one of the job's tribe's houses stood on the tile. */
  plot: boolean;
  /** The AI skips the tile before this tick (its last repair edit failed the river trial); undefined = any time. */
  retryAt?: number;
  /** Repair edits queued on the tile so far (undefined = 0); the AI gives up on it after a few. */
  tries?: number;
}

/**
 * Damage a terrain power did to a tribe's land (#98), for the rival AI to restore. Plain data, so it survives
 * clones and snapshots. House plots come first in `tiles`. The job ends when all its tiles are flat or at `until`.
 */
export interface RepairJob {
  tribe: TribeId;
  /** The job is dropped at this tick even if tiles remain. */
  until: number;
  tiles: RepairTile[];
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
  /**
   * Burning houses and smoldering ruins (#77), in ignition order. Optional for hand-built worlds; treat undefined
   * as none. createWorld sets it to [].
   */
  fires?: Fire[];
  /** FIFO event log emitted by the sim and drained by external consumers (render, audio, UI). */
  events: SimEvent[];
  /** Tribe behaviour directives: settle (expand), gather (rally & merge), attack (raid rival). */
  stances: [TribeStance, TribeStance];
  /** Optional tribe rally banners (tile coords). */
  banners: [Banner | null, Banner | null];
  /** Winning tribe once the rival is eliminated, or null while the match is in progress. */
  winner: TribeId | null;
  /** Living hydrology (springs, rivers, moisture) & ecology (forests, dirt roads). */
  ecology?: WorldEcology;
  /**
   * True once both tribes have simultaneously had >= 1 entity; gates win/loss elimination.
   * Lives on WorldState (not the spatial cache) so cloned/serialized worlds keep it.
   * Optional for hand-built test worlds; treat undefined as false.
   */
  bothTribesActive?: boolean;
  /** Open terrain repair jobs, oldest first (see `RepairJob`). Optional for hand-built worlds; undefined = none. */
  repairs?: RepairJob[];
  /** Per tribe, the tick from which each power can be cast again (`PACING.powerCooldownTicks`). Missing = ready. */
  powerReadyAt?: [Partial<Record<PowerId, number>>, Partial<Record<PowerId, number>>];
  /** Tsunamis in flight (#44), in cast order. Optional for hand-built worlds; undefined = none. */
  tsunamis?: Tsunami[];
}
