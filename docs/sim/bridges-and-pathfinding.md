# Water barriers, settler bridges and flow-field pathfinding (`hydrology.ts`, `people.ts`)

**Purpose.** Since #47, freshwater blocks walkers. Lakes always block, deep rivers block unless a settler-built
wooden bridge crosses them, and shallow streams stay passable fords. Walkers that march toward a goal follow a
per-tribe breadth-first distance field, so they path around lakes and river bends and funnel over bridges.

The barrier and bridge rules live in [`hydrology.ts`](../../src/sim/hydrology.ts); construction and pathfinding live in
[`people.ts`](../../src/sim/people.ts). Tunables are in the `rivers & bridges` block of [`PACING`](../../src/sim/pacing.ts#L6).

## Which water blocks

[`isWaterBlocked`](../../src/sim/hydrology.ts#L667)`(world, tx, tz)` is the single walkability test for freshwater:

| Tile | Blocks? |
|---|---|
| Dry (`flow` 0), off the map, or no `world.ecology` | No |
| Any tile with a bridge (`ecology.bridges[i] > 0`) | No |
| Pooled water (`flowDir` −1): lakes and ponds | Yes, always |
| Flowing, `flow ≥` [`riverBlockFlow`](../../src/sim/pacing.ts#L205) (1.5) | Yes |
| Flowing, `0 < flow < 1.5` | No (a ford) |

What this means on the default map:

- A mountain stream from one spring has flow 1, so it is a ford. Where streams join, flow adds up and the river blocks.
- An off-river lake's outflow carries [`LAKE_SPRING_DISCHARGE`](../../src/sim/hydrology.ts#L61) (1.5), so it blocks.
- A great river (discharge 6) blocks, and so do its wetted bank tiles, which carry half the channel's flow (3).
- A river tile whose receiver is the map border also keeps `flowDir` −1 (see the trace in `routeWater`), so it counts
  as pooled water and blocks.

Sea tiles ([`isWaterTile`](../../src/sim/terrain.ts#L68)) are a separate rule: walkers never step onto them, and a walker
standing on one drowns. Freshwater never drowns anyone.

[`isLakeTile`](../../src/sim/hydrology.ts#L654) (`flow > 0` and `flowDir < 0`) and [`isRiverTile`](../../src/sim/hydrology.ts#L631)
(`flow > 0`) are the related tests. Walkers can't found a house on any river tile, and a house whose tile becomes a river or
lake tile is destroyed ([people and houses](people-and-houses.md#steppeopleworld-rng-in-order)).

### Stranded walkers

Fixed in #80 ([#59](https://github.com/RandoRos/godgame-ai/issues/59)). `isWaterBlocked` only limits which tile a walker
steps onto, so water can still form under a walker (an Earthquake turns a river into a lake, or a bridge washes away).
At the start of its turn in `stepPeople`, a walker standing on an `isWaterBlocked` tile moves straight to the nearest dry
tile (`nearestLand`: not sea, not a river or lake tile, no house) within
[`PACING.strandedRescueRadius`](../../src/sim/pacing.ts#L28) (3, Chebyshev), scanning rings outward. If there is none it
drowns (`walkerDied`, cause `drown`). A stranded walker no longer stays on the water for the rest of the game.

## Bridges

### Data

`WorldEcology.bridges` ([`types.ts`](../../src/sim/types.ts#L122)) is a `Uint8Array` per tile: 0 = none, 1 = east-west crossing
(along X), 2 = north-south crossing (along Z). [`createEmptyEcology`](../../src/sim/hydrology.ts#L39) allocates it, so every
game world has it. Hand-built ecologies may omit it; [`buildBridgeSpan`](../../src/sim/hydrology.ts#L759) allocates it on first use.

| Function | What it does |
|---|---|
| [`bridgeAxisAt`](../../src/sim/hydrology.ts#L641)`(world, tx, tz)` | 0, 1 or 2. |
| [`isBridgeTile`](../../src/sim/hydrology.ts#L649)`(world, tx, tz)` | `bridgeAxisAt > 0`. |
| [`canTileHoldBridge`](../../src/sim/hydrology.ts#L679)`(world, tx, tz)` | Not sea, flowing (`flow > 0`, `flowDir ≥ 0`, so not a lake) and [`tileSlope`](../../src/sim/hydrology.ts#L30) ≤ [`BRIDGE_MAX_SLOPE`](../../src/sim/hydrology.ts#L638) (1.0), so no cascades. |
| [`findBridgeSpan`](../../src/sim/hydrology.ts#L695)`(world, bx, bz, dx, dz)` | From a dry bank tile, the river tiles a bridge would cover in an orthogonal direction, or `null`. |
| [`buildBridgeSpan`](../../src/sim/hydrology.ts#L759)`(world, span, axis)` | Writes `axis` on every span tile, bumps `hydroVersion` and emits `riversUpdated`. It doesn't re-run routing. |

### Span rules (`findBridgeSpan`)

Starting at a dry, non-sea bank tile and stepping `k = 1 .. bridgeMaxSpan + 1` tiles in direction `(dx, dz)`:

- Off the map or a sea tile ends the search with `null`.
- A dry tile ends the span. It is the far bank only if the span is not empty, at least one span tile blocks
  (`flow ≥ riverBlockFlow`), and its average height differs from the last span tile by at most 1.25. Otherwise `null`.
- A flowing tile joins the span if `k ≤` [`bridgeMaxSpan`](../../src/sim/pacing.ts#L207) (3), it can hold a bridge, it isn't
  bridged yet, and its average height differs from the previous tile by at most 1.25 (first tile) or 0.85 (later tiles).
- Spacing: no existing bridge tile may lie within [`bridgeMinSpacing`](../../src/sim/pacing.ts#L209) (5, Chebyshev) of the
  span's bounding box.

A span can include shallow ford tiles, as long as one of its tiles blocks.

### Construction (`tryBuildBridge`)

[`tryBuildBridge`](../../src/sim/people.ts#L636) runs for each walker on its move turn, before `chooseStep`. If it returns true
the walker spends the turn working and doesn't move.

1. The walker must stand on a dry, non-sea tile, and its [stance goal](orders.md) must not be "hold" (pull < 0).
2. A marching walker (pull > 0) more than `attackAggroRadius` (3) tiles from its goal first checks the flow field: if
   its tile has a flow distance `d` with `0 < d ≤ Manhattan distance + 10`, a walkable route exists and it keeps walking.
3. It tries the four orthogonal neighbours in the order +X, −X, +Z, −Z. A neighbour qualifies when it is
   `isWaterBlocked`, (for marching walkers) closer to the goal by Manhattan distance, `findBridgeSpan` returns a span,
   and the far bank tile has no house. The first one wins.
4. A walker without a goal (pull 0) joins in only when `rng() < 0.35`. Marching walkers always work and draw no rng here.
5. It adds `clamp(strength, 1, 4)` to the work counter of its bank tile (capped at 255).
6. At [`bridgeBuildEffort`](../../src/sim/pacing.ts#L211) (12) the span is built (`axis` 1 for an X crossing, 2 for Z), and
   [`recordRoadStep`](../../src/sim/ecology.ts#L142) wears road on the near and far bank. The walker may step onto the
   bridge in the same turn.

Work counters are sim-private: a `Uint8Array` per ecology in a `WeakMap`, so they are not part of `WorldState`
and a cloned world starts with no progress. Progress is stored per bank tile, not per span.

A change in hydrology resets progress only where it matters (fixed in #80,
[#62](https://github.com/RandoRos/godgame-ai/issues/62)). The store keeps a snapshot of `flow`, `flowDir`, `bridges` and
the terrain heights. When `ecology.hydroVersion` changes, each bank tile with work is compared against the snapshot
within `bridgeMaxSpan + 1` (4) tiles (`bridgeSiteChanged`); only tiles whose river, bridges or terrain changed there lose
their counter, then the snapshot is refreshed. A sculpt or power elsewhere on the map keeps the progress.
[`bridgeProgress`](../../src/sim/people.ts#L624)`(world, tx, tz)` reads the progress of a bank tile in `0..1`
(`work / bridgeBuildEffort`; 0 without ecology or work).

### Validation

`validateBridges` runs inside [`recomputeHydrology`](../../src/sim/hydrology.ts#L542), right after routing:

1. Every bridge tile that can no longer hold a bridge (dried up, became a lake or sea, steepened past `BRIDGE_MAX_SLOPE`)
   clears its whole contiguous run along its axis.
2. Every remaining run longer than `bridgeMaxSpan`, or without a dry, non-sea bank at each end, is cleared.

### Bridges and settling

- A tile directly in front of either end of a bridge (west/east of an axis-1 tile, north/south of an axis-2 tile) is not a
  building site (`isBridgeApproach` in `canSettle`), so tents don't block crossings.
- A wandering walker without a goal gets +0.45 step score for moving onto a bridge tile.

## Flow-field pathfinding (`tribeFlowDist`)

[`tribeFlowDist`](../../src/sim/people.ts#L738)`(world, ix, tribe, stance, gx, gz)` returns an `Int16Array` of 4-neighbour
step distances to the goal (−1 = unreachable).

- **Sources.** The goal tile `(gx, gz)`. Under `attack` without a banner it is multi-source instead: every enemy house
  and walker tile.
- **Passable.** Every tile except sea, `isWaterBlocked` tiles, house tiles and the tribe's own swamps. Bridges are
  passable because `isWaterBlocked` is false on them. Enemy swamps are passable (walkers don't see them).
- **Cache.** Up to 8 fields per tribe (`FLOW_FIELDS_PER_TRIBE`), keyed by stance and goal tile (the multi-source Attack
  field has its own key), in a `WeakMap<WorldState, …>`. Walkers with the same goal share a field. A field is rebuilt when
  `hydroVersion` changed or it is 20 or more ticks old (`FLOW_FIELD_MAX_AGE`); a new goal takes a free slot or replaces
  the field built longest ago. Since #80 ([#60](https://github.com/RandoRos/godgame-ai/issues/60)); before, one field per
  tribe was rebuilt whenever walkers had different goals.

`chooseStep` uses the field when the walker has a goal (pull > 0), is more than `attackAggroRadius` (3) Manhattan tiles
from it, and its own tile has a positive distance. A neighbour with a smaller distance gets `+pull`; an unreachable or
farther one gets `−0.55 × pull`; equal distance adds nothing. Otherwise (close to the goal, or the goal unreachable from
here) the same weights apply to Manhattan distance, which can't see water.

**Reachability.** Since #80 ([#63](https://github.com/RandoRos/godgame-ai/issues/63)), goals are checked before walkers
head for them. `tribeRegions` labels the tiles each tribe can walk between (same passability as the flow field) with one
flood fill, rebuilt when `hydroVersion` changes or every 20 ticks; `canReach` compares the labels of the walker's tile
and the goal (or their orthogonal neighbours). Settler aggro and Defend intercepts ignore the nearest enemy when
it is unreachable, village alarms skip unreachable alarm spots, houses release pioneers only toward a reachable banner,
and Expand pioneers give up on a banner they can't reach or bridge toward ([orders](orders.md#expand)). A goal that is only
reachable by building a bridge still falls back to Manhattan steering from the bank.

The per-walker goal (`stanceGoal`) is memoised for one walker, tile and tick, keyed with `hydroVersion` too, so the settle
check, `tryBuildBridge` and `chooseStep` share one answer, and a bridge finished mid-tick still changes it. Enemy lookups
use the per-tribe [people grids](spatial-index.md#people-grids) instead of scanning every walker and house.

## Rendering

- [`rivers.ts`](../render/rivers.md#dressing-rebuild) draws one arched `bridge` prop per bridge tile (scale 0.84 when the tile
  is part of a multi-tile span, 0.92 alone), rotated by axis. The older road-crossing bridges are only placed when
  `ecology.bridges` is missing, which doesn't happen in the game.
- Walkers on a bridge tile are lifted onto the deck with an arch (`createEntityLayer` in [models](../render/models-and-props.md)).
- Hovering a bridge in the neutral cursor shows "Wooden Bridge" and its direction ([inspect tooltip](../ui/inspect-tooltip.md)).

## What to change

| Goal | Where |
|---|---|
| Which rivers block | `PACING.riverBlockFlow` (raise it to make more rivers fordable). |
| Bridge length, spacing, effort | `PACING.bridgeMaxSpan`, `bridgeMinSpacing`, `bridgeBuildEffort`. |
| Steep reaches that can hold a bridge | `BRIDGE_MAX_SLOPE`; the 1.25 / 0.85 height steps in `findBridgeSpan`. |
| How often idle settlers build | The `0.35` chance in `tryBuildBridge`. |
| Work per walker | `clamp(strength, 1, 4)` in `tryBuildBridge`. |
| Flow-field refresh | `FLOW_FIELD_MAX_AGE` (20 ticks) and `FLOW_FIELDS_PER_TRIBE` (8) in `people.ts`. |
| How far stranded walkers wade | `PACING.strandedRescueRadius`. |

Tests: `tests/bridges.test.ts` (fords versus deep rivers and lakes, marching around a lake on the flow field, building and
crossing a 2-tile bridge, `bridgeMinSpacing`, no tents on bridge approaches, spans cleared when the river dries up, bridge hover
info, bridge progress kept when the river changes far away and reset when the river, banks or nearby terrain change),
`tests/stranded.test.ts` (wading out of a new lake within `strandedRescueRadius`, drowning when there is no dry tile),
`tests/expand.test.ts` (unreachable banners and intercepts), `tests/spatial.test.ts` "people grids (#60)", and
`tests/rivers.test.ts` "both tribes start on roomy flat land outside the rivers and can walk to each other".
