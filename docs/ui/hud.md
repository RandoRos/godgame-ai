# HUD (`src/ui/hud.ts`, `src/ui/hudLogic.ts`)

**Purpose.** The top-right tribe status panel: population and mana bars for the player (blue, left) and the rival (red, right)
around a gilded crest, with hanging tribe banners showing house counts.

| Symbol | Notes |
|---|---|
| [`createHud`](../../src/ui/hud.ts#L82) | `(container, { banners = true }) => Hud`. `update(world)` once per frame. |
| [`barFractions`](../../src/ui/hudLogic.ts#L7) | `(a, b) => [fa, fb]`: the leader fills its bar, the other is proportional. |
| [`manaRing`](../../src/ui/hudLogic.ts#L22) | `(mana, costs) => { fraction, nextCost }`: progress toward the cheapest power not yet affordable (used by the power bar orb). |

Population comes from [`tribePopulation`](../../src/sim/people.ts#L62) (house population + walker strength); mana from `world.mana`.

Tests: `tests/uiLogic.test.ts`.
