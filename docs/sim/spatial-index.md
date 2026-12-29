# Spatial index (`src/sim/spatial.ts`)

**Purpose.** Per-tile occupancy grids that make the people sim's neighbourhood queries O(1) or O(r²).
It is a cache derived from `WorldState`, kept in a `WeakMap<WorldState, SimIndex>`, never part of the saved state.

The design and benchmarks are in [architecture/simulation.md](../architecture/simulation.md#spatial-index-srcsimspatialts).

## The `SimIndex` record ([`SimIndex`](../../src/sim/spatial.ts#L8))

| Field | Type | Per tile |
|---|---|---|
| `houseCount` | `Int32Array(size²)` | Houses on the tile. |
| `swampCount` | `Int32Array(size²)` | Swamps on the tile. |
| `yardCover` | `Int32Array(size²)` | How many claimed 5×5 yards cover the tile. Recomputed once per `stepPeople`. |
| `flatGen` / `flatH` | memo | `isFlat ? height : NaN`, valid for the current pass. |
| `mergeGen` / `mergeSlot` | `Int32Array(2·size²)` | Merge-pass scratch per tribe and tile. |
| `removeMark` / `foughtMark` | `Uint8Array` | Per-walker scratch flags. |
| `bothTribesActive` | boolean | Gates win/loss; see the caveat in [overview](../architecture/overview.md#determinism-rules). |

## Functions

| Symbol | What it does |
|---|---|
| [`syncIndex`](../../src/sim/spatial.ts#L83) | Clears the tiles stamped last time and re-stamps every house and swamp. O(houses + swamps). Call before querying. |
| [`peekIndex`](../../src/sim/spatial.ts#L73) | Returns the index without syncing (rebuilt if `terrain.size` changed). |
| [`hasHouse`](../../src/sim/spatial.ts#L116), [`hasSwamp`](../../src/sim/spatial.ts#L121) | Tile occupancy. |
| [`houseWithin`](../../src/sim/spatial.ts#L126) | Any house within Chebyshev `r`. |
| [`addHouseTile`](../../src/sim/spatial.ts#L93), [`addSwampTile`](../../src/sim/spatial.ts#L101), [`removeSwampTile`](../../src/sim/spatial.ts#L109) | Incremental updates inside a tick. |
| [`setYards`](../../src/sim/spatial.ts#L138) | Replace yard coverage with squares around the given centres. |
| [`beginFlatPass`](../../src/sim/spatial.ts#L156), [`flatHeight`](../../src/sim/spatial.ts#L161) | Flatness memo. |
| [`removeMarks`](../../src/sim/spatial.ts#L173), [`foughtMarks`](../../src/sim/spatial.ts#L180), [`compactMarked`](../../src/sim/spatial.ts#L187) | Order-preserving in-place removal. |
| [`tileIndex`](../../src/sim/spatial.ts#L66) | World position to tile index, or −1. |

## Rules

- Code outside the sim may push into `world.houses` / `world.swamps` directly; the next `syncIndex` picks it up.
- Removal must keep array order (`compactMarked`), because walkers draw from the rng in order.

Tests: `tests/spatial.test.ts` compares every query against a linear scan on random worlds.
