# Orders: Recall, Expand, Defend, Attack (`people.ts`, `actions.ts`, `aiState.ts`)

**Purpose.** Since #53 the command bar offers four orders. They map onto the three sim stances
([`TribeStance`](../../src/sim/types.ts#L117)) plus the tribe banner. All walker movement for them is decided in
[`stanceGoal`](../../src/sim/people.ts#L1122); fighting itself is automatic and independent of the order
([combat](combat-stances-banners.md)).

| UI order | Key | Queued actions (tribe 0) | Sim state afterwards |
|---|---|---|---|
| Recall | `Q` | `clearBanner`, `setStance: 'settle'` | `settle`, no banner, recall window open |
| Expand | `F`, then click | `placeBanner(x, z)`, `setStance: 'settle'` (atomic order) | `settle` + banner |
| Defend | `E`, then click | `placeBanner(x, z)`, `setStance: 'gather'` (atomic order) | `gather` + banner |
| Attack | `R`, then click | `placeBanner(x, z)`, `setStance: 'attack'` (atomic order) | `attack` + banner |
| Cancel | `X` or the button | If a power or terrain tool is selected: deselect it, nothing queued. Otherwise disarm targeting and queue the same two actions as Recall. | as Recall |
| | `Esc`, quick right-click | Only disarm targeting and deselect tools. Nothing is queued. | unchanged |

The UI side is in [command bar](../ui/command-bar.md). The rival AI uses the same actions ([rival AI](ai.md#attack-waves)).

## Order state

- `world.stances[tribe]` and `world.banners[tribe]` ([actions](actions.md)).
- The recall window, `recallUntil[tribe]` in the AI memory ([`aiState.ts`](../../src/sim/aiState.ts#L27)). It lives in a
  `WeakMap`, so a cloned world starts without one.
  - [`triggerRecall`](../../src/sim/aiState.ts#L66) sets it to `tick + recallDurationTicks` (450 ticks, 45 s). `setStance`
    calls it whenever the new stance is `settle` and the tribe has no banner at that moment, even if the stance was
    already `settle`.
  - [`clearRecall`](../../src/sim/aiState.ts#L71) sets it to 0. `setStance` calls it in every other case, and so does every
    accepted `placeBanner`.

Because Recall and Cancel queue `clearBanner` before `setStance`, both open a recall window. The rival's wave end queues the
same pair, so its walkers recall too.

## Settle (no banner): auto-engage and settling

The default stance. Each walker, in this order ([`stanceGoal`](../../src/sim/people.ts#L1122)):

1. **Hold** when an enemy walker stands on or next to it, and fight.
2. **Recall** (below), if the window is open. Recalling walkers head home with pull 3.2; they fight only an enemy next
   to them and don't raid.
3. **Auto-engage.** The nearest enemy walker or enemy house within
   [`settleAggroRadius`](../../src/sim/pacing.ts#L59) (3, Manhattan) that the walker can reach, in any territory: pull 2.8.
   Next to an enemy house the walker holds and raids it.
4. **Village alarm.** The nearest active alarm of its tribe within `alarmRadius` (8): pull 3.0
   ([combat](combat-stances-banners.md#settlers-fight-without-orders)).
5. **Expand** pioneers march to the banner (below).
6. Otherwise no goal: the walker wanders by the settle scores in `chooseStep` and founds a tent with chance
   `settleChance` per tick on a valid site.

While its goal is a fight (steps 1, 3 or 4) a walker doesn't settle and moves at `marchMoveTicks` (1 s per tile) instead
of `walkerMoveTicks` (1.5 s). There is no diplomacy, so both tribes follow these rules from the first minute. Settler
raids burn a house only inside the victim's heartland; at a contested border the house holds at one defender
([burning](combat-stances-banners.md#burning-houses-77)). Only fights inside the victim's heartland provoke the rival.

## Recall

[`isRecallingHome`](../../src/sim/people.ts#L956) is true when the tribe is in `settle` without a banner, the tick is before
`recallUntil`, the tribe owns a house, and the walker is more than [`recallHomeRadius`](../../src/sim/pacing.ts#L74)
(5, Manhattan) from every one of its houses. Such a walker:

- marches toward the tribe's **home hub** with pull 3.2, at `marchMoveTicks`;
- doesn't settle on the way.

The home hub ([`homeHub`](../../src/sim/people.ts#L901)) is the highest-level house of the tribe, the nearest one on ties. Once a
walker is within 5 tiles of any of its houses it settles normally. Auto-engage still comes first.

## Expand

Expand is `settle` with a banner. Pioneers are tracked explicitly (fixed in #80,
[#63](https://github.com/RandoRos/godgame-ai/issues/63)). [`isExpandPioneer`](../../src/sim/people.ts#L971) decides who goes:

- walkers with the `pioneer` flag (read with [`isPioneer`](../../src/sim/people.ts#L162)): released by a house as pioneers,
  or drafted by [`recruitPioneers`](../../src/sim/people.ts#L994);
- every walker while the tribe has at most [`expandMinPioneers`](../../src/sim/pacing.ts#L78) (3) walkers out.

A walker that gave up on the current banner (below) is never a pioneer.

At the start of each `stepPeople`, `recruitPioneers` flags walkers already out (in array order, skipping those that gave
up on this banner) until the tribe has [`expandMaxPioneers`](../../src/sim/pacing.ts#L80) (4) flagged pioneers.

A pioneer more than [`expandSettleRadius`](../../src/sim/pacing.ts#L76) (4, Manhattan) from the banner steps toward it with
pull 2.8 at `marchMoveTicks` and doesn't settle on the way. Within 4 tiles the pull drops to 1.1 and it settles normally, so
the new village grows around the banner. Walkers that aren't pioneers keep settling at home. Settler combat comes first
for pioneers too ([settlers fight without orders](combat-stances-banners.md#settlers-fight-without-orders)).

Houses add pioneers: under `settle` + banner, a house with at least 3 people releases `min(2, pop − 2)` people as one pioneer
walker when `(tick + id) % musterPeriodTicks === 0`, while the tribe has fewer than `expandMaxPioneers` walkers for which
`isExpandPioneer` is true, fewer than `maxWalkersPerTribe` out, and the banner is reachable from the house (`canReach`).

**Unreachable banners.** On a pioneer's settle phase (`(tick + id) % walkerMoveTicks === 0`), `abandonUnreachableExpand`
checks the banner with `canReach` (per-tribe walkable regions, see
[reachability](bridges-and-pathfinding.md#flow-field-pathfinding-tribeflowdist)). When the banner is unreachable, the
pioneer can't build a bridge toward it from its tile, and no dry step brings it closer, it drops the `pioneer` flag,
remembers the banner (`gaveUpOn`) and settles normally. It isn't drafted for that banner again until the banner moves.

The banner stays after the village is founded; Expand lasts until Recall or Cancel. The pioneer and give-up flags clear as
soon as the tribe leaves `settle` or the banner is removed.

## Defend (`gather`)

The anchor is the banner, or the home hub when there is none.

1. `findNearbyEnemy` with radius [`defendAggroRadius`](../../src/sim/pacing.ts#L68) (8, Manhattan from the walker), counting
   only enemies within [`defendLeashRadius`](../../src/sim/pacing.ts#L70) (10, Manhattan) of the anchor.
   Adjacent: hold. Within 8: intercept with pull 3.4.
2. Otherwise march to the anchor with pull 3.2 and hold once within distance 1 of it.

Walkers merge with `gatherMergeChance` (0.55) and houses muster fighters ([people and houses](people-and-houses.md#steppeopleworld-rng-in-order)).

## Attack

1. The nearest enemy walker or house within [`attackAggroRadius`](../../src/sim/pacing.ts#L82) (3) (walkers first at equal
   distance). Adjacent: hold. Otherwise go for it with pull 3.4.
2. With a banner more than 2 tiles away: march to the banner with pull 3.4.
3. Near the banner: go for the nearest enemy anywhere with pull 3.2; with no enemy left, hold within 1 of the banner.
4. Without a banner: the nearest enemy with pull 3.2.

Under `attack`, `chooseStep` adds +0.25 for a step to higher ground. A `setStance: 'attack'` for one tribe marks the other
as provoked ([rival AI](ai.md#grace-period-and-provocation)). For a tribe with `musterShare < 1` (the rival) only raiders
follow the order ([partial waves](combat-stances-banners.md#attack-waves-partial-musters)).

## How goals become steps

`stanceGoal` returns a pull weight and writes the target tile. `chooseStep` adds `+pull` to a neighbour that brings the walker
closer (by [flow field](bridges-and-pathfinding.md#flow-field-pathfinding-tribeflowdist) when the goal is more than 3 tiles
away, else Manhattan) and `−0.55 × pull` to one that moves away. A pull of −1 means hold: the walker doesn't move or build.

## What to change

| Goal | Where |
|---|---|
| Settler aggression | `PACING.settleAggroRadius`. |
| Defence area | `PACING.defendAggroRadius`, `defendLeashRadius`. |
| Recall length and "home" distance | `PACING.recallDurationTicks`, `recallHomeRadius`. |
| Expand party size and arrival | `PACING.expandMinPioneers`, `expandMaxPioneers`, `expandSettleRadius`; `min(2, pop − 2)` in `stepPeople`. |
| Pull weights | Literals `2.8`, `3.2`, `3.4`, `2.4`, `1.1` in `stanceGoal`. |

Tests: `tests/aiPacing.test.ts` "local auto-engage & defend stance (#48)": settlers engage nearby rival walkers, settlers damage
an adjacent enemy house but need a siege to burn it, Defend squads intercept within the leash, Recall pulls distant walkers home,
Expand sends pioneers while home keeps growing.
`tests/settlerCombat.test.ts` covers settler engage, village alarms, raids inside enemy territory and provocation;
`tests/expand.test.ts` covers the pioneer cap, giving up on a banner across the sea, and defenders not waiting at the shore.
