# Hydrology (`src/sim/hydrology.ts`)

**Purpose.** Springs, rivers that flow downhill, lakes that fill to their spill height, wide great-river channels,
delta mouths, freshwater surface heights, and soil moisture. Moisture makes houses grow faster
([`fertilityMultiplier`](../../src/sim/hydrology.ts#L627)), river tiles block settling and destroy houses, and lakes and deep
rivers block walkers unless settlers bridge them. Pure and deterministic.

## Data

Stored in `world.ecology` ([`WorldEcology`](../../src/sim/types.ts#L155)), arrays of `size × size` tiles, index `z * size + x`:

| Field | Type | Meaning |
|---|---|---|
| `springs` | `Spring[]` | Spring tiles. `discharge` (default 1) is the water each spring adds; great rivers use [`GREAT_RIVER_DISCHARGE`](../../src/sim/hydrology.ts#L59) (6). |
| `flow` | `Float32Array` | Water discharge per tile (0 = dry). Sums the discharge of every spring upstream. |
| `flowDir` | `Int8Array` | Downstream direction 0..7 into [`FLOW_DIRS`](../../src/sim/hydrology.ts#L10), or −1 for lake tiles (and map-border tiles that drain off the edge). |
| `waterSurface` | `Float32Array` | Absolute freshwater surface height per tile, NaN where dry. Never rises along `flowDir`; every lake has one flat level. |
| `moisture` | `Float32Array` | Soil moisture/fertility in [0, 1]. |
| `bridges` | `Uint8Array` (optional in the type) | Settler-built bridges: 0 none, 1 east-west, 2 north-south ([bridges](bridges-and-pathfinding.md#bridges)). |
| `hydroVersion` | number | Bumped on every recompute and when a bridge is built. Render rebuilds rivers and vegetation when it changes. |

Sea tiles ([`isWaterTile`](../../src/sim/terrain.ts#L68)) are never freshwater: `flow` 0, `waterSurface` NaN.

## Exports

| Symbol | Signature | What it does |
|---|---|---|
| [`createEmptyEcology`](../../src/sim/hydrology.ts#L39) | `(size) => WorldEcology` | Zeroed arrays (including `bridges`), `flowDir` −1, `waterSurface` NaN. |
| [`seedSprings`](../../src/sim/hydrology.ts#L129) | `(terrain, rng) => Spring[]` | Feature springs, then mountain streams (rules below). |
| [`featureSprings`](../../src/sim/hydrology.ts#L91) | `(terrain) => Spring[]` | Great springs at carved valley heads and one spring per off-river lake, from [`terrainFeatures`](terrain.md#great-rivers-and-lakes). No rng. |
| [`featureWaterMask`](../../src/sim/hydrology.ts#L108) | `(terrain) => Uint8Array \| null` | Tiles the feature springs wet. `createWorld` uses it to keep start sites out of river beds. |
| [`recomputeHydrology`](../../src/sim/hydrology.ts#L549) | `(world, emit = false)` | Re-routes rivers, lakes, `waterSurface`, validates bridges, recomputes moisture; emits `riversUpdated` if `emit`. |
| [`wouldFloodTiles`](../../src/sim/hydrology.ts#L515) | `(world, verts, newHeights, protectedTiles, flooded?) => boolean` | Trial `routeWater` pass on a scratch heights copy; returns true if any currently dry tile in `protectedTiles` would gain freshwater (`flow > 0`) without mutating terrain or ecology ([#86](https://github.com/RandoRos/godgame-ai/issues/86)). With `flooded`, it lists every such tile instead of stopping at the first (the player's house-loss warning, [#115](https://github.com/RandoRos/godgame-ai/issues/115)). |
| [`riverWidth`](../../src/sim/hydrology.ts#L76) | `(flow) => number` | Channel width in tiles for a flow (below). Renderers should use this mapping. |
| [`riverWidthAt`](../../src/sim/hydrology.ts#L82) | `(eco, tx, tz) => number` | `riverWidth` of a tile's flow; 0 off the map or without ecology. |
| [`fertilityMultiplier`](../../src/sim/hydrology.ts#L627) | `(world, tx, tz) => number` | 0.85 at moisture 0, 1.0 at 0.35, up to 1.35 at 1.0. Multiplies house growth. 1 without ecology. |
| [`isRiverTile`](../../src/sim/hydrology.ts#L638) | `(world, tx, tz) => boolean` | `flow > 0` (rivers, banks, lakes). Walkers can't settle on river tiles, and a house on one is destroyed. Whether walkers can enter is `isWaterBlocked`. |
| [`isWaterBlocked`](../../src/sim/hydrology.ts#L674), [`isLakeTile`](../../src/sim/hydrology.ts#L661) | `(world, tx, tz) => boolean` | Walker barrier and pooled-water tests ([water barriers](bridges-and-pathfinding.md#which-water-blocks)). |
| [`bridgeAxisAt`](../../src/sim/hydrology.ts#L648), [`isBridgeTile`](../../src/sim/hydrology.ts#L656), [`canTileHoldBridge`](../../src/sim/hydrology.ts#L686), [`findBridgeSpan`](../../src/sim/hydrology.ts#L702), [`buildBridgeSpan`](../../src/sim/hydrology.ts#L766), [`BRIDGE_MAX_SLOPE`](../../src/sim/hydrology.ts#L645) | | Bridge rules ([bridges](bridges-and-pathfinding.md#bridges)). |
| [`tileAvgHeight`](../../src/sim/hydrology.ts#L22), [`tileSlope`](../../src/sim/hydrology.ts#L30) | `(terrain, tx, tz) => number` | Average of the 4 corners; max − min. |
| [`FLOW_DIRS`](../../src/sim/hydrology.ts#L10) | 8 × `[dx, dz, dist]` | Clockwise from +X. |

Tunables (see also [tuning](../tuning.md#ecology-and-hydrology)):

| Constant | Value | Meaning |
|---|---|---|
| [`GREAT_RIVER_DISCHARGE`](../../src/sim/hydrology.ts#L59) | 6 | Discharge of each great spring (`riverWidth` 3.1 tiles). |
| [`LAKE_SPRING_DISCHARGE`](../../src/sim/hydrology.ts#L61) | 1.5 | Discharge of the spring in each off-river lake; its outflow is a stream. |
| [`RIVER_BANK_TOLERANCE`](../../src/sim/hydrology.ts#L63) | 0.5 | A wide channel wets sloped neighbours at most this much higher than its water. |
| [`RIVER_BANK_FLOW_SHARE`](../../src/sim/hydrology.ts#L65) | 0.5 | Flow on a wetted bank tile, as a fraction of its channel tile's flow. |
| [`RIVER_MAX_WIDTH`](../../src/sim/hydrology.ts#L67) | 4 | Cap of `riverWidth`. |

## Springs (`seedSprings`)

1. `featureSprings`: one great spring (discharge 6) at each carved river source, one discharge-1.5 spring at the
   centre of each off-river lake. None on terrains without features (small maps, test fakes).
2. Mountain streams (discharge 1). Candidates: land tiles at least `min(5, floor(size / 6))` from the edge with average
   height ≥ 3.0, sorted highest first (rng breaks ties). Count `clamp(round(size / 20), 2, 4)` (3 on a 64 map), minus
   one per great river (at least 1). Each is at least `max(8, floor(size / 5))` tiles from every other spring.
   Flat or low maps may get fewer or none.

## Routing (`recomputeHydrology`)

1. **Priority flood** (Barnes et al. 2014) over tile average heights, seeded from every sea tile and the map border.
   It gives each tile a *filled* height (where water would pool before spilling: the ground, or a basin's spill height)
   and a *receiver*, the neighbour it drains to, whose filled height is never higher. Flats drain breadth-first toward
   their exit. Equal heights pop in push order, so the result is deterministic.
2. **Trace** each spring along receivers, adding its discharge to `flow`. A tile whose filled height is above its
   ground is in a lake: the 8-connected tiles at that same filled level. The lake gets the spring's discharge once,
   and the trace continues at the lake's spill tile. The trace stops at the sea or the map border.
3. **Delta split.** When a trace reaches a great river's delta apex (or a tile next to it), its flow splits evenly into
   the carved mouths whose tiles still run downhill to the sea. If the player has raised every mouth, the river keeps
   its receiver chain instead.
4. **Lakes**: every lake tile gets `flow` = total inflow, `flowDir` −1, `waterSurface` = spill level.
5. **Wide channels.** A channel tile with `riverWidth(flow) > 2` also wets neighbours whose centres are closer than
   `riverWidth / 2` (orthogonal from flow 4, diagonal from about flow 5). A neighbour is wetted only if it is sloped
   (not `isFlat`), its average height is at most 0.5 above the channel's water, and its lowest corner is under it. It
   gets half the channel's flow, `flowDir` pointing to the channel tile, and the channel's surface. Flat tiles stay
   dry, so valley floors remain buildable.
6. **Moisture**: water tiles 0.65, river tiles 1.0, otherwise `clamp(0.38 − h × 0.032, 0.08, 0.42)`, at least 0.44
   next to the sea, at least 0.92 on swamps. Then five passes where each tile takes the max of itself and
   `0.8 ×` each orthogonal neighbour, so river banks and lake shores are fertile.
7. **Bridges**: `validateBridges` clears spans whose river can no longer hold them or that lost a dry bank
   ([validation](bridges-and-pathfinding.md#validation)). It runs right after routing, before moisture.
8. `hydroVersion++`.

`waterSurface`: channel tiles = their filled height (the tile's average ground height), lake tiles = spill level,
wetted banks = their channel's surface, delta mouths = their filled height. Following `flowDir` it never rises.

It runs from [`initEcology`](../../src/sim/ecology.ts#L74) and after terrain-changing actions, at most once per tick
([actions](actions.md)). It does not run on its own every tick. The routing grids are reused between calls (one scratch set per
map size), so a recompute doesn't allocate full-map arrays.

### Flow to width (for renderers)

`riverWidth(flow) = clamp(0.6 + 0.5 × (flow − 1), 0.6, 4)` tiles; 0 when dry. A stream (flow 1) is 0.6 tiles wide, a
great river (6) 3.1, flow 8 or more (after tributaries join) 4. Draw the ribbon along channel tiles (the ones with the
largest flow across the section). Wetted bank tiles carry half their channel's flow and point at it, so they lie
inside the ribbon. Lakes (`flowDir` −1) are flat sheets at `waterSurface`.

### Player edits

- Raising a wall of tiles across a valley makes the ground upstream a basin: it fills to the wall's height (a lake),
  and the river continues from the lowest point of the wall.
- Lowering a tile next to a river makes a hollow that fills to the river's level (a pond), or opens a new path if it
  leads lower.
- Tests: `tests/rivers.test.ts` (damming, lowering, monotonic surfaces, flat lakes, widths, determinism, playable map)
  and `tests/ecology.test.ts`.

### Walkability

Since #47, freshwater blocks walkers: lakes always, flowing water at `flow ≥ PACING.riverBlockFlow` (1.5) unless bridged,
and shallower streams are fords. Sea tiles block as before and drown a walker standing on one. Details, bridges and the
pathfinding flow field are on [water barriers, bridges and pathfinding](bridges-and-pathfinding.md).

Hydrology changes also reach houses: `removeInvalidHouses` destroys any house whose tile becomes a river or lake tile
([people and houses](people-and-houses.md#steppeopleworld-rng-in-order)).

## What to change

| Goal | Where |
|---|---|
| Bigger/smaller great rivers | `GREAT_RIVER_DISCHARGE`; the valleys themselves are in [terrain](terrain.md#great-rivers-and-lakes). |
| Wider/narrower wet footprint | `riverWidth` formula, `RIVER_BANK_TOLERANCE`. |
| More/fewer streams | `seedSprings`: `target`, `minDist`, the 3.0 height threshold. |
| Fertility spread | Diffusion factor 0.8 and pass count 5; base moisture formula. |
| Fertility effect on growth | `fertilityMultiplier` breakpoints. |
| Which rivers block walkers | `PACING.riverBlockFlow` ([pacing](pacing.md#rivers-and-bridges)). |
