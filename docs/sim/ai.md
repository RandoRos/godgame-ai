# Rival AI (`src/sim/ai.ts`)

**Purpose.** A simple, deterministic opponent for tribe 1. It only queues actions; they apply at the start of the next tick.

## Constants

| Symbol | Value | Source |
|---|---|---|
| [`AI_PERIOD`](../../src/sim/ai.ts#L14) | 50 ticks (5 s) | `PACING.aiPeriod` |
| [`AI_TRIBE`](../../src/sim/ai.ts#L16) | 1 | |
| [`AI_EDITS_PER_STEP`](../../src/sim/ai.ts#L18) | 1 | `PACING.aiEditsPerStep` |
| `PACING.aiRepairEditsPerStep` | 3 | Edits per step while a [repair job](#repair-jobs) has work. |
| `AI_REPAIR_RETRY_TICKS` (private) | 500 ticks (10 steps) | A repair tile whose edit failed the river trial waits this long. |
| `AI_REPAIR_MAX_TRIES` (private) | 4 | Most repair edits per damaged tile and job. |
| [`AI_POWER_CHANCE`](../../src/sim/ai.ts#L20) | 0.6 | `PACING.aiPowerChance` |
| [`AI_MANA_SPARE_FACTOR`](../../src/sim/ai.ts#L22) | 1.4 | `PACING.aiManaSpareFactor` |
| [`AI_DENSITY_RADIUS`](../../src/sim/ai.ts#L24) | 4 tiles (Chebyshev) | Used by `densestSpot`. |
| `AI_POWERS` (private) | `['tsunami', 'earthquake', 'swamp']` | Tsunami only when `tsunamiTarget` finds a coastal player village. |

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`stepAI`](../../src/sim/ai.ts#L39) | `(world, tribe, rng, allowPower = true, allowEarthquake = true)` | One decision step. |
| [`aiMayCastPower`](../../src/sim/ai.ts#L95) | `(tick) => boolean` | `tick ≥ aiPowerGraceTicks` and `(tick − grace) % aiPowerPeriodTicks === 0`. |
| [`aiMayCastEarthquake`](../../src/sim/ai.ts#L100) | `(tick) => boolean` | `tick ≥ aiEarthquakeGraceTicks`. |
| [`tsunamiTarget`](../../src/sim/ai.ts#L70) | `(world, tribe) => [x, z] \| null` | Tsunami target (#44): the opponent house tile centre whose predicted wave ([`predictTsunami`](powers.md#tsunami)) reaches the most opponent houses and none of the tribe's own; at least `aiTsunamiMinHouses` (3). Ties go to the first house. |
| [`densestSpot`](../../src/sim/ai.ts#L468) | `(world, opponent) => [x, z] \| null` | Position of the opponent entity with the most opponent weight within 4 tiles (house weight `2 + level`, walker weight = strength). O(n²). |
| [`aiDominance`](../../src/sim/ai.ts#L116) | `(world, tribe) => number` | `(own population / opponent population) / aiAttackStrengthRatio`, clamped to `0..aiMaxDominance`. ≥ 1 = strong enough to attack. |
| [`aiMayAttack`](../../src/sim/ai.ts#L105) | `(world, tribe) => boolean` | Grace period over (or provoked) and wave cooldown over. |
| [`attackTarget`](../../src/sim/ai.ts#L180) | `(world, tribe) => [tx, tz] \| null` | Banner tile for a wave: the opponent house nearest to the centroid of the tribe's own houses (the frontier), else `densestSpot`; then the nearest non-water on-grid tile within 3. |

AI memory lives in [`aiState.ts`](../../src/sim/aiState.ts): a per-world `WeakMap` (like the spatial index) because
`WorldState` has no field for it. It is not part of a world snapshot, so a cloned or deserialized world starts unprovoked
with no wave or cooldown running.

| Symbol | Signature | Notes |
|---|---|---|
| [`aiMemory`](../../src/sim/aiState.ts#L53) | `(world) => AiMemory` | Per tribe: `provokedAt`, `waveStart`, `cooldownUntil`, `waveDominance` (dominance at launch), and the wave draft `draftBudget`, `draftStrength`, `draftCount` (written by `recruitRaiders` and house muster in people.ts), `recallUntil` (the [Recall](orders.md#order-state) window) and `lastQuakeAt` (the Earthquake cooldown). Repair jobs are not here: they live in `world.repairs`. |
| [`noteProvocation`](../../src/sim/aiState.ts#L105) | `(world, victim)` | Records the first tick `victim` was provoked. |
| [`isProvoked`](../../src/sim/aiState.ts#L111) | `(world, tribe) => boolean` | |
| [`powerProvokes`](../../src/sim/aiState.ts#L120) | `(world, caster, power, x, z) => boolean` | Any power when an enemy house is within `aiProvokeRadius` of the target; a Tsunami also when its predicted path reaches an enemy house. |

`tickWorld` runs `stepAI(world, 1, rng, mayPower, mayQuake)` when `tick % AI_PERIOD === 0` and there is no winner, with
`mayPower = aiMayCastPower(tick) || (provoked && tick % aiPowerPeriodTicks === 0)` and
`mayQuake = aiMayCastEarthquake(tick) || provoked`, where `provoked = isProvoked(world, 1)`. So provocation lifts both power
grace periods as well as the attack grace.

## One step

1. **Flatten** (`flattenStep`). Skipped when the rival has less than [`SCULPT_COST`](../../src/sim/actions.ts#L15) mana.
   **Repair first:** when one of its [repair jobs](#repair-jobs) has a safe edit, it queues up to `aiRepairEditsPerStep` (3)
   of them and stops there, without the mana-saving gate below. Otherwise, once it has
   4 or more houses and less than `POWER_COST.swamp × AI_MANA_SPARE_FACTOR` (35) mana, it also skips every step except those on
   multiples of `2 × AI_PERIOD`, so it saves up for powers. Otherwise it picks one of its houses or walkers with the rng.
   Around it (radius 1, or radius 2 for a cottage-or-better house after `aiBigYardAfterTick` = 8 min) it computes a target
   height: the house tile's height, or for a walker the rounded average of nearby vertices (at least `WATER_LEVEL + 1`). It
   lists tile edits that move corners toward the target and drops unsafe ones (see [flattening safety](#flattening-safety)),
   sorts by deviation (largest first), and queues the first `min(AI_EDITS_PER_STEP, floor(mana / SCULPT_COST))`. Each edit
   pays `SCULPT_COST` when it applies, like the player's. Edits queued in the same step must be at least 2 vertices apart
   (Chebyshev, between their `tileEditFootprint`s), so each footprint and safety check stays exact when they apply in turn.
2. **Stance** (attack waves, see below).
3. **Power** (only when `allowPower`): with chance `AI_POWER_CHANCE`, cast the first power in `AI_POWERS` it can afford
   with `AI_MANA_SPARE_FACTOR` × cost. Tsunami (300, so 420 mana) goes to `tsunamiTarget` and is skipped when there is
   no coastal player village with at least `aiTsunamiMinHouses` houses in the wave's path (and none of the rival's own).
   The other powers are aimed at the player's densest spot. Earthquake is skipped while `allowEarthquake` is
   false and for `aiEarthquakeCooldownTicks` (3 min) after the AI's last Earthquake (`AiMemory.lastQuakeAt`, #99), so the
   Swamp is cast instead when affordable. All powers wait for `aiPowerGraceTicks` (6 min) unless provoked.

## Repair jobs

A terrain power leaves a [`RepairJob`](../../src/sim/types.ts#L264) in `world.repairs` (#98) for each tribe whose land it hit:
the tiles that were flat before and are not after, with the height they were flat at, the tribe's old house plots marked
`plot` and listed first. A tribe's land is hit when one of its houses lies within
[`REPAIR_LAND_RADIUS`](../../src/sim/repair.ts#L9) (2) of a damaged tile, so a player Earthquake on the rival town and the
rival's own quake near its houses both count. Earthquake records the tiles around its radius.
Tsunami leaves no repair job (it doesn't change terrain). Jobs are plain data (they survive `structuredClone` and snapshots), at most
[`MAX_REPAIR_JOBS`](../../src/sim/repair.ts#L7) (4) per tribe (a new one replaces the oldest), and end after
`aiRepairJobTicks` (5 min) or when all their tiles are flat again (at any height).

| Symbol | Signature | Notes |
|---|---|---|
| [`flatTilesIn`](../../src/sim/repair.ts#L12) | `(world, x0, z0, x1, z1) => RepairTile[]` | Flat tiles of a tile rect with their height; take it before the power. |
| [`recordRepairJobs`](../../src/sim/repair.ts#L28) | `(world, before) => number` | After the power and before `removeInvalidHouses`: opens the jobs, returns how many. |
| [`pruneRepairJobs`](../../src/sim/repair.ts#L56) | `(world)` | Drops expired and finished jobs. |
| [`repairJobsOf`](../../src/sim/repair.ts#L69) | `(world, tribe) => RepairJob[]` | Open jobs of a tribe after pruning, oldest first. |

`repairEdits` in `flattenStep` turns the open jobs into candidate edits:

- **Target.** A tile touching a house corner is flattened to that corner's height (the house can't move; a tile touching
  houses at two heights is left). Any other tile goes to `plateauLevel`: the median of the 12 vertices in the ring just
  outside its corners, preferring its old height on a tie. So a raised spike is lowered back to the plateau, a crack is
  filled, and a town that already resettled on sunken ground is not fought. The target is at least `WATER_LEVEL + 1`, so
  land the quake sank into the sea is raised back.
- **Order.** Old house plots first, then tiles next to a plot (the yard), then the rest; by deviation within each group.
- **Guards.** Every guard of the normal flattening holds (house corners, territory #57, propagation onto house corners, the
  `wouldFloodTiles` trial and its cap of 3 trials per step) except the local river guard of `riskyEdit` (#61): a quake
  often reroutes water through the town, and the trial still rejects any edit that would send water onto one of the
  tribe's houses. A tile that fails the trial waits `AI_REPAIR_RETRY_TICKS`, so other tiles get the trials; a tile gets at
  most `AI_REPAIR_MAX_TRIES` edits per job, so a slope between two plateaus is not flipped back and forth.

Measured with [`tests/repair.test.ts`](../../tests/repair.test.ts) (helper `tests/helpers/repairRun.ts`): a player
Earthquake on the rival's densest spot at 12 min on the six balance seeds. "Pinned" tiles have a house corner or lie in the
player's territory, so no rival edit may touch them.

| | Damaged tiles flat after 1 / 3 / 5 min (mean) | Of the tiles it may edit, flat after 3 min | Rival builds on an old plot again |
|---|---|---|---|
| `main` (`04ea6f4`, old quake) | 17% / 26% / 29% | 49% | 1 of 6 seeds within 5 min |
| this branch, repair jobs dropped every tick | 7% / 15% / 16% | 27% | 2 of 6 seeds within 5 min |
| this branch | 60% / 63% / 66% | 85% (74% to 96%) | all 6 seeds, after 0.1 to 0.4 min |

### Flattening safety

`flattenStep` drops a candidate edit when any of these holds:

- One of the clicked tile's own moved corners is a house corner.
- The edit is on or reaches [enemy territory](sculpt-cost-and-territory.md#propagation-and-territory): `isEnemyTerritory`
  for the tile, or [`editTouchesEnemyTerritory`](../../src/sim/actions.ts#L56), which counts corners moved by propagation
  (fixed in #80, [#57](https://github.com/RandoRos/godgame-ai/issues/57)).
- [`riskyEdit`](../../src/sim/ai.ts#L428) is true (fixed in #80, [#61](https://github.com/RandoRos/godgame-ai/issues/61)).
  It runs [`tileEditFootprint`](../../src/sim/terrain.ts#L119) and refuses the edit when a moved vertex is a corner of any
  house tile (either tribe), or when the edit reshapes a river or its banks while one of the rival's own houses lies
  within [`PACING.aiRiverGuardRadius`](../../src/sim/pacing.ts#L291) (4, Chebyshev).
- [`wouldFloodTiles`](../../src/sim/hydrology.ts#L515) is true (fixed in [#86](https://github.com/RandoRos/godgame-ai/issues/86)).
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
  spot and no player house within 4 ([`invadesTerritory`](../../src/sim/people.ts#L180); settlers and Defend squads
  included). Defending at home, contested borders and neutral land don't count;
- a player power succeeds and `powerProvokes` is true: any power aimed within `aiProvokeRadius` (6 tiles, Chebyshev)
  of a rival house, and a Tsunami whose predicted path reaches a rival house.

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
| Repair speed | `aiRepairEditsPerStep`, `aiRepairJobTicks`; `AI_REPAIR_MAX_TRIES`, `AI_REPAIR_RETRY_TICKS` in ai.ts. |
| AI tempo | `PACING.aiPeriod`, `aiEditsPerStep`. Keep `aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of `aiPeriod` (see [pacing](pacing.md#rival-ai)). |
| When it gets aggressive | `aiAttackGraceTicks`, `aiProvokeRadius`, `aiAttackStrengthRatio`, `aiAttackMinWalkers`. |
| How hard a wave hits | `musterShare[1]`, `aiWaveMaxRaiders`, `aiWaveMaxTicks`, `aiMaxDominance`, `aiRetreatWalkers`; burn rules `raidMinGarrison`, `raidLevelDefence`, `burnMinStrength` (a fallen house burns, it is never captured). |
| Rest between waves | `aiWaveCooldownTicks` (divided by dominance). |
| Power use | `aiPowerGraceTicks`, `aiEarthquakeGraceTicks`, `aiEarthquakeCooldownTicks`, `aiPowerPeriodTicks`, `aiPowerChance`, `aiManaSpareFactor`, `AI_POWERS`. |
| Bigger AI towns earlier | `aiBigYardAfterTick`. |

Tests: `tests/ai.test.ts`, `tests/aiPacing.test.ts` (grace, provocation, waves, the default game where the rival beats a passive player within 45 min), `tests/combat.test.ts`, `tests/pacing.test.ts` (rival AI pacing),
`tests/aiRivers.test.ts` (seeds (1,1) and (7,11): no rival house washed away in 20 min, #61), `tests/territory.test.ts`
(the AI never moves a corner of player territory, #57), `tests/repair.test.ts` (repair jobs and repair speed, #98).

Balance runs: `tests/balance.test.ts` plays a passive player on 6 seeds (`BALANCE_SEEDS` in `tests/helpers/balanceRun.ts`)
for 30 game minutes each, or 60 with `BALANCE_LONG=1`, and checks that no house changes tribe, fires stay few, no
walker is trapped and no wave starts unprovoked early, plus determinism. `BALANCE_REPORT=60 pnpm vitest run tests/balanceReport.test.ts` prints the passive-player
table (the number is game minutes).
