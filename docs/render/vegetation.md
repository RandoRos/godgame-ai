# Vegetation (`src/render/vegetation.ts`)

**Purpose.** Conifers, oaks, birches, bushes, rocks, grass tufts and flowers, scattered deterministically and drawn with
chunked instancing. Foliage sways in the vertex shader, so there is no per-frame CPU work for wind.

## Scatter: `scatterVegetation(world, emit)`

[`scatterVegetation`](../../src/render/vegetation.ts#L391) is a pure function of heights, houses, swamps and ecology. Per land tile (skipping house
and swamp tiles), using tile hashes:

| Kind | Rule |
|---|---|
| Trees (up to 2 per tile) | With ecology: probability `0.22 + forest/255 × 0.65` when forest > 15%, else 0. Without ecology: noise. None on rivers, roads (wear ≥ 45) or above average height 10.2. Conifers dominate with height (smoothstep 3..6.5), else birch or oak. Scale grows with forest maturity. |
| Bushes | Forest edges and moist banks; none on rivers or roads (wear ≥ 40), below height 8.5. |
| Rocks (up to 2) | More on steep tiles, at altitude (5..9), on the shore and in rivers. |
| Tufts / flowers | Below height 8.5, not on rivers or roads. 3–5 at the foot of a step, 2–3 on moist banks (moisture > 0.65), else a 30% chance of 1. Flowers 15% (30% on moist banks). |

Plants keep clear of houses by tier: [`CLEAR_BIG`](../../src/render/vegetation.ts#L384) `[0.75, 0.8, 0.95, 1.15, 1.35]` (trees, bushes) and
[`CLEAR_SMALL`](../../src/render/vegetation.ts#L385) `[0.35, 0.38, 0.5, 0.65, 0.8]` (rocks, grass), and off claimed prop cells ([models and props](models-and-props.md)).

## Layer: `createVegetationLayer(scene)` → [`VegetationLayer`](../../src/render/vegetation.ts#L516)

[`createVegetationLayer`](../../src/render/vegetation.ts#L540) makes one `ChunkedInstances` per kind (`veg-conifer`, `veg-oak`, ..., 16-tile chunks).

| Symbol | Value | Meaning |
|---|---|---|
| [`VEG_LOD_DISTANCE`](../../src/render/vegetation.ts#L537) | 26 | Trees and bushes switch to low-poly beyond this. |
| [`GRASS_RADIUS`](../../src/render/vegetation.ts#L538) | 34 | Tufts and flowers are hidden beyond this. |
| Wind | `windMaterial(time, 0.03, 0.004)` trees, `(0.022, 0.003)` tufts | Sway amplitudes in the vertex shader. |

Grass does not cast shadows; trees, bushes and rocks do.

The layer re-scatters when terrain changed, when houses/swamps changed (`stateChanged`), when `ecology.ecoVersion` or
`hydroVersion` changed, or when density changed.

## Settings

- `vegetationDensity` (0..1.5): below 1 keeps a stable hash-selected subset (`hash < density`); above 1 adds an extra,
  slightly offset tuft, flower or bush next to some of them.
- `grass`: tufts and flowers on/off.

## What to change

| Goal | Where |
|---|---|
| Forest density / tree line | `treeP` and the `10.2` height cut in `scatterVegetation`; sim forest in [ecology](../sim/ecology.md). |
| Conifer altitude | `sstep(3, 6.5, ...)`. |
| Draw distances | `VEG_LOD_DISTANCE`, `GRASS_RADIUS`. |
| Wind strength | Arguments to `windMaterial`. |
