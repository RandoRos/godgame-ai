# Input logic (`src/ui/inputLogic.ts`)

**Purpose.** Pure decisions about what a click or key does. No DOM or three.js, so it runs in Vitest.

| Symbol | Signature | Behaviour |
|---|---|---|
| [`PLAYER_TRIBE`](../../src/ui/inputLogic.ts#L6) | `0` | The local player. |
| [`decideInputMode`](../../src/ui/inputLogic.ts#L27) | `(button, selectedPower, terrainMode = null, orderTarget = null)` | Left button only. Priority: armed order, then selected power, then the terrain tool; Shift or Ctrl inverts raise/lower. With no terrain tool (`null`, the [inspect cursor](inspect-tooltip.md)) a left click returns `null`. Middle/right return `null` (camera). |
| [`actionFor`](../../src/ui/inputLogic.ts#L39) | `(mode, pick, tribe)` | One `PlayerAction` at `pick.tile`. |
| [`actionsFor`](../../src/ui/inputLogic.ts#L47) | `(mode, pick, tribe)` | For orders: `[placeBanner, setStance]`; otherwise `[actionFor(...)]`. |
| [`canAfford`](../../src/ui/inputLogic.ts#L58) | `(mana, cost)` | `mana >= cost`. |
| [`toggleSelection`](../../src/ui/inputLogic.ts#L63) | `(current, id)` | Selecting the selected power deselects it. |
| [`toggleTerrainMode`](../../src/ui/inputLogic.ts#L68) | `(current, target)` | Selecting the active Raise/Lower tool returns `null` (inspect cursor). |
| [`matchHotkey`](../../src/ui/inputLogic.ts#L77) | `(key, powers)` | `Escape` clears; a power's `key` selects it; modified keys are ignored. |

Types: `InputMode`, [`TerrainMode`](../../src/ui/inputLogic.ts#L20) (`'raise' | 'lower' | null`),
[`OrderTargetMode`](../../src/ui/inputLogic.ts#L9) (`'settle' | 'gather' | 'attack'`: Expand, Defend, Attack), `ButtonState`, `KeyState`.

Tests: `tests/input.test.ts`, `tests/uiLogic.test.ts`.
