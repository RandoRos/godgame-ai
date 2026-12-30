# Command bar (`src/ui/commandBar.ts`)

**Purpose.** The bottom-left RTS tribe command panel that issues the player's [orders](../sim/orders.md) (since #53).

| Button | Key | Action |
|---|---|---|
| Recall | `Q` | Disarm targeting and call `onSettle` (`main.ts` queues `clearBanner` + `setStance: 'settle'`, which opens the [recall](../sim/orders.md#recall) window). |
| Expand | `F` | Arm (or disarm) Expand targeting (`OrderTargetMode` `'settle'`); the next left click on the map places a banner and sets `settle`. |
| Defend | `E` | Arm (or disarm) Defend targeting (`'gather'`); the next click places a banner and sets `gather`. |
| Attack | `R` | Arm (or disarm) Attack targeting (`'attack'`); the next click places a banner and sets `attack`. |
| Cancel | `X` | Disarm targeting and call `onCancel` (`main.ts`: if a power or Raise/Lower tool is active, deselect it; else queue the same two actions as Recall). The button does nothing while the tribe is in plain `settle` with nothing armed. |
| | `Esc` | Disarm targeting if armed (the power bar's `Esc` also deselects tools). |

Keys are ignored with Ctrl/Meta/Alt or while typing in an input. A quick right-click on the map (see [brush](brush.md)) also disarms
an armed order.

Highlighting: Recall is pressed in `settle` without a banner, Expand in `settle` with a banner, Defend in `gather`, Attack in
`attack`. While armed, Expand pulses green, Defend blue and Attack red. Cancel is greyed (`gg-idle`) when there is nothing to
cancel.

## API

[`createCommandBar`](../../src/ui/commandBar.ts#L75)`(container, opts)` returns a [`CommandBar`](../../src/ui/commandBar.ts#L16):
`update(world)` (highlights the active stance and banner of tribe 0), `orderTarget()`, `setOrderTarget(mode | null)`, `element`, `dispose()`.
Options ([`CommandBarOptions`](../../src/ui/commandBar.ts#L5)): `onSettle`, `onOrderArm`, `onCancel`, `hasArmedPower`.

Arming an order deselects any power and terrain tool (`onOrderArm` calls `powerBar.clearAll()` in `main.ts`). While an order is
armed the cursor uses the `power` style, the brush feedback is hidden and the inspect tooltip is off.

## What to change

Key letters are literals in the `onKey` handler of `createCommandBar`. Button icons are the inline `SVG_*` strings in the same file.
Tooltip texts are in the `pointerenter` handlers.
