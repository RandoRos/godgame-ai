# Rendering architecture

`src/render/` draws a `WorldState` with three.js (WebGL 2). It reads sim state and never writes it.
`createWorldView(container)` in `worldView.ts` is the only entry point that `main.ts` and the UI use.

## Frame structure

`WorldView.update(world)` runs once per frame and syncs render state with the sim:

- **Terrain** (`terrainMesh.ts`, `terrainLook.ts`, `texturesTerrain.ts`): each tile is a bicubic
  Hermite patch, terraced into cliffs, and sampled 10x10 per tile (`TERRAIN_SUB`) into one shared
  vertex buffer. A height edit rebuilds only the changed rows. `groundY` evaluates the same
  triangles, so entities stand exactly on the drawn surface.
- **Vegetation** (`vegetation.ts`): deterministic scatter, rebuilt only when heights, houses,
  swamps or the density setting change. Wind sway runs in the vertex shader.
- **Entities** (`models.ts`, `props.ts`, `propsKit.ts`): five house tiers per tribe, villagers,
  and settlement props (fields, pens, mills, animals). Houses and static props are rebuilt only
  when houses or terrain change; walkers and animals are refilled every frame.
- **Environment** (`envSky.ts`, `envLight.ts`, `envClouds.ts`, `water.ts`): Preetham sky with a
  PMREM bake for image-based lighting (re-baked only when the sun turns more than 2 degrees, at most
  every 0.5 s), sun plus hemisphere light, a cloud layer, and the ocean (owned by the ocean module).

`WorldView.render()` then:

1. Picks a terrain LOD per chunk and toggles the near/far/hidden state of every instanced chunk
   for the current camera.
2. Re-renders the shadow map only if something that casts shadows changed.
3. Lets the ocean render its planar reflection.
4. Renders the post chain, or renders straight to the screen when no post effect is on.

Post chain (`postPipeline.ts`):
`RenderPass -> AO + cloud shadows (half-res AO) -> Unreal bloom (quarter-res mips) -> grade + god rays + tone map + sRGB (one pass) -> SMAA`.
A disabled effect's pass is switched off (`pass.enabled = false`). If AO, bloom, cloud shadows,
god rays and SMAA are all off and saturation is 1, the composer is skipped and the scene renders
straight to the MSAA default framebuffer.

## Settings

`RenderSettings` (`settings.ts`, contract owned by the orchestrator) is applied with
`view.applySettings(partial)` and read back with `view.getSettings()`. `setQuality('low' | 'high')`
applies `PRESETS.low` / `PRESETS.high`. Every field takes effect immediately:

| Field | Effect |
|---|---|
| `renderScale` | pixel ratio = min(devicePixelRatio, 2) x renderScale; resizes composer, AO, bloom and ocean targets |
| `shadows`, `shadowMapSize` | `sun.castShadow` (three recompiles the shaders), map size and filter radius |
| `ao`, `aoIntensity` | AO sub-passes on/off; intensity scales the AO term |
| `bloom`, `bloomStrength` | bloom pass on/off; 0.35 (the default) maps to the tuned UnrealBloom strength 0.18 |
| `godRays`, `cloudShadows`, `clouds`, `antialias`, `saturation` | grade uniform, cloud-shadow composite, cloud layer visibility, SMAA pass, grade saturation |
| `vegetationDensity` | re-scatter: below 1 keeps a stable hash-selected subset; above 1 adds extra grass tufts and bushes |
| `grass`, `props` | grass tufts and flowers; fields, animals, pens, mills and other settlement props |
| `fogDensity`, `exposure` | FogExp2 density multiplier; `renderer.toneMappingExposure` |
| `sunAzimuth`, `sunElevation` | sun position; sky, IBL and fog follow through the throttled re-bake |
| ocean fields | forwarded to the ocean's `applySettings` if it has one, otherwise `setReflections` |

In the direct-render path (no post), `antialias: false` still gets the default framebuffer's MSAA,
because the WebGL context is created with `antialias: true`.

## Performance techniques

- **Chunked terrain with LOD** (`terrainMesh.ts`). The terrain is split into 8x8-tile chunk meshes
  that share the vertex buffer. Each chunk has its own index buffer that holds four LODs (vertex
  strides 1, 2, 5, 10) back to back, and `drawRange` selects one. Each chunk stores a per-LOD
  geometric error (distance to the coarse surface along its normal). Each frame the coarsest LOD
  whose projected error is at most 2 px is chosen, with 20% hysteresis. Coarse chunks add
  double-sided vertical "curtain" fans along their border through every full-resolution edge
  vertex, so there are no cracks whatever LOD the neighbour uses. Flat tiles (four equal corners)
  are exactly planar and always drawn as a single quad. In the perf scene that alone cuts the
  terrain from 819k to 474k triangles. Chunks are frustum culled with per-chunk bounds, sorted
  front to back for early-z, and the rebuild after a height edit stays incremental.
