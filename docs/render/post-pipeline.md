# Post pipeline (`src/render/postPipeline.ts`)

**Purpose.** Screen-space effects and the final colour grade, built on three r188's TSL `RenderPipeline`.
Created lazily by `worldView.ts` the first time a post effect is needed.

## Graph

```
scene pass  (MRT: colour + depth + velocity + view normal, samples: 0;
             materials read last frame's GTAO for indirect light, if ao)
  -> TRAA                       (if antialias)
  -> half-res GTAO              (if ao; output used by the next frame's scene pass)
  -> contact shadows            (uniform toggle)
  -> cloud shadows              (uniform toggle)
  -> + quarter-res bloom        (if bloom and bloomStrength > 0)
  -> god rays + colour grade + vignette
  -> AgX tone mapping + sRGB + dithering  (RenderPipeline.outputColorTransform)
```

GTAO, bloom and TRAA are left out of the node graph when off (the graph is rebuilt, keyed on those three flags), so they
cost nothing. Contact shadows, cloud shadows, god rays and saturation are uniforms and change without recompiling.
Toggling AO also sets or clears `scenePass.contextNode` and marks the scene pass for an update, so with AO off the scene
materials compile without the AO sample.
Each graph rebuild disposes the previous `BloomNode` (its render targets and materials) before creating a new one, and
`dispose()` frees the current one; `tests/renderMaterials.test.ts` "postPipeline bloom lifecycle" checks both.

## Scene normals MRT

