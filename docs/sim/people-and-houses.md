# People and houses (`src/sim/people.ts`)

**Purpose.** Walkers wander, settle free flat land as tents, merge, and fight. Houses grow population,
upgrade through five tiers while the flat land around them allows it, downgrade when it doesn't, and
release walkers when full. Combat and raids are documented in [combat, stances, banners](combat-stances-banners.md).

## House tiers

[`HOUSE_LEVELS`](../../src/sim/types.ts#L31) = 5 (also [`MAX_HOUSE_LEVEL`](../../src/sim/pacing.ts#L147)). Names come from
[`HOUSE_LEVEL_NAMES`](../../src/ui/debugPanelLogic.ts#L12) in the UI.

| Level | Name | Land needed ([`houseLevelFor`](../../src/sim/people.ts#L232)) | Capacity | Build time from previous | Growth per person |
|---|---|---|---|---|---|
| 1 | Tent | The tile itself is flat. | 3 | (founded) | 600 ticks (60 s) |
| 2 | Hut | ≥ `hutFree3x3` (7) free tiles in the 3×3. | 5 | 450 (45 s) | 500 (50 s) |
| 3 | Cottage | Whole 3×3 free (`cottageFree3x3` = 9). | 8 | 900 (1.5 min) | 400 (40 s) |
| 4 | Manor | Cottage, plus ≥ `manorFree5x5` (24) free in the 5×5. | 12 | 1800 (3 min) | 320 (32 s) |
| 5 | Castle | Whole 5×5 free (`castleFree5x5` = 25). | 18 | 2400 (4 min) | 250 (25 s) |

A neighbouring tile is "free" when it is flat at the same height as the house tile and has no swamp and no other house.
All numbers come from [`PACING`](../../src/sim/pacing.ts#L6); see [pacing](pacing.md).

## Exports

| Symbol | Signature / value | Notes |
|---|---|---|
| [`stepPeople`](../../src/sim/people.ts#L418) | `(world, rng) => void` | Called by `tickWorld` once per tick. |
| [`houseLevelFor`](../../src/sim/people.ts#L232) | `(world, tx, tz) => 0..5` | Highest level the land supports (0 if the tile isn't flat). |
| [`housePopulation`](../../src/sim/people.ts#L46) | `(house) => number` | Whole persons (floor of the fractional `pop`). |
| [`houseCapacity`](../../src/sim/people.ts#L51) | `(level) => number` | `PACING.capacity[level]`, level clamped to 1..5. |
| [`houseBuildProgress`](../../src/sim/people.ts#L56) | `(house) => [0, 1)` | Progress toward the next level. |
| [`tribePopulation`](../../src/sim/people.ts#L63) | `(world, tribe) => number` | House population plus walker strength. Used by the HUD and AI. |
| [`addWalker`](../../src/sim/people.ts#L127) | `(world, tribe, tx, tz, strength = 1) => Walker` | Spawns at the tile centre. |
| [`allocId`](../../src/sim/people.ts#L116) | `(world) => number` | Id counter kept in a `WeakMap`, seeded from existing ids. |
| [`removeInvalidHouses`](../../src/sim/people.ts#L167) | `(world) => number[]` | Destroys houses on tiles that are no longer flat; returns their ids. |
| [`combatPower`](../../src/sim/people.ts#L292) | `(strength, dh) => number` | `strength × (1 + clamp(dh × highGroundBonus, −0.25, 0.5))`. |
| [`swampAt`](../../src/sim/people.ts#L140) | `(world, tx, tz) => Swamp \| undefined` | Linear search; hot paths use the spatial index first. |
| [`MAX_STRENGTH`](../../src/sim/people.ts#L18) | 5 | `PACING.maxStrength`. |
| [`MIN_HOUSE_SPACING`](../../src/sim/people.ts#L19) | 2 | `PACING.minHouseSpacing`. |
| [`HOUSE_YARD_RADIUS`](../../src/sim/people.ts#L21) | 2 | Chebyshev radius of a claimed yard (5×5). |
| [`HOUSE_EVICT_RADIUS`](../../src/sim/people.ts#L159) | 2 | Search radius for a land tile when a house is destroyed. |

Houses carry three sim-private fields that `types.ts` does not declare ([`HouseState`](../../src/sim/people.ts#L28)):
`pop` (fractional people), `build` (ticks of upgrade progress), `decay` (ticks on land that no longer supports the level).
They are added lazily, so a hand-built house starts with one person.

## `stepPeople(world, rng)` in order

0. **Cleanup.** [`removeInvalidHouses`](../../src/sim/people.ts#L167): houses whose tile is no longer `isFlat` are removed
   (`houseDestroyed`). Their people come out as one walker (strength = population, 1..5) on the nearest
   land tile without a house within 2 rings (`walkerSpawned` with reason `evict`), or die if there is none.
   Swamps on water tiles are removed (`swampConsumed`, reason `flooded`); banners on water are cleared.
   Then the spatial index is synced, the flatness memo starts a new pass, and yards are claimed
   (houses at `yardFromLevel` or above, or whose land supports level ≥ 4).
1. **Walkers**, in array order:
   - Off-grid or on a water tile: dies (`walkerDied`, cause `drown`).
   - On an enemy swamp: the swamp is consumed and the walker dies (cause `swamp`).
   - Stance `settle` and the tile is a valid site: with chance `settleChance` founds a tent with
     `min(strength, 3)` people (`houseBuilt`); leftover strength keeps walking.
     A valid site (`canSettle`) is flat, has no swamp, is not a river tile, is outside every claimed yard,
     and has no house within Chebyshev distance 1.
   - Otherwise it steps when `(tick + id) % movePeriod === 0` (period from `walkerMoveTicks` or `marchMoveTicks`,
     ×0.75 on road tiles, minimum 4). The step is one of four orthogonal neighbours, chosen by `chooseStep`:
     never water, a house, or the walker's own swamp; enemy swamps are not avoided. Each candidate gets
     `rng() × noise` (1.5 when settling, 0.45 otherwise) plus, when settling, +2 for a flat tile, +1 for a building site,
     +0.4 per flat neighbour, and `moisture × 0.45`; under `attack`, +0.25 for higher ground; +0.35 for a road tile;
     plus a pull toward the stance goal. The step is recorded as foot traffic ([ecology](ecology.md)).
2. **Merge.** Same-tribe walkers on one tile combine with chance `mergeChance` (`gatherMergeChance` under `gather`)
   if the sum stays ≤ 5 (`walkerMerged`).
3. **Combat** every `combatPeriodTicks`, **raids** every `raidPeriodTicks` ([combat](combat-stances-banners.md)).
4. **Houses**, for each house:
   - If the land supports a higher level, `build += timberMultiplier` (1.0..1.2) per tick; at
     `upgradeTicks[level + 1]` the house goes up one level (`houseUpgraded`).
   - If the land supports less, `decay` counts up; at `downgradeTicks` it drops one level and loses build progress (`houseDowngraded`).
   - People above the new capacity move out as walkers.
   - Population grows by `fertilityMultiplier / growthTicks[level]` per tick up to capacity.
   - A full house releases a walker with `max(1, floor(capacity / 2))` people (capped at 5) unless the tribe already has
     `maxWalkersPerTribe` walkers out.
   - Otherwise, under `gather`/`attack`, a house with ≥ 2 people musters `floor((pop − 1) / 2)` (min 1) fighters
     every `musterPeriodTicks`, while the tribe has fewer than `musterMaxWalkers` out and its walkers carry less than
     `musterShare[tribe]` of its people. Under `attack`, a tribe with `musterShare` below 1 (the rival) counts only its
     raiders, against `aiWaveMaxRaiders` ([attack waves](combat-stances-banners.md#attack-waves-partial-musters)).

## How it connects

- Reads [`PACING`](../../src/sim/pacing.ts#L6), the [spatial index](spatial-index.md), [`isWaterTile`](../../src/sim/terrain.ts#L68),
  [`fertilityMultiplier`](../../src/sim/hydrology.ts#L526)/[`isRiverTile`](../../src/sim/hydrology.ts#L537), and
  [`timberMultiplier`](../../src/sim/ecology.ts#L178)/[`isRoadTile`](../../src/sim/ecology.ts#L168)/[`recordRoadStep`](../../src/sim/ecology.ts#L138).
- Emits house and walker events ([events](events.md)) that render uses to rebuild houses and spawn effects.

## What to change

| Goal | Where |
|---|---|
| Tier land rules | `hutFree3x3`, `cottageFree3x3`, `manorFree5x5`, `castleFree5x5` in `PACING`. |
| Build or growth speed | `upgradeTicks`, `growthTicks`; capacities in `capacity`. |
| How fast walkers settle | `settleChance`, `walkerMoveTicks`. |
| Walker step preferences | Score weights inside `chooseStep` (not exported; constants are inline). |
| House spacing / yards | `minHouseSpacing`, `yardFromLevel`, `HOUSE_YARD_RADIUS`. |
| Add a sixth tier | `HOUSE_LEVELS` (contract), every level-indexed `PACING` array, `levelFor`, render models (`TIER_SCALE`, house geometries) and `HOUSE_LEVEL_NAMES`. |

Tests: `tests/people.test.ts`, `tests/pacing.test.ts`, `tests/combat.test.ts`.
