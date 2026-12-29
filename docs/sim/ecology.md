# Ecology (`src/sim/ecology.ts`)

**Purpose.** Living woodland (regrowth, clearing, a timber bonus for upgrades) and dirt roads worn by walkers
(faster travel, slow decay). Pure and deterministic. Rivers and moisture are in [hydrology](hydrology.md).

## Constants

| Symbol | Value | Meaning |
|---|---|---|
| [`ECO_PERIOD`](../../src/sim/ecology.ts#L9) | 20 ticks (2 s) | `tickWorld` runs `stepEcology` when `tick % 20 === 0`. |
| [`ROAD_THRESHOLD`](../../src/sim/ecology.ts#L11) | 55 (of 255) | Road wear at which a tile counts as a road: walker step period ×0.75, +0.35 step score, no forest growth. |
| [`FOREST_THRESHOLD`](../../src/sim/ecology.ts#L13) | 95 (of 255) | Forest density at which a tile counts as woodland for the timber bonus. |

## Data (in `world.ecology`)

- `roads: Uint8Array` 0..255 per tile.
- `forest: Uint8Array` 0..255 per tile.
- `ecoVersion`: render rebuilds vegetation, rivers and the ground splat when it changes. The contract comment in
  [`WorldEcology`](../../src/sim/types.ts#L77) says it must bump only on visible band changes. At commit `9f45868`,
  `stepEcology` bumps it whenever anything changed, including one-unit road decay, so in practice it bumps on most
  ecology steps. `ecology.ts` is being edited in parallel; check the current code before relying on either behaviour.

## Functions

| Symbol | Signature | What it does |
|---|---|---|
| [`initEcology`](../../src/sim/ecology.ts#L75) | `(world, rng, forestSeed = 17) => WorldEcology` | Allocates ecology, seeds springs, computes hydrology, seeds forest. Called by `createWorld` with `seed × 31 + 17`. |
| [`seedForest`](../../src/sim/ecology.ts#L86) | `(world, seed = 17)` | Noise groves on land with average height 0.7..7.8 and slope ≤ 1, not on rivers; moister tiles get more. Density 90..255. Clears radius 2 around starting walkers. |
| [`stepEcology`](../../src/sim/ecology.ts#L210) | `(world, rng)` | One ecology step (below). |
| [`clearForestAround`](../../src/sim/ecology.ts#L121) | `(eco, cx, cz, r) => boolean` | Zero forest in a Chebyshev radius. |
| [`recordRoadStep`](../../src/sim/ecology.ts#L143) | `(world, tx, tz)` | Called on each walker step: +24 wear on the tile, +3 on orthogonal neighbours, −24 forest on the tile. |
| [`isRoadTile`](../../src/sim/ecology.ts#L173) | `(world, tx, tz) => boolean` | `roads ≥ ROAD_THRESHOLD`. |
| [`timberMultiplier`](../../src/sim/ecology.ts#L183) | `(world, tx, tz) => 1..1.2` | Counts woodland tiles within 3 (7×7). `1 + min(1, count / 5) × 0.2`. Multiplies house build progress. |

## `stepEcology` in order

1. Each house clears forest within radius `1 + floor(level / 3)` (1 for tent/hut, 2 for cottage..castle).
   Swamp tiles lose their forest.
2. For each tile: water clears road and forest; roads decay by 1; river tiles lose forest.
   Saplings (0 < forest < 255, not on a road) grow by `round(4 + moisture × 8)`.
   Empty tiles with road wear < 25 next to a mature tree (≥ 160), average height 0.8..7.5 and slope ≤ 1 sprout
   (forest = 50) with chance `0.015 + moisture × 0.045`.
3. `ecoVersion++` if anything changed.

Tile edits also clear forest on the edited tile ([actions](actions.md)).

## What to change

| Goal | Where |
|---|---|
| Ecology tempo | `ECO_PERIOD`. |
| Road formation | `ROAD_THRESHOLD`, the +24/+3 wear in `recordRoadStep`, decay −1 per step. |
| Forest spread | Sprout chance, growth rate, 160 maturity threshold in `stepEcology`. |
| Timber bonus | `FOREST_THRESHOLD`, radius 3, `/ 5`, `0.2` in `timberMultiplier`. |

Tests: `tests/ecology.test.ts`.
