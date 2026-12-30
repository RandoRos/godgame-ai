# WebGPU + TSL migration (three.js r188)

Status at commit `fe6cd6e`: the renderer runs on `WebGPURenderer` from `three/webgpu` with its automatic WebGL2 fallback.
A search of `src/` finds no `onBeforeCompile`, `ShaderMaterial`, `EffectComposer` or `WebGLRenderer` left; every custom
material is a TSL node material. The current render architecture is described in [rendering.md](rendering.md) and the
pages under [`docs/render/`](../render/).

## Phase 3A (done, on `render-scale`)

Wins that worked on WebGL2 and carried over to WebGPU:

- **Indexed welded procedural geometry** (`propsKit.ts`): `Kit.build()` runs `mergeVertices`, cutting vertex counts about 2.5–4× for
  houses, props, walkers and animals.
- **Far LOD silhouettes for all 5 house tiers** (`models.ts`): beyond `HOUSE_LOD_DISTANCE` (40 units) and in ocean reflections.
- **`BatchedMesh` props** (`props.ts`): static settlement props in 3 buckets (`props-field`, `props-small`, `props-tall`) with per-instance colour.
  Replaced in #32 by one `InstancedMesh` per kind under the same group names ([models and props](../render/models-and-props.md#settlement-props-propsts)).
- **Coarse reflection pass LOD** (`terrainMesh.ts`, `models.ts`, `vegetation.ts`, `worldView.ts`): reflections force terrain LOD 2 plus far house
  and tree LODs, and skip small props and VFX.
- **Contact shadows and sun-projected god rays** (`postPipeline.ts`).
- **GPU capability probe** (`backend.ts`). At this commit it reports `backend`, `webgpuSupported` and `maxTextureSize` only
  (the earlier note also listed `WEBGL_multi_draw` and MSAA, which the current code does not report).

## Phase 3B (WebGPURenderer + TSL)

Status of the planned conversion order, checked against the code:

| Order | Area | Plan | Status at `fe6cd6e` |
|---|---|---|---|
| 1 | `postPipeline.ts` | `RenderPipeline` + `pass()`, GTAO, Bloom, TRAA nodes | Done. God rays are analytic in the grade pass, not `GodraysNode`. |
| 2 | `envLight.ts` | `CSMShadowNode` | Done: 3 cascades, practical split, fade. |
| 3 | `propsKit.ts`, `vegetation.ts` | `MeshStandardNodeMaterial` with TSL wind/walk | Done. |
| 4 | `terrainLook.ts`, `terrainMesh.ts` | GPU heightmap displacement + `DataArrayTexture` splat + TSL strata | Partly: TSL material with `DataArrayTexture` layers and strata is done; the mesh is still built on the CPU (chunked, LOD'd), not displaced on the GPU. |
| 5 | `ocean.ts`, `envSky.ts`, `envClouds.ts` | TSL water, optional compute FFT, `SSRNode` | TSL water, sky (`SkyMesh`) and clouds done. Waves are 12 Gerstner components, not FFT; reflections are planar, not SSR. |
| 6 | `instanceChunks.ts` | Compute culling + indirect draws | Not done: culling and LOD are still per chunk on the CPU. |
| 7 | `ui/brushFeedback.ts` | TSL `MeshBasicNodeMaterial` | Done. |

## Original motivation (written before the migration)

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
