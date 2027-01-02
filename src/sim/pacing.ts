// All gameplay pacing tunables in one place. Times are in ticks: the sim runs at 10 ticks per second
// at 1x speed (TICK_MS = 100 in main.ts), so 10 ticks = 1 s and 600 ticks = 1 min.
// Arrays indexed by house level have a dummy entry at index 0 so PACING.x[level] reads naturally.
import { HOUSE_LEVELS } from './types';
const MAX_WALKER_STRENGTH = 8; // PACING.maxStrength, named so tsunamiWalkerLoss can refer to it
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
  /**
   * settleChance multiplier by the level a building site's land supports (index = level, #114). A site whose land
   * only holds a tent (fewer than hutFree3x3 free flat tiles in its 3x3) is founded at 0.002 x settleChance, and a
   * walker does not wait there: it rolls each tick while standing on it and otherwise walks on. So settlers fill land
   * with room to grow first, and rough land still fills slowly when nobody flattens it.
   */
  settleSiteChance: [0, 0.002, 1, 1, 1, 1] as const,
  /**
   * A tribe with fewer houses than this is less choosy: settleSiteChance rises linearly toward 1 as its house count
   * falls to 0, so a young village settles rough land almost as readily as roomy land (#114).
   */
  settleChoosyHouses: 8,
  /**
   * Settle-stance chooseStep score for stepping onto a building site, by the level its land supports (index = level,
   * #114): walkers head for land with room to grow. A tile with no free building site gets no flat-land score.
   */
  settleSiteScore: [0, 0.3, 1.5, 3, 3.5, 4] as const,
  /** Per-tick chance that two same-tribe walkers on one tile merge while settling/attacking. */
  mergeChance: 0.2,
  /** Higher merge chance while in 'gather' stance so rallying builds strong fighters. */
  gatherMergeChance: 0.55,
  /** Maximum walker strength (merges, veteran bonuses and castle releases are capped at this). */
  maxStrength: MAX_WALKER_STRENGTH,
  /** Houses stop releasing walkers while their tribe has this many walkers out (keeps perf bounded). */
  maxWalkersPerTribe: 60,
  /**
   * A walker left standing on a lake or deep unbridged river (e.g. after an earthquake reroutes water) moves to the
   * nearest dry tile within this Chebyshev radius, or drowns when there is none (#59).
   */
  strandedRescueRadius: 3,

  // ----------------------------------------------------------------- combat
  /** Opposing adjacent/same-tile walkers exchange blows every N ticks (5 = 0.5 s). */
  combatPeriodTicks: 5,
  /** Raiders adjacent to an enemy house strike its garrison every N ticks (10 = 1.0 s). */
  raidPeriodTicks: 10,
  /** Combat power multiplier bonus per elevation level above the opponent (clamped [-0.25, +0.5]). */
  highGroundBonus: 0.25,
  /**
   * Settlers (no order, including Expand pioneers) seek and fight enemy walkers, and raid enemy houses, within this
   * Manhattan distance, in any territory and from the first minute. Recalling walkers only fight back when an enemy
   * is next to them. See docs/sim/combat-stances-banners.md.
   */
  settleAggroRadius: 3,
  /**
   * Village alarm: when an enemy damages a house of tribe T or hits one of its settlers, T's settlers within this
   * Manhattan distance of the spot go there and fight (see alarmTicks).
   */
  alarmRadius: 8,
  /** Ticks a village alarm stays active after the last enemy hit near its spot (300 = 30 s at 1x). */
  alarmTicks: 300,
  /** Defend ('gather') squads sally out to intercept enemies within this Manhattan distance (#48). */
  defendAggroRadius: 8,
  /** Maximum Manhattan distance from the Defend rally anchor that defenders will chase an enemy (#48). */
  defendLeashRadius: 10,
  /** Ticks that Recall Home ('settle' with cleared banner) pulls distant walkers back to their home village. */
  recallDurationTicks: 450,
  /** Walkers already within this Manhattan distance of a friendly house settle normally instead of recalling. */
  recallHomeRadius: 5,
  /** Expand pioneers skip settling until within this Manhattan distance of the Expand banner, then found a village. */
  expandSettleRadius: 4,
  /** Minimum tribe walkers that march to an Expand banner when few walkers are out. */
  expandMinPioneers: 3,
  /** Max pioneers actively marching/mustering toward an Expand banner (the rest keep growing home). */
  expandMaxPioneers: 4,
  /** Attacking walkers peel off to fight enemies within this Manhattan distance along their march. */
  attackAggroRadius: 3,
  /** Under Gather/Attack orders, houses with pop >= 2 muster a fighter every N ticks (35 = 3.5 s). */
  musterPeriodTicks: 35,
  /** Max walkers out per tribe before muster pauses (keeps villages from draining endlessly). */
  musterMaxWalkers: 24,
  /**
   * Per tribe (index = tribe id), share of the tribe's people (house population + walker strength) that
   * goes to war under an Attack order. Player 1 = everyone (all walkers march, houses muster up to
   * musterMaxWalkers). Below 1 (rival 0.25) the tribe sends partial waves: only raiders (walkers called up
   * at the order, then mustered fighters) attack. A wave drafts at most this share of the people counted at
   * its start and aiWaveMaxRaiders walkers in total; the rest keep settling.
   */
  musterShare: [1, 0.35] as const,
  /** A raided house fights back as if it had at least this many defenders (people), so tents aren't free. */
  raidMinGarrison: 3,
  /** Garrison power bonus per house level above tent (0.5 = castle defends at 3x its people). */
  raidLevelDefence: 0.5,
  /**
   * A house's last defender only falls, and the house burns (#77), while enemy walkers with at least this total
   * combat strength (people + veteran bonus) stand orthogonally next to it. Smaller raids leave it holding with one
   * person. Settlers without orders also need to stand in the house tribe's heartland (`invadesTerritory`).
   */
  burnMinStrength: 9,

  // ------------------------------------------------------------------- fire
  /**
   * Fire timeline (#77), ticks per stage, indexed by stage: 1 ignition (8 s), 2 fully engulfed (20 s),
   * 3 smoldering ruin (2 min). The ruin blocks building on its tile until it clears.
   */
  fireStageTicks: [0, 80, 200, 1200] as const,
  /**
   * Share of a burning house's people who flee as one walker when it ignites (rounded down); the rest die.
   * A siege burn usually finds one person left, who dies at the default 0.5.
   */
  fireFleeShare: 0.5,
  /** Fire spread on/off. Off by default; burning houses and forest fires then never spread (#77). */
  fireSpread: false,
  /** With fireSpread on: per tick, chance that a burning fire ignites each house within fireSpreadRadius. */
  fireSpreadHouseChance: 0.003,
  /** With fireSpread on: per tick, chance that a burning fire ignites each wooded tile within fireSpreadRadius. */
  fireSpreadForestChance: 0.004,
  /** Chebyshev radius of fire spread (2 reaches the nearest possible neighbour house, see minHouseSpacing). */
  fireSpreadRadius: 2,
  /** With fireSpread on: fire can't cross sea, rivers or lakes (it needs a path over land inside the radius). */
  fireWaterBreak: true,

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
   * tent->hut 45 s, hut->cottage 1.4 min, cottage->manor 2.5 min, manor->castle 3 min (~7.6 min in total).
   */
  upgradeTicks: [0, 0, 450, 850, 1500, 1800] as const,
  /** Ticks between friendly house consolidation checks (larger hubs absorb crowding houses in a flat 5x5, #54). */
  houseMergePeriodTicks: 300,
  /** Build progress bonus granted to a hub when it absorbs a smaller neighbouring house (#54). */
  houseMergeBuildBonus: 100,
  /** Ticks a house keeps a level its land no longer supports before dropping one level. */
  downgradeTicks: 50,
  /** Population capacity per level: tent, hut, cottage, manor, castle. */
  capacity: [0, 3, 5, 8, 12, 18] as const,
  /** Ticks to grow one person, per level (bigger houses grow faster). */
  growthTicks: [0, 600, 500, 400, 320, 250] as const,
  /** Ticks a house must stand intact to earn +1 veteran strength bonus for its settlers & garrison (2 min at 1x). */
  houseVeteranTicks: 1200,
  /** Maximum veteran strength bonus by house level: tent +1, hut +2, cottage +3, manor +4, castle +5. */
  houseMaxBonus: [0, 1, 2, 3, 4, 5] as const,

  // ------------------------------------------------------------------- mana
  /** Starting mana per tribe so the player can sculpt right away without breaking slow power pacing. */
  startMana: 5,
  /** Mana cost per tile raise/lower edit that changes terrain height. */
  sculptCost: 1,
  /** Chebyshev radius around any enemy house that is unconditionally protected from terrain edits (its 5x5 yard). */
  enemyHouseProtectRadius: 2,
  /** Chebyshev radius around an enemy house claimed as enemy territory (unless a friendly house is strictly closer). */
  territoryRadius: 4,
  /**
   * Mana per tick per person living in a house (#43 slower mana gathering): 10 people give 0.065 mana/s,
   * so an early village affords Swamp (25) after ~5-7 min, Earthquake (60) after ~9-12 min, and Tsunami (300)
   * stays a true late-game miracle while terrain sculpting stays a meaningful mana choice.
   */
  manaPerPop: 0.00065,
  /** Mana per tick per point of walker strength (small: walkers are not productive). */
  manaPerWalker: 0.0001,
  /** Hard cap on stored mana per tribe so late-game stockpiles don't grow without bound. */
  maxMana: 500,

  // ----------------------------------------------------------------- powers
  /**
   * Earthquake casualties (#99): chance that a walker in the quake radius is hit, [at the edge, at the epicentre].
   * It falls off linearly with distance from the epicentre.
   */
  quakeWalkerHitChance: [0.1, 0.5] as const,
  /** Earthquake: people (strength) a hit walker loses, [min, max], uniform whole people. A walker at 0 dies. */
  quakeWalkerLoss: [1, 3] as const,
  /**
   * Earthquake: share of a house's people who die, [at the edge, at the epicentre] (linear in distance). Every house in
   * the radius is hit, flat or tilted; each keeps at least one person (a tilted house releases its survivors).
   */
  quakeHouseLossShare: [0.2, 0.4] as const,
  /** Earthquake: levels a house that stays flat in the radius drops (never below tent; its build progress is lost). */
  quakeHouseLevelDrop: 1,
  /**
   * Earthquake: cap on people killed per quake, as a share of all people (house population + walker strength) in the
   * radius, so one quake never wipes a village. Victims nearest the epicentre are counted first.
   */
  quakeMaxKillShare: 0.3,
  /**
   * Earthquake: the epicentre is not where the player aimed. It lands a random distance up to this far from the target
   * (tiles, any direction), always inside the EARTHQUAKE_RADIUS ring. Casualties are strongest at the epicentre.
   */
  quakeEpicentreJitter: 2.5,
  /** Earthquake: how many vertices at the epicentre crack open, [min, max] (the nearest ones). The rest of the ring moves 1. */
  quakeCoreVertices: [1, 2] as const,
  /** Earthquake: levels the epicentre vertices are lowered (a crack). Neighbours follow by the step rule. */
  quakeCoreSteps: 2,
  /**
   * Cooldown after a successful cast, per power, in ticks (both tribes). Earthquake: 1 game minute. The rival also waits
   * `aiEarthquakeCooldownTicks` between its own quakes. 0 = no cooldown.
   */
  powerCooldownTicks: { swamp: 0, earthquake: 600, tsunami: 0 } as const,
  /** Tsunami (#44): the target must lie within this many tiles of open sea; the wave's direction is measured in it. */
  tsunamiCoastRadius: 4,
  /** Tsunami: half the width of the wave's band in tiles (7 = about 14 tiles wide). */
  tsunamiHalfWidth: 7,
  /** Tsunami: how far inland the wave runs, in tiles (d < reach). */
  tsunamiReach: 8,
  /** Tsunami: the wave only enters tiles whose highest corner is at most this many levels above WATER_LEVEL. */
  tsunamiMaxHeight: 2,
  /** Tsunami: step cost on river and lake tiles (below 1, so rivers carry the wave a little further inland). */
  tsunamiRiverCost: 0.7,
  /** Tsunami: ticks from the cast/warning to landfall (7 s), giving the player time to react before the wave hits. */
  tsunamiTravelTicks: 70,
  /** Tsunami: ticks the front needs per tile inland (8 tiles = 2.4 s). */
  tsunamiTicksPerTile: 3,
  /** Tsunami: ticks the water takes to drain back after the last tile (the wave stays in world.tsunamis until then). */
  tsunamiRecedeTicks: 40,
  /** Tsunami: the wave rises this many tiles out to sea from the sea centroid near the target (render origin). */
  tsunamiOffshore: 8,
  /** Tsunami: chance a walker in the path is hit, [at full reach, at the coast]. */
  tsunamiWalkerHitChance: [0.85, 1] as const,
  /** Tsunami: people (strength) a hit walker loses, [min, max]. Both are maxStrength, so a hit walker always drowns. */
  tsunamiWalkerLoss: [MAX_WALKER_STRENGTH, MAX_WALKER_STRENGTH] as const,
  /** Tsunami: share of a house's people who die, [at full reach, at the coast]; the house is then destroyed. */
  tsunamiHouseLossShare: [0.75, 0.95] as const,
  /** Tsunami: cap on people killed per hit batch, as a share of the people on the tiles hit that tick (1 = no cap). */
  tsunamiMaxKillShare: 1,
  /** Rival AI casts Tsunami only at a target whose predicted path holds at least this many player houses. */
  aiTsunamiMinHouses: 3,

  // ------------------------------------------------------- rivers & bridges
  /** Minimum river flow that blocks walkers unless bridged (shallow mountain streams below this act as fords). */
  riverBlockFlow: 1.5,
  /** Maximum contiguous river tiles a single settler bridge can span (covers wide great rivers and wet banks). */
  bridgeMaxSpan: 3,
  /** Minimum Chebyshev spacing (in tiles) between distinct bridges so crossings stay strategic chokepoints. */
  bridgeMinSpacing: 5,
  /** Cumulative worker effort on a riverbank tile required to complete a bridge across an orthogonal span. */
  bridgeBuildEffort: 12,

  // --------------------------------------------------------------- rival AI
  /**
   * The rival AI acts every N ticks (50 = every 5.0 s), actively sculpting, expanding and casting skills.
   */
  aiPeriod: 50,
  /** Max raise/lower actions the AI queues per step. */
  aiEditsPerStep: 1,
  /**
   * Repair (#98): max raise/lower actions per AI step while a repair job has work it can do (instead of
   * aiEditsPerStep). The mana-saving gate is skipped during repair; each edit still costs sculptCost.
   */
  aiRepairEditsPerStep: 3,
  /** Repair: a repair job (damage a terrain power did to a tribe's land) is dropped this many ticks after the cast (5 min). */
  aiRepairJobTicks: 5 * 600,
  /** No AI powers before this tick unless provoked (6 min gives opening breathing room before Swamp harassment). */
  aiPowerGraceTicks: 6 * 600,
  /** No AI Earthquake before this tick unless provoked (10 min; earlier casts focus on Swamp). */
  aiEarthquakeGraceTicks: 10 * 600,
  /**
   * Minimum ticks between two rival Earthquakes (#99). Quakes kill people and drop house levels, so they are spaced
   * out (3 min) so late-game quakes don't follow each other every minute; 0 = no spacing.
   */
  aiEarthquakeCooldownTicks: 3 * 600,
  /** After the grace period, the AI considers a power once every N ticks (1 min)... */
  aiPowerPeriodTicks: 600,
  /** ...and then casts with this chance, if it has spare mana. */
  aiPowerChance: 0.6,
  /** Spare mana means at least this multiple of the power's cost. */
  aiManaSpareFactor: 1.4,
  /**
   * Local river guard (#61): skip edits reshaping a river or its banks when an own house lies within this
   * Chebyshev radius (fast footprint check; `wouldFloodTiles` in `flattenStep` catches far-away reroutes, #86).
   */
  aiRiverGuardRadius: 4,
  /** From this tick on, the AI also flattens the 5x5 yard around its cottages (enables AI manors/castles). */
  aiBigYardAfterTick: 8 * 600,
  /**
   * Grace period in ticks (8 min at 1x): the rival launches no attack wave before this tick unless the
   * player provoked it first (an attack order, burning a rival house under an Attack order, or a power cast within
   * aiProvokeRadius of a rival house; a Tsunami also when its path reaches a rival house).
   */
  aiAttackGraceTicks: 8 * 600,
  /** Chebyshev radius in tiles around a rival house inside which a player power counts as provocation. */
  aiProvokeRadius: 6,
  /** Rival AI considers an attack only with at least this many walkers out (spare people). */
  aiAttackMinWalkers: 6,
  /** Rival AI attacks when its population is at least this multiple of the player's (1.05 = slight edge). */
  aiAttackStrengthRatio: 1.05,
  /**
   * Cap on dominance (population ratio / aiAttackStrengthRatio). Waves last up to aiWaveMaxTicks x dominance
   * (taken at launch) and cooldowns shrink to aiWaveCooldownTicks / dominance.
   */
  aiMaxDominance: 1.5,
  /** Rival AI ends a wave (back to 'settle') when its raiders fall to or below this count... */
  aiRetreatWalkers: 4,
  /** ...or when the wave has lasted this many ticks x dominance (600 = 1 min at dominance 1). */
  aiWaveMaxTicks: 600,
  /**
   * Max raiders (walkers) drafted over one rival wave; with musterShare this caps the wave. Fallen raiders are
   * not replaced. Applies to every tribe whose musterShare is below 1 (only the rival by default), in place of
   * musterMaxWalkers.
   */
  aiWaveMaxRaiders: 16,
  /** Ticks after a wave ends before the rival may launch the next one (3 min of settling, / dominance). */
  aiWaveCooldownTicks: 3 * 600,
} as const;

/** Highest house level (castle). */
export const MAX_HOUSE_LEVEL = HOUSE_LEVELS;
