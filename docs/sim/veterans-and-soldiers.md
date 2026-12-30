# Veteran houses and castle soldiers (`src/sim/people.ts`)

**Purpose.** Since #42, a house that stands long enough trains stronger walkers and defends better, and a castle sends
out armoured soldiers. The walker strength cap went up from 5 to 8 at the same time.

## House age

Houses carry a sim-private `age` field ([`HouseState`](../../src/sim/people.ts#L30)), next to `pop`, `build` and `decay`.

- New houses start at 0; houses without the field (hand-built in tests) are initialised to 0.
- Each tick in `stepPeople`, `age` grows by 1 while the land supports at least the house's current level. It pauses (but is
  kept) while the land supports less.
- A captured house restarts at 0.
- When a hub absorbs a neighbour ([house consolidation](house-consolidation.md)) it keeps the larger of the two ages.

## Veteran bonus

[`houseStrengthBonus`](../../src/sim/people.ts#L51)`(house) = min(houseMaxBonus[level], floor(age / houseVeteranTicks))`

| Field | Value |
|---|---|
| [`houseVeteranTicks`](../../src/sim/pacing.ts#L105) | 1200 ticks (2 min) per +1 |
| [`houseMaxBonus`](../../src/sim/pacing.ts#L107) | `[0, 1, 2, 3, 4, 5]`: tent +1, hut +2, cottage +3, manor +4, castle +5 |
| [`maxStrength`](../../src/sim/pacing.ts#L21) | 8 (exported as [`MAX_STRENGTH`](../../src/sim/people.ts#L20)) |

The bonus is applied in three places:

| Where | Effect |
|---|---|
| `release` (full house, muster, pioneers, overflow after a downgrade) | Walker strength = `min(8, max(1, people sent + bonus))`. |
| `removeInvalidHouses` (house destroyed) | The evicted walker gets `min(8, max(1, population + bonus))`. |
| `stepHouseRaids` (garrison) | Base = `(max(raidMinGarrison, population) + bonus) × (1 + raidLevelDefence × (level − 1))`. |

### Known problem: the bonus creates people (#58)

`release` subtracts only the people sent from the house, but the walker carries `people + bonus` strength. Walker
strength counts as population everywhere (`tribePopulation`, mana income, AI dominance), and a walker that settles
turns its strength into tent population. So veteran houses grow the tribe from nothing. Evictions do the same.
See [#58](https://github.com/RandoRos/godgame-ai/issues/58).

## Castle soldiers

A walker is a **soldier** when a level-5 house released it (any `release` call) or a destroyed level-5 house evicted it.
The flag is sim-private walker state, read with [`isSoldier`](../../src/sim/people.ts#L101). When two walkers merge and the
absorbed one is a soldier, the survivor becomes a soldier too.

The flag has no combat effect: soldiers fight with their strength like any walker. It only changes how they look and what
the tooltip says.

- Render: variant 2 of [`makeWalkerGeometry`](../../src/render/models.ts#L510) (steel kettle helmet, breastplate over the
  tribe surcoat, buckler with a tribe-coloured centre, spear). `createEntityLayer` routes `w.soldier` walkers to it; other
  walkers use variant 0 or 1 by id parity. Chore villagers never use it.
- Tooltip: "Soldier" or "Soldier (Raider)" ([inspect tooltip](../ui/inspect-tooltip.md)).

## Inspecting it

[`houseUpgradeInfo`](../../src/sim/people.ts#L337) returns `veteranBonus`, `maxVeteranBonus` and `nextVeteranTicks`
(ticks until the next +1, or `null` at the cap). The tooltip shows "Training +b/max Str · +1 in m:ss" or
"Veteran +b Str (Max)".

## Capture still needs a siege

[`captureMinStrength`](../../src/sim/pacing.ts#L70) went from 6 to 9 with the new cap, so it stays above `maxStrength` (8) and a
single walker can never take a house's last defender ([combat](combat-stances-banners.md#raids-stephouseraids-every-raidperiodticks--10)).

Tests: `tests/pacing.test.ts` "houses train stronger settlers the longer they stand, up to tier & maxStrength caps (#40)" and
"castles spawn walkers marked as soldiers, while lower-tier houses spawn regular settlers (#41)".