Since #81 the scene pass writes view-space normals to a fourth MRT attachment, named
[`SCENE_NORMAL`](../../src/render/sceneNormals.ts#L11) (`'normal'`), and GTAO reads them instead of reconstructing
normals from depth, which gives sharper creases.

- [`sceneNormalNode`](../../src/render/sceneNormals.ts#L13)`()` = `packNormalToRGB(normalView)`. `normalView` reads the
  existing `normal` attribute, so no material gains a vertex buffer.
- The attachment is set to `THREE.UnsignedByteType`: 8-bit RGBA, 4 bytes per pixel. The colour output stays half float.
- GTAO samples it through `unpackRGBToNormal`.
- Grass tufts fake their shading normals (pointing up, so they shade like the ground). That normal disagrees with their
  depth and turned them black in GTAO. Their material sets `mrtNode = `[`geometricNormalMRT`](../../src/render/sceneNormals.ts#L15)`()`,
  which writes the screen-space facet normal (`normalFlat`) to the normal attachment only; the material MRT is merged
  after the pass MRT ([vegetation](vegetation.md)).
- The normal and velocity attachments use material blending (`setBlendMode(..., new BlendMode(MaterialBlending))`).
  By default three.js only blends the `output` attachment, so additive overlays (the brush cube and halo, power
  target rings, sculpt arrows, VFX rings) overwrote the ground's normal and velocity, and GTAO drew a dark box
  under them. Those materials now set `mrtNode = `[`overlayMRT`](../../src/render/sceneNormals.ts)`()`, which
  writes zero to both attachments; with additive blending that leaves the ground's values unchanged. Opaque
  materials are unaffected (no blending). Any new additive overlay must set `overlayMRT()` too, and it needs a node
  material (`MeshBasicNodeMaterial`, `SpriteNodeMaterial`) for `mrtNode` to apply.

## Ambient occlusion in lighting

Since #81 GTAO darkens only indirect light; before, it multiplied the final colour.

- The scene pass gets a `builtinAOContext` as its `contextNode`. PBR materials take the AO value from it and apply it to
  indirect light (hemisphere light and environment), with r188's multi-bounce AO. Direct sunlight is not occluded.
- GTAO needs this frame's depth, which the scene pass is still writing, so materials read the **previous frame's** GTAO
  texture (a plain `texture()` of the GTAO output, which keeps the GTAO pass out of the materials' graph). The lookup is
  reprojected with the per-pixel velocity: `prevUV = screenUV − velocity.xy × (0.5, −0.5)`. This costs no extra
  geometry pass; the price is one frame of lag.
- Where `prevUV` falls off-screen (pixels revealed at the screen edge while panning) the AO is 1 (no occlusion), not
  the clamped border texel, which would smear a streak along the edge for a frame.
- The AO is `mix(1, ao, strength × onScreen)` with strength `clamp(aoIntensity, 0, 1)`.
- The composite still samples the GTAO texture with weight 0 (`c.rgb += ao × 0`). That keeps the GTAO pass in the frame
  graph, so it renders every frame.

## Exports

| Symbol | Notes |
|---|---|
| [`createPostPipeline`](../../src/render/postPipeline.ts#L88) | `(renderer, scene, camera, cloudUniforms?) => PostPipeline` |
| [`PostPipeline`](../../src/render/postPipeline.ts#L56) | `applySettings`, `applyLook`, `setClouds(sunDir, time, on)`, `render`, `setSize`, `activePasses`, `dispose`. |
| [`PostSettings`](../../src/render/postPipeline.ts#L34) | The subset of `RenderSettings` it reads. |

## Effect parameters

| Effect | Fixed parameters | Settings mapping |
|---|---|---|
| GTAO (`GTAONode`) | `resolutionScale 0.5`; depth + MRT view normals; feeds indirect light through `builtinAOContext` with a one-frame lag ([above](#ambient-occlusion-in-lighting)) | strength `clamp(aoIntensity, 0, 1)`; scale [`AO_SCALE`](../../src/render/postPipeline.ts#L72) (2.0) `× max(0.25, aoIntensity)`; radius `aoRadius`; samples `aoSamples` |
| Contact shadows | 6 steps of 0.085 view units along the sun, depth window 0.025..0.42, fade 32..75 units from camera, darkening up to 34% | `contactShadows` on/off |
| Cloud shadows | Projects each pixel along the sun onto the cloud plane (`CLOUD_Y`), darkening `cloudShadowDarkness × density` | on when `clouds && cloudShadows` |
| Bloom (`BloomNode`) | `setResolutionScale(0.25)`; radius `bloomRadius`, threshold `bloomThreshold` | strength = [`BLOOM_STRENGTH`](../../src/render/postPipeline.ts#L70) (0.18) × `bloomStrength / 0.35` |
| TRAA (`TRAANode`) | Uses depth + velocity | `antialias` on/off |
| God rays | Analytic shafts around the projected sun, default colour `(1.0, 0.86, 0.62)` (`uRayColor`, overridable via `applyLook`), intensity [`GOD_RAYS`](../../src/render/postPipeline.ts#L78) (0.28) `× godRayStrength × elevation factor × facing factor` | `godRays` on/off; zero when the sun is below ~0.08 or behind the camera |
| Grade | Default [`SHADOW_TINT`](../../src/render/postPipeline.ts#L74) `(0.93, 0.98, 1.08)`, [`HIGH_TINT`](../../src/render/postPipeline.ts#L75) `(1.06, 1.0, 0.9)` at setting 1 (base tints overridable via `applyLook`) | `saturation`; tints lerp from white by `shadowTint` / `highlightTint`; `vignette` |

The scene pass disables MSAA (`samples: 0`) so depth sampling and TRAA work on both backends.
Output dithering (`renderer.dithering = true`, set in [`worldView.ts`](world-view.md)) runs in the pipeline's tone-map/sRGB output on both
backends and hides 8-bit banding in sky, haze and water gradients.
When no effect is needed, `worldView.ts` skips the pipeline and renders directly (the canvas keeps the renderer's default `antialias: true`).

## What to change

| Goal | Where |
|---|---|
| AO radius/quality | Settings `aoRadius`, `aoSamples`, `aoIntensity`; `AO_SCALE` and `aoPass.resolutionScale` in `createPostPipeline`. |
| Bloom look | `BLOOM_STRENGTH`; settings `bloomStrength`, `bloomRadius` (0.55), `bloomThreshold` (1.1). |
| Grade | `SHADOW_TINT`, `HIGH_TINT`; settings `shadowTint`, `highlightTint`, `vignette`, `saturation`. |
| God ray strength | `GOD_RAYS`, setting `godRayStrength`, `uRayColor`. |
| Contact shadow reach | `CS_STEPS`, step `0.085`, depth window in `makeLitNode`. |
| Which material writes facet normals for GTAO | `material.mrtNode = geometricNormalMRT()` ([`sceneNormals.ts`](../../src/render/sceneNormals.ts)). |
