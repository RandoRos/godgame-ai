# Rival AI (`src/sim/ai.ts`)

**Purpose.** A simple, deterministic opponent for tribe 1. It only queues actions; they apply at the start of the next tick.

## Constants

| Symbol | Value | Source |
|---|---|---|
| [`AI_PERIOD`](../../src/sim/ai.ts#L10) | 75 ticks (7.5 s) | `PACING.aiPeriod` |
| [`AI_TRIBE`](../../src/sim/ai.ts#L11) | 1 | |
| [`AI_EDITS_PER_STEP`](../../src/sim/ai.ts#L13) | 1 | `PACING.aiEditsPerStep` |
| [`AI_POWER_CHANCE`](../../src/sim/ai.ts#L15) | 0.4 | `PACING.aiPowerChance` |
| [`AI_MANA_SPARE_FACTOR`](../../src/sim/ai.ts#L17) | 2.5 | `PACING.aiManaSpareFactor` |
| [`AI_DENSITY_RADIUS`](../../src/sim/ai.ts#L19) | 4 tiles (Chebyshev) | Used by `densestSpot`. |
| `AI_POWERS` (private) | `['earthquake', 'swamp']` | Flood is never used because it is global and hurts the AI too. |

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`stepAI`](../../src/sim/ai.ts#L32) | `(world, tribe, rng, allowPower = true, allowEarthquake = true)` | One decision step. |
| [`aiMayCastPower`](../../src/sim/ai.ts#L51) | `(tick) => boolean` | `tick ≥ aiPowerGraceTicks` and `(tick − grace) % aiPowerPeriodTicks === 0`. |
| [`aiMayCastEarthquake`](../../src/sim/ai.ts#L56) | `(tick) => boolean` | `tick ≥ aiEarthquakeGraceTicks`. |
| [`densestSpot`](../../src/sim/ai.ts#L139) | `(world, opponent) => [x, z] \| null` | Position of the opponent entity with the most opponent weight within 4 tiles (house weight `2 + level`, walker weight = strength). O(n²). |

`tickWorld` calls `stepAI(world, 1, rng, aiMayCastPower(tick), aiMayCastEarthquake(tick))` when
`tick % AI_PERIOD === 0` and there is no winner.

## One step

1. **Flatten.** Picks one of its houses or walkers with the rng. Around it (radius 1, or radius 2 for a cottage-or-better
   house after `aiBigYardAfterTick` = 9 min) it computes a target height: the house tile's height, or for a walker the
   rounded average of nearby vertices (at least `WATER_LEVEL + 1`). It lists tile edits that move corners toward the
   target, skips any that would move a corner of a house tile, sorts by deviation (largest first), and queues the
   first `AI_EDITS_PER_STEP`.
2. **Stance** (only after `aiAttackGraceTicks` = 7 min):
   - not attacking, ≥ `aiAttackMinWalkers` (10) walkers out, and population ≥ 85% of the player's: place a banner at
     the player's densest spot and switch to `attack`. The two actions are queued back to back, so they form an
     [atomic order](actions.md#details): if the banner tile is water, the AI stays in its current stance that step;
   - attacking and ≤ `aiRetreatWalkers` (4) walkers: clear the banner, back to `settle`;
   - attacking without a banner: place one at the densest spot.
3. **Power** (only when `allowPower`): with chance `AI_POWER_CHANCE`, cast the first power in `AI_POWERS` it can afford
   with `AI_MANA_SPARE_FACTOR` × cost (Earthquake skipped while `allowEarthquake` is false), aimed at the player's densest spot.

The 85% population factor is a literal in `stanceStep`, not a `PACING` field.

## What to change

| Goal | Where |
|---|---|
| AI tempo | `PACING.aiPeriod`, `aiEditsPerStep`. Keep `aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of `aiPeriod` (see [pacing](pacing.md#rival-ai)). |
| When it gets aggressive | `aiAttackGraceTicks`, `aiAttackMinWalkers`, `aiRetreatWalkers`, the `0.85` in `stanceStep`. |
| Power use | `aiPowerGraceTicks`, `aiEarthquakeGraceTicks`, `aiPowerPeriodTicks`, `aiPowerChance`, `aiManaSpareFactor`, `AI_POWERS`. |
| Bigger AI towns earlier | `aiBigYardAfterTick`. |

Tests: `tests/ai.test.ts`, `tests/combat.test.ts`, `tests/pacing.test.ts` (rival AI pacing).
