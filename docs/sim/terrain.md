# Terrain (`src/sim/terrain.ts`)

**Purpose.** The height grid, map generation, the step rule, and tile-level raise/lower.

## Data model

- `heights` is a `Float32Array` of `(size + 1)²` vertex heights, row-major: index `z * (size + 1) + x`.
- Heights are integers from [`MIN_HEIGHT`](../../src/sim/terrain.ts#L3) (−4) to [`MAX_HEIGHT`](../../src/sim/terrain.ts#L4) (12).
  [`WATER_LEVEL`](../../src/sim/types.ts#L3) is 0.
- Step rule: 8-neighbour vertices differ by at most 1 level. `raise`/`lower` restore it by propagation.
- Tile `(x, z)` has corners `(x, z)`, `(x+1, z)`, `(x, z+1)`, `(x+1, z+1)`. Its centre is `(x + 0.5, z + 0.5)`.
- [`GRID_SIZE`](../../src/sim/types.ts#L2) = 64 tiles is the default map size. Code that receives a terrain should use `terrain.size`.

## Exports

| Symbol | Signature | What it does |
|---|---|---|
| [`createTerrain`](../../src/sim/terrain.ts#L259) | `(size = GRID_SIZE, seed = 1) => Terrain` | Generates an island and returns the `Terrain` object. |
| [`mulberry32`](../../src/sim/terrain.ts#L7) | `(seed) => () => number` | Seeded PRNG in [0, 1). The only randomness source allowed in the sim. |
| [`raiseTile`](../../src/sim/terrain.ts#L81) | `(t, tx, tz) => boolean` | Raise the tile's lowest corners by one level. |
| [`lowerTile`](../../src/sim/terrain.ts#L86) | `(t, tx, tz) => boolean` | Lower the tile's highest corners by one level. |
| [`tileEditFootprint`](../../src/sim/terrain.ts#L119) | `(t, tx, tz, dir, out?, outHeights?) => number[]` | Vertex indices `raiseTile` (`dir` 1) or `lowerTile` (`dir` −1) would change, propagation included, without editing; optional `outHeights` receives the simulated post-edit heights. |
| [`terrainOverHeights`](../../src/sim/terrain.ts#L212) | `(size, heights) => Terrain` | A `Terrain` over an existing height grid with the same raise/lower propagation and limits; no generation. Used for scratch copies ([projecting the queue](actions.md#projecting-the-queue)). |
| [`tileCornerHeights`](../../src/sim/terrain.ts#L55) | `(t, x, z) => [h00, h10, h01, h11]` | The four corner heights. |
| [`isWaterTile`](../../src/sim/terrain.ts#L68) | `(t, x, z) => boolean` | Water when all four corners are ≤ `WATER_LEVEL`. Off-grid counts as water. |
| [`MIN_HEIGHT`](../../src/sim/terrain.ts#L3), [`MAX_HEIGHT`](../../src/sim/terrain.ts#L4) | `-4`, `12` | Height limits. |
| [`terrainFeatures`](../../src/sim/terrain.ts#L387) | `(t) => TerrainFeatures \| undefined` | Rivers and lakes carved by `createTerrain` for this terrain object (below). `undefined` for terrains built elsewhere. |

The returned [`Terrain`](../../src/sim/types.ts#L7) has:

- `heightAt(x, z)`: rounds to the nearest vertex and clamps to the grid. For a smooth rendered height use
  [`groundY`](../../src/render/terrainMesh.ts#L218) in render.
- `raise(x, z)` / `lower(x, z)`: change one vertex by ±1 (rounded, ignored off-grid or at the height limit),
  then propagate the step rule outward.
- `isFlat(x, z)`: all four corners equal and above `WATER_LEVEL`. This is the "buildable" test.

## Map generation (`createTerrain`)

1. `rng = mulberry32(seed)` gives a noise seed.
2. For each vertex: 4-octave value-noise fBm at `scale = 4 / size`, plus a radial smoothstep falloff
   (1 at the centre, 0 at the edge): `v = (e − 0.5) × 1.2 + falloff × 1.1 − 0.35`, then `level = round(v × 8)`,
   clamped to `MIN_HEIGHT..MAX_HEIGHT`.
3. The border ring is forced to at most `WATER_LEVEL − 2` (sea).
4. `propagate` runs from every vertex to satisfy the step rule.
5. On maps of at least [`GREAT_RIVER_MIN_SIZE`](../../src/sim/terrain.ts#L315) (48) tiles: great river valleys, deltas and
   lakes are carved (next section), using the same rng. Smaller maps stay plain islands.

## Great rivers and lakes

Generation only lowers vertices, and restores the step rule after each one, so heights stay integers and the step
rule holds. `raiseTile`/`lowerTile` are unchanged. Everything is deterministic per terrain seed.

1. **Summit**: the vertex with the highest 5×5 mean height at least 20% of the map from the edge (rng jitter breaks
   ties). Below mean height 2 there are no rivers.
2. **Directions**: 24 rays from the summit, each scored by its straight run over land to the coast. Up to
   [`GREAT_RIVER_COUNT`](../../src/sim/terrain.ts#L317) (2) of the longest runs are taken, at least 120° apart, each at least
   [`GREAT_RIVER_MIN_LENGTH`](../../src/sim/terrain.ts#L324) + [`GREAT_RIVER_SOURCE_OFFSET`](../../src/sim/terrain.ts#L322) tiles.
3. **Springhead**: on the ray, at least `GREAT_RIVER_SOURCE_OFFSET` (4) tiles out, moved on to the rim of the summit
   plateau (where the ground first drops below the summit) but at most 40% of the way and leaving
   `GREAT_RIVER_MIN_LENGTH` to the coast. This keeps the flat summit buildable and gives each river its own pool.
4. **Centreline**: from the springhead to 2 tiles past the coast at 0.5-tile steps, swinging sideways by
   [`RIVER_MEANDER_AMPLITUDE`](../../src/sim/terrain.ts#L338) (2.6, ×0.8..1.2 per river) with wavelength
   [`RIVER_MEANDER_WAVELENGTH`](../../src/sim/terrain.ts#L340) (13) plus a smaller harmonic. The swing fades in over the
   first 6 tiles and out before the delta.
5. **Floor level** along the centreline: the running minimum of (original ground − [`RIVER_VALLEY_DEPTH`](../../src/sim/terrain.ts#L336) (1)),
   kept ≥ 1 (land) until 3 samples before the coast, then 0 and −1. It only steps down, so cascades form where the
   river crosses a terrace edge.
6. **Valley profile** by distance `d` from the centreline: `d ≤` [`RIVER_CHANNEL_HALF_WIDTH`](../../src/sim/terrain.ts#L330) (0.45)
   is a groove one level below the floor (river tiles are therefore sloped, never `isFlat`, and never sea);
   `d ≤` [`RIVER_FLOOR_HALF_WIDTH`](../../src/sim/terrain.ts#L332) (2.2, narrower near the source) is the flat floodplain;
   beyond, banks climb one level per [`RIVER_BANK_RUN`](../../src/sim/terrain.ts#L334) (1.2) tiles. Each vertex is lowered to at most that height.
7. **Springhead pool**: a small bowl one or two levels below the valley head; the great spring sits in it.
8. **Delta** (rivers whose run is at least 3 × [`RIVER_DELTA_LENGTH`](../../src/sim/terrain.ts#L342)): the main valley
   ends at the apex, `RIVER_DELTA_LENGTH` (6) tiles before the coast. A fan of radius 9 within
   ±([`RIVER_DELTA_SPREAD`](../../src/sim/terrain.ts#L344) + 0.3) rad is lowered to level 1 (sand bars). 2 or 3 mouths
   (60% get 3) fan out at up to ±0.55 rad: narrow grooves at level 1, dropping to sea level for the last few tiles, so
   their ends are sea inlets (estuary).
9. **River lake** ([`RIVER_LAKE`](../../src/sim/terrain.ts#L348)): on the first river with a stretch of constant floor ≥ 2
   in the middle 30..70% of its length, a bowl of radius [`LAKE_RADIUS_MIN`](../../src/sim/terrain.ts#L350)..[`LAKE_RADIUS_MAX`](../../src/sim/terrain.ts#L351)
   (2.5..3.5), carved by `carveBowl` (below). Hydrology fills it to the floor level, so it reads as a widening of the river.
10. **Off-river lakes** ([`LAKE_COUNT`](../../src/sim/terrain.ts#L346), up to 2): bowls on ground at least level 2 that
    varies by at most 2 levels, at least radius + 5 tiles from every river and mouth, and apart from other lakes.
    Sites with fewer flat tiles under the bowl are preferred (rng breaks ties), so lakes take rolling ground rather
    than building land. Each gets a small spring in hydrology, so its outflow forms a stream.

`carveBowl(cx, cz, radius, level)` (since #37): an organic basin one level deep. The effective radius varies with angle,
`radius × (1 + e1 cos(2θ + p1) + e2 sin(3θ + p2))` with `e1` 0.2..0.34, `e2` 0.12..0.22 and phases hashed from the centre, so
shores are elongated and wobbly. Vertices inside `0.78 ×` that radius (and the centre vertex) drop to `max(WATER_LEVEL + 1, level − 1)`;
a shoulder out to radius + 1.1 is lowered to `level`, so no cliff stands right at the water's edge. The springhead pool (step 7)
is separate code and still a small round pit. On the generated default map lakes can still read as near-rectangular basins
with a cliff wall ([#64](https://github.com/RandoRos/godgame-ai/issues/64)).

[`TerrainFeatures`](../../src/sim/terrain.ts#L376) records what was carved: per river the springhead tile, the
centreline, the delta apex tile and each mouth as 8-connected tiles out to sea
([`GreatRiverFeature`](../../src/sim/terrain.ts#L354)); per lake its centre, radius and whether it is on a river
([`LakeFeature`](../../src/sim/terrain.ts#L366)). It lives in a WeakMap keyed by the terrain object, outside the `Terrain`
contract, so a deserialised terrain has no features (springs already in `world.ecology` still work; only the delta split is lost).

Effect on the default 64 map (seeds 1, 2, 3, 42): about 25% fewer flat buildable tiles than before (for example 404
instead of 541 on seed 1). Valley banks cost most of it; start-site selection in
[`createWorld`](world-and-tick.md#createworldterrain-seed) compensates.

To see a map: `PRINT_MAP='1,1' pnpm vitest run tests/printMap.test.ts` (terrain seed, world seed; `;` separates
pairs; `MARK_FLAT=1` prints non-flat land as `/`).

## Tile edits

[`raiseTile`](../../src/sim/terrain.ts#L81) picks every corner at the tile's minimum height, then calls `t.raise` on each.
Corners are chosen before editing, and a corner already moved by propagation from an earlier corner is skipped,
so a flat tile rises as one block and a sloped tile levels upward. `lowerTile` mirrors this with the maximum.
Both return `false` for non-integer or off-grid tiles, and `true` otherwise, even if `MAX_HEIGHT`/`MIN_HEIGHT` stopped the edit.

[`tileEditFootprint`](../../src/sim/terrain.ts#L119) simulates the same edit on a scratch overlay (same corner choice and
step-rule propagation) and returns the row-major indices of the vertices that would change; vertices pushed away and back
are left out. The territory check ([sculpt cost](sculpt-cost-and-territory.md#propagation-and-territory)) and the rival AI's
`riskyEdit` and `flattenStep` use it. `tests/territory.test.ts` checks that it matches `raiseTile`/`lowerTile` exactly.

The player and AI never call these directly; they queue `raise`/`lower` actions ([actions](actions.md)).

## How it connects

- [actions.ts](actions.md) applies queued `raise`/`lower` via `raiseTile`/`lowerTile` and recomputes hydrology.
- [powers.ts](powers.md) uses `t.raise`/`t.lower` per vertex for Earthquake (Tsunami leaves terrain alone).
- [people.ts](people-and-houses.md) uses `isFlat` and `isWaterTile` for settling, drowning and evictions.
- Render rebuilds the mesh from `heights` ([render/terrain](../render/terrain.md)).

## What to change

| Goal | Where |
|---|---|
| Height range | `MIN_HEIGHT`, `MAX_HEIGHT`. Render colours and vegetation thresholds assume roughly this range. |
| Island shape | Constants in the `createTerrain` loop (`1.2`, `1.1`, `0.35`, `× 8`, `scale`). |
| Great rivers, valleys, deltas, lakes | The exported `GREAT_RIVER_*`, `RIVER_*` and `LAKE_*` constants above (doc comment on each). |
| Map size | `GRID_SIZE` in types.ts (contract file), or pass `size` to `createTerrain` in `main.ts`. |
| Map seed | `seed` argument of `createTerrain` in `main.ts`. |

Tests: `tests/terrain.test.ts`, `tests/tileEdit.test.ts`, `tests/rivers.test.ts`.
