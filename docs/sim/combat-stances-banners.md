# Combat, stances and banners (`src/sim/people.ts`)

**Purpose.** Tribe-wide behaviour orders (Populous-style), rally banners, walker melee, and raids that capture houses.
All of it lives in [`people.ts`](../../src/sim/people.ts); stance and banner changes arrive through the [action queue](actions.md).

## State

- [`TribeStance`](../../src/sim/types.ts#L44) = `'settle' | 'gather' | 'attack'`, stored in `world.stances[tribe]`.
- [`Banner`](../../src/sim/types.ts#L47) = `{ x, z }` (tile), stored in `world.banners[tribe]` or `null`.
- A banner on a tile that becomes water is cleared in `removeInvalidHouses` (`bannerCleared`).

## Stances: where walkers go (`stanceGoal`)

| Stance | Goal | Pull weight | Notes |
|---|---|---|---|
| `settle` | The banner if there is one, else none. | 0.9 | Walkers found tents only in this stance. Move period `walkerMoveTicks` (1.5 s). |
| `gather` | The banner, else the tribe's highest-level house (nearest on ties). | 3.2 | Holds position within Manhattan distance 1 of the goal. Merge chance `gatherMergeChance` (0.55). |
| `attack` | Nearest enemy walker/house within `attackAggroRadius` (3) first; otherwise march to the banner until within 2, then the nearest enemy anywhere. | 3.4 (or 3.2 / 2.4) | Holds when adjacent to an enemy (distance ≤ 1). +0.25 score for higher ground. |

Under `gather` and `attack`, walkers move every `marchMoveTicks` (1 s) and houses muster fighters
(`musterPeriodTicks`, `musterMaxWalkers`; see [people and houses](people-and-houses.md)). The pull is added to a step's
score when it brings the walker closer to the goal and `0.55 × pull` is subtracted when it moves away.

### Attack waves (partial musters)

`PACING.musterShare[tribe]` decides how much of a tribe goes to war under `attack`. The player's share is 1: every
walker follows the order, as before. The rival's share is 0.25, so it sends partial waves:

- A wave drafts a fixed budget: 25% of the tribe's people (house population + walker strength) counted when its first
  raiders are drafted, and at most `aiWaveMaxRaiders` (12) walkers, both counted over the whole wave. Each tick under
  `attack`, `recruitRaiders` calls up walkers already out (array order) as **raiders** until the budget is used; houses
  then muster the rest against the same budget (instead of `musterMaxWalkers`). Fallen raiders are not replaced, so a
  beaten wave runs out of raiders and ends instead of draining the tribe. The budget lives in the AI memory
  ([`aiState.ts`](../../src/sim/aiState.ts)) and resets when the tribe leaves `attack`.
- Only raiders act on `attack`. The tribe's other walkers act as if the stance were `settle` (ignoring the attack
  banner as a rally point): they keep founding tents.
- Raider is sim-private walker state (an extra field on the Walker object, like house `pop`), read with
  [`isRaider`](../../src/sim/people.ts#L80). Flags clear when the tribe leaves `attack`.

The rival AI decides when a wave starts and ends ([AI](ai.md#attack-waves)).

## Melee (`stepWalkerCombat`, every `combatPeriodTicks` = 5)

Each tribe-0 walker pairs with the first tribe-1 walker within Manhattan distance 1 that hasn't fought this tick,
provided at least one of the two is under a `gather` or `attack` order (for the rival: a raider). Two settlers pass
each other in peace; a settler that meets a fighter defends itself.
Each side's power is [`combatPower`](../../src/sim/people.ts#L308)`(strength, myHeight − enemyHeight)`, where the height bonus is
`clamp(dh × highGroundBonus, −0.25, +0.5)` (so +1 level = +25%, +2 levels or more = +50%).
The winner is drawn with `rng() × (powA + powB) < powA`. The loser loses 1 strength (`combatHit`), and dies at 0
(`walkerDied`, cause `combat`).

## Raids (`stepHouseRaids`, every `raidPeriodTicks` = 10)

A walker under an `attack` order (for the rival: a raider) orthogonally adjacent to an enemy house attacks it. Attacker power is `combatPower(strength, dh)`. The
garrison's base is `max(raidMinGarrison, population) × (1 + raidLevelDefence × (level − 1))` (min 3 people, +50% per
level, so a castle defends at 3×), with the opposite height modifier.

- Attacker wins: the house loses one person (`houseDamaged`). The last person only falls to a **siege**: enemy
  attackers of the raider's tribe with total strength ≥ `captureMinStrength` (6) standing orthogonally next to the
  house. Then the house is captured: it changes tribe, keeps its level, and restarts with 1 person (`houseCaptured`),
  and the losing tribe counts as [provoked](ai.md#grace-period-and-provocation). Without a siege the house holds at
  1 person. Because 6 > `maxStrength` (5), a single walker can never capture.
- Garrison wins: the walker loses 1 strength (`combatHit`) and may die.

Settlers never raid, so a passive player's walkers can't capture rival houses (and end the rival's grace period) by
wandering next to them, and the rival's settlers don't erode the player's border between waves.

## Player controls

The [command bar](../ui/command-bar.md) sets stances: Settle (`Q`), Gather (`E`, then click a tile), Attack (`R`, then click),
Cancel (`X`/`Esc`). A Gather/Attack click queues `placeBanner` then `setStance`. The pair is applied atomically: a banner target on water
or off the grid rejects the stance change too ([actions](actions.md#details)).

## What to change

| Goal | Where |
|---|---|
| Fight frequency | `PACING.combatPeriodTicks`, `raidPeriodTicks`. |
| High-ground value | `PACING.highGroundBonus`; the clamp −0.25..+0.5 is literal in `combatPower`. |
| House defence | `PACING.raidMinGarrison`, `raidLevelDefence`, `captureMinStrength`. |
| Rival wave size | `PACING.musterShare[1]`, `aiWaveMaxRaiders`. |
| Aggro range | `PACING.attackAggroRadius`. |
| Pull strengths | Literals `0.9`, `3.2`, `3.4`, `2.4` in `stanceGoal`. |

Tests: `tests/combat.test.ts`, `tests/aiPacing.test.ts` (partial waves, sieges).
