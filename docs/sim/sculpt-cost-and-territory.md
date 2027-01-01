# Sculpt mana cost and enemy territory (`src/sim/actions.ts`)

**Purpose.** Since #36, raising or lowering a tile costs mana, and tiles near enemy houses can't be edited at all.
The same check runs in the sim (when a queued edit applies) and in the UI (brush colour, tooltip, whether a click emits
an action), so the two always agree on the clicked tile.

## Constants

| Symbol | Value | Source |
|---|---|---|
| [`SCULPT_COST`](../../src/sim/actions.ts#L14) | 1 mana per edit | [`PACING.sculptCost`](../../src/sim/pacing.ts#L169) |
| [`ENEMY_HOUSE_PROTECT_RADIUS`](../../src/sim/actions.ts#L16) | 2 tiles (Chebyshev, the enemy house's 5×5 yard) | [`PACING.enemyHouseProtectRadius`](../../src/sim/pacing.ts#L171) |
| [`TERRITORY_RADIUS`](../../src/sim/actions.ts#L18) | 4 tiles (Chebyshev) | [`PACING.territoryRadius`](../../src/sim/pacing.ts#L173) |
| [`PACING.startMana`](../../src/sim/pacing.ts#L167) | 5 mana per tribe | Read as [`START_MANA`](../../src/sim/world.ts#L16) by `createWorld`, so the player can sculpt at once. |

## `isEnemyTerritory(world, tribe, tx, tz)`

[`isEnemyTerritory`](../../src/sim/actions.ts#L28) measures the Chebyshev distance from tile `(tx, tz)` to the nearest house of
the other tribe (`dEnemy`) and to the nearest house of `tribe` (`dOwn`):

- `dEnemy ≤ 2`: enemy territory, always.
- `dEnemy ≤ 4` and `dEnemy ≤ dOwn`: enemy territory. A tie counts for the enemy.
- Otherwise: not enemy territory.

So a friendly house strictly closer than any enemy house opens tiles 3 to 4 tiles from the enemy, but never its 5×5 yard.
The check is a linear scan over `world.houses`.

## `canEditTile(world, tribe, x, z, op?)`

[`canEditTile`](../../src/sim/actions.ts#L88) returns [`TileEditCheck`](../../src/sim/actions.ts#L21): `{ ok: true }` or
`{ ok: false, reason }` with [`EditBlockReason`](../../src/sim/actions.ts#L20) `'bounds' | 'mana' | 'territory'`, checked in this order:

1. `'bounds'`: tribe is not 0 or 1, or `(x, z)` is not an integer tile on the map.
2. `'territory'`: `isEnemyTerritory(world, tribe, x, z)` for the clicked tile.
3. `'territory'`: `editTouchesEnemyTerritory` for `op` (see below). With no `op` the check is conservative: it is
   refused when either a raise or a lower would reach enemy territory.
4. `'mana'`: `world.mana[tribe] < SCULPT_COST`.

The sim passes the queued action's kind as `op`. The UI passes the armed tool too, so brush colour, tooltip and the
sim agree for that tool.

## Propagation and territory

`raiseTile`/`lowerTile` keep the step rule by moving neighbouring corners along with the clicked tile, sometimes
several tiles away. Fixed in #80 ([#57](https://github.com/RandoRos/godgame-ai/issues/57)): the territory check covers
every corner the edit would move, not only the clicked tile.

- [`tileEditFootprint(t, tx, tz, dir, out?)`](../../src/sim/terrain.ts#L118) simulates `raiseTile` (`dir` 1) or
  `lowerTile` (`dir` -1) on a scratch overlay, with the same corner choice and propagation, and returns the row-major
  indices of the vertices that would change. The terrain is not modified.
- [`editTouchesEnemyTerritory(world, tribe, x, z, op)`](../../src/sim/actions.ts#L55) runs the footprint and returns
  true when a moved vertex is inside enemy territory. A vertex counts as inside only when every on-map tile sharing it
  is enemy territory (`isEnemyTerritory`, memoised per call). Vertices on the territory edge may move, so tiles just
  outside stay editable, while every corner of an enemy house and its yard stays fixed.

The rival AI uses the same footprint when it picks edits ([rival AI](ai.md#flattening-safety)), so it can't tilt
player territory either.

## When the cost is paid

In `applyActionInternal` a `raise`/`lower` first calls `canEditTile`; a rejected edit changes nothing and costs nothing.
Then it runs [`raiseTile`](../../src/sim/terrain.ts#L81) / [`lowerTile`](../../src/sim/terrain.ts#L86) and compares the four corners
of the target tile before and after. Only if one of them moved:

- `SCULPT_COST` is subtracted (never below 0),
- `tileEdited` is emitted, forest on the tile is cleared, and hydrology is marked dirty ([actions](actions.md#details)).

One edit costs 1 mana however many neighbouring corners the step rule moves along with it.

## Who is bound by it

- **Both tribes.** Every queued edit goes through `canEditTile`, including the rival's.
- **Rival AI.** `flattenStep` skips its turn below `SCULPT_COST` mana, drops candidate edits on enemy territory, and queues
  at most `floor(mana / SCULPT_COST)` edits ([rival AI](ai.md#one-step)).
- **Powers** are not affected: Swamp, Earthquake and Tsunami ignore territory and pay only their own `POWER_COST`.

## UI

`main.ts` passes `canEdit: (x, z, op) => canEditTile(world, 0, x, z, op).ok` in the [`PowerSource`](../../src/ui/brush.ts#L36)
(`canEdit(x, z, op)`, where `op` is the armed `'raise'` or `'lower'`), and computes `canEditTile(world, 0, x, z, op)` for
the hovered tile every frame while Raise or Lower is armed:

- [Brush input](../ui/brush.md): a blocked tile emits no `raise`/`lower` action (no click and no drag repeat).
- [Brush feedback](../ui/brush.md#cursor-feedback-brushfeedbackts): the column turns red-grey (`POOR`), dims and hides its arrows.
- [Inspect tooltip](../ui/inspect-tooltip.md): "Enemy territory — cannot sculpt" or "Not enough mana (needs 1)".
- [Power bar](../ui/power-bar.md): Raise and Lower show a mana-cost pill and turn grey (`gg-poor`) below `SCULPT_COST` mana.

### House-loss warning ([#115](https://github.com/RandoRos/godgame-ai/issues/115))

When the edit is allowed, `main.ts` also asks what it would cost the player. The edit is never blocked: as in the original game you may
lower land under a house to knock it down or shift a village, so the click always applies, including hold-repeat and drag.

- [`editDestroysHouses`](../../src/sim/editRisk.ts#L19)`(world, tribe, x, z, op, out?)`: ids of the tribe's houses that
  `removeInvalidHouses` would destroy because the edit's footprint (`tileEditFootprint`, including step-rule propagation) leaves
  their tile tilted or at/below water. A house whose corners all move together and stay above water survives (raising its own
  flat tile). Cheap; evaluated every frame.
- [`editFloodsHouses`](../../src/sim/editRisk.ts#L54)`(world, tribe, x, z, op, out?)`: ids of the tribe's dry houses a river or
  lake would be rerouted onto, from a full [`wouldFloodTiles`](hydrology.md#exports) trial pass. Expensive: the UI caches it per
  tile, op, `ecology.hydroVersion` and the tribe's house set ([`createEditWarningCache`](../../src/ui/editWarningLogic.ts#L69)).
- Neither helper checks `canEditTile` or mutates the world. A blocked edit shows the blocked state, not a house warning.
- The brush turns amber (`WARN`) and marks each house at risk, and the [inspect tooltip](../ui/inspect-tooltip.md) shows e.g.
  "Lowering here destroys 1 house (3 people leave)" or "Raising here may flood 2 houses (5 people leave)".

## What to change

| Goal | Where |
|---|---|
| Edit price | `PACING.sculptCost` (the power bar pill reads `SCULPT_COST` through `main.ts`). |
| Size of protected areas | `PACING.enemyHouseProtectRadius`, `PACING.territoryRadius`. |
| Opening mana | `PACING.startMana`. |

Tests: `tests/powers.test.ts` "rejects raise/lower when out of mana or inside enemy territory (#33, #34)" and
"applies queued actions only inside tickWorld"; `tests/input.test.ts` "blocked tile (canEdit = false) does not emit sculpt actions";
`tests/territory.test.ts` (`tileEditFootprint` matches `raiseTile`/`lowerTile`, repeated raises outside rival territory
never tilt the rival tent and refused raises cost no mana, the rival AI never moves a corner of player territory).
