# Hydrology (`src/sim/hydrology.ts`)

**Purpose.** Highland springs, rivers that flow downhill, small highland pools, and soil moisture.
Moisture makes houses grow faster ([`fertilityMultiplier`](../../src/sim/hydrology.ts#L277)), and river tiles block settling.
Pure and deterministic.

## Data

Stored in `world.ecology` ([`WorldEcology`](../../src/sim/types.ts#L77)), arrays of `size × size` tiles, index `z * size + x`:

| Field | Type | Meaning |
|---|---|---|
| `springs` | `Spring[]` | Spring tiles. |
| `flow` | `Float32Array` | Water discharge per tile (0 = dry). |
| `flowDir` | `Int8Array` | Downstream direction 0..7 into [`FLOW_DIRS`](../../src/sim/hydrology.ts#L8), or −1. |
| `moisture` | `Float32Array` | Soil moisture/fertility in [0, 1]. |
| `hydroVersion` | number | Bumped on every recompute. Render rebuilds rivers and vegetation when it changes. |

## Exports

| Symbol | Signature | What it does |
|---|---|---|
| [`createEmptyEcology`](../../src/sim/hydrology.ts#L37) | `(size) => WorldEcology` | Zeroed arrays, `flowDir` −1. |
| [`seedSprings`](../../src/sim/hydrology.ts#L58) | `(terrain, rng) => Spring[]` | Picks springs (rules below). |
| [`recomputeHydrology`](../../src/sim/hydrology.ts#L147) | `(world, emit = false)` | Re-traces rivers and moisture; emits `riversUpdated` if `emit`. |
| [`fertilityMultiplier`](../../src/sim/hydrology.ts#L277) | `(world, tx, tz) => number` | 0.85 at moisture 0, 1.0 at 0.35, up to 1.35 at 1.0. Multiplies house growth. 1 without ecology. |
| [`isRiverTile`](../../src/sim/hydrology.ts#L288) | `(world, tx, tz) => boolean` | `flow > 0`. Walkers can't settle on river tiles. |
| [`tileAvgHeight`](../../src/sim/hydrology.ts#L20), [`tileSlope`](../../src/sim/hydrology.ts#L28) | `(terrain, tx, tz) => number` | Average of the 4 corners; max − min. |
| [`FLOW_DIRS`](../../src/sim/hydrology.ts#L8) | 8 × `[dx, dz, dist]` | Clockwise from +X. |

## Springs (`seedSprings`)

Candidates: land tiles at least `min(5, floor(size / 6))` from the edge with average height ≥ 3.0, sorted highest first
(rng breaks ties). Target count `clamp(round(size / 20), 2, 4)` (3 on a 64 map), at least `max(8, floor(size / 5))`
tiles apart. Flat or low maps may get fewer or none.

## Rivers and moisture (`recomputeHydrology`)

1. From each spring, walk up to `size × 3` steps. Each visited tile gets `flow += 1`. The next tile is the steepest
   descent (`dh / dist`, plus 0.35 if it already has flow so streams merge). If nothing is lower, a bounded BFS
   (radius 6) looks for a spill direction across flat ground. If still trapped, the tile becomes a pool (`flow += 1.2`).
   The walk stops when it reaches a water tile.
2. Base moisture: water tiles 0.65, river tiles 1.0, otherwise `clamp(0.38 − h × 0.032, 0.08, 0.42)`, at least 0.44
   next to the sea, at least 0.92 on swamps.
3. Five diffusion passes: each tile takes the max of itself and `0.8 ×` each orthogonal neighbour.
4. `hydroVersion++`.

It runs from [`initEcology`](../../src/sim/ecology.ts#L75) and after terrain-changing actions ([actions](actions.md)).
It does not run on its own every tick.

## What to change

| Goal | Where |
|---|---|
| More/fewer rivers | `target` and `minDist` in `seedSprings`; the 3.0 height threshold. |
| River meandering/merging | `mergeBonus` 0.35, spill radius 6. |
| Fertility spread | Diffusion factor 0.8 and pass count 5; base moisture formula. |
| Fertility effect on growth | `fertilityMultiplier` breakpoints. |

Tests: `tests/ecology.test.ts`.