- **Chunked instancing** (`instanceChunks.ts`). Vegetation, houses, props, walkers and animals are
  split into 16- or 32-tile chunks, one `InstancedMesh` per chunk with a bounding sphere around its
  instances, so three's frustum culling works. Before, one map-wide `InstancedMesh` per kind had
  `frustumCulled = false`. Per chunk:
  - a low-poly variant takes over beyond a distance (trees and bushes beyond 26 units, villagers
    beyond 18); the variant shares the instance buffers, so switching costs nothing;
  - grass is hidden beyond 34 units and walkers and animals beyond 160 and 120 units.
  Only the used prefix of each instance buffer is uploaded (`addUpdateRange`). Houses used to
  re-upload every slot of all ten house buffers every frame. They now upload only when a house
  or the terrain changes.
- **Cached shadow map.** `shadowMap.autoUpdate = false`. The map re-renders only when the sun turns
  more than 0.25 degrees, the shadow frustum or map size changes, terrain heights change, a static
  caster layer is rebuilt, or a terrain/instance chunk switches LOD. The shadow frustum stays
  fitted to the whole map (`envLight.ts`) so that it stays cacheable; a camera-fitted frustum
  would change every frame. Grass, walkers, animals and windmill sails don't cast: they are small,
  and the moving ones would force a re-render every frame. Fields didn't cast before either.
- **Terrain shader branching** (`terrainLook.ts`). The rock/strata layer (3 triplanar samples and
  about 15 noise calls) and the dirt layer are evaluated only where their weight is above 0.001.
  The blend function returns 0 below that weight, so the output is unchanged (screenshot diff
  0.12/255 mean).
