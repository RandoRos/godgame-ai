# Rival AI (`src/sim/ai.ts`)

**Purpose.** A simple, deterministic opponent for tribe 1. It only queues actions; they apply at the start of the next tick.

## Constants

| Symbol | Value | Source |
|---|---|---|
| [`AI_PERIOD`](../../src/sim/ai.ts#L12) | 75 ticks (7.5 s) | `PACING.aiPeriod` |
| [`AI_TRIBE`](../../src/sim/ai.ts#L11) | 1 | |
| [`AI_EDITS_PER_STEP`](../../src/sim/ai.ts#L15) | 1 | `PACING.aiEditsPerStep` |
| [`AI_POWER_CHANCE`](../../src/sim/ai.ts#L17) | 0.4 | `PACING.aiPowerChance` |
| [`AI_MANA_SPARE_FACTOR`](../../src/sim/ai.ts#L19) | 2.5 | `PACING.aiManaSpareFactor` |
| [`AI_DENSITY_RADIUS`](../../src/sim/ai.ts#L21) | 4 tiles (Chebyshev) | Used by `densestSpot`. |
| `AI_POWERS` (private) | `['earthquake', 'swamp']` | Flood is never used because it is global and hurts the AI too. |

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`stepAI`](../../src/sim/ai.ts#L35) | `(world, tribe, rng, allowPower = true, allowEarthquake = true)` | One decision step. |
| [`aiMayCastPower`](../../src/sim/ai.ts#L54) | `(tick) => boolean` | `tick ≥ aiPowerGraceTicks` and `(tick − grace) % aiPowerPeriodTicks === 0`. |
| [`aiMayCastEarthquake`](../../src/sim/ai.ts#L59) | `(tick) => boolean` | `tick ≥ aiEarthquakeGraceTicks`. |
| [`densestSpot`](../../src/sim/ai.ts#L227) | `(world, opponent) => [x, z] \| null` | Position of the opponent entity with the most opponent weight within 4 tiles (house weight `2 + level`, walker weight = strength). O(n²). |
| [`aiDominance`](../../src/sim/ai.ts#L75) | `(world, tribe) => number` | `(own population / opponent population) / aiAttackStrengthRatio`, clamped to `0..aiMaxDominance`. ≥ 1 = strong enough to attack. |
| [`aiMayAttack`](../../src/sim/ai.ts#L64) | `(world, tribe) => boolean` | Grace period over (or provoked) and wave cooldown over. |
| [`attackTarget`](../../src/sim/ai.ts#L139) | `(world, tribe) => [tx, tz] \| null` | Banner tile for a wave: the opponent house nearest to the centroid of the tribe's own houses (the frontier), else `densestSpot`; then the nearest non-water on-grid tile within 3. |

AI memory lives in [`aiState.ts`](../../src/sim/aiState.ts): a per-world `WeakMap` (like the spatial index) because
`WorldState` has no field for it. It is not part of a world snapshot, so a cloned or deserialized world starts unprovoked
with no wave or cooldown running.

| Symbol | Signature | Notes |
|---|---|---|
| [`aiMemory`](../../src/sim/aiState.ts#L31) | `(world) => AiMemory` | Per tribe: `provokedAt`, `waveStart`, `cooldownUntil`, `waveDominance` (dominance at launch), and the wave draft `draftBudget`, `draftStrength`, `draftCount` (written by `recruitRaiders` and house muster in people.ts). |
| [`noteProvocation`](../../src/sim/aiState.ts#L44) | `(world, victim)` | Records the first tick `victim` was provoked. |
| [`isProvoked`](../../src/sim/aiState.ts#L50) | `(world, tribe) => boolean` | |
| [`powerProvokes`](../../src/sim/aiState.ts#L58) | `(world, caster, power, x, z) => boolean` | Flood always; Earthquake/Swamp when an enemy house is within `aiProvokeRadius`. |

`tickWorld` calls `stepAI(world, 1, rng, aiMayCastPower(tick), aiMayCastEarthquake(tick))` when
`tick % AI_PERIOD === 0` and there is no winner.

## One step

1. **Flatten.** Picks one of its houses or walkers with the rng. Around it (radius 1, or radius 2 for a cottage-or-better
   house after `aiBigYardAfterTick` = 9 min) it computes a target height: the house tile's height, or for a walker the
   rounded average of nearby vertices (at least `WATER_LEVEL + 1`). It lists tile edits that move corners toward the
   target, skips any that would move a corner of a house tile, sorts by deviation (largest first), and queues the
   first `AI_EDITS_PER_STEP`.
2. **Stance** (attack waves, see below).
3. **Power** (only when `allowPower`): with chance `AI_POWER_CHANCE`, cast the first power in `AI_POWERS` it can afford
   with `AI_MANA_SPARE_FACTOR` × cost (Earthquake skipped while `allowEarthquake` is false), aimed at the player's densest spot.

## Grace period and provocation

The rival launches no wave before `aiAttackGraceTicks` (20 min) unless the player provoked it first. Provocation is
recorded with `noteProvocation` and ends the grace period for good:

- the player's stance changes to `attack` (in `applyAction`, `setStance`);
- the player captures a rival house under an Attack order (`stepHouseRaids`);
- the player's walkers fight or raid inside the rival's heartland: a rival house within `territoryRadius` (4) of the
  spot and no player house within 4 ([`invadesTerritory`](../../src/sim/people.ts#L166); settlers and Defend squads
  included). Defending at home, contested borders and neutral land don't count;
- a player power succeeds and `powerProvokes` is true: Flood always, Earthquake or Swamp aimed within
  `aiProvokeRadius` (6 tiles, Chebyshev) of a rival house.

Settlers fight and raid without orders ([combat](combat-stances-banners.md#settlers-fight-without-orders)), but only
an invasion of the rival's heartland provokes it, so a passive player's border skirmishes don't end the grace period. AI powers have their own grace
(`aiPowerGraceTicks` = 20 min, Earthquake 25 min).

## Attack waves

- **Launch** (in `settle`): `aiMayAttack`, at least `aiAttackMinWalkers` (10) walkers out and `aiDominance ≥ 1` (rival
  population ≥ 1.2 × the player's). The AI queues `placeBanner` at `attackTarget` and `setStance('attack')` back to back,
  an [atomic order](actions.md#details). `attackTarget` never returns water, so the order is not dropped.
- **Size**: only raiders march. A wave drafts at most `musterShare[1]` (25%) of the rival's people at its start and
  `aiWaveMaxRaiders` (12) walkers in total; fallen raiders are not replaced. The rest keep settling
  ([partial musters](combat-stances-banners.md#attack-waves-partial-musters)).
- **End**: when raiders drop to `aiRetreatWalkers` (4) or fewer (checked from two AI steps after launch, so houses
  have time to muster), or after `aiWaveMaxTicks × dominance at launch` (1 to 1.5 min). The AI clears the banner,
  returns to `settle` and sets a cooldown of `aiWaveCooldownTicks / dominance` (6 min down to 4 min).
- **Banner lost** while attacking (e.g. flooded): a new one is placed at `attackTarget`.

A much stronger rival therefore attacks longer and more often, so a weak player still loses, while a player close to the
rival's size sees occasional short waves. Each wave is a bounded blow: it costs the player roughly the wave's own
size (about 40 to 60 people), and the player recovers during the cooldown. Measured results are in [pacing](pacing.md#measured-pacing-default-game).

## What to change

| Goal | Where |
|---|---|
| AI tempo | `PACING.aiPeriod`, `aiEditsPerStep`. Keep `aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of `aiPeriod` (see [pacing](pacing.md#rival-ai)). |
| When it gets aggressive | `aiAttackGraceTicks`, `aiProvokeRadius`, `aiAttackStrengthRatio`, `aiAttackMinWalkers`. |
| How hard a wave hits | `musterShare[1]`, `aiWaveMaxRaiders`, `aiWaveMaxTicks`, `aiMaxDominance`, `aiRetreatWalkers`; capture rules `raidMinGarrison`, `raidLevelDefence`, `captureMinStrength`. |
| Rest between waves | `aiWaveCooldownTicks` (divided by dominance). |
| Power use | `aiPowerGraceTicks`, `aiEarthquakeGraceTicks`, `aiPowerPeriodTicks`, `aiPowerChance`, `aiManaSpareFactor`, `AI_POWERS`. |
| Bigger AI towns earlier | `aiBigYardAfterTick`. |

Tests: `tests/ai.test.ts`, `tests/aiPacing.test.ts` (grace, provocation, waves, default-game survival), `tests/combat.test.ts`, `tests/pacing.test.ts` (rival AI pacing).
