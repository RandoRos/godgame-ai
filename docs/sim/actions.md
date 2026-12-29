# Actions (`src/sim/actions.ts`)

**Purpose.** The player/AI intent queue. UI and AI push [`PlayerAction`](../../src/sim/types.ts#L59)s; they apply only
at the start of the next [`tickWorld`](../../src/sim/world.ts#L62), which keeps the sim replayable.

## Action kinds (from `types.ts`)

| Kind | Fields | Coordinates | Effect when applied |
|---|---|---|---|
| `raise` | `tribe, x, z` | integer tile, 0..size−1 | [`raiseTile`](../../src/sim/terrain.ts#L81) |
| `lower` | `tribe, x, z` | integer tile | [`lowerTile`](../../src/sim/terrain.ts#L86) |
| `power` | `tribe, power, x, z` | continuous world point | [`castPower`](../../src/sim/powers.ts#L41) |
| `setStance` | `tribe, stance` | | Sets `world.stances[tribe]` to `settle`, `gather` or `attack`. |
| `placeBanner` | `tribe, x, z` | integer tile | Sets `world.banners[tribe]`. Rejected on water or off-grid. Paired with an adjacent `setStance` it forms an atomic order (below). |
| `clearBanner` | `tribe` | | Sets `world.banners[tribe] = null`. |

## Exports

| Symbol | Signature | Notes |
|---|---|---|
| [`queueAction`](../../src/sim/actions.ts#L13) | `(world, action) => void` | Appends to `world.actions`. |
| [`applyQueuedActions`](../../src/sim/actions.ts#L114) | `(world, rng) => void` | Drains the queue FIFO. Actions queued while draining wait for the next tick. Applies orders atomically (below). Called first in `tickWorld`. |
| [`applyAction`](../../src/sim/actions.ts#L105) | `(world, action, rng) => boolean` | Applies one action immediately. Used by tests; game code queues instead. |

## Details

- **Tile edits** emit `tileEdited` only if a corner actually changed. When `world.ecology` exists, forest on
  the edited tile is cleared (`clearForestAround(..., 0)`); if that removed any forest, `ecoVersion` bumps at once
  ([`bumpEcoVersion`](../../src/sim/ecology.ts#L30), not on the 6 s [ecology](ecology.md#publishing-cadence) cadence). Hydrology is recomputed.
- **Orders are atomic.** A `placeBanner` and a `setStance` for the same tribe that sit next to each other in the queue
  (either order) form one order ([`orderBanner`](../../src/sim/actions.ts#L33)). `applyQueuedActions` checks the banner target first
  ([`bannerTargetValid`](../../src/sim/actions.ts#L20): tribe 0 or 1, integer on-grid tile, not water). If it is invalid, neither
  action applies and no event is emitted; otherwise both apply in queue order. The pairing only happens in `applyQueuedActions`;
  `applyAction` applies a single action.
- **Hydrology batching.** Inside `applyQueuedActions`, hydrology recompute is deferred and runs once after the
  whole batch if any edit or successful power changed terrain (it emits `riversUpdated`). `applyAction` recomputes
  immediately. Note: any successful power marks hydrology dirty, including Swamp, which does not change heights.
- **Stances** emit `stanceChanged` only when the stance changes. Invalid tribe or stance values are rejected.
- **Banners** emit `bannerPlaced` on every accepted placement, and `bannerCleared` only if a banner existed.

## How it connects

- UI: `main.ts` wraps `queueAction` in `emit` and shifts power targets to the tile centre. The command bar's
  Settle and Cancel buttons queue `clearBanner` + `setStance: 'settle'`. Gather/Attack clicks queue `placeBanner` +
  `setStance` (from [`actionsFor`](../../src/ui/inputLogic.ts#L45)), so a click on water changes neither the banner nor the stance.
- AI: [`stepAI`](../../src/sim/ai.ts#L35) queues edits, stance changes, banners and powers.

## What to change

To add an action kind: extend `PlayerAction` in `types.ts` (contract change, needs orchestrator approval),
add a `case` in `applyActionInternal`, emit an event if consumers need to know, and add tests.

Tests: `tests/combat.test.ts` "applies an order (placeBanner + setStance) atomically: a water target changes neither".
