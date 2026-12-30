# Rival AI (`src/sim/ai.ts`)

**Purpose.** A simple, deterministic opponent for tribe 1. It only queues actions; they apply at the start of the next tick.

## Constants

| Symbol | Value | Source |
|---|---|---|
| [`AI_PERIOD`](../../src/sim/ai.ts#L12) | 50 ticks (5 s) | `PACING.aiPeriod` |
| [`AI_TRIBE`](../../src/sim/ai.ts#L14) | 1 | |
| [`AI_EDITS_PER_STEP`](../../src/sim/ai.ts#L16) | 1 | `PACING.aiEditsPerStep` |
| [`AI_POWER_CHANCE`](../../src/sim/ai.ts#L18) | 0.6 | `PACING.aiPowerChance` |
| [`AI_MANA_SPARE_FACTOR`](../../src/sim/ai.ts#L20) | 1.4 | `PACING.aiManaSpareFactor` |
| [`AI_DENSITY_RADIUS`](../../src/sim/ai.ts#L22) | 4 tiles (Chebyshev) | Used by `densestSpot`. |
| `AI_POWERS` (private) | `['earthquake', 'swamp']` | Flood is never used because it is global and hurts the AI too. |

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`stepAI`](../../src/sim/ai.ts#L36) | `(world, tribe, rng, allowPower = true, allowEarthquake = true)` | One decision step. |
| [`aiMayCastPower`](../../src/sim/ai.ts#L55) | `(tick) => boolean` | `tick ≥ aiPowerGraceTicks` and `(tick − grace) % aiPowerPeriodTicks === 0`. |
| [`aiMayCastEarthquake`](../../src/sim/ai.ts#L60) | `(tick) => boolean` | `tick ≥ aiEarthquakeGraceTicks`. |
| [`densestSpot`](../../src/sim/ai.ts#L298) | `(world, opponent) => [x, z] \| null` | Position of the opponent entity with the most opponent weight within 4 tiles (house weight `2 + level`, walker weight = strength). O(n²). |
| [`aiDominance`](../../src/sim/ai.ts#L76) | `(world, tribe) => number` | `(own population / opponent population) / aiAttackStrengthRatio`, clamped to `0..aiMaxDominance`. ≥ 1 = strong enough to attack. |
| [`aiMayAttack`](../../src/sim/ai.ts#L65) | `(world, tribe) => boolean` | Grace period over (or provoked) and wave cooldown over. |
| [`attackTarget`](../../src/sim/ai.ts#L140) | `(world, tribe) => [tx, tz] \| null` | Banner tile for a wave: the opponent house nearest to the centroid of the tribe's own houses (the frontier), else `densestSpot`; then the nearest non-water on-grid tile within 3. |

AI memory lives in [`aiState.ts`](../../src/sim/aiState.ts): a per-world `WeakMap` (like the spatial index) because
`WorldState` has no field for it. It is not part of a world snapshot, so a cloned or deserialized world starts unprovoked
with no wave or cooldown running.

| Symbol | Signature | Notes |
|---|---|---|
| [`aiMemory`](../../src/sim/aiState.ts#L50) | `(world) => AiMemory` | Per tribe: `provokedAt`, `waveStart`, `cooldownUntil`, `waveDominance` (dominance at launch), and the wave draft `draftBudget`, `draftStrength`, `draftCount` (written by `recruitRaiders` and house muster in people.ts), and `recallUntil` (the [Recall](orders.md#order-state) window). |
| [`noteProvocation`](../../src/sim/aiState.ts#L102) | `(world, victim)` | Records the first tick `victim` was provoked. |
| [`isProvoked`](../../src/sim/aiState.ts#L108) | `(world, tribe) => boolean` | |
| [`powerProvokes`](../../src/sim/aiState.ts#L116) | `(world, caster, power, x, z) => boolean` | Flood always; Earthquake/Swamp when an enemy house is within `aiProvokeRadius`. |

`tickWorld` runs `stepAI(world, 1, rng, mayPower, mayQuake)` when `tick % AI_PERIOD === 0` and there is no winner, with
`mayPower = aiMayCastPower(tick) || (provoked && tick % aiPowerPeriodTicks === 0)` and
`mayQuake = aiMayCastEarthquake(tick) || provoked`, where `provoked = isProvoked(world, 1)`. So provocation lifts both power
grace periods as well as the attack grace.

## One step

1. **Flatten** (`flattenStep`). Skipped when the rival has less than [`SCULPT_COST`](../../src/sim/actions.ts#L14) mana. Once it has
   4 or more houses and less than `POWER_COST.swamp × AI_MANA_SPARE_FACTOR` (35) mana, it also skips every step except those on
   multiples of `2 × AI_PERIOD`, so it saves up for powers. Otherwise it picks one of its houses or walkers with the rng.
   Around it (radius 1, or radius 2 for a cottage-or-better house after `aiBigYardAfterTick` = 8 min) it computes a target
   height: the house tile's height, or for a walker the rounded average of nearby vertices (at least `WATER_LEVEL + 1`). It
   lists tile edits that move corners toward the target and drops unsafe ones (see [flattening safety](#flattening-safety)),
   sorts by deviation (largest first), and queues the first `min(AI_EDITS_PER_STEP, floor(mana / SCULPT_COST))`. Each edit
   pays `SCULPT_COST` when it applies, like the player's.
2. **Stance** (attack waves, see below).
3. **Power** (only when `allowPower`): with chance `AI_POWER_CHANCE`, cast the first power in `AI_POWERS` it can afford
   with `AI_MANA_SPARE_FACTOR` × cost (Earthquake skipped while `allowEarthquake` is false), aimed at the player's densest spot.

### Flattening safety

`flattenStep` drops a candidate edit when any of these holds:

- One of the clicked tile's own moved corners is a house corner.
- The edit is on or reaches [enemy territory](sculpt-cost-and-territory.md#propagation-and-territory): `isEnemyTerritory`
  for the tile, or [`editTouchesEnemyTerritory`](../../src/sim/actions.ts#L55), which counts corners moved by propagation
  (fixed in #80, [#57](https://github.com/RandoRos/godgame-ai/issues/57)).
- [`riskyEdit`](../../src/sim/ai.ts#L258) is true (fixed in #80, [#61](https://github.com/RandoRos/godgame-ai/issues/61)).
  It runs [`tileEditFootprint`](../../src/sim/terrain.ts#L119) and refuses the edit when a moved vertex is a corner of any
  house tile (either tribe), or when the edit reshapes a river or its banks while one of the rival's own houses lies
  within [`PACING.aiRiverGuardRadius`](../../src/sim/pacing.ts#L199) (4, Chebyshev).
- [`wouldFloodTiles`](../../src/sim/hydrology.ts#L513) is true (fixed in [#86](https://github.com/RandoRos/godgame-ai/issues/86)).
  Before queueing a selected edit, the AI runs a trial `routeWater` pass on a scratch copy of `terrain.heights`
  (capped at `AI_MAX_HYDRO_TRIALS` = 3 trials per step) and rejects any edit that would route freshwater (`flow > 0`)
  onto any of its own houses at any distance, catching far-away watershed reroutes without mutating `terrain` or
  `ecology`.

## Grace period and provocation

The rival launches no wave before `aiAttackGraceTicks` (8 min) unless the player provoked it first. Provocation is
recorded with `noteProvocation` and ends the grace period for good:

- the player's stance changes to `attack` (in `applyAction`, `setStance`);
- the player burns a rival house under an Attack order (`stepHouseRaids`, #77);
- the player's walkers fight or raid inside the rival's heartland: a rival house within `territoryRadius` (4) of the
  spot and no player house within 4 ([`invadesTerritory`](../../src/sim/people.ts#L164); settlers and Defend squads
  included). Defending at home, contested borders and neutral land don't count;
- a player power succeeds and `powerProvokes` is true: Flood always, Earthquake or Swamp aimed within
  `aiProvokeRadius` (6 tiles, Chebyshev) of a rival house.

Settlers fight and raid without orders ([combat](combat-stances-banners.md#settlers-fight-without-orders)), but only
an invasion of the rival's heartland provokes it, so a passive player's border skirmishes don't end the grace period. AI powers have their own grace
(`aiPowerGraceTicks` = 6 min, Earthquake 10 min), both lifted by provocation.

## Attack waves

- **Launch** (not in `attack`): `aiMayAttack`, at least `aiAttackMinWalkers` (6) walkers out and `aiDominance ≥ 1` (rival
  population ≥ 1.05 × the player's). The AI queues `placeBanner` at `attackTarget` and `setStance('attack')` back to back,
  an [atomic order](actions.md#details). `attackTarget` never returns water, so the order is not dropped.
- **Size**: only raiders march. A wave drafts at most `musterShare[1]` (35%) of the rival's people at its start and
  `aiWaveMaxRaiders` (16) walkers in total; fallen raiders are not replaced. The rest keep settling
  ([partial musters](combat-stances-banners.md#attack-waves-partial-musters)).
- **End**: when raiders drop to `aiRetreatWalkers` (4) or fewer (checked from two AI steps after launch, so houses
  have time to muster), or after `aiWaveMaxTicks × dominance at launch` (1 to 1.5 min). The AI queues `clearBanner` and
  `setStance('settle')` and sets a cooldown of `aiWaveCooldownTicks / dominance` (3 min down to 2 min). Because the banner is
  cleared first, the `settle` opens a [Recall](orders.md#recall) window: for 45 s the rival's distant walkers march home.
- **Banner lost** while attacking (e.g. flooded): a new one is placed at `attackTarget`.

A stronger rival attacks longer and more often. With the values above a passive player loses on most seeds; measured
results are in [pacing](pacing.md#measured-pacing-default-game), and whether the rival is too aggressive is an open design
question ([#65](https://github.com/RandoRos/godgame-ai/issues/65)). That issue also notes the snowball (a successful wave raises
dominance, which lengthens the next wave and shortens the cooldown) and late-game Earthquakes that destroy many houses per cast.

## What to change

| Goal | Where |
|---|---|
| AI tempo | `PACING.aiPeriod`, `aiEditsPerStep`. Keep `aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of `aiPeriod` (see [pacing](pacing.md#rival-ai)). |
| When it gets aggressive | `aiAttackGraceTicks`, `aiProvokeRadius`, `aiAttackStrengthRatio`, `aiAttackMinWalkers`. |
| How hard a wave hits | `musterShare[1]`, `aiWaveMaxRaiders`, `aiWaveMaxTicks`, `aiMaxDominance`, `aiRetreatWalkers`; burn rules `raidMinGarrison`, `raidLevelDefence`, `burnMinStrength` (a fallen house burns, it is never captured). |
| Rest between waves | `aiWaveCooldownTicks` (divided by dominance). |
| Power use | `aiPowerGraceTicks`, `aiEarthquakeGraceTicks`, `aiPowerPeriodTicks`, `aiPowerChance`, `aiManaSpareFactor`, `AI_POWERS`. |
| Bigger AI towns earlier | `aiBigYardAfterTick`. |

Tests: `tests/ai.test.ts`, `tests/aiPacing.test.ts` (grace, provocation, waves, the default game where the rival beats a passive player within 45 min), `tests/combat.test.ts`, `tests/pacing.test.ts` (rival AI pacing),
`tests/aiRivers.test.ts` (seeds (1,1) and (7,11): no rival house washed away in 20 min, #61), `tests/territory.test.ts`
(the AI never moves a corner of player territory, #57).

Balance runs: `tests/balance.test.ts` plays a passive player on 6 seeds (`BALANCE_SEEDS` in `tests/helpers/balanceRun.ts`)
for 30 game minutes each, or 60 with `BALANCE_LONG=1`, and checks that no house changes tribe, fires stay few, no
walker is trapped and no wave starts unprovoked early, plus determinism. `BALANCE_REPORT=60 pnpm vitest run tests/balanceReport.test.ts` prints the passive-player
table (the number is game minutes).
