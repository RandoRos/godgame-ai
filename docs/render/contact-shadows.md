# Baked contact-shadow skirts (`src/render/contactShadows.ts`)

**Purpose.** A soft dark ground decal under every house, burning shell, ruin, yard prop, tree, bush and walker (#103), so
objects look grounded on every quality preset. GTAO and screen-space contact shadows are off on Low, and on High they
work at half resolution and lose the thin dark seam where a wall meets the grass. The skirts are cheap and
independent of the post pipeline.

## How it works

One instanced, subdivided unit quad (x, z in [-1, 1]) per object, drawn through `ChunkedInstances`
([instance chunks](instance-chunks.md)):

- The **instance matrix** carries position, yaw and the footprint half extents (scale x, z).
- **`aSkirt`** (vec4) = `[strength, roundness, softness, hollow]`:
  - roundness 0 is a rounded rectangle (superellipse exponent 8); 1 is a circle.
  - softness is the fraction of the half extent taken by the outer falloff. The object's edge sits at `1 − softness`.
  - hollow 1 makes a ring: darkness also fades inward from the edge (castle courtyard, animal pens).
- **Profile:** `pow(t, 1.5)` of the normalised distance outside the edge: darkest at the object's edge, falling off faster
  than linear, times `SKIRT_GAIN` (1.3) and the global strength, clamped to 0.92.
- **Draping:** the vertex shader samples the smoothed height field (`heightField.ts`, the same texture the water uses)
  and fades vertices whose draped height leaves the object's base height (`1 − smoothstep(0.08, 0.5, |Δy|)`). Skirts
  soften on slopes and never paint a lower terrace or a cliff face. Until `setHeightField` is called, skirts lie flat.
- **Material:** `MeshBasicNodeMaterial`, black, transparent, normal alpha blending (`dst × (1 − a)`), so it only darkens.
  No depth write, polygon offset (−1, −4) plus a 0.025 lift, fog on, `renderOrder −1` (before water and smoke), no
  shadow casting. `mrtNode = overlayMRT()` keeps the ground's normal and velocity, so GTAO sees no box and TRAA no
  smear ([post pipeline](post-pipeline.md), #97).
- **Vertex buffers:** position, normal, `instanceMatrix`, `aSkirt`, previous matrix = 5 (budget 8).

One material is shared by every layer. `worldView.ts` creates it, binds the height field and passes it to
`createEntityLayer` and `createVegetationLayer`. Ocean reflections skip `skirts-*` groups.

## Layers

| Group | Owner | Chunk | Segments | Max distance | Rebuilt |
|---|---|---|---|---|---|
| `skirts-houses` | entity layer (`models.ts`) | 32 tiles | 6×6 | none | With houses, fires/ruins and props (`rebuildStaticSkirts`). |
| `skirts-walkers` | entity layer | 32 tiles | 1×1 | `WALKER_SKIRT_DISTANCE` 90 | Every frame (dynamic), at the walker's ground height, not its bob. |
| `skirts-trees` | vegetation layer | 32 tiles | 2×2 | `VEG_SKIRT_DISTANCE` 140 | With the vegetation re-scatter; see below. |

Vegetation caches skirt records per 16-tile re-scatter chunk in `SkirtCells`. A partial re-scatter clears and refills
the touched cells, then `SkirtCells.flush` rebuilds only the 32-tile skirt chunks that cover them
(`ChunkedInstances.begin(only)`), re-pushing cached records of the untouched cells in those chunks.

## Footprints

| Object | Shape | Source |
|---|---|---|
| Houses, tiers 1..5 | Rounded rectangle from the tier model's bounding box plus `HOUSE_SKIRT_PAD[tier]`; the tent is rounder (0.45); the castle is a ring. | `houseSkirtFootprint(level, box)`, cached per tribe and tier as `entities.skirtFootprints`. |
| Burning houses, ruins | The house footprint × `FIRE_SKIRT_MUL[stage]` (1, 1.1, 0.8 for stages 1..3). | `models.ts` |
| Yard props | `PROP_SKIRTS[kind]` = `[hx, hz, strength, roundness, soft, hollow]`; fields have none, the pen is a ring. | `props.placements` |
| Trees, bushes | Circle of the canopy radius × `PLANT_SKIRTS[kind][0]`, strength `PLANT_SKIRTS[kind][1]`. Rocks, tufts and flowers have none. | `vegetation.ts` |
| Walkers | Circle of `WALKER_SKIRT[0] × scale`. | `models.ts` |

Strength grows with tier: `HOUSE_SKIRT_STRENGTH = [0.62, 0.85, 0.9, 0.92, 0.9]`.

## Setting

`contactSkirts` (0..1.5, 0 hides every skirt): High/Ultra 0.7, Medium 0.8, Low 0.9. Low has no GTAO or
screen-space contact shadows, so it leans on the skirts hardest; on High the skirts stay lighter so they don't stack
with GTAO into a black blob ([settings](settings.md)).

## Cost

`preview.html?perf=1&sunT=0&q=high` on WebGPU (M3 Pro, 1280×800): +12 draw calls (235 → 247), +25.5k triangles, scene
pass +0.36 ms GPU, `cpuAvgMs` +0.08 ms. Rebuilds happen only with house, prop or vegetation rebuilds; the walker layer
refills a few hundred matrices per frame without allocation.

## What to change

| Goal | Where |
|---|---|
| Darker or lighter everywhere | `contactSkirts` setting per preset, or `SKIRT_GAIN`. |
| Per-tier house grounding | `HOUSE_SKIRT_STRENGTH`, `HOUSE_SKIRT_PAD`. |
| A new prop kind | Add it to `SkirtPropKind` and `PROP_SKIRTS`. |
| Slope fade | The `smoothstep(0.08, 0.5, …)` in `createContactShadowMaterial`. |

Tests: `tests/contactShadows.test.ts` (footprints per tier, castle ring, tent roundness, tables, material flags,
`SkirtCells` bookkeeping and partial flush, setting and spec).

## Known limitations

- The skirts are not directional. The sun-side edge is as dark as the shadow side; real cast shadows come from CSM.
- The height field is smoothed, so on a one-level terrace edge the skirt fades a little early instead of following
  the step.
- Walkers hidden beyond `WALKER_SKIRT_DISTANCE` still draw at far LOD without a blob; at that distance it would be a
  pixel or two.
