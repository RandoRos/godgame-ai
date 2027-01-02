# Actions (`src/sim/actions.ts`)

**Purpose.** The player/AI intent queue. UI and AI push [`PlayerAction`](../../src/sim/types.ts#L132)s; they apply only
at the start of the next [`tickWorld`](../../src/sim/world.ts#L94), which keeps the sim replayable.

## Action kinds (from `types.ts`)

| Kind | Fields | Coordinates | Effect when applied |
|---|---|---|---|
| `raise` | `tribe, x, z` | integer tile, 0..size−1 | [`raiseTile`](../../src/sim/terrain.ts#L81), if [`canEditTile`](../../src/sim/actions.ts#L89) allows it; costs `SCULPT_COST` (1 mana) when a corner moves ([sculpt cost](sculpt-cost-and-territory.md)). |
| `lower` | `tribe, x, z` | integer tile | [`lowerTile`](../../src/sim/terrain.ts#L86), same check and cost. |
| `power` | `tribe, power, x, z` | continuous world point | [`castPower`](../../src/sim/powers.ts#L64) |
| `setStance` | `tribe, stance` | | Sets `world.stances[tribe]` to `settle`, `gather` or `attack`. `settle` with no banner opens the [Recall](orders.md#recall) window; anything else closes it. |
| `placeBanner` | `tribe, x, z` | integer tile | Sets `world.banners[tribe]` and closes the recall window. Rejected on water or off-grid. Paired with an adjacent `setStance` it forms an atomic order (below). |
| `clearBanner` | `tribe` | | Sets `world.banners[tribe] = null`. |

## Exports

| Symbol | Signature | Notes |
|---|---|---|
| [`queueAction`](../../src/sim/actions.ts#L103) | `(world, action) => void` | Appends to `world.actions`. |
| [`applyQueuedActions`](../../src/sim/actions.ts#L210) | `(world, rng) => void` | Drains the queue FIFO. Actions queued while draining wait for the next tick. Applies orders atomically (below). Called first in `tickWorld`. |
| [`applyAction`](../../src/sim/actions.ts#L201) | `(world, action, rng) => boolean` | Applies one action immediately. Used by tests; game code queues instead. |
| [`projectQueuedHeights`](../../src/sim/actions.ts#L254) | `(world, out?) => Float32Array` | Heights after the queued `raise`/`lower` apply, without changing `world` ([below](#projecting-the-queue)). |
| [`createQueuedHeights`](../../src/sim/actions.ts#L325) | `() => QueuedHeights` | Cached reader over it for the UI: `heights(world)`, `cornerHeights(world, x, z)`. |
| [`canEditTile`](../../src/sim/actions.ts#L89) | `(world, tribe, x, z, op?) => TileEditCheck` | Bounds, territory (including corners moved by propagation) and mana check shared with the UI ([sculpt cost](sculpt-cost-and-territory.md)). |
| [`isEnemyTerritory`](../../src/sim/actions.ts#L29) | `(world, tribe, tx, tz) => boolean` | Tiles near enemy houses that can't be edited. |
| [`editTouchesEnemyTerritory`](../../src/sim/actions.ts#L56) | `(world, tribe, x, z, op) => boolean` | The edit would move a vertex whose surrounding tiles are all enemy territory ([propagation](sculpt-cost-and-territory.md#propagation-and-territory)). |
| [`SCULPT_COST`](../../src/sim/actions.ts#L15), [`ENEMY_HOUSE_PROTECT_RADIUS`](../../src/sim/actions.ts#L17), [`TERRITORY_RADIUS`](../../src/sim/actions.ts#L19) | 1, 2, 4 | From `PACING`. |
| [`EditBlockReason`](../../src/sim/actions.ts#L21), [`TileEditCheck`](../../src/sim/actions.ts#L22) | types | `'bounds' \| 'mana' \| 'territory'`; `{ ok: true } \| { ok: false, reason }`. |

## Details

- **Tile edits** are checked with `canEditTile` first (rejected edits change nothing and cost nothing). They pay
  `SCULPT_COST` and emit `tileEdited` only if a corner of the target tile actually changed. When `world.ecology` exists, forest on
  the edited tile is cleared (`clearForestAround(..., 0)`); if that removed any forest, `ecoVersion` bumps at once
  ([`bumpEcoVersion`](../../src/sim/ecology.ts#L34), not on the 6 s [ecology](ecology.md#publishing-cadence) cadence). Hydrology is recomputed.
- **Orders are atomic.** A `placeBanner` and a `setStance` for the same tribe that sit next to each other in the queue
  (either order) form one order ([`orderBanner`](../../src/sim/actions.ts#L123)). `applyQueuedActions` checks the banner target first
  ([`bannerTargetValid`](../../src/sim/actions.ts#L110): tribe 0 or 1, integer on-grid tile, not water). If it is invalid, neither
  action applies and no event is emitted; otherwise both apply in queue order. The pairing only happens in `applyQueuedActions`;
  `applyAction` applies a single action.
- **Hydrology batching.** Inside `applyQueuedActions`, hydrology recompute is deferred and runs once after the
  whole batch if any edit or successful power changed terrain (it emits `riversUpdated`). `applyAction` recomputes
  immediately. Note: any successful power marks hydrology dirty, including Swamp, which does not change heights.
- **Stances** emit `stanceChanged` only when the stance changes, but the recall window is set or cleared on every accepted
  `setStance`. A change to `attack` marks the other tribe as provoked. Invalid tribe or stance values are rejected.
- **Banners** emit `bannerPlaced` on every accepted placement, and `bannerCleared` only if a banner existed.

## Projecting the queue

The UI queues edits faster than ticks apply them (drag-to-level, [#117](https://github.com/RandoRos/godgame-ai/issues/117)).
`projectQueuedHeights(world, out?)` replays the queued `raise`/`lower` actions FIFO on a scratch terrain
([`terrainOverHeights`](../../src/sim/terrain.ts#L212)), with the real `raiseTile`/`lowerTile`, so step-rule propagation and
`MIN_HEIGHT..MAX_HEIGHT` match. Before each edit it runs `canEditTile` against the scratch state: bounds, territory (including
propagated corners), and a running mana count per tribe that drops by `SCULPT_COST` for each edit that changes a corner, as in
`applyActionInternal`. Edits the sim will refuse are therefore not projected. `world` is never modified.

- **Fast path:** with no queued `raise`/`lower` it returns `world.terrain.heights` itself, no copy.
- **Not mirrored:** queued powers (their terrain changes and their mana spend, which could make a later sculpt unaffordable),
  and anything `tickWorld` does after the queue (people, fires, AI). Treat the result as the terrain at the start of the next tick.
- [`createQueuedHeights`](../../src/sim/actions.ts#L325)`()` keeps one scratch buffer and caches the projection until the terrain,
  the actions array or its length, `world.tick`, or either mana value changes. Writing `terrain.heights` directly between ticks
  (not allowed) would not be detected.

Tests: `tests/queuedHeights.test.ts` (including equality with `applyQueuedActions` on played-in worlds over 5 seeds) and
`tests/dragLevel.test.ts`.

## How it connects

- UI: `main.ts` wraps `queueAction` in `emit` and shifts power targets to the tile centre. The command bar's
  Recall and Cancel buttons queue `clearBanner` + `setStance: 'settle'`. Expand/Defend/Attack clicks queue `placeBanner` +
  `setStance` (`settle`, `gather`, `attack`; from [`actionsFor`](../../src/ui/inputLogic.ts#L47)), so a click on water changes
  neither the banner nor the stance ([orders](orders.md)).
- AI: [`stepAI`](../../src/sim/ai.ts#L39) queues edits, stance changes, banners and powers.

## What to change

To add an action kind: extend `PlayerAction` in `types.ts` (contract change, needs orchestrator approval),
add a `case` in `applyActionInternal`, emit an event if consumers need to know, and add tests.

Tests: `tests/combat.test.ts` "applies an order (placeBanner + setStance) atomically: a water target changes neither";
`tests/powers.test.ts` "action queue" (sculpt cost, territory, FIFO).
