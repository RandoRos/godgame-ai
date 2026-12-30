# Combat, stances and banners (`src/sim/people.ts`)

**Purpose.** Tribe-wide behaviour orders (Populous-style), rally banners, walker melee, and raids that capture houses.
All of it lives in [`people.ts`](../../src/sim/people.ts); stance and banner changes arrive through the [action queue](actions.md).

## State

- [`TribeStance`](../../src/sim/types.ts#L44) = `'settle' | 'gather' | 'attack'`, stored in `world.stances[tribe]`.
- [`Banner`](../../src/sim/types.ts#L47) = `{ x, z }` (tile), stored in `world.banners[tribe]` or `null`.
- A banner on a tile that becomes water is cleared in `removeInvalidHouses` (`bannerCleared`).

## Stances: where walkers go (`stanceGoal`)

[`stanceGoal`](../../src/sim/people.ts#L1012) picks a target tile and a pull weight per walker. The full rules, including the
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
  [`isRaider`](../../src/sim/people.ts#L110). Flags clear when the tribe leaves `attack`.

The rival AI decides when a wave starts and ends ([AI](ai.md#attack-waves)).

## Settlers fight without orders

There is no diplomacy: the other tribe is always an enemy. The rules are the same for both tribes.

- **Engage.** A settler (stance `settle`, Expand pioneers included) walks to the nearest enemy walker or enemy house
  within [`settleAggroRadius`](../../src/sim/pacing.ts#L42) (3, Manhattan) that it can reach, in any territory and from the first minute.
  Next to an enemy house it holds and raids it. Recalling walkers keep heading home; they only fight an enemy walker
  that is next to them, and don't raid.
- **Village alarm.** When an enemy damages a house of tribe T or hits one of T's settlers, the spot becomes an alarm
  ([`raiseAlarm`](../../src/sim/aiState.ts#L76)). For [`alarmTicks`](../../src/sim/pacing.ts#L49) (300 = 30 s, refreshed by each new hit within 2 tiles) T's settlers within
  [`alarmRadius`](../../src/sim/pacing.ts#L47) (8, Manhattan) march to it; once close, the engage rule takes over. Alarms live in the AI memory
  (at most 4 per tribe), like provocation and recall, so a cloned world starts without them.
- **Provocation.** A fight or raid provokes the victim's tribe only inside its heartland
  ([`invadesTerritory`](../../src/sim/people.ts#L166)): the victim has a house within `territoryRadius` (4, Chebyshev) of
  the spot and the aggressor has none. Defending at home, contested borders (both tribes have a house within 4) and
  neutral land don't provoke. For a walker fight the spot is the aggressor's tile; for a raid it is the house.

## Melee (`stepWalkerCombat`, every `combatPeriodTicks` = 5)

Each tribe-0 walker pairs with the first tribe-1 walker within Manhattan distance 1 that hasn't fought this tick. Any
two opposing walkers that meet fight, whatever their orders. A hit on a settler raises its tribe's village alarm.
Each side's power is [`combatPower`](../../src/sim/people.ts#L744)`(walkerCombatStrength(w), myHeight − enemyHeight)` (people plus
the [veteran bonus](veterans-and-soldiers.md#veteran-bonus)), where the height bonus is
`clamp(dh × highGroundBonus, −0.25, +0.5)` (so +1 level = +25%, +2 levels or more = +50%).
The winner is drawn with `rng() × (powA + powB) < powA`. The loser takes one hit (`combatHit`): its veteran bonus drops
by 1 if it has one, else it loses 1 strength (one person) and dies at 0 (`walkerDied`, cause `combat`).

The pairing loop is O(walkers²) per combat tick.

## Raids (`stepHouseRaids`, every `raidPeriodTicks` = 10)

A walker orthogonally adjacent to an enemy house attacks it when it may raid: under an `attack` order (for the rival:
a raider), as a settler that isn't recalling home, or as a Defend squad within `defendLeashRadius` of its rally point. Attacker power is `combatPower(walkerCombatStrength(w), dh)`. The
garrison's base is `(max(raidMinGarrison, population) + houseStrengthBonus) × (1 + raidLevelDefence × (level − 1))` (min 3
people plus the house's veteran bonus, +50% per level, so a castle defends at 3×), with the opposite height modifier.

- Attacker wins: the house loses one person (`houseDamaged`). The last person only falls to a **siege**: enemy
  attackers of the raider's tribe with total combat strength ≥ `captureMinStrength` (9) standing orthogonally next to the
  house, and only after the house's [`recaptureCooldownTicks`](../../src/sim/pacing.ts#L91) (1200 = 2 min) since it last changed owner. Then the
  house is captured: it changes tribe, keeps its level, and restarts with 1 person (`houseCaptured`). Without a siege,
  or during the cooldown, the house holds at 1 person. Because 9 > `maxStrength` (8), which also caps people plus
  veteran bonus, a single walker can never capture.
- Every hit on the house raises its tribe's village alarm. The raid provokes the house's tribe when the house is in
  its heartland (see above); a capture under an `attack` order always does.
- Garrison wins: the walker takes one hit (`combatHit`; veteran bonus first, then people) and may die.

The recapture cooldown stops border houses changing owner back and forth: before it, a 60-minute passive game captured
single border houses 73-74 times.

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
| House defence | `PACING.raidMinGarrison`, `raidLevelDefence`, `captureMinStrength`, `recaptureCooldownTicks`. |
| Rival wave size | `PACING.musterShare[1]`, `aiWaveMaxRaiders`. |
| Aggro range | `PACING.settleAggroRadius`, `defendAggroRadius`, `defendLeashRadius`, `attackAggroRadius`. |
| Village alarm | `PACING.alarmRadius`, `alarmTicks`. |
| Pull strengths | Literals `1.1`, `2.4`, `2.8`, `3.0`, `3.2`, `3.4` in `stanceGoal`. |

Tests: `tests/combat.test.ts`, `tests/aiPacing.test.ts` (partial waves, sieges, Defend, Recall, Expand), `tests/settlerCombat.test.ts`
(settler engage, alarms, recapture cooldown, provocation).
