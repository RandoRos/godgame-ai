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

## Melee (`stepWalkerCombat`, every `combatPeriodTicks` = 5)

Each tribe-0 walker pairs with the first tribe-1 walker within Manhattan distance 1 that hasn't fought this tick.
Each side's power is [`combatPower`](../../src/sim/people.ts#L249)`(strength, myHeight − enemyHeight)`, where the height bonus is
`clamp(dh × highGroundBonus, −0.25, +0.5)` (so +1 level = +25%, +2 levels or more = +50%).
The winner is drawn with `rng() × (powA + powB) < powA`. The loser loses 1 strength (`combatHit`), and dies at 0
(`walkerDied`, cause `combat`).

## Raids (`stepHouseRaids`, every `raidPeriodTicks` = 10)

A walker orthogonally adjacent to an enemy house attacks it. Attacker power is `combatPower(strength, dh)`. The
garrison's base is `max(1, population) × (1 + 0.15 × (level − 1))`, with the opposite height modifier.

- Attacker wins: the house loses one person (`houseDamaged`). Below one person, the house is captured: it changes
  tribe, keeps its level, and restarts with 1 person (`houseCaptured`).
- Garrison wins: the walker loses 1 strength (`combatHit`) and may die.

Raids are not limited to the `attack` stance; any walker next to an enemy house raids it.

## Player controls

The [command bar](../ui/command-bar.md) sets stances: Settle (`Q`), Gather (`E`, then click a tile), Attack (`R`, then click),
Cancel (`X`/`Esc`). A Gather/Attack click queues `placeBanner` then `setStance`. The pair is applied atomically: a banner target on water
or off the grid rejects the stance change too ([actions](actions.md#details)).

## What to change

| Goal | Where |
|---|---|
| Fight frequency | `PACING.combatPeriodTicks`, `raidPeriodTicks`. |
| High-ground value | `PACING.highGroundBonus`; the clamp −0.25..+0.5 is literal in `combatPower`. |
| House defence | The `0.15` per-level factor in `stepHouseRaids`. |
| Aggro range | `PACING.attackAggroRadius`. |
| Pull strengths | Literals `0.9`, `3.2`, `3.4`, `2.4` in `stanceGoal`. |

Tests: `tests/combat.test.ts`.
