// All gameplay pacing tunables in one place. Times are in ticks: the sim runs at 10 ticks per second
// at 1x speed (TICK_MS = 100 in main.ts), so 10 ticks = 1 s and 600 ticks = 1 min.
// Arrays indexed by house level have a dummy entry at index 0 so PACING.x[level] reads naturally.
import { HOUSE_LEVELS } from './types';

export const PACING = {
  // ---------------------------------------------------------------- walkers
  /** Walkers spawned per tribe by createWorld. */
  startWalkers: 4,
  /** A walker steps one tile every N ticks while settling (15 = 1.5 s per tile). */
  walkerMoveTicks: 15,
  /** Faster march cadence while executing a Gather or Attack order (10 = 1.0 s per tile). */
  marchMoveTicks: 10,
  /** Per-tick chance that a walker standing on a free building site settles there (0.05 = ~2 s wait). */
  settleChance: 0.05,
  /** Per-tick chance that two same-tribe walkers on one tile merge while settling/attacking. */
  mergeChance: 0.2,
  /** Higher merge chance while in 'gather' stance so rallying builds strong fighters. */
  gatherMergeChance: 0.55,
  /** Maximum walker strength (merges and releases are capped at this). */
  maxStrength: 5,
  /** Houses stop releasing walkers while their tribe has this many walkers out (keeps perf bounded). */
  maxWalkersPerTribe: 60,

  // ----------------------------------------------------------------- combat
  /** Opposing adjacent/same-tile walkers exchange blows every N ticks (5 = 0.5 s). */
  combatPeriodTicks: 5,
  /** Raiders adjacent to an enemy house strike its garrison every N ticks (10 = 1.0 s). */
  raidPeriodTicks: 10,
  /** Combat power multiplier bonus per elevation level above the opponent (clamped [-0.25, +0.5]). */
  highGroundBonus: 0.25,
  /** Attacking walkers peel off to fight enemies within this Manhattan distance along their march. */
  attackAggroRadius: 3,
  /** Under Gather/Attack orders, houses with pop >= 2 muster a fighter every N ticks (35 = 3.5 s). */
  musterPeriodTicks: 35,
  /** Max walkers out per tribe before muster pauses (keeps villages from draining endlessly). */
  musterMaxWalkers: 24,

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
   * Mana per tick per person living in a house (~3x slower than prototype): 10 people give 0.12 mana/s,
   * so an early village affords Swamp (25) after ~4-5 min, Earthquake (60) after ~8-10 min, and Flood (300)
   * stays a true late-game miracle.
   */
  manaPerPop: 0.0012,
  /** Mana per tick per point of walker strength (small: walkers are not productive). */
  manaPerWalker: 0.0002,
  /** Hard cap on stored mana per tribe so late-game stockpiles don't grow without bound. */
  maxMana: 500,

  // --------------------------------------------------------------- rival AI
  /**
   * The rival AI acts every N ticks (75 = every 7.5 s), giving the player breathing room to sculpt
   * and build before the rival ramps up.
   */
  aiPeriod: 75,
  /** Max raise/lower actions the AI queues per step. */
  aiEditsPerStep: 1,
  /** No AI powers before this tick (8 min grace period for the player). */
  aiPowerGraceTicks: 8 * 600,
  /** No AI Earthquake before this tick (12 min); earlier casts are limited to Swamp harassment. */
  aiEarthquakeGraceTicks: 12 * 600,
  /** After the grace period, the AI considers a power only once every N ticks (3 min)... */
  aiPowerPeriodTicks: 3 * 600,
  /** ...and then casts with this chance, if it has spare mana. */
  aiPowerChance: 0.4,
  /** Spare mana means at least this multiple of the power's cost. */
  aiManaSpareFactor: 2.5,
  /** From this tick on, the AI also flattens the 5x5 yard around its cottages (enables AI manors/castles). */
  aiBigYardAfterTick: 9 * 600,
  /** Earliest tick the rival AI will launch an attack wave. */
  aiAttackGraceTicks: 7 * 600,
  /** Rival AI switches to 'attack' once it has at least this many walkers out. */
  aiAttackMinWalkers: 10,
  /** Rival AI returns to 'settle' when its walkers fall to or below this count. */
  aiRetreatWalkers: 4,
} as const;

/** Highest house level (castle). */
export const MAX_HOUSE_LEVEL = HOUSE_LEVELS;
