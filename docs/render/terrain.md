# Terrain rendering (`terrainMesh.ts`, `terrainLook.ts`, `texturesTerrain.ts`, `terrainPhoto.ts`, `heightField.ts`)

**Purpose.** Turn the sim's integer vertex heights into the terraced, cliffed, grass-topped surface from the art
direction, and give other layers an exact ground height.

## Mesh: `terrainMesh.ts`

Each tile is a bicubic Hermite patch through its four corner heights (gradients from central differences; vertices
touching a fully flat tile get zero gradient, so `isFlat` tiles stay exactly flat). The patch is then reshaped by a
steep step profile (`terraceAt`) so every one-level step reads as a cliff, with noise wobbling the contour.
At the waterline step the profile blends toward a soft ramp in places, which makes beaches; underwater steps are half-soft.

| Symbol | Value / signature | Meaning |
|---|---|---|
| [`TERRAIN_SUB`](../../src/render/terrainMesh.ts#L19) | 10 | Each tile is subdivided 10×10 in the mesh. |
| [`TERRAIN_CHUNK`](../../src/render/terrainMesh.ts#L223) | 8 | Tiles per chunk side. Each chunk is its own mesh (frustum culled, LOD per chunk). |
| [`LOD_STEPS`](../../src/render/terrainMesh.ts#L225) | `[1, 2, 5, 10]` | Vertex strides per LOD. Coarse chunks add border "curtains" so there are no cracks. |
| [`CLIFF_HALF`](../../src/render/terrainMesh.ts#L110) | 0.15 | Half-width of the cliff ramp in level space. Smaller = steeper cliffs. |
| [`groundY`](../../src/render/terrainMesh.ts#L218) | `(terrain, x, z) => y` | Height of the drawn surface at a continuous point. Entities, swamps, banners, brush and camera use it. Re-exported from `worldView.ts`. |
| [`surfaceHeight`](../../src/render/terrainMesh.ts#L181) | `(heights, size, x, z)` | Same, from a raw height array. |
| [`sampleSurfaceGrid`](../../src/render/terrainMesh.ts#L194) | | Samples the surface on a regular grid (used by the height field). |
| [`createTerrainRenderer`](../../src/render/terrainMesh.ts#L313) | `(makeMaterial) => TerrainRenderer` | Builds the chunked mesh. |

[`TerrainRenderer`](../../src/render/terrainMesh.ts#L230) methods: `update(terrain)` rebuilds only changed rows and returns true if anything
changed; `updateLod(camera, viewHeightPx, maxPixelError)` picks the coarsest LOD whose projected error stays under the target;
`setForceLod(lod | null)` (used for the reflection pass); `setHouses` and `setEcology` fill the `uSettle` texture
(one RGBA8 texel per tile: R trampled ground around houses, G moisture, B road wear, A river-bank wetness); `lodStats()`.

`setEcology` writes only the channels whose source changed, through [`writeEcologySplat`](../../src/render/terrainMesh.ts#L274):
G and A when `hydroVersion` changed, B when `ecoVersion` changed. The texture is flagged for upload only if a byte actually
changed. three r188's WebGPU backend ignores `Texture.updateRanges`, so a changed texture is uploaded whole (16 KB at 64×64).
Road wear on the ground therefore updates on the sim's `ecoVersion` cadence, up to 6 s late
([ecology](../sim/ecology.md#publishing-cadence)). Tests: `tests/renderPerf.test.ts` "ground splat ecology channels".

## Material: `terrainLook.ts`

[`makeTerrainSurfaceMaterial`](../../src/render/terrainLook.ts#L64) returns a TSL `MeshStandardNodeMaterial` (roughness 0.9) whose
colour, normal, roughness and AO come from one evaluated struct. Layers and their weights:

- **Grass** base, tinted by moisture (emerald near rivers, warmer on dry ridges), sparse wildflowers.
- **Dirt** where `uSettle.r` (around houses) or road wear is high, and on moderate slopes.
- **Sand** below `WATER_Y + 0.45..0.7` and only on gentle slopes, so steep coasts show rock; wet darkening near the waterline.
- **Wet river banks** from `uSettle.a`.
- **Freshwater beds** from the freshwater splat `uFresh` (RGBA half float, one texel per tile, written by
  [`writeFreshSplat`](../../src/render/freshwaterField.ts#L459) on hydrology changes):

  | Channel | Meaning | Used for |
  |---|---|---|
  | R | Water surface height (absolute; dry tiles take the nearest wet surface within 2 tiles, else ground − 3) | Depth under water: pebble and silt bed tint, dark wet band just under the waterline. |
  | G | Wet mask (1 wet tile, 0 dry), filtered across tile borders | Bed outline (noisy edge near 0.5), darker soaked mud toward the edge. |
  | B | Sandbar 0..1 ([`computeSandbars`](../../src/render/freshwaterField.ts#L364)): inner bends, pool shores, delta bars and bars between braided mouths | Pale sand. |
  | A | Flow / 12, clamped to 1 | More pebbles on fast reaches, silt in slow water. |
- **Rock / strata** on cliffs (`slope` 0.36..0.56): triplanar rock texture plus procedural sedimentary bands, streaks,
  grooves and cracks. A **grass lip** bends the normal up at the top of each step.
- **Peaks**: rocky colour above height ~8.5..10.
- **Seabed**: sand tint, then deep teal below the water.

Many thresholds are inline literals in the `surfaceEval` function. Change them there.

## Textures: `texturesTerrain.ts`

[`createTerrainTextures`](../../src/render/texturesTerrain.ts#L358) generates, once at startup and with a fixed seed, two `DataArrayTexture`s of
[`TERRAIN_TEX_SIZE`](../../src/render/texturesTerrain.ts#L12) = 512 px with one layer per [`TERRAIN_LAYERS`](../../src/render/texturesTerrain.ts#L10) entry
(`grass 0, dirt 1, sand 2, rock 3, snow 4`):

- `albedo`: sRGB colour, height in alpha (used for height-based blending),
- `detail`: normal XY, roughness, cavity/AO.

At this commit the material samples layers 0–3; the snow layer is generated but not sampled.
`readLayer(layer)` returns copies of one layer's bytes and `writeLayer(layer, albedo, detail)` overwrites it and
flags both textures for upload (mipmaps are regenerated; trilinear filtering, anisotropy 8).

## Photo layers: `terrainPhoto.ts`

The **grass** and **dirt** layers can come from the art texture sheets instead of the procedural generators
(setting `terrainPhotoTextures`, default on). Sources, prep command and sizes: [`public/textures/terrain/README.md`](../../public/textures/terrain/README.md).

- **Assets.** One albedo-only WebP per surface (`public/textures/terrain/grass.webp`, `dirt.webp`, 512², seamless,
  de-lit), made by [`scripts/textures/prepare-terrain.mjs`](../../scripts/textures/prepare-terrain.mjs).
- **Load.** `WorldView` starts [`loadPhotoLayers`](../../src/render/terrainPhoto.ts#L187) at construction; `main.ts` awaits
  `view.loadTextures(onProgress)` after the renderer stage, which drives the loading bar. Each file is fetched, decoded with
  `createImageBitmap` (no colour-space conversion, resized to the layer size) and processed in JS (~0.4–0.6 s for both on
  Apple Silicon, measured in `renderStats().terrainPhoto.loadMs`).
- **Derivation** ([`derivePhotoLayer`](../../src/render/terrainPhoto.ts#L93)): height = band-passed luminance (fine blur minus
  0.6 × broad blur, normalised on the 1–99 percentile) in albedo alpha; normal = Sobel of that height; roughness and cavity
  from height. The albedo gets a soft grade first (local contrast down, saturation and gain up; values in `PHOTO_PARAMS`)
  so it reads painterly at god-game distance instead of noisy.
- **Fallback.** A failed fetch or decode logs `[terrain] photo texture "<layer>" failed to load (...); using the procedural layer`
  and keeps the procedural bytes. Loading never rejects.
- **Toggle.** Photo and procedural bytes are both kept in CPU memory (2 layers × 2 textures × 1 MB per set, about 8 MB for both sets; GPU memory is unchanged), so the setting swaps
  live via `writeLayer`; the material rebuilds its node graph once (`setPhotoLayers`), which is a short shader-compile hitch.
- **Anti-tiling** (`sampleAT` in terrainLook.ts, after Quilez's "texture variation"): a low-frequency noise picks one of 8
  variants per patch; each variant is rotated (golden-angle steps) and offset; the two nearest variants are blended with a
  height-aware smoothstep, and the tangent normal is rotated back. Gradients come from `dFdx/dFdy` of the unrotated UV
  (`.grad()`), so mip selection has no seams. Same fetch count as the procedural `sample2` (2 albedo + 2 detail);
  GPU scene-pass delta at `perf=1` is inside run-to-run noise (±0.5 ms).
- **Tint.** The photo grass takes only the relative variation of the moisture/meadow tint (the procedural grass is
  authored dark and relies on the tint); photo dirt gets a light warm tint. Scales: `PHOTO_SCALE` in terrainLook.ts
  (repeats per tile).

## Height field: `heightField.ts`

[`createHeightField`](../../src/render/heightField.ts#L40) keeps a half-float RG texture at [`HF_RES`](../../src/render/heightField.ts#L5) = 4 texels per tile:
R = surface height (light blur), G = wide blur of `max(height, water − 2)` (a "coast proximity" field).
The ocean uses it for depth colour, surf bands and shore foam.

## What to change

| Goal | Where |
|---|---|
| Cliff steepness | `CLIFF_HALF` in terrainMesh.ts (keep below 0.5). |
| Beach vs. cliff coast mix | `cliffness()` noise thresholds (`0.42`, `0.16`). |
| Mesh density | `TERRAIN_SUB` (must stay divisible by every `LOD_STEPS` entry). |
| LOD aggressiveness | `TERRAIN_PIXEL_ERROR` in worldView.ts. |
| Colours / layer blends | `surfaceEval` in terrainLook.ts, layer generators in texturesTerrain.ts. |
| Photo grass/dirt look | `PHOTO_PARAMS` (grade, normal strength) in terrainPhoto.ts, `PHOTO_SCALE` in terrainLook.ts, crops in the prep script. |

Tests: `tests/terrainSurface.test.ts`, `tests/renderLod.test.ts`, `tests/terrainPhoto.test.ts`.
