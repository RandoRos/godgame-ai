# Command bar (`src/ui/commandBar.ts`)

**Purpose.** The bottom-left RTS tribe command panel that sets the player's stance ([combat, stances, banners](../sim/combat-stances-banners.md)).

| Button | Key | Action |
|---|---|---|
| Settle | `Q` | Disarm targeting and call `onSettle` (`main.ts` queues `clearBanner` + `setStance: 'settle'`). |
| Gather | `E` | Arm (or disarm) Gather targeting; the next left click on the map places a banner and sets `gather`. |
| Attack | `R` | Arm (or disarm) Attack targeting; the next click places a banner and sets `attack`. |
| Cancel | `X` | Disarm and call `onCancel` (`main.ts`: if a power is selected, deselect it; else clear the banner and return to settle). |
| | `Esc` | Disarm targeting if armed. |

Keys are ignored with Ctrl/Meta/Alt or while typing in an input.

## API

[`createCommandBar`](../../src/ui/commandBar.ts#L68)`(container, opts)` returns a [`CommandBar`](../../src/ui/commandBar.ts#L16):
`update(world)` (highlights the active stance and banner of tribe 0), `orderTarget()`, `setOrderTarget(mode | null)`, `element`, `dispose()`.
Options ([`CommandBarOptions`](../../src/ui/commandBar.ts#L5)): `onSettle`, `onOrderArm`, `onCancel`, `hasArmedPower`.

Arming an order deselects any power (`onOrderArm` in `main.ts`). The cursor switches to the `power` style while an order is armed.

## What to change

Key letters are literals in the `onKey` handler of `createCommandBar`. Button icons are the inline `SVG_*` strings in the same file.
