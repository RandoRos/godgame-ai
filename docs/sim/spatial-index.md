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
| `walkerCount` / `tribeHouseCount` | `Int32Array(2·size²)` | [People grids](#people-grids): walkers and houses per tribe and tile. |

## Functions

| Symbol | What it does |
|---|---|
| [`syncIndex`](../../src/sim/spatial.ts#L91) | Clears the tiles stamped last time and re-stamps every house and swamp. O(houses + swamps). Call before querying. |
| [`peekIndex`](../../src/sim/spatial.ts#L81) | Returns the index without syncing (rebuilt if `terrain.size` changed). |
| [`hasHouse`](../../src/sim/spatial.ts#L129), [`hasSwamp`](../../src/sim/spatial.ts#L134) | Tile occupancy. |
| [`houseWithin`](../../src/sim/spatial.ts#L139) | Any house within Chebyshev `r`. |
| [`addHouseTile`](../../src/sim/spatial.ts#L101), [`removeHouseTile`](../../src/sim/spatial.ts#L108), [`addSwampTile`](../../src/sim/spatial.ts#L114), [`removeSwampTile`](../../src/sim/spatial.ts#L122) | Incremental updates inside a tick (`removeHouseTile` is used by [house consolidation](house-consolidation.md)). |
| [`setYards`](../../src/sim/spatial.ts#L151) | Replace yard coverage with squares around the given centres. |
| [`beginFlatPass`](../../src/sim/spatial.ts#L169), [`flatHeight`](../../src/sim/spatial.ts#L174) | Flatness memo. |
| [`removeMarks`](../../src/sim/spatial.ts#L186), [`foughtMarks`](../../src/sim/spatial.ts#L193), [`compactMarked`](../../src/sim/spatial.ts#L200) | Order-preserving in-place removal. |
| [`tileIndex`](../../src/sim/spatial.ts#L74) | World position to tile index, or −1. |
| [`indexPeople`](../../src/sim/spatial.ts#L209) | Rebuild the people grids from `world.walkers` and `world.houses`. |
| [`moveWalkerTile`](../../src/sim/spatial.ts#L225), [`addTribeHouseTile`](../../src/sim/spatial.ts#L232) | Keep the people grids current as walkers move, die or found tents. |
| [`walkerAdjacent`](../../src/sim/spatial.ts#L237) | A walker of `tribe` on the tile or orthogonally next to it. |
| [`nearestPeopleTile`](../../src/sim/spatial.ts#L252) | Nearest walker or house tile of `tribe` within Manhattan `maxDist`, with an optional leash around an anchor. |

## People grids

Since #80 ([#60](https://github.com/RandoRos/godgame-ai/issues/60)) the index also counts walkers and houses per tribe and
tile, at `tribe · size² + tz · size + tx`. `stepPeople` calls `indexPeople` once before the walker pass and updates the
grids as walkers move, die or settle, so the grids are only valid inside that pass.

`nearestPeopleTile` scans diamond rings outward from the walker (walkers before houses within a ring, then z, then x)
and stops at the first hit, so an enemy lookup costs O(r²) instead of a scan over every walker and house. The people sim
uses it for `findNearbyEnemy` (settler aggro, Defend intercepts, Attack aggro) and `walkerAdjacent` for "enemy next to
me". The Attack "nearest enemy anywhere" fallback (`nearestEnemyAnywhere`) still scans every enemy.

The win/loss gate `bothTribesActive` used to live here; it is now a `WorldState` field ([world and tick](world-and-tick.md)).

## Rules

- Code outside the sim may push into `world.houses` / `world.swamps` directly; the next `syncIndex` picks it up.
- Removal must keep array order (`compactMarked`), because walkers draw from the rng in order.

Tests: `tests/spatial.test.ts` compares every query against a linear scan on random worlds, including "people grids (#60)"
(`nearestPeopleTile` against a brute-force scan).
