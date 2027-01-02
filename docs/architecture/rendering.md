# Rendering architecture

`src/render/` draws a `WorldState` with three.js r188 `WebGPURenderer` (native WebGPU, automatic WebGL2 fallback) and
TSL node materials. It reads sim state and never writes it. [`createWorldView`](../../src/render/worldView.ts#L112) is the only entry point
that `main.ts`, the previews and the UI use.

This page is the summary. Each module has its own page under [`docs/render/`](../render/):

| Area | Files | Page |
|---|---|---|
| Renderer and backend | `worldView.ts`, `backend.ts` | [backend](../render/backend.md) |
| Orchestration | `worldView.ts` | [world view](../render/world-view.md) |
| Terrain | `terrainMesh.ts`, `terrainLook.ts`, `texturesTerrain.ts`, `heightField.ts` | [terrain](../render/terrain.md) |
| Ocean | `ocean.ts`, `oceanWaves.ts`, `oceanTextures.ts`, `waterViewport.ts`, `water.ts` | [ocean](../render/ocean.md) |
| Rivers | `rivers.ts`, `riverProps.ts` | [rivers](../render/rivers.md) |
| Sky, sun, clouds, shadows | `envSky.ts`, `envLight.ts`, `shadowCache.ts`, `envClouds.ts` | [sky, light, shadows](../render/sky-light-shadows.md) |
| Post | `postPipeline.ts`, `sceneNormals.ts` | [post pipeline](../render/post-pipeline.md) |
| Houses, villagers, props | `models.ts`, `props.ts`, `propsKit.ts` | [models and props](../render/models-and-props.md) |
| Vegetation | `vegetation.ts` | [vegetation](../render/vegetation.md) |
| Chunked instancing | `instanceChunks.ts` | [instance chunks](../render/instance-chunks.md) |
| VFX | `effects.ts` | [effects](../render/effects.md) |
| Preview and perf | `preview.ts`, `previewMain.ts`, `perfHarness.ts` | [perf harness](../render/perf-harness.md) |
| Settings | `settings.ts` | [settings and presets](../render/settings.md) |

## Frame structure

`WorldView.update(world, events)` runs once per frame. With the drained sim events it rebuilds only what changed:
terrain rows after `tileEdited` or an earthquake/flood, house and prop layout after house events, the swamp mesh after swamp
events, banners after banner/stance events. Vegetation and the ground splat also watch `ecology.hydroVersion` and `ecoVersion`
(the sim bumps `ecoVersion` at most every 6 s for slow ecology, see [ecology](../sim/ecology.md#publishing-cadence)); vegetation
re-scatters only dirty 16×16-tile chunks within ~1 ms per frame. Rivers rebuild on `hydroVersion` or when roads/houses near
water change ([rivers](../render/rivers.md)).
Walkers and animals are refilled every frame. Without events (the render preview) it hashes and diffs state instead.

`WorldView.render()` then:

1. picks a terrain LOD per 8×8-tile chunk (2 px error target) and near/far/hidden per instance chunk,
2. updates sky/IBL (re-baked only when the sun turns more than 2° and at most every 0.5 s), water and cloud uniforms,
3. renders the ocean's planar reflection with forced coarse LODs, if reflections are on,
4. renders through the TSL post pipeline (scene MRT with view normals, lit with the previous frame's GTAO → TRAA → GTAO →
   contact and cloud shadows → bloom → grade and god rays → AgX + sRGB with dithering), or straight to the canvas when no
   post effect is enabled ([post pipeline](../render/post-pipeline.md#ambient-occlusion-in-lighting)).

Shadows come from a 3-cascade `CSMShadowNode` on the sun ([sky, light, shadows](../render/sky-light-shadows.md)). Cascade maps
are cached and re-rendered only when the view leaves a 15% margin, the sun turns, or static casters change
([shadow cache](../render/sky-light-shadows.md#shadow-cache)).

## Performance techniques still in the code

- **Chunked terrain with LOD**: per-chunk index buffers for strides 1, 2, 5, 10 with crack-free curtains; flat tiles drawn as one quad.
- **Chunked instancing**: `ChunkedInstances` per kind with frustum culling, distance LOD and draw-distance culling.
- **Per-kind instanced props**: static settlement props and riverside props use one frustum-culled `InstancedMesh` per kind.
  They replaced `BatchedMesh` buckets in #32, because `BatchedMesh` expanded into many draw calls on WebGPU.
- **Far LODs** for houses (40 units), villagers (18), trees and bushes (26); grass hidden beyond 34.
- **Coarse reflection pass**: terrain LOD 2, far houses and trees, small objects and freshwater culled by name prefix.
- **Single-copy water refraction**: `ocean` and `freshwater` share one `WaterViewport` node pair (one opaque-scene copy per render pass) with explicit `.level(0)` deep-sea `If(...)` early-outs; `low` preset bypasses the copy altogether.
- **Lazy post**: the pipeline is built only when needed, and GTAO, bloom and TRAA leave the node graph when off.
- **Shadow cache**: cascade maps are reused across frames; at most one stale cascade refresh per frame.
- **Incremental vegetation**: per-chunk re-scatter from per-tile input signatures, ~1 ms per frame budget.
- **Gated rebuilds**: rivers ignore ecology changes away from water; the ground splat rewrites only changed channels.

## Historical performance notes (WebGL renderer)

The measurements below were taken before the WebGPU/TSL migration, when the renderer was `WebGLRenderer` with
`EffectComposer`, SMAA and a single 4096 shadow map. They are kept for context. The current perf harness is described in
[perf harness](../render/perf-harness.md); since #81 it times passes again with r188 `GPUTimer`, on WebGPU only.

### Measuring (old harness)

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

### Measured before/after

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

### Next steps listed at the time

- Per-tile terrain LOD. Chunk LOD rarely coarsens on a 64-tile map: the terraced cliffs have
  about 0.13 units of error at stride 2, so most chunks stay at full resolution. Per-tile strides
  with curtains only where neighbours differ would cut terrain triangles further.
- House LOD: tier 4–5 houses are 10–30k triangles each, with no far variant yet.
- Draw calls: `BatchedMesh` (multi-draw) could merge all vegetation kinds into one draw per chunk. (Later, #32 moved the props
  away from `BatchedMesh` because it expanded into many draws on WebGPU.)
- The ocean reflection pass (owned by the ocean module) re-renders the whole scene at reflection
  resolution. A layer mask for small objects (grass, walkers, props) would make it cheaper.

### What a WebGPU migration would buy (written before the migration)

See [webgpu-migration.md](webgpu-migration.md) for what has been done since.
