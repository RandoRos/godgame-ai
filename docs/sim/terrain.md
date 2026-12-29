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
| [`createTerrain`](../../src/sim/terrain.ts#L106) | `(size = GRID_SIZE, seed = 1) => Terrain` | Generates an island and returns the `Terrain` object. |
| [`mulberry32`](../../src/sim/terrain.ts#L7) | `(seed) => () => number` | Seeded PRNG in [0, 1). The only randomness source allowed in the sim. |
| [`raiseTile`](../../src/sim/terrain.ts#L81) | `(t, tx, tz) => boolean` | Raise the tile's lowest corners by one level. |
| [`lowerTile`](../../src/sim/terrain.ts#L86) | `(t, tx, tz) => boolean` | Lower the tile's highest corners by one level. |
| [`tileCornerHeights`](../../src/sim/terrain.ts#L55) | `(t, x, z) => [h00, h10, h01, h11]` | The four corner heights. |
| [`isWaterTile`](../../src/sim/terrain.ts#L68) | `(t, x, z) => boolean` | Water when all four corners are ≤ `WATER_LEVEL`. Off-grid counts as water. |
| [`MIN_HEIGHT`](../../src/sim/terrain.ts#L3), [`MAX_HEIGHT`](../../src/sim/terrain.ts#L4) | `-4`, `12` | Height limits. |

The returned [`Terrain`](../../src/sim/types.ts#L7) has:

- `heightAt(x, z)`: rounds to the nearest vertex and clamps to the grid. For a smooth rendered height use
  [`groundY`](../../src/render/terrainMesh.ts#L217) in render.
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

## Tile edits

[`raiseTile`](../../src/sim/terrain.ts#L81) picks every corner at the tile's minimum height, then calls `t.raise` on each.
Corners are chosen before editing, and a corner already moved by propagation from an earlier corner is skipped,
so a flat tile rises as one block and a sloped tile levels upward. `lowerTile` mirrors this with the maximum.
Both return `false` for non-integer or off-grid tiles, and `true` otherwise, even if `MAX_HEIGHT`/`MIN_HEIGHT` stopped the edit.

The player and AI never call these directly; they queue `raise`/`lower` actions ([actions](actions.md)).

## How it connects

- [actions.ts](actions.md) applies queued `raise`/`lower` via `raiseTile`/`lowerTile` and recomputes hydrology.
- [powers.ts](powers.md) uses `t.raise`/`t.lower` per vertex for Earthquake and Flood.
- [people.ts](people-and-houses.md) uses `isFlat` and `isWaterTile` for settling, drowning and evictions.
- Render rebuilds the mesh from `heights` ([render/terrain](../render/terrain.md)).

## What to change

| Goal | Where |
|---|---|
| Height range | `MIN_HEIGHT`, `MAX_HEIGHT`. Render colours and vegetation thresholds assume roughly this range. |
| Island shape | Constants in the `createTerrain` loop (`1.2`, `1.1`, `0.35`, `× 8`, `scale`). |
| Map size | `GRID_SIZE` in types.ts (contract file), or pass `size` to `createTerrain` in `main.ts`. |
| Map seed | `seed` argument of `createTerrain` in `main.ts`. |

Tests: `tests/terrain.test.ts`, `tests/tileEdit.test.ts`.
