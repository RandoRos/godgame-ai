# Combat, stances and banners (`src/sim/people.ts`)

**Purpose.** Tribe-wide behaviour orders (Populous-style), rally banners, walker melee, and raids that capture houses.
All of it lives in [`people.ts`](../../src/sim/people.ts); stance and banner changes arrive through the [action queue](actions.md).

## State

- [`TribeStance`](../../src/sim/types.ts#L44) = `'settle' | 'gather' | 'attack'`, stored in `world.stances[tribe]`.
- [`Banner`](../../src/sim/types.ts#L47) = `{ x, z }` (tile), stored in `world.banners[tribe]` or `null`.
- A banner on a tile that becomes water is cleared in `removeInvalidHouses` (`bannerCleared`).

## Stances: where walkers go (`stanceGoal`)

[`stanceGoal`](../../src/sim/people.ts#L715) picks a target tile and a pull weight per walker. The full rules, including the
Recall window and Expand pioneers, are on the [orders](orders.md) page.

| Stance | UI order | Goal, in priority order | Pull | Holds when |
|---|---|---|---|---|
| `settle` | Recall (no banner) / Expand (banner) | Enemy walker or house within `settleAggroRadius` (3); while recalling, the home hub; for Expand pioneers, the banner. | 2.8 / 3.2 / 2.8 (1.1 within 4 of the banner) | Adjacent to an enemy. |
| `gather` | Defend | Enemy within `defendAggroRadius` (8) and within `defendLeashRadius` (10) of the anchor; else the anchor (banner, or the highest-level house). | 3.4 / 3.2 | Adjacent to an enemy, or within 1 of the anchor. |
| `attack` | Attack | Enemy within `attackAggroRadius` (3); else the banner while more than 2 away; else the nearest enemy anywhere. | 3.4 / 3.4 / 3.2 (2.4 back to the banner) | Adjacent to an enemy, or within 1 of the banner with no enemy left. |

Walkers found tents only in `settle`, and only when they are not engaging an enemy, recalling, or marching to an Expand
banner. Settling walkers step every `walkerMoveTicks` (1.5 s); all other walkers, including settle-stance walkers with a goal
from the list above, step every `marchMoveTicks` (1 s). Under `gather` and `attack` houses muster fighters
(`musterPeriodTicks`, `musterMaxWalkers`; see [people and houses](people-and-houses.md)). The pull is added to a step's
score when it brings the walker closer to the goal and `0.55 × pull` is subtracted when it moves away. Marching walkers
measure "closer" on a [flow field](bridges-and-pathfinding.md#flow-field-pathfinding-tribeflowdist) that routes around water.

### Attack waves (partial musters)

`PACING.musterShare[tribe]` decides how much of a tribe goes to war under `attack`. The player's share is 1: every
walker follows the order. The rival's share is 0.35, so it sends partial waves:

- A wave drafts a fixed budget: 35% of the tribe's people (house population + walker strength) counted when its first
  raiders are drafted, and at most `aiWaveMaxRaiders` (16) walkers, both counted over the whole wave. Each tick under
  `attack`, `recruitRaiders` calls up walkers already out (array order) as **raiders** until the budget is used; houses
  then muster the rest against the same budget (instead of `musterMaxWalkers`). Fallen raiders are not replaced, so a
  beaten wave runs out of raiders and ends instead of draining the tribe. The budget lives in the AI memory
  ([`aiState.ts`](../../src/sim/aiState.ts)) and resets when the tribe leaves `attack`.
- Only raiders act on `attack`. The tribe's other walkers act as if the stance were `settle` (ignoring the attack
  banner as a rally point): they keep founding tents.
- Raider is sim-private walker state (an extra field on the Walker object, like house `pop`), read with
  [`isRaider`](../../src/sim/people.ts#L96). Flags clear when the tribe leaves `attack`.

The rival AI decides when a wave starts and ends ([AI](ai.md#attack-waves)).

## Melee (`stepWalkerCombat`, every `combatPeriodTicks` = 5)

Since #53 every pair of opposing walkers within Manhattan distance 1 fights, whatever their stances. Each tribe-0 walker
pairs with the first tribe-1 walker in range that hasn't fought this tick. Before #53, two settlers passed each other in peace.
Each side's power is [`combatPower`](../../src/sim/people.ts#L620)`(strength, myHeight − enemyHeight)`, where the height bonus is
`clamp(dh × highGroundBonus, −0.25, +0.5)` (so +1 level = +25%, +2 levels or more = +50%).
The winner is drawn with `rng() × (powA + powB) < powA`. The loser loses 1 strength (`combatHit`), and dies at 0
(`walkerDied`, cause `combat`).

The pairing loop is O(walkers²) per combat tick.

## Raids (`stepHouseRaids`, every `raidPeriodTicks` = 10)

Every walker orthogonally adjacent to an enemy house attacks it, whatever its stance (since #53; before, only walkers
under an `attack` order raided). Attacker power is `combatPower(strength, dh)`. The garrison's base is
`(max(raidMinGarrison, population) + veteran bonus) × (1 + raidLevelDefence × (level − 1))` (min 3 people, plus the
house's [veteran bonus](veterans-and-soldiers.md), +50% per level, so a castle defends at 3×), with the opposite height modifier.

- Attacker wins: the house loses one person (`houseDamaged`). The last person only falls to a **siege**: walkers of the
  attacker's tribe with total strength ≥ `captureMinStrength` (9) standing orthogonally next to the house
  ([`siegeStrength`](../../src/sim/people.ts#L1120)). Then the house is captured: it changes tribe, keeps its level, and restarts
  with 1 person, no build progress and age 0 (`houseCaptured`), and the losing tribe counts as
  [provoked](ai.md#grace-period-and-provocation). Without a siege the house holds at 1 person. Because 9 > `maxStrength` (8),
  a single walker can never capture.
- Garrison wins: the walker loses 1 strength (`combatHit`) and may die.

### Known problem: peacetime border fights (#56)

Settle-stance auto-engage ([orders](orders.md#settle-no-banner-auto-engage-and-settling)) walks settlers toward any enemy
within 3 tiles, and melee and raids no longer check stances. So the two tribes fight and capture houses along their border
even when both are in `settle`, and a capture by the passive player's settlers provokes the rival before its grace period
ends. See [#56](https://github.com/RandoRos/godgame-ai/issues/56).

## Player controls

The [command bar](../ui/command-bar.md) issues orders: Recall (`Q`), Expand (`F`, then click a tile), Defend (`E`, then click),
Attack (`R`, then click), Cancel (`X`). A targeted click queues `placeBanner` then `setStance`. The pair is applied
atomically: a banner target on water or off the grid rejects the stance change too ([actions](actions.md#details)).
What each order does is on the [orders](orders.md) page.

## What to change

| Goal | Where |
|---|---|
| Fight frequency | `PACING.combatPeriodTicks`, `raidPeriodTicks`. |
| High-ground value | `PACING.highGroundBonus`; the clamp −0.25..+0.5 is literal in `combatPower`. |
| House defence | `PACING.raidMinGarrison`, `raidLevelDefence`, `captureMinStrength`. |
| Rival wave size | `PACING.musterShare[1]`, `aiWaveMaxRaiders`. |
| Aggro range | `PACING.settleAggroRadius`, `defendAggroRadius`, `defendLeashRadius`, `attackAggroRadius`. |
| Pull strengths | Literals `1.1`, `2.4`, `2.8`, `3.2`, `3.4` in `stanceGoal`. |

Tests: `tests/combat.test.ts`, `tests/aiPacing.test.ts` (partial waves, sieges, auto-engage, Defend, Recall, Expand).