- **Post.** Grade, god rays, tone mapping and sRGB conversion run in one full-screen pass (the grade
  is spliced into three's `OutputPass`). Bloom starts its mip chain at quarter resolution. AO was
  already half resolution and god rays are analytic in the grade pass, so neither needed more work.

## Measuring

`preview.html?perf=1` (four villages, 60 houses, 240 walkers) exposes `window.__perf`
(`perfHarness.ts`). The harness wraps `renderer.render` and the shadow-map pass from outside, so
the same file measures old and new code:

- `__perf.run(frames, warmup)` reports CPU time (update and render separately), the rAF interval
  (avg/p95), draw calls and triangles per pass (main, shadow, reflection, each post pass), and
  timer-query GPU times.
- `__perf.bench(n, variants, reps)` renders `n` frames back to back without vsync, drains the GPU
  once, and reports wall ms per frame (median of `reps`). Each variant skips some passes by label,
  so a pass costs `full - variant`.

Useful query params: `q=low|medium|high|ultra` (preset), `angle`, `dist`, `height`, `x`, `z`,
`lookY` (fixed camera), `sunT` (frozen sun), `view=village`, `hide=veg,walkers`.

**Caveats.** On ANGLE/Metal (Chrome on macOS) `EXT_disjoint_timer_query_webgl2` is present but its
results are wrong: per-pass sums exceed the frame interval by 10x or more. `gl.finish()` returns
without waiting. The numbers below therefore use the no-vsync throughput benchmark, which is
reliable. The rAF interval is capped at 16.7 ms by vsync. Other agents shared the GPU during
these runs, so absolute numbers drifted by up to about 25% between runs. Before and after were
always measured back to back for each scenario; trust the ratios more than the absolute values.

## Measured before/after

Apple M3 Pro, Chrome (headless, agent-browser), 1920x1080, devicePixelRatio 1, `preview.html?perf=1`.
"before" is commit `57b4ade` with the same harness copied in. GPU-bound ms/frame is the
throughput bench (median of 5 x 40 frames); rAF and CPU come from 300 vsynced frames.

| Scenario | | GPU-bound ms/frame | rAF interval avg / p95 ms | CPU avg / p95 ms | draw calls | triangles main / shadow / reflection |
|---|---|---|---|---|---|---|
| high, overview | before | 16.68 | 19.42 / 22.0 | 1.05 / 1.3 | 127 | 3.39M / 2.44M / 3.07M |
| | after | **9.69** | 16.67 / 20.8 | 2.51 / 3.2 | 499 | 1.92M / 0 / 1.57M |
| high, village close-up | before | 15.18 | 16.71 / 19.9 | 1.10 / 1.6 | 125 | 3.39M / 2.44M / 3.07M |
| | after | **7.12** | 16.67 / 18.1 | 2.54 / 3.7 | 183 | 1.19M / 0 / 0.92M |
| high, game camera (dist 22) | before | 16.03 | 18.51 / 21.3 | 1.12 / 1.5 | 125 | 3.39M / 2.44M / 3.07M |
| | after | **8.05** | 16.67 / 16.9 | 2.46 / 3.9 | 240 | 1.56M / 0 / 1.12M |
| high, moving sun | before | 17.47 | 20.71 / 24.0 | 3.99 / 1.7 | 129 | 3.39M / 2.44M / 3.07M |
| | after | **9.81** | 16.67 / 17.8 | 2.27 / 2.9 | 688 | 1.92M / 1.18M / 1.57M |
| low, overview | before | 17.90 | 18.27 / 21.2 | 0.56 / 0.8 | 68 | 3.39M / 2.44M / 0 |
| | after | **3.98** | 16.67 / 19.7 | 2.30 / 3.2 | 242 | 1.69M / 0 / 0 |
| low, game camera | before | 10.28 | 16.67 / 18.4 | 1.96 / 2.8 | 67 | 3.39M / 2.44M / 0 |
| | after | **3.08** | 16.67 / 17.3 | 2.36 / 3.2 | 99 | 1.06M / 0 / 0 |

Per-pass cost from the same benches (ms saved by skipping the pass, high overview):

| | main pass only | shadow | reflection | AO + cloud shadows | bloom | SMAA |
|---|---|---|---|---|---|---|
| before | 8.47 | 1.47 | 2.36 | 0.74 | 1.19 | 1.17 |
| after | 4.21 | ~0 (cached) | 1.79 | 0.87 | 1.04 | 1.44 |

High goes from 15–17.5 to 7–10 ms of GPU work per frame. Low goes from 10–18 to 3–4 ms. Both
presets now hold 60 fps at 1080p, and p95 frame intervals stay at or near the vsync interval;
the p95 values above 16.7 ms are vsync misses during the runs. On a 2x display at renderScale 1
the pixel count is 4x, so fragment-bound passes (terrain shading, ocean, post) cost roughly 2.5x
more there. That case was not measured.

CPU went up from about 1 to about 2.5 ms per frame because there are more draw calls (chunks).
That fits the budget easily, and the main remaining CPU lever is listed below.

## Not done / next steps

- Per-tile terrain LOD. Chunk LOD rarely coarsens on a 64-tile map: the terraced cliffs have
  about 0.13 units of error at stride 2, so most chunks stay at full resolution. Per-tile strides
  with curtains only where neighbours differ would cut terrain triangles further.
- House LOD: tier 4–5 houses are 10–30k triangles each, with no far variant yet.
- Draw calls: `BatchedMesh` (multi-draw) could merge all vegetation kinds into one draw per chunk.
- The ocean reflection pass (owned by the ocean module) re-renders the whole scene at reflection
  resolution. A layer mask for small objects (grass, walkers, props) would make it cheaper.

## What a WebGPU migration would buy

three's `WebGPURenderer` with TSL node materials (WebGL 2 fallback built in):

- **Compute shaders**: scatter vegetation, cull instances per instance against the frustum and
  distance, and pick LOD on the GPU, writing an indirect draw buffer. That removes the CPU
  bucketing and most draw calls, and culling becomes per instance instead of per chunk.
- **Indirect and multi-draw**: one draw per material for all chunks and LODs, so CPU cost no
  longer grows with chunk count.
- **GPU terrain**: tessellate or displace terrain from a height texture in a compute pass. Edits
  become a texture update, and LOD becomes continuous (no index rebuilds, no curtains).
- **Real timestamp queries** (`timestamp-query`) for trustworthy per-pass GPU timings instead of
  the broken WebGL timer extension on Metal.
- **TSL post**: three's node-based GTAO, bloom and TRAA/FXAA (only TSL ships GTAO in r188), fused
  into fewer passes, plus storage textures for an FFT ocean or particle systems.
- **Costs**: every custom `onBeforeCompile` patch (terrain splat, wind, entity material, sky,
  water) has to be rewritten in TSL, EffectComposer passes become node post-processing, and
  testing needs a WebGPU-capable browser (`agent-browser --webgpu`).
