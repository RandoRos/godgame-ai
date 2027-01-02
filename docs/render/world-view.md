# World view (`src/render/worldView.ts`)

**Purpose.** The only render entry point used by `main.ts`, the previews and the UI. [`createWorldView`](../../src/render/worldView.ts#L120)
builds the renderer, scene, camera and every render layer, and returns a [`WorldView`](../../src/render/worldView.ts#L35). It reads
`WorldState` and never writes it.

## The `WorldView` interface

| Member | What it does |
|---|---|
| `scene`, `camera`, `renderer`, `sun`, `terrainMesh` | three.js objects. `terrainMesh` is the picking proxy for the UI. Camera: 50° FOV (the UI camera sets 40°), near 0.5, far 3500. |
| `ready` | Promise from `WebGPURenderer.init()`. |
| `update(world, events?, tickAlpha?)` | Sync render state. `tickAlpha` (0..1, the fraction of the next sim tick) lets effects interpolate between ticks (Tsunami). See below. |
| `render()` | Draw one frame. See below. |
| `resize()` | Re-read container size, update camera aspect, pixel ratio, ocean and post sizes. |
| `applySettings(patch)` / `getSettings()` | Merge and apply [`RenderSettings`](../../src/render/settings.ts#L7) live ([settings](settings.md)). |
| `applyLook(patch)` / `getLook()` | Merge and apply dev-only [`LookSettings`](../../src/render/look.ts#L9) colour overrides live across post, ocean and freshwater (`#83`). |
| `setQuality('low' \| 'high')` | `applySettings(PRESETS[q])`. |
| `setSunAngles(azimuth, elevation)` | `applySettings({ sunAzimuth, sunElevation })`. |
| `backend()` | `'webgpu'` or `'webgl2'` ([backend](backend.md)). |
| `warmUp(onProgress?)` | Boot-time shader warm-up (#32): temporarily shows hidden objects (banners and the swamp mesh moved to y = −100, empty instanced meshes with `count = 1`, a placeholder swamp triangle), hides meshes without geometry, runs `renderer.compileAsync(scene, camera)` with progress, then restores everything. |
| `renderStats()` | GPU caps, terrain LOD stats, vegetation/entity chunk stats (vegetation adds re-scatter counters), active post passes, shadow map size, `shadows` (`{ cascadeRenders, lastFrame, cascades }` from the [shadow cache](sky-light-shadows.md#shadow-cache)), `riverRebuilds`. |
| `dispose()` | Frees everything and removes the canvas. |

## Module-level constants

| Symbol | Value | Meaning |
|---|---|---|
| [`MAX_HOUSES`](../../src/render/worldView.ts#L86) | 2048 | House instance capacity passed to the entity layer. |
| [`MAX_WALKERS`](../../src/render/worldView.ts#L87) | 4096 | Walker instance capacity. |
| [`MAX_SWAMPS`](../../src/render/worldView.ts#L88) | 4096 | Swamps beyond this are not drawn (one console warning). |
| [`WATER_Y`](../../src/render/worldView.ts#L94) | `WATER_LEVEL + 0.2` | Water surface height, slightly above the sim water level so flat tiles at 0 read as shallow water. |
| [`FOG_DENSITY`](../../src/render/worldView.ts#L111) | 0.0024 | `FogExp2` density, multiplied by `fogDensity`. |
| [`TERRAIN_PIXEL_ERROR`](../../src/render/worldView.ts#L113) | 2 | Terrain LOD target error in drawing-buffer pixels. |
| [`SUN_AZIMUTH`](../../src/render/worldView.ts#L116), [`SUN_ELEVATION`](../../src/render/worldView.ts#L117) | 2.0 rad, 38° | Initial sun angles before settings apply (settings default: 2.0 and 0.66 rad, about 38°). |
| [`SUN_DISTANCE`](../../src/render/worldView.ts#L118) | 120 | Sun distance from its target, used to place the light. |
| [`OCEAN_KEYS`](../../src/render/worldView.ts#L84) | 8 keys | Settings forwarded to the ocean, freshwater and terrain seabed mode. |

Scene and renderer defaults set here: fog colour `(0.62, 0.7, 0.78)`; `scene.environmentIntensity` from the
`environmentIntensity` setting (default 0.55, was a fixed 0.75 before #81); `AgXToneMapping` with exposure 1.0 (setting
`exposure`, was 1.1); `renderer.dithering = true`, which the post pipeline's tone-map/sRGB output applies on both backends
against 8-bit banding in the sky, haze and water gradients.

## Layers it creates

| Layer | Factory | Page |
|---|---|---|
| Sky + IBL | `createSkyEnvironment` | [sky, light, shadows](sky-light-shadows.md) |
| Sun + hemisphere + CSM | `createSunRig` | same |
| Smoothed height texture | `createHeightField` | [terrain](terrain.md) |
| Terrain | `createTerrainRenderer` + `makeTerrainSurfaceMaterial` + `createTerrainTextures` | [terrain](terrain.md) |
| Ocean | `createOcean` (via `water.ts`) | [ocean](ocean.md) |
| Clouds | `createCloudLayer` | [sky, light, shadows](sky-light-shadows.md) |
| Houses, walkers, props | `createEntityLayer` | [models and props](models-and-props.md) |
| Vegetation | `createVegetationLayer` | [vegetation](vegetation.md) |
| Rivers + riverside props | `createRiverLayer` | [rivers](rivers.md) |
| VFX | `createEffectsLayer` | [effects](effects.md) |
| Post | `createPostPipeline` (lazy) | [post pipeline](post-pipeline.md) |

Swamps and tribe banners are drawn directly in `worldView.ts`: a vertex-coloured mesh draped over swamp tiles
(colours `#465626`, `#5e5630`, `#34502c`), and per tribe a pole, gold orb, pennant (`#2f7fff` blue / `#e03a2f` red) and a ground ring.
The rival's ring is always red (`#ff4a3a`). The player's ring is orange (`#ff9b3d`) and pulses under `attack`, green (`#58e080`)
under `settle` (an Expand banner) and blue (`#66c2ff`) under `gather` (Defend); a newly placed banner bounces.

## `update(world, events?)`

With `events` (the game path), it sets dirty flags from the event kinds:

| Event | Marks |
|---|---|
| `tileEdited`, `powerCast` (earthquake) | terrain |
| `houseBuilt/Upgraded/Downgraded/Destroyed`, `houseIgnited`, `houseBurning`, `ruinCleared` | houses (burning houses and ruins are drawn by the entity layer from `world.fires`) |
| `swampCreated`, `swampConsumed` | swamps |
| `bannerPlaced` (+ bounce), `bannerCleared`, `stanceChanged` | banners |

Then: terrain rebuild (incremental, only changed rows) if dirty; entity layer update; swamp mesh and banners if dirty;
effects for the events; terrain shader house/ecology inputs; rivers; vegetation. Vegetation and the ground splat also watch
`ecology.hydroVersion` / `ecoVersion` themselves; rivers watch `hydroVersion` and their own road/house key ([rivers](rivers.md)).
Vegetation applies changes per dirty chunk within ~1 ms per frame ([vegetation](vegetation.md#incremental-re-scatter)).
Terrain changes and banner moves mark shadow casters dirty.

Without `events` (the render preview), it hashes `terrain.heights` each frame and diffs houses and swamps instead.

## `render()`

1. Sun rig update (colour and intensity from elevation).
2. Per-chunk terrain LOD (`updateLod`, 2 px target), vegetation and entity chunk LOD/culling from the camera position.
   If chunk visibility changed, shadow casters are dirty, or `vegetation.version`, `entities.version` or `rivers.version`
   changed, it calls `rig.invalidateShadows()`; the cascades then refresh within ~250 ms, one stale cascade per frame.
3. Sky/IBL update, water and cloud uniforms (time, sun direction and colour, horizon/zenith).
4. If `reflections` is on: force coarse LODs (terrain LOD 2, low-poly houses and trees), render the ocean's planar
   reflection, restore LODs.
5. Ocean follows the camera.
6. If any post effect is needed (`needsPost`: AO, contact shadows, bloom, cloud shadows, god rays, antialias,
   saturation ≠ 1, or `vignette`, `shadowTint` or `highlightTint` above 0) render through the post pipeline; otherwise
   render the scene directly. With the default grade (vignette 0.22, tints 1) every preset uses the post pipeline.

## What to change

| Goal | Where |
|---|---|
| Fog strength baseline | `FOG_DENSITY` (the setting multiplies it). |
| Terrain detail vs. cost | `TERRAIN_PIXEL_ERROR` (lower = finer LOD, more triangles). |
| Instance caps | `MAX_HOUSES`, `MAX_WALKERS`, `MAX_SWAMPS`. |
| Banner look | Materials and geometry in the banner block of `createWorldView`. |
| Initial camera for non-game pages | `camera.position.set(32, 45, 80)`; in the game the UI camera controller overrides it. |
