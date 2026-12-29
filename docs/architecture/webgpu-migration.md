# WebGPU + TSL Migration Plan (Three.js r188+)

This document tracks the two-phase upgrade of `src/render/` from WebGL2 `onBeforeCompile` shaders to Three.js r188's `WebGPURenderer` (with built-in WebGL2 fallback) and **TSL (Three Shading Language)**.

## Phase 3A (Completed on `render-scale`)
Wins that work immediately on WebGL2 *and* carry over cleanly to WebGPU:
- **Indexed welded procedural geometry** (`propsKit.ts`): `Kit.build()` runs `mergeVertices`, cutting vertex counts ~2.5–4× and restoring post-transform vertex cache reuse across all houses, props, walkers, and animals.
- **Far LOD silhouettes for all 5 house tiers** (`models.ts`): Tier 4–5 houses drop from ~10–30k triangles to ~100–220 triangles beyond `HOUSE_LOD_DISTANCE` (40 world units) and in ocean reflections.
- **`BatchedMesh` draw-call consolidation** (`props.ts`, `propsKit.ts`): All 11 static settlement prop kinds are packed into 3 `THREE.BatchedMesh` buckets (`props-field`, `props-small`, `props-tall`) with `USE_BATCHING_COLOR` tribe tint support, collapsing 44+ chunk draw calls into 3.
- **Coarse reflection pass LOD** (`terrainMesh.ts`, `models.ts`, `vegetation.ts`, `worldView.ts`): Ocean reflections force terrain stride-5 LOD + far house/tree LODs and cull small props + VFX, cutting reflection pass triangle counts ~4–6×.
- **Screen-space contact shadows & sun-projected god rays** (`postPipeline.ts`): 6-step view-space depth contact shadows ground dynamic walkers, animals, fences, and grass without dynamic shadow-map updates; god rays project from the real 3D sun direction and fade when looking away.
- **Texel-snapped shadow frustum & stable shadow cache** (`envLight.ts`, `worldView.ts`): Shadow ortho bounds snap to texel increments, and camera-pan LOD switches no longer re-trigger 4096×4096 shadow map renders.
- **GPU capability probe** (`backend.ts`): Exposes `navigator.gpu`, `WEBGL_multi_draw`, max texture size, and MSAA capabilities via `renderStats()`.

## Phase 3B (Full `WebGPURenderer` + TSL Migration)
`WebGPURenderer` in `three@0.188.0` (`three/webgpu`) compiles TSL `NodeMaterial` graphs to WGSL (WebGPU) and GLSL (WebGL2 fallback) automatically, but does **not** run legacy `onBeforeCompile` string patches or raw GLSL `ShaderMaterial`.

Recommended module-by-module conversion order:

| Order | Current File (GLSL) | TSL / Three r188 Target | Payoff |
|---|---|---|---|
| 1 | `postPipeline.ts` (`EffectComposer`) | `THREE.PostProcessing` + `pass()`, `GTAONode`, `BloomNode`, `TRAANode`, `GodraysNode` | Native GTAO + **TRAA** (eliminates grass/roof/ocean shimmer), fused passes |
| 2 | `envLight.ts` (single 4096 shadow map) | `CSMShadowNode` (`three/addons/csm/CSMShadowNode.js`) | Crisp 3-cascade shadows on 128×128 / 256×256+ maps |
| 3 | `propsKit.ts` + `vegetation.ts` | `MeshStandardNodeMaterial` (`colorNode`, `roughnessNode`, `positionLocal` wind/walk) | Removes fragile `onBeforeCompile` string hooks |
| 4 | `terrainLook.ts` + `terrainMesh.ts` | GPU heightmap displacement + `DataArrayTexture` PBR splat + TSL normal/strata node | Constant triangle count for 64–512 maps; sub-ms edits via `texSubImage2D` |
| 5 | `ocean.ts` + `envSky.ts` + `envClouds.ts` | TSL water material + optional WebGPU compute FFT spectrum + `SSRNode` | Eliminates `FramebufferTexture` stalls on tiled GPUs |
| 6 | `instanceChunks.ts` | WebGPU compute frustum/distance culling + indirect draw buffers | 500k+ grass/trees in 1 draw call |
| 7 | `ui/brushFeedback.ts` | TSL `MeshBasicNodeMaterial` for ribbon/curtain/ring overlays | Completes 100% node-material compliance |
