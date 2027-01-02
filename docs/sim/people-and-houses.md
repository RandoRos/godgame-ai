# People and houses (`src/sim/people.ts`)

**Purpose.** Walkers wander, settle free flat land as tents, merge, and fight. Houses grow population,
upgrade through five tiers while the flat land around them allows it, downgrade when it doesn't, and
release walkers when full. Related pages: [combat, stances, banners](combat-stances-banners.md),
[orders](orders.md), [veteran houses and soldiers](veterans-and-soldiers.md), [house consolidation](house-consolidation.md),
and [water barriers and bridges](bridges-and-pathfinding.md).

## House tiers

[`HOUSE_LEVELS`](../../src/sim/types.ts#L31) = 5 (also [`MAX_HOUSE_LEVEL`](../../src/sim/pacing.ts#L326)). Names come from
[`HOUSE_LEVEL_NAMES`](../../src/ui/debugPanelLogic.ts#L12) in the UI.

| Level | Name | Land needed ([`houseLevelFor`](../../src/sim/people.ts#L372)) | Capacity | Build time from previous | Growth per person |
|---|---|---|---|---|---|
| 1 | Tent | The tile itself is flat. | 3 | (founded) | 600 ticks (60 s) |
| 2 | Hut | ≥ `hutFree3x3` (7) free tiles in the 3×3. | 5 | 450 (45 s) | 500 (50 s) |
| 3 | Cottage | Whole 3×3 free (`cottageFree3x3` = 9). | 8 | 850 (1 min 25 s) | 400 (40 s) |
| 4 | Manor | Cottage, plus ≥ `manorFree5x5` (24) free in the 5×5. | 12 | 1500 (2.5 min) | 320 (32 s) |
| 5 | Castle | Whole 5×5 free (`castleFree5x5` = 25). | 18 | 1800 (3 min) | 250 (25 s) |

A neighbouring tile is "free" when it is flat at the same height as the house tile and has no swamp, no river and no other
house. A house tile that is a river or lake tile supports level 0.
All numbers come from [`PACING`](../../src/sim/pacing.ts#L6); see [pacing](pacing.md).

## Exports

| Symbol | Signature / value | Notes |
|---|---|---|
| [`stepPeople`](../../src/sim/people.ts#L1300) | `(world, rng) => void` | Called by `tickWorld` once per tick. |
| [`houseLevelFor`](../../src/sim/people.ts#L372) | `(world, tx, tz) => 0..5` | Highest level the land supports (0 if the tile isn't flat). |
| [`housePopulation`](../../src/sim/people.ts#L59) | `(house) => number` | Whole persons (floor of the fractional `pop`). |
| [`houseCapacity`](../../src/sim/people.ts#L80) | `(level) => number` | `PACING.capacity[level]`, level clamped to 1..5. |
| [`houseBuildProgress`](../../src/sim/people.ts#L85) | `(house) => [0, 1)` | Progress toward the next level. |
| [`tribePopulation`](../../src/sim/people.ts#L92) | `(world, tribe) => number` | House population plus walker strength. Used by the HUD and AI. |
| [`addWalker`](../../src/sim/people.ts#L244) | `(world, tribe, tx, tz, strength = 1) => Walker` | Spawns at the tile centre. |
| [`allocId`](../../src/sim/people.ts#L233) | `(world) => number` | Id counter kept in a `WeakMap`, seeded from existing ids. |
| [`houseUpgradeInfo`](../../src/sim/people.ts#L435) | `(world, house) => HouseUpgradeInfo` | Read-only snapshot for the [inspect tooltip](../ui/inspect-tooltip.md): level, supported level, population, capacity, progress, `remainingTicks`, free tiles in the 3×3/5×5 and what the next tier needs, timber and fertility multipliers, `downgrading`, veteran bonus and time to the next one. |
| [`houseStrengthBonus`](../../src/sim/people.ts#L52) | `(house) => number` | [Veteran](veterans-and-soldiers.md) strength bonus. |
| [`isRaider`](../../src/sim/people.ts#L124), [`isSoldier`](../../src/sim/people.ts#L129), [`isPioneer`](../../src/sim/people.ts#L162) | `(walker) => boolean` | Sim-private walker flags: drafted into a partial wave, released by a castle, sent to an Expand banner. |
| [`removeInvalidHouses`](../../src/sim/people.ts#L284) | `(world) => number[]` | Destroys houses on tiles that are no longer flat or that carry river or lake water; returns their ids. |
| [`destroyHouse`](../../src/sim/people.ts#L326) | `(world, house) => Walker[]` | Destroys one house at once (Tsunami, #44) and releases its people the same way; returns the new walkers. |
| [`combatPower`](../../src/sim/people.ts#L854) | `(strength, dh) => number` | `strength × (1 + clamp(dh × highGroundBonus, −0.25, 0.5))`. |
| [`swampAt`](../../src/sim/people.ts#L257) | `(world, tx, tz) => Swamp \| undefined` | Linear search; hot paths use the spatial index first. |
| [`MAX_STRENGTH`](../../src/sim/people.ts#L21) | 8 | `PACING.maxStrength`. |
| [`damageHouse`](../../src/sim/people.ts#L67) | `(house, lost, levels) => number` | Disaster damage (#99): up to `lost` people die (at least one stays) and the house drops `levels` levels (not below tent; build progress and decay reset). Returns the people killed; the caller emits events. Used by [`applyDisasterCasualties`](powers.md#earthquake-casualties). |
| [`MIN_HOUSE_SPACING`](../../src/sim/people.ts#L22) | 2 | `PACING.minHouseSpacing`. |
| [`HOUSE_YARD_RADIUS`](../../src/sim/people.ts#L24) | 2 | Chebyshev radius of a claimed yard (5×5). |
| [`HOUSE_EVICT_RADIUS`](../../src/sim/people.ts#L276) | 2 | Search radius for a land tile when a house is destroyed. |

Houses carry four sim-private fields that `types.ts` does not declare ([`HouseState`](../../src/sim/people.ts#L31)):
`pop` (fractional people), `build` (ticks of upgrade progress), `decay` (ticks on land that no longer supports the level)
and `age` (ticks standing on land that supports its level, for the [veteran bonus](veterans-and-soldiers.md)).
They are added lazily, so a hand-built house starts with one person and age 0. (The `capturedAt` field and the recapture
cooldown went away with capture in #77: a house that falls burns down, see
[burning houses](combat-stances-banners.md#burning-houses-77).) Walkers carry the optional flags `raider`, `soldier` and `pioneer`, the Expand give-up marker
`gaveUpOn` and the combat-only `veteran` bonus the same way.

## `stepPeople(world, rng)` in order

0. **Cleanup.** [`removeInvalidHouses`](../../src/sim/people.ts#L284): houses whose tile is no longer `isFlat`, or is a river or
   lake tile (`isRiverTile`, since #42), are removed (`houseDestroyed`). Their people (at least one) come out as walkers of
   up to `MAX_STRENGTH` (8) people each, so a castle of 18 releases 8 + 8 + 2 and nobody is lost (#99). Each gets the house's
   combat-only [veteran bonus](veterans-and-soldiers.md#veteran-bonus) and is a soldier if the house was a castle. They appear on the
   nearest tile within 2 rings that is not sea, not a river tile and has no house (`walkerSpawned` with reason `evict`), or die
   if there is none. Swamps on water tiles are removed (`swampConsumed`, reason `flooded`); banners on water are cleared.
   Then `recruitRaiders` drafts walkers for a partial attack wave, `recruitPioneers` flags Expand pioneers, the flatness
   memo starts a new pass, yards are claimed (houses at `yardFromLevel` or above, or whose land supports level ≥ 4), and
   the per-tribe [people grids](spatial-index.md#people-grids) are rebuilt for the walker pass.
1. **Walkers**, in array order:
   - Off-grid or on a sea tile: dies (`walkerDied`, cause `drown`).
   - On a lake or deep river (`isWaterBlocked`): moves to the nearest dry tile within `strandedRescueRadius` (3), or drowns
     when there is none ([stranded walkers](bridges-and-pathfinding.md#stranded-walkers)).
   - On an enemy swamp: the swamp is consumed and the walker dies (cause `swamp`).
   - Raider and pioneer flags clear when the tribe left `attack`, or left `settle`/removed its banner.
   - Stance `settle`, its goal is not a fight (an adjacent enemy walker, a reachable enemy within `settleAggroRadius`, or a
     village alarm; see [settlers fight without orders](combat-stances-banners.md#settlers-fight-without-orders)), not recalling, not an Expand pioneer more than
     `expandSettleRadius` from the banner, and the tile is a valid site: with chance `settleChance × siteChance` founds a tent
     with `min(strength, 3)` people (`houseBuilt`); leftover strength keeps walking. `siteChance` is
     `settleSiteChance[L]` for the level `L` the site's land supports (`levelFor`): 1 for hut land or better, 0.002 for land
     that only holds a tent. While the tribe has fewer than `settleChoosyHouses` (8) houses, `siteChance` rises linearly
     toward 1 (`base + (1 − base) × (1 − houses / settleChoosyHouses)`), so a young village settles rough land at once
     ([#114](https://github.com/RandoRos/godgame-ai/issues/114)). Expand pioneers within `expandSettleRadius` of their
     banner always use 1: the player asked for a village there. When the roll fails the walker waits on the site if
     `siteChance` is 1, and otherwise moves on as below, so an established tribe fills land with room to grow first and
     takes cramped sites only slowly. A valid site (`canSettle`) is flat, has no swamp, is not a river tile, is not directly
     in front of a bridge end, is outside every claimed yard, and has no house within Chebyshev distance 1.
   - Otherwise it acts when `(tick + id) % movePeriod === 0`. The period is `walkerMoveTicks` for a plain settler and
     `marchMoveTicks` for everyone else (orders, auto-engage, recall, expand), ×0.75 on road tiles, minimum 4.
     First it may spend the turn [building a bridge](bridges-and-pathfinding.md#construction-trybuildbridge). Else it steps to
     one of four orthogonal neighbours, chosen by `chooseStep`: never sea, a house, a [blocked water](bridges-and-pathfinding.md#which-water-blocks)
     tile, or the walker's own swamp; enemy swamps are not avoided. Each candidate gets `rng() × noise` (1.5 when settling with
     pull < 2, 0.45 otherwise) plus, when settling, `settleSiteScore[L]` for a building site (`canSettle`) whose land supports
     level `L` (0.3 tent, 1.5 hut, 3 cottage, 3.5 manor, 4 castle: walkers head for room to grow), +0.4 per neighbour that is a free
     site (`siteFree`: flat, outside claimed yards, no house within Chebyshev 1), and `moisture × 0.45`. Flat land with no free
     site left scores like any other ground, so settlers drift off full plateaus and villages toward free land instead of pacing
     on them ([#114](https://github.com/RandoRos/godgame-ai/issues/114)); under `attack`, +0.25 for higher ground; +0.35 for a road tile; then either the pull toward the
     [stance goal](orders.md) or, without a goal, +0.45 for a bridge tile. The step is recorded as foot traffic ([ecology](ecology.md)).
2. **Merge.** Same-tribe walkers on one tile combine with chance `mergeChance` (`gatherMergeChance` under `gather`)
   if the sum stays ≤ 8 (`walkerMerged`). A survivor that absorbs a soldier becomes a soldier.
3. **Combat** every `combatPeriodTicks`, **raids** every `raidPeriodTicks` ([combat](combat-stances-banners.md)).
4. **Consolidation** every `houseMergePeriodTicks` (300) ([house consolidation](house-consolidation.md)).
5. **Houses**, for each house:
   - `age` grows by 1 while the land supports at least the current level.
   - If the land supports a higher level, `build += timberMultiplier` (1.0..1.2) per tick; at
     `upgradeTicks[level + 1]` the house goes up one level (`houseUpgraded`).
   - If the land supports less, `decay` counts up; at `downgradeTicks` it drops one level and loses half its build progress (`houseDowngraded`).
   - People above the new capacity move out as walkers.
   - Population grows by `fertilityMultiplier / growthTicks[level]` per tick up to capacity.
   - A full house releases a walker with `max(1, floor(capacity / 2))` people unless the tribe already has
     `maxWalkersPerTribe` walkers out.
   - Otherwise, under `gather`/`attack`, a house with ≥ 2 people musters `floor((pop − 1) / 2)` (min 1) people as one fighter
     every `musterPeriodTicks`, while the tribe has fewer than `musterMaxWalkers` out and its walkers carry less than
     `musterShare[tribe]` of its people. Under `attack`, a tribe with `musterShare` below 1 (the rival) instead drafts
     against its fixed wave budget ([attack waves](combat-stances-banners.md#attack-waves-partial-musters)).
   - Otherwise, under `settle` with a banner (Expand), a house with ≥ 3 people sends `min(2, pop − 2)` people as one pioneer
     on the same phase, while fewer than `expandMaxPioneers` walkers count as pioneers and the banner is reachable
     ([orders](orders.md#expand)).
   - Every release gives the walker the house's veteran bonus as a combat-only bonus (people + bonus capped at 8; it adds no
     people) and marks walkers from a castle as soldiers ([veterans](veterans-and-soldiers.md#veteran-bonus)).

## How it connects

- Reads [`PACING`](../../src/sim/pacing.ts#L6), the [spatial index](spatial-index.md), [`isWaterTile`](../../src/sim/terrain.ts#L68),
  [`fertilityMultiplier`](../../src/sim/hydrology.ts#L627)/[`isRiverTile`](../../src/sim/hydrology.ts#L638), the bridge helpers
  ([`isWaterBlocked`](../../src/sim/hydrology.ts#L674), [`findBridgeSpan`](../../src/sim/hydrology.ts#L702), [`buildBridgeSpan`](../../src/sim/hydrology.ts#L766), [`bridgeAxisAt`](../../src/sim/hydrology.ts#L648)),
  the AI memory ([`aiMemory`](../../src/sim/aiState.ts#L53): wave draft, recall window), and
  [`timberMultiplier`](../../src/sim/ecology.ts#L182)/[`isRoadTile`](../../src/sim/ecology.ts#L172)/[`recordRoadStep`](../../src/sim/ecology.ts#L142).
- Emits house and walker events ([events](events.md)) that render uses to rebuild houses and spawn effects.

## What to change

| Goal | Where |
|---|---|
| Tier land rules | `hutFree3x3`, `cottageFree3x3`, `manorFree5x5`, `castleFree5x5` in `PACING`. |
| Build or growth speed | `upgradeTicks`, `growthTicks`; capacities in `capacity`. |
| How fast walkers settle | `settleChance`, `settleSiteChance`, `settleChoosyHouses`, `walkerMoveTicks`. |
| Walker step preferences | `settleSiteScore`; the other score weights are inline in `chooseStep` (not exported). |
| House spacing / yards | `minHouseSpacing`, `yardFromLevel`, `HOUSE_YARD_RADIUS`. |
| Veteran strength | `houseVeteranTicks`, `houseMaxBonus`, `maxStrength`. |
| Consolidation | `houseMergePeriodTicks`, `houseMergeBuildBonus`; hub levels 3..4 are literals in `stepHouseConsolidation`. |
| Add a sixth tier | `HOUSE_LEVELS` (contract), every level-indexed `PACING` array, `levelFor`, render models (`TIER_SCALE`, house geometries) and `HOUSE_LEVEL_NAMES`. |

Tests: `tests/people.test.ts`, `tests/pacing.test.ts`, `tests/combat.test.ts`, `tests/bridges.test.ts`, `tests/rivers.test.ts` "flowing rivers destroy houses on impact",
`tests/veteran.test.ts` (#58), `tests/stranded.test.ts` (#59), `tests/expand.test.ts` (#63), `tests/settlerCombat.test.ts`
(settler combat, alarms, provocation), `tests/fire.test.ts` (burning, ruins), `tests/balance.test.ts` (6 seeds, 30 game min each or 60 with `BALANCE_LONG=1`).
