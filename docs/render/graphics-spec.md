> Target graphics specification for the visual upgrade epic ([#78](https://github.com/RandoRos/godgame-ai/issues/78)). It describes where we aim, not what the code does today.
> The review of each item against the current code (what exists, what to improve, where r188 differs) is in the analysis comment on that issue.

# Modern Populous — Three.js r188 (`WebGPURenderer`) Graphics Specification

This document maps Three.js **r188** (`WebGPURenderer` + TSL) rendering technologies to specific game entities. Use this alongside the concept art reference sheets to guide visual implementation and performance optimization.

---

## 1. Core Rendering Architecture

| System | Technology (r188) | Configuration & Notes |
| :--- | :--- | :--- |
| **Renderer** | `THREE.WebGPURenderer` (`three/webgpu`) | Automatically falls back to `WebGLBackend` (WebGL2). Built-in renderer-level dithering prevents banding in sky and water gradients. |
| **Post-Processing** | `THREE.RenderPipeline` + `pass(scene, camera)` | Replaces legacy `EffectComposer`. Use **MRT (Multiple Render Targets)** to output `color`, `normalView`, `depth`, and `metalness/roughness` in a single geometry pass. |
| **Tone Mapping** | `THREE.AgXToneMapping` | Prevents neon-orange clipping on high-intensity emissives (volcano lava, burning houses, blacksmith forge, golden terraforming grid). |
| **Shadows** | `THREE.PCFShadowMap` + Cascaded Shadow Maps (CSM) | `PCFShadowMap` is soft by default in `WebGPURenderer`. Use 2–3 cascades so nearby cottages/units stay crisp while distant cliffs cast clean shadows. |
| **Lighting & GI** | Directional Sun + `HemisphereLight` + `LightProbeGrid` | Warm low-angle sun (`#FFF1D6`, ~35–40°) + cool sky bounce (`#88B2E0`). Note: r188 `HemisphereLight` contributes PBR specular—keep intensity moderate if using an envMap. Use `LightProbeGrid` for localized indirect bounce. |
| **Ambient Occlusion** | `GTAONode` (`ao()`) or `SSAONode` (`ssao()`) | Pipe into `builtinAOContext` so AO only darkens indirect light. r188 includes **multi-bounce AO**—tune `aoPass.scale` / `intensity.value` if crevices look too subtle. |
| **Anti-Aliasing** | MSAA (`antialias: true`) or `smaa()` / `traa()` | `pass()` inherits renderer MSAA. If using `traa()`, set `antialias: false` on the renderer. |

---

## 2. Entity-by-Entity Graphics & Shader Mapping

### A. Terrain & Terraced Cliffs
* **Material:** `MeshStandardNodeMaterial` (TSL)
* **Surface Blending (Splatmap):**
  * Keep lush, noise-varied **meadow grass** as the base layer across settlement plateaus.
  * Blend **worn dirt and cobblestones** organically via an RGBA splatmap or vertex weights only under building footprints, farm edges, and footpaths connecting doors to bridges.
* **Cliff Stratification (Triplanar Mapping):**
  * On steep slopes (`abs(normalWorld.y) < threshold`), sample weathered stratified rock albedo/normal/roughness using **triplanar projection** in TSL so vertical cliff faces never stretch.
* **Grass Lip & Grounding:**
  * Darken the upper transition band where grass meets cliff rock to simulate an overhanging turf lip and shadow crevice.
  * Scatter `InstancedMesh` boulders and scree rocks along cliff bases and shorelines.

### B. Rivers, Springs, Ocean & Waterfalls
* **River & Ocean Material:** `MeshPhysicalNodeMaterial` (TSL)
  * **Depth-Based Tinting:** Read the scene depth texture in TSL (`terrainDepth - waterDepth`) to blend clear turquoise shallow margins into deep teal river channels and ocean water.
  * **Automatic Foam:** Drive animated shoreline foam, river-edge froth, and wake rings around bridge piers wherever depth delta is small.
  * **Reflections:** Combine `SSRNode` (`ssr()`) or a lightweight PMREM sky environment map with animated dual-scrolling normal maps.
  * **Wet Riverbanks:** In the terrain TSL shader, darken albedo and lower roughness (`0.15–0.25`) on terrain vertices within ~0.5–1.0 tile of the water surface.
* **Waterfalls & Cascades:**
  * Use curved **ribbon meshes** hugging the wet cliff rock with scrolling alpha-masked foam streaks in TSL.
  * Darken the cliff rock directly behind the waterfall for wetness.
  * Keep mist particles **tight and localized** at the plunge pool base (avoid oversized fog volumes that obscure cliff geometry).

### C. Settlement Buildings (L1 Tent $\to$ L5 Castle) & Specialty Structures
* **Material:** `MeshStandardNodeMaterial`
* **Grounding & Contact Shadows:**
  * Rely on `GTAONode` + r188 multi-bounce AO for crevices, **plus** bake a cheap soft dark contact-shadow decal quad directly into each building prefab to ground tents, cottages, and fences at minimal GPU cost.
* **LOD Crossfade:**
  * Enable `LOD.transition = true` with `lodDither` so settlements smoothly crossfade between detailed and simplified meshes when zooming the camera.
* **Emissive Details:**
  * Drive warm glowing windows, campfire embers (L1 Tent), and the **Blacksmith Forge** via `emissiveNode` so `BloomNode` (`bloom()`) picks them up selectively.
* **3-Stage Burning Destruction VFX:**
  * *Stage 1 (Ignition):* Localized TSL vertex-animated flame cards + light smoke emitter on roof corner + flickering point light.
  * *Stage 2 (Fully Engulfed):* Swap to charred/collapsing roof rafter mesh, intense `emissiveNode` glow for `BloomNode`, rising ember/smoke particle system.
  * *Stage 3 (Smoldering Ruins):* Swap to blackened ruin mesh with glowing ember cracks in `emissiveNode` and slow wispy smoke.

### D. City Walls & Fortifications (Wooden Palisades & Stone Walls)
* **Rendering:** `InstancedMesh` or `BatchedMesh` for modular wall segments, crenellations, gatehouses, and corner bastion towers.
* **Terrain Adaptation:**
  * Snap modular segments to the height grid; automatically swap to **terraced stepped wall** meshes when adjacent tiles differ in elevation.
* **Materials:**
  * Weathered timber roughness/normal maps for L1 Wooden Palisades; rough-hewn ashlar stone with mossy base blending (via world-space height or vertex color) for Stone Curtain Walls.
  * Add `emissiveNode` + `BloomNode` on corner bastion braziers.

### E. Settlers, Soldiers & Knight Hero
* **Rendering:** `InstancedMesh` (or `BatchedMesh` / GPU-skinned instancing) for L1 Settlers, L2 Footmen, and L3 Veteran Soldiers.
* **Faction Readability:**
  * Use per-instance color attributes in TSL to tint tunics, shields, and banners (Blue vs. Red) while keeping leather, wood, and steel armor materials shared.
  * r188's ambient/hemisphere specular ensures steel helmets, chainmail, and broadswords catch natural sky highlights without looking flat.
* **Knight Hero (Divine Power):**
  * `MeshStandardNodeMaterial` with high metalness/low roughness gold-trimmed plate armor, plus an animated TSL **emissive aura ring** on the ground and subtle `BloomNode` glow on the blade and banner.

### F. Trees & Foliage
* **Rendering:** `InstancedMesh` with 2–3 distinct silhouettes (layered broadleaf oaks + darker slender conifers) and per-instance scale, rotation, and subtle hue/saturation jitter.
* **Canopy Shading:**
  * Bake a **vertical gradient** into foliage vertex colors (warm sunlit golden-green tops $\to$ deep cool-shaded undersides) so canopies read with rich volume instead of flat spheres.
* **Wind Animation (TSL):**
  * Animate gentle canopy sway in `positionNode`, building from **`positionGeometry`** (not `positionLocal`) to preserve internal transform behavior.
* **LOD & Grounding:**
  * Use `LOD.transition = true` for distant forests and attach a baked contact-shadow decal + small instanced bushes/rocks at tree bases.

### G. Divine Powers, Terraforming Grid & Terrain Hazards
* **Terraforming Grid & God's Hand:**
  * Additive translucent TSL shader with animated upward/downward vector arrows, crisp grid lines, and `emissiveNode` intensity feeding `BloomNode`.
* **Volcano:**
  * Dark basalt rock with scrolling glowing magma fissures driven by `emissiveNode` + `BloomNode` + `AgXToneMapping` for natural yellow-white hot cores.
* **Swamp:**
  * Murky green-brown depth-tinted water plane with animated bubbling normal/displacement ripples and low ground mist particles.
* **Earthquake & Tsunami:**
  * Earthquake: fractured rock decals, dust burst emitters, and camera shake.
  * Tsunami (#44): a breaking wave with foam that rises at `world.tsunamis[i].origin`, rolls inland along `dir` over the
    predicted tiles in their hit order (`tiles[].tick`), then drains back until `recedeTick`.

---

## 3. Performance, Compute & Profiling Checklist (Target: 60 FPS)

* **GPU Profiling:** Use r188's **`GPUTimer`** (replaces `trackTimestamp`) to measure exact render pass timings for shadows, MRT geometry, `GTAONode`, and `BloomNode`.
* **Memory Auditing:** Inspect **`renderer.info.resources`** to track GPU textures, buffers, and programs by creator and eliminate redundant allocations.
* **Compute Shaders (VFX Particles):**
  * Use WebGPU compute shaders for waterfall base mist, burning house embers/smoke, and volcano ash.
  * **Fallback Guard:** Always check `renderer.backend.isWebGPUBackend` and provide a lightweight instanced CPU/vertex-shader particle fallback for users running on the `WebGLBackend` (WebGL2) fallback.
* **Draw Call Discipline:** Batch all trees, rocks, reeds, crops, wall segments, and units via `InstancedMesh` or `BatchedMesh`.