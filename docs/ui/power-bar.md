# Power bar (`src/ui/powerBar.ts`)

**Purpose.** The bottom-centre bar: Raise/Lower terrain tools, the castable powers with costs, greyed "coming soon" powers,
and the mana orb.

## Configuration (in `main.ts`)

| Button | Id | Hotkey | Cost |
|---|---|---|---|
| Raise | terrain tool | `1` | |
| Lower | terrain tool | `2` | |
| Swamp | `swamp` | `3` | `POWER_COST.swamp` (25) |
| Earthquake | `earthquake` | `4` | `POWER_COST.earthquake` (60) |
| Flood | `flood` | `5` | `POWER_COST.flood` (300) |
| Volcano, Knight, Armageddon | locked | | never selectable |

Selecting a power or switching the terrain tool disarms any armed Gather/Attack order (`disarmOrder` in `main.ts`).

## API

[`createPowerBar`](../../src/ui/powerBar.ts#L133)`(container, opts)` returns a [`PowerBar`](../../src/ui/powerBar.ts#L43):
`update(world)` (affordability and mana orb from tribe 0 mana, once per frame), `selected()`, `select(id | null)`,
`affordable(id)`, `terrainMode()`, `setTerrainMode(mode)`, `element`, `dispose()`.

Options ([`PowerBarOptions`](../../src/ui/powerBar.ts#L32)): `powers` ([`PowerDef`](../../src/ui/powerBar.ts#L7): `id, label, cost, key, description?`),
`onSelect`, `terrain` (`raiseKey`, `lowerKey`, `onMode`), `locked` ([`LockedPowerDef`](../../src/ui/powerBar.ts#L17)), `showMana` (default true).

Keys: the terrain keys switch tools; [`matchHotkey`](../../src/ui/inputLogic.ts#L70) handles power keys and `Escape` (deselect).
Keys are ignored while typing in an input. The mana orb ring shows progress toward the cheapest unaffordable power
([`manaRing`](../../src/ui/hudLogic.ts#L22)).

## What to change

- Hotkeys, labels, order or which powers are shown: the `createPowerBar` call in [`main.ts`](../../src/main.ts).
- Icons and plate colours: `ICONS` / `PLATES` in [theme and icons](theme-and-icons.md).
- Costs: `POWER_COST` in the sim ([powers](../sim/powers.md)); the bar reads them.
