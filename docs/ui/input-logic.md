# Input logic (`src/ui/inputLogic.ts`)

**Purpose.** Pure decisions about what a click or key does. No DOM or three.js, so it runs in Vitest.

| Symbol | Signature | Behaviour |
|---|---|---|
| [`PLAYER_TRIBE`](../../src/ui/inputLogic.ts#L5) | `0` | The local player. |
| [`decideInputMode`](../../src/ui/inputLogic.ts#L26) | `(button, selectedPower, terrainMode = 'raise', orderTarget = null)` | Left button only. Priority: armed order, then selected power, then the terrain tool; Shift or Ctrl inverts raise/lower. Middle/right return `null` (camera). |
| [`actionFor`](../../src/ui/inputLogic.ts#L37) | `(mode, pick, tribe)` | One `PlayerAction` at `pick.tile`. |
| [`actionsFor`](../../src/ui/inputLogic.ts#L45) | `(mode, pick, tribe)` | For orders: `[placeBanner, setStance]`; otherwise `[actionFor(...)]`. |
| [`canAfford`](../../src/ui/inputLogic.ts#L56) | `(mana, cost)` | `mana >= cost`. |
| [`toggleSelection`](../../src/ui/inputLogic.ts#L61) | `(current, id)` | Selecting the selected power deselects it. |
| [`matchHotkey`](../../src/ui/inputLogic.ts#L70) | `(key, powers)` | `Escape` clears; a power's `key` selects it; modified keys are ignored. |

Types: `InputMode`, `TerrainMode` (`'raise' | 'lower'`), `OrderTargetMode` (`'gather' | 'attack'`), `ButtonState`, `KeyState`.

Tests: `tests/input.test.ts`, `tests/uiLogic.test.ts`.
