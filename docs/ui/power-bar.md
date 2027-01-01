# Power bar (`src/ui/powerBar.ts`)

**Purpose.** The bottom-centre bar: Raise/Lower terrain tools, the castable powers with costs, greyed "coming soon" powers,
and the mana orb.

## Configuration (in `main.ts`)

| Button | Id | Hotkey | Cost |
|---|---|---|---|
| Raise | terrain tool | `1` | `SCULPT_COST` (1) per edit |
| Lower | terrain tool | `2` | `SCULPT_COST` (1) per edit |
| Swamp | `swamp` | `3` | `POWER_COST.swamp` (25) |
| Earthquake | `earthquake` | `4` | `POWER_COST.earthquake` (60) |
| Tsunami | `tsunami` | `5` | `POWER_COST.tsunami` (300) |
| Volcano, Knight, Armageddon | locked | | never selectable |

Tooltips come from `DEFAULT_DESC` in [`powerBar.ts`](../../src/ui/powerBar.ts#L133) unless a `description` is passed. Tsunami
(#44, slot 5, replacing Flood): "Call a great wave from the nearest open sea. Aim at a coast: it sweeps about 8 tiles inland
over low land, drowning people and destroying houses. High ground stops it." While it is armed the brush previews the
predicted wave ([brush](brush.md)).

No tool is selected at start: the bar starts in the neutral [inspect cursor](inspect-tooltip.md) (`terrainMode()` is `null`).
Clicking Raise or Lower (or pressing `1`/`2`) arms it; doing it again returns to the inspect cursor
([`toggleTerrainMode`](../../src/ui/inputLogic.ts#L68)). `Esc` deselects both a power and a terrain tool. Selecting a power clears
the terrain tool (firing `onMode(null)`), and selecting a terrain tool clears the power.

With `terrain.cost` set (`main.ts` passes `SCULPT_COST`), Raise and Lower show a mana-drop cost pill, turn grey (`gg-poor`)
while mana is below the cost, and their tooltip says "1 mana · not enough". The sim still decides per tile
([sculpt cost](../sim/sculpt-cost-and-territory.md)).

**Cooldown.** After a cast, a power with a cooldown (`PACING.powerCooldownTicks`; Earthquake 1 game minute) shows a dark
sweep over its icon that shrinks clockwise, with the game seconds left (`1:00`, `59`, …; [`cooldownView`](../../src/ui/hudLogic.ts#L34)).
`update(world)` reads [`powerCooldownLeft`](../../src/sim/powers.ts#L38) each frame and only touches the DOM when the value
changes. While it recharges, `affordable(id)` is false, so the brush ring turns grey and clicks don't cast; the tooltip
adds "Recharging · N". The sim enforces the cooldown in `canCast` for both tribes.

Arming a terrain tool disarms any armed Expand/Defend/Attack order (`onMode` → `disarmOrder` in `main.ts`, only for a non-null mode);
arming an order calls `clearAll()`.

## API

[`createPowerBar`](../../src/ui/powerBar.ts#L149)`(container, opts)` returns a [`PowerBar`](../../src/ui/powerBar.ts#L47):
`update(world)` (affordability and mana orb from tribe 0 mana, once per frame), `selected()`, `select(id | null)`,
`affordable(id)`, `terrainMode()`, `setTerrainMode(mode | null)`, `affordableTerrain()`, `hasActiveTool()` (a power or a
terrain tool is armed), `clearAll()` (deselect both), `element`, `dispose()`.

Options ([`PowerBarOptions`](../../src/ui/powerBar.ts#L36)): `powers` ([`PowerDef`](../../src/ui/powerBar.ts#L9): `id, label, cost, key, description?`),
`onSelect`, `terrain` (`raiseKey`, `lowerKey`, `cost`, `onMode`), `locked` ([`LockedPowerDef`](../../src/ui/powerBar.ts#L19)), `showMana` (default true).

Keys: the terrain keys toggle tools; [`matchHotkey`](../../src/ui/inputLogic.ts#L77) handles power keys and `Escape` (deselect everything).
Keys are ignored while typing in an input. The mana orb ring shows progress toward the cheapest unaffordable power
([`manaRing`](../../src/ui/hudLogic.ts#L22)).

## What to change

- Hotkeys, labels, order or which powers are shown: the `createPowerBar` call in [`main.ts`](../../src/main.ts).
- Icons and plate colours: `ICONS` / `PLATES` in [theme and icons](theme-and-icons.md).
- Costs: `POWER_COST` in the sim ([powers](../sim/powers.md)); the bar reads them.
