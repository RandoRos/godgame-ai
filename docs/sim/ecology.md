# Ecology (`src/sim/ecology.ts`)

**Purpose.** Living woodland (regrowth, clearing, a timber bonus for upgrades) and dirt roads worn by walkers
(faster travel, slow decay). Pure and deterministic. Rivers and moisture are in [hydrology](hydrology.md).

## Constants

| Symbol | Value | Meaning |
|---|---|---|
| [`ECO_PERIOD`](../../src/sim/ecology.ts#L9) | 20 ticks (2 s) | `tickWorld` runs `stepEcology` when `tick % 20 === 0`. |
| [`ROAD_CLEAR_THRESHOLD`](../../src/sim/ecology.ts#L11) | 32 (of 255) | First visible footpath band (`roads >> 5 ≥ 1`). Not used by the sim; vegetation clears bushes and grass tufts from here ([vegetation](../render/vegetation.md)). |
| [`ROAD_THRESHOLD`](../../src/sim/ecology.ts#L13) | 55 (of 255) | Road wear at which a tile counts as a road: walker step period ×0.75, +0.35 step score, no forest growth. Vegetation also clears trees from here. |
| [`FOREST_TREE_THRESHOLD`](../../src/sim/ecology.ts#L15) | 32 (of 255) | First visible woodland band (`forest >> 5 ≥ 1`). Not used by the sim; vegetation grows trees from here. |
| [`FOREST_THRESHOLD`](../../src/sim/ecology.ts#L17) | 95 (of 255) | Forest density at which a tile counts as woodland for the timber bonus. |
| [`ECO_PUBLISH_PERIOD`](../../src/sim/ecology.ts#L26) | 60 ticks (6 s) | Visible forest/road changes are published (one `ecoVersion` bump) only when `tick % 60 === 0`. A multiple of `ECO_PERIOD`. |

## Data (in `world.ecology`)

- `roads: Uint8Array` 0..255 per tile.
- `forest: Uint8Array` 0..255 per tile.
- `ecoVersion`: renderers compare it to decide when to re-read `roads`/`forest` (vegetation re-scatter, ground splat road
  channel). It bumps only for **visible** changes, as the [`WorldEcology`](../../src/sim/types.ts#L155) contract says:
  - a forest change is visible when [`forestBandChanged`](../../src/sim/ecology.ts#L43)`(prev, next)`: the band `forest >> 5`
    changes (steps of 32), or the tile goes from 0 to non-zero or back;
  - a road change is visible when [`roadBandChanged`](../../src/sim/ecology.ts#L51)`(prev, next)`: the band `roads >> 5`
    changes, or the value crosses `ROAD_THRESHOLD`.

  One-unit road decay or sapling growth inside a band changes the arrays but not `ecoVersion`.
- `ecoPending?: boolean`: set by [`markEcoVisible`](../../src/sim/ecology.ts#L29) when a visible change is waiting to be
  published; cleared by [`bumpEcoVersion`](../../src/sim/ecology.ts#L34). Render bookkeeping only. `undefined` counts as
  pending (cloned or hand-built ecologies publish at the next boundary; the worst case is one extra bump).

### Publishing cadence

| Source of the change | When `ecoVersion` bumps |
|---|---|
| Walker steps ([`recordRoadStep`](../../src/sim/ecology.ts#L142): road wear, trampled forest) | Marked pending; published at the next `stepEcology` on a `tick % ECO_PUBLISH_PERIOD === 0` boundary. |
| `stepEcology` (house yards, swamps, water and river clearing, road decay, forest growth and sprouting) | Same: marked pending, published at the next 60-tick boundary. |
| Terrain edit (`raise`/`lower`) that clears forest on the edited tile ([actions](actions.md)) | Immediately ([`bumpEcoVersion`](../../src/sim/ecology.ts#L34)), which also publishes anything pending. |
| [`seedForest`](../../src/sim/ecology.ts#L85) | Immediately. |

So slow ecology causes at most one bump per 60 ticks, which is 100 per 10-minute game. A visible change can reach the
renderer up to 59 ticks (about 6 s at 1×) after it happened. `hydroVersion` is separate and bumps on every hydrology
recompute ([hydrology](hydrology.md)).

## Functions

| Symbol | Signature | What it does |
|---|---|---|
| [`initEcology`](../../src/sim/ecology.ts#L74) | `(world, rng, forestSeed = 17) => WorldEcology` | Allocates ecology, seeds springs (great rivers, lakes, streams), computes hydrology, seeds forest (never on river, bank or lake tiles). Called by `createWorld` with `seed × 31 + 17`. |
| [`seedForest`](../../src/sim/ecology.ts#L85) | `(world, seed = 17)` | Noise groves on land with average height 0.7..7.8 and slope ≤ 1, not on rivers; moister tiles get more. Density 90..255. Clears radius 2 around starting walkers. |
| [`stepEcology`](../../src/sim/ecology.ts#L209) | `(world, rng)` | One ecology step (below). |
| [`forestBandChanged`](../../src/sim/ecology.ts#L43), [`roadBandChanged`](../../src/sim/ecology.ts#L51) | `(prev, next) => boolean` | Visibility tests for a forest or road value change (above). |
| [`markEcoVisible`](../../src/sim/ecology.ts#L29) | `(eco)` | Sets `ecoPending`. |
| [`bumpEcoVersion`](../../src/sim/ecology.ts#L34) | `(eco)` | `ecoVersion++`, clears `ecoPending`. |
| [`clearForestAround`](../../src/sim/ecology.ts#L120) | `(eco, cx, cz, r) => boolean` | Zero forest in a Chebyshev radius. |
| [`recordRoadStep`](../../src/sim/ecology.ts#L142) | `(world, tx, tz)` | Called on each walker step: +24 wear on the tile, +3 on orthogonal neighbours (capped at 255), −24 forest on the tile. Marks pending if any of those changes is visible. |
| [`isRoadTile`](../../src/sim/ecology.ts#L172) | `(world, tx, tz) => boolean` | `roads ≥ ROAD_THRESHOLD`. |
| [`timberMultiplier`](../../src/sim/ecology.ts#L182) | `(world, tx, tz) => 1..1.2` | Counts woodland tiles within 3 (7×7). `1 + min(1, count / 5) × 0.2`. Multiplies house build progress. |

## `stepEcology` in order

1. Each house clears forest within radius `1 + floor(level / 3)` (1 for tent/hut, 2 for cottage..castle).
   Swamp tiles lose their forest.
2. For each tile: water clears road and forest; roads decay by 1; river tiles lose forest.
   Saplings (0 < forest < 255, not on a road) grow by `round(4 + moisture × 8)`.
   Empty tiles with road wear < 25 next to a mature tree (≥ 160), average height 0.8..7.5 and slope ≤ 1 sprout
   (forest = 50) with chance `0.015 + moisture × 0.045`.
   Only band crossings (`forestBandChanged` / `roadBandChanged`) and clearings count as visible changes.
3. If anything visible changed, mark pending. Then, if `world.tick % ECO_PUBLISH_PERIOD === 0` and `ecoPending !== false`,
   bump `ecoVersion`.

Tile edits also clear forest on the edited tile ([actions](actions.md)).

## What to change

| Goal | Where |
|---|---|
| Ecology tempo | `ECO_PERIOD`. |
| How soon forest/road changes show in the renderer | `ECO_PUBLISH_PERIOD` (keep it a multiple of `ECO_PERIOD`, since the publish check runs inside `stepEcology`). Lower = more renderer re-scatters. |
| What counts as a visible change | `forestBandChanged`, `roadBandChanged` (the `>> 5` bands). The renderer's own thresholds are listed under Known limitations. |
| Road formation | `ROAD_THRESHOLD`, the +24/+3 wear in `recordRoadStep`, decay −1 per step. |
| Forest spread | Sprout chance, growth rate, 160 maturity threshold in `stepEcology`. |
| Timber bonus | `FOREST_THRESHOLD`, radius 3, `/ 5`, `0.2` in `timberMultiplier`. |

## Known limitations

- Ecology changes reach the renderer up to `ECO_PUBLISH_PERIOD` ticks (6 s at 1×) late, except forest cleared by a terrain edit.
- The renderer reads thresholds that are not sim bands: vegetation grows trees above forest density 0.15 × 255 ≈ 38 and drops
  bushes and trees at road wear 40 and 45 ([`vegetationTileSignatures`](../../src/render/vegetation.ts#L614)). Crossing 38, 40 or 45
  is not a band crossing (bands change at multiples of 32, roads also at 55), so it does not bump `ecoVersion` by itself. The
  change shows the next time something else bumps it.

Tests: `tests/ecology.test.ts` (band classification, publish cadence, bump count over a 10-minute game with byte-identical
`forest`/`roads`).
