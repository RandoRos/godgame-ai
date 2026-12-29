// All gameplay pacing tunables in one place. Times are in ticks: the sim runs at 10 ticks per second
// at 1x speed (TICK_MS = 100 in main.ts), so 10 ticks = 1 s and 600 ticks = 1 min.
// Arrays indexed by house level have a dummy entry at index 0 so PACING.x[level] reads naturally.
import { HOUSE_LEVELS } from './types';

export const PACING = {
  // ---------------------------------------------------------------- walkers
  /** Walkers spawned per tribe by createWorld. */
  startWalkers: 4,
  /** A walker steps one tile every N ticks (15 = 1.5 s per tile). */
  walkerMoveTicks: 15,
  /** Per-tick chance that a walker standing on a free building site settles there (0.05 = ~2 s wait). */
  settleChance: 0.05,
  /** Per-tick chance that two same-tribe walkers on one tile merge. */
  mergeChance: 0.2,
  /** Maximum walker strength (merges and releases are capped at this). */
  maxStrength: 5,
  /** Houses stop releasing walkers while their tribe has this many walkers out (keeps perf bounded). */
  maxWalkersPerTribe: 60,

  // ----------------------------------------------------------------- houses
  /** Houses must be at least this Chebyshev distance apart (2 = no two houses on touching tiles). */
  minHouseSpacing: 2,
  /**
   * Houses of this level and above (cottage) keep their 5x5 yard free: walkers will not settle in it, so
   * the land a manor or castle needs is not taken by new tents. Houses whose land already supports a manor
   * also keep their yard. Other houses only enforce minHouseSpacing.
   */
  yardFromLevel: 3,
  /** Hut needs at least this many free flat tiles in the 3x3 around the house (house tile included). */
  hutFree3x3: 7,
  /** Cottage needs the whole 3x3 free and flat. */
  cottageFree3x3: 9,
  /** Manor needs a cottage's 3x3 plus at least this many free flat tiles in the 5x5 (24 = one tile missing). */
  manorFree5x5: 24,
  /** Castle needs the whole 5x5 free and flat (so no other house inside it). */
  castleFree5x5: 25,
  /**
   * Build time in ticks to go from level L-1 to level L (index L). Houses climb one level at a time:
   * tent->hut 45 s, hut->cottage 1.5 min, cottage->manor 3 min, manor->castle 4 min (9.25 min in total).
   */
  upgradeTicks: [0, 0, 450, 900, 1800, 2400] as const,
  /** Ticks a house keeps a level its land no longer supports before dropping one level. */
  downgradeTicks: 50,
  /** Population capacity per level: tent, hut, cottage, manor, castle. */
  capacity: [0, 3, 5, 8, 12, 18] as const,
  /** Ticks to grow one person, per level (bigger houses grow faster). */
  growthTicks: [0, 600, 500, 400, 320, 250] as const,

  // ------------------------------------------------------------------- mana
  /**
   * Mana per tick per person living in a house: 10 people give 0.35 mana/s, so an early village of ~10 people
   * affords Swamp (25) after ~2.5 min, Earthquake (60) after ~4 min.
   */
  manaPerPop: 0.0035,
  /** Mana per tick per point of walker strength (small: walkers are not productive). */
  manaPerWalker: 0.0005,

  // --------------------------------------------------------------- rival AI
  /**
   * The rival AI acts every N ticks (60 = every 6 s). Was 50 while AI edits moved one vertex; a tile edit moves
   * up to four corners, so the period was stretched to keep the 10-minute pacing targets.
   */
  aiPeriod: 60,
  /** Max raise/lower actions the AI queues per step. */
  aiEditsPerStep: 1,
  /** No AI powers before this tick (5 min grace period for the player). */
  aiPowerGraceTicks: 5 * 600,
  /** After the grace period, the AI considers a power only once every N ticks (2 min)... */
  aiPowerPeriodTicks: 2 * 600,
  /** ...and then casts with this chance, if it has spare mana. */
  aiPowerChance: 0.5,
  /** Spare mana means at least this multiple of the power's cost. */
  aiManaSpareFactor: 2,
  /** From this tick on, the AI also flattens the 5x5 yard around its cottages (enables AI manors/castles). */
  aiBigYardAfterTick: 9 * 600,
} as const;

/** Highest house level (castle). */
export const MAX_HOUSE_LEVEL = HOUSE_LEVELS;
