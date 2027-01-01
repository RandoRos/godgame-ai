# Vegetation (`src/render/vegetation.ts`)

**Purpose.** Conifers, oaks, birches, bushes, rocks, grass tufts and flowers, scattered deterministically and drawn with
chunked instancing. Foliage sways in the vertex shader, so there is no per-frame CPU work for wind.

## Scatter: `scatterVegetation(world, emit, region?, layout?)`

[`scatterVegetation`](../../src/render/vegetation.ts#L409) is a pure function of heights, houses, swamps and ecology. `region` (a
[`TileRect`](../../src/render/vegetation.ts#L400) `[x0, x1) × [z0, z1)`) limits it to those tiles with the same placements a full scatter
makes there; `layout` reuses a precomputed `layoutSettlements(world)`. Per land tile (skipping house and swamp tiles), using tile hashes:

| Kind | Rule |
|---|---|
| Trees (up to 2 per tile) | With ecology: probability `0.22 + forest/255 × 0.65` when the raw forest byte is ≥ [`FOREST_TREE_MIN_RAW`](../../src/render/vegetation.ts#L397) (= the sim's [`FOREST_TREE_THRESHOLD`](../../src/sim/ecology.ts#L15), 32, the first visible band `forest >> 5 ≥ 1`), else 0. Without ecology: noise. None on rivers, roads (wear ≥ [`ROAD_THRESHOLD`](../../src/sim/ecology.ts#L13), 55) or above average height 10.2. Conifers dominate with height (smoothstep 3..6.5), else birch or oak. Scale grows with forest maturity. |
| Bushes | Forest edges and moist banks; none on rivers or footpaths (wear ≥ [`ROAD_CLEAR_THRESHOLD`](../../src/sim/ecology.ts#L11), 32), below height 8.5. |
| Rocks (up to 2) | More on steep tiles, at altitude (5..9), on the shore and in rivers. |
| Tufts / flowers | Below height 8.5, not on rivers or footpaths (wear ≥ 32). 3–5 at the foot of a step, 2–3 on moist banks (moisture > 0.65), else a 30% chance of 1. Flowers 15% (30% on moist banks). |

Plants keep clear of houses by tier: [`CLEAR_BIG`](../../src/render/vegetation.ts#L393) `[0.75, 0.8, 0.95, 1.15, 1.35]` (trees, bushes) and
[`CLEAR_SMALL`](../../src/render/vegetation.ts#L394) `[0.35, 0.38, 0.5, 0.65, 0.8]` (rocks, grass), and off claimed prop cells ([models and props](models-and-props.md)).

## Layer: `createVegetationLayer(scene)` → [`VegetationLayer`](../../src/render/vegetation.ts#L621)

[`createVegetationLayer`](../../src/render/vegetation.ts#L658) makes one `ChunkedInstances` per kind (`veg-conifer`, `veg-oak`, ..., 16-tile chunks).

| Symbol | Value | Meaning |
|---|---|---|
| [`VEG_LOD_DISTANCE`](../../src/render/vegetation.ts#L643) | 26 | Trees and bushes switch to low-poly beyond this. |
| [`GRASS_RADIUS`](../../src/render/vegetation.ts#L644) | 34 | Tufts and flowers are hidden beyond this. |
| Wind | `windMaterial(time, 0.03, 0.004)` trees, `(0.022, 0.003)` tufts | Sway amplitudes in the vertex shader. |
| Tuft normals for GTAO | `tuftMat.mrtNode = geometricNormalMRT()` | Tufts shade with up-pointing normals like the ground, but write their facet normals to the scene pass normal attachment, so GTAO doesn't turn them black ([scene normals](post-pipeline.md#scene-normals-mrt)). |

Grass does not cast shadows; trees, bushes and rocks do.

**Contact skirts (#103).** `createVegetationLayer(scene, skirtMaterial?)` also puts a round [contact-shadow skirt](contact-shadows.md)
under every conifer, oak, birch and bush (`skirts-trees`, 32-tile chunks, hidden beyond `VEG_SKIRT_DISTANCE` 140). The radius is
the kind's canopy radius × `PLANT_SKIRTS[kind][0]` × the instance scale. Records are cached per 16-tile re-scatter chunk in
`SkirtCells`; a chunk re-scatter refills its cell and rebuilds only the skirt chunks covering it. `stats()` adds `skirts`.

Wind sway runs in `positionNode`, which in three r188 runs after the instance matrix is applied. The per-plant phase therefore
reads the instance's own origin through [`instanceOrigin()`](../../src/render/propsKit.ts#L621) (column 3 of `instanceMatrix`, no extra
vertex buffer); before this every plant in a chunk swayed in lockstep.

## Incremental re-scatter

A full rebuild runs only on the first build, a map size change or a density change. Otherwise changes are applied per
16×16-tile chunk:

| Constant | Value | Meaning |
|---|---|---|
| [`VEG_CHUNK`](../../src/render/vegetation.ts#L646) | 16 tiles | Instancing chunk size and unit of re-scatter. |
| [`VEG_BUDGET_MS`](../../src/render/vegetation.ts#L648) | 1 ms | Per-`update` CPU budget for the scan plus chunk re-scatters. |
| [`VEG_SCAN_INTERVAL_MS`](../../src/render/vegetation.ts#L650) | 100 ms | Minimum time between change scans; a terrain change scans at once. |

1. `update` sets a "scan wanted" flag when terrain changed, houses/swamps changed (`stateChanged`, or the state hash without
   events), or `ecology.ecoVersion` / `hydroVersion` changed.
2. A scan computes [`vegetationTileSignatures`](../../src/render/vegetation.ts#L548): a per-tile hash of corner heights, house level,
   swamp, the tile's settlement-claim cells, and ecology (river, road wear ≥ `ROAD_CLEAR_THRESHOLD` (32) and ≥ `ROAD_THRESHOLD` (55),
   moisture in 1/64 steps, forest band `forest >> 5`). Since #37 these thresholds are the sim's own band edges, so every visible
   vegetation change coincides with an `ecoVersion` bump.
3. [`dirtyVegetationChunks`](../../src/render/vegetation.ts#L596) marks the chunk of every changed tile and the chunks its 8 neighbours fall
   in (a tile's scatter reads its neighbours).
4. Pending chunks are re-scattered nearest-to-camera first, each from its tile region plus a 1-tile border, through
   `ChunkedInstances.begin([chunk])` ([instance chunks](instance-chunks.md#partial-rebuild)). The loop stops when the next chunk
   would exceed the budget (estimated from a running average), but always runs at least one chunk per call with the full budget.

Slow forest growth inside a band does not change a signature, so a chunk picks it up the next time anything in it changes.
`stats()` adds `rescatter` `[full rebuilds, chunk re-scatters, chunks pending]`, `rescatterCpu` `[scans, mean ms, worst ms]` and
`rescatterSlow` `[updates, updates over 1.2 ms, ms per chunk]`.

Tests: `tests/renderPerf.test.ts` (chunk scatter equals the full scatter, clean chunks unchanged, dirty-chunk marking,
in-band growth ignored). `tests/renderMaterials.test.ts` checks the vertex-buffer budget of vegetation meshes.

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
| Re-scatter cost per frame | `VEG_BUDGET_MS`, `VEG_SCAN_INTERVAL_MS`. |
| Ground shadow under trees | `PLANT_SKIRTS`, `PLANT_SKIRT_SOFT` in contactShadows.ts. |

## Known limitations

- Ecology changes reach vegetation only when the sim bumps `ecoVersion`, up to 6 s after they happen
  ([ecology](../sim/ecology.md#publishing-cadence)). The tree threshold (0.15 ≈ 38/255) and road-wear cuts (40, 45) are not sim
  bands, so crossing them alone does not trigger a scan.
- Each chunk re-scatter bumps `vegetation.version`, which invalidates the shadow cache ([shadows](sky-light-shadows.md#shadow-cache)).
