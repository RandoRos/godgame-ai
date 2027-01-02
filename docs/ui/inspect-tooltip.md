# Inspect cursor and hover card (`inspectLogic.ts`, `inspectTooltip.ts`)

**Purpose.** Since #36 the game starts with no tool selected: a neutral **inspect cursor**. Left click does nothing, and
hovering a house, walker or bridge shows a dark-glass card next to the pointer. While Raise or Lower is armed, the same
element shows a short red warning when the hovered tile can't be sculpted.

## Neutral cursor

- [`TerrainMode`](../../src/ui/inputLogic.ts#L20) is `'raise' | 'lower' | null`; `null` is the inspect cursor and the power
  bar starts there.
- [`decideInputMode`](../../src/ui/inputLogic.ts#L27) returns `null` for a left click with no order armed, no power selected and
  no terrain tool, so nothing is emitted.
- Clicking the active Raise/Lower button or pressing its key again ([`toggleTerrainMode`](../../src/ui/inputLogic.ts#L68)),
  `Esc`, and a quick right-click (moved less than 5 px between press and release, in [`attachInput`](../../src/ui/brush.ts#L311))
  all return to it. Right-drag still rotates the camera.
- [`brushModeOf`](../../src/ui/brushFeedback.ts#L64) returns `{ kind: 'none' }`, so no brush feedback is drawn, and the cursor is
  the plain gold `pointer`.

## Pure logic: `inspectLogic.ts`

[`inspectTile`](../../src/ui/inspectLogic.ts#L87)`(world, tx, tz)` returns a [`TileInspect`](../../src/ui/inspectLogic.ts#L63), checking in order:

1. A house on the tile → [`HouseInspect`](../../src/ui/inspectLogic.ts#L11), built from the sim's read-only
   [`houseUpgradeInfo`](../../src/sim/people.ts#L435).
2. Otherwise a fire or ruin on the tile (#77) → [`FireInspect`](../../src/ui/inspectLogic.ts#L48) from
   [`inspectFire`](../../src/ui/inspectLogic.ts#L66): `name` ("Burning Cottage", "Cottage ruin", "Forest fire"), `stageName`
   (Ignition, Engulfed, Ruin), `timeLabel` ("Burns down in m:ss" while burning, from
   [`fireTicksLeft`](../../src/sim/fire.ts#L20); "Clears in m:ss" for a ruin) and `progress` through the stage. The card
   shows a stage pill "*Stage* n/3", the time line, a progress bar and, for a ruin, "Nothing can be built here until it clears".
3. Otherwise the walker with the highest fighting strength (people + veteran bonus) on the tile →
   [`WalkerInspect`](../../src/ui/inspectLogic.ts#L28) (`strength` = people, `veteran` = [combat-only bonus](../sim/veterans-and-soldiers.md#veteran-bonus), `raider`, `soldier`).
4. Otherwise a bridge → [`BridgeInspect`](../../src/ui/inspectLogic.ts#L40) (tile and axis).
5. Otherwise `null`.

House labels:

| Field | Rule |
|---|---|
| `name`, `nextName` | [`HOUSE_NAMES`](../../src/ui/inspectLogic.ts#L9): Tent, Hut, Cottage, Manor, Castle. |
| `upgradeLabel` | Downgrading: "Unstable land — downgrading". At level 5: "Max level reached". Upgrading: "Upgrading to *Next* · m:ss" from `remainingTicks`. Blocked by land: "Needs flat land for *Next*". Else "Stable". |
| `requirementLabel` | When downgrading: "Flatten surrounding tiles to keep this tier". When blocked by land: "*have* / *need* free flat tiles in 3×3" (or 5×5). |
| `trainingLabel` | "Training +b/max Str · +1 in m:ss", or "Veteran +b Str (Max)" ([veterans](../sim/veterans-and-soldiers.md)). |
| `bonusLabel` | "Fertility ×f" when fertility ≥ 1.05, "Dry soil ×f" when ≤ 0.92, "Timber ×t" when timber ≥ 1.05, joined by " · ". |

`remainingTicks` is `ceil((upgradeTicks[level + 1] − build) / timberMultiplier)`, so it assumes the current timber rate holds.
[`formatSimCountdown`](../../src/ui/inspectLogic.ts#L76) turns ticks into `m:ss` at 10 ticks per second, so it shows game time
at 1×, not wall-clock time at other speeds.

## DOM widget: `inspectTooltip.ts`

[`createInspectTooltip`](../../src/ui/inspectTooltip.ts#L101)`(container)` returns an [`InspectTooltip`](../../src/ui/inspectTooltip.ts#L8):

| Method | Called by `main.ts` |
|---|---|
| `setHover(tile, screen)` | From the input `onHover` callback with the picked tile and pointer position; `null` hides it. |
| `setBlockReason(reason)` | Every frame: the [`EditBlockReason`](../../src/sim/actions.ts#L24) of `queuedHeights.canEdit(world, 0, x, z, op)` (which runs [`canEditTile`](../../src/sim/actions.ts#L92) on projected heights and mana) for the hovered tile and armed op while a terrain tool is armed, else `null`. |
| `setEditWarning(text)` | Every frame: the house-loss warning text for the hovered Raise/Lower edit ([#115](https://github.com/RandoRos/godgame-ai/issues/115)), shown in amber (`.gg-insp-caution`), else `null`. A block reason wins. |
| `update(world, inspectEnabled)` | Every frame. `inspectEnabled` is true when no order is armed and the brush mode is `none`. |
| `dispose()` | On teardown. |

- With `inspectEnabled`, it renders the card for `inspectTile`: a tribe dot ("Your"/"Rival"), name, `Lv n/5`, occupants with a bar,
  the upgrade line (with a progress bar while upgrading), requirement, training and ecology lines. Walkers show their role
  (Follower, Raider, Soldier, Soldier (Raider)) and [`walkerStrengthLabel`](../../src/ui/inspectLogic.ts#L160): `Str n`, or
  `Str n (+b)` when the walker carries a veteran bonus (e.g. `Str 3 (+2)`: 3 people, fights as 5). Bridges show "Wooden Bridge", East–West or North–South.
- Without it, `'territory'` shows "Enemy territory — cannot sculpt" and `'mana'` shows "Not enough mana (needs 1)" in a red
  variant; other states hide it.
- It sits 18 px right of and below the pointer, flips left or up near the container edge, and has `pointer-events: none`.
  HTML is rewritten only when the text changes.

## What to change

| Goal | Where |
|---|---|
| Wording and thresholds | `inspectTile` in inspectLogic.ts. |
| Card layout and colours | `renderInspectHtml` and the `CSS` string in inspectTooltip.ts. |
| Pointer offset | `ox` / `oy` in `position()`. |

Tests: `tests/input.test.ts` "inspectTile hover info (#35)", "neutral cursor (terrain = null) does not sculpt on left click";
`tests/bridges.test.ts` "inspectTile identifies wooden bridges with axis while prioritizing walkers above bridges".
