# Post pipeline (`src/render/postPipeline.ts`)

**Purpose.** Screen-space effects and the final colour grade, built on three r188's TSL `RenderPipeline`.
Created lazily by `worldView.ts` the first time a post effect is needed.

## Graph

```
scene pass  (MRT: colour + depth + velocity, samples: 0)
  -> TRAA                       (if antialias)
  -> half-res GTAO multiply     (if ao)
  -> contact shadows            (uniform toggle)
  -> cloud shadows              (uniform toggle)
  -> + quarter-res bloom        (if bloom and bloomStrength > 0)
  -> god rays + colour grade + vignette
  -> AgX tone mapping + sRGB    (RenderPipeline.outputColorTransform)
```

GTAO, bloom and TRAA are left out of the node graph when off (the graph is rebuilt, keyed on those three flags), so they
cost nothing. Contact shadows, cloud shadows, god rays and saturation are uniforms and change without recompiling.
Each graph rebuild disposes the previous `BloomNode` (its render targets and materials) before creating a new one, and
`dispose()` frees the current one; `tests/renderMaterials.test.ts` "postPipeline bloom lifecycle" checks both.

## Exports

| Symbol | Notes |
|---|---|
| [`createPostPipeline`](../../src/render/postPipeline.ts#L84) | `(renderer, scene, camera, cloudUniforms?) => PostPipeline` |
| [`PostPipeline`](../../src/render/postPipeline.ts#L55) | `applySettings`, `setClouds(sunDir, time, on)`, `render`, `setSize`, `activePasses`, `dispose`. |
| [`PostSettings`](../../src/render/postPipeline.ts#L33) | The subset of `RenderSettings` it reads. |

## Effect parameters

| Effect | Fixed parameters | Settings mapping |
|---|---|---|
| GTAO (`GTAONode`) | `resolutionScale 0.5`; feeds indirect light through `builtinAOContext` with a one-frame lag | strength `clamp(aoIntensity, 0, 1)`; scale `AO_SCALE (2.0) × max(0.25, aoIntensity)`; radius `aoRadius`; samples `aoSamples` |
| Contact shadows | 6 steps of 0.085 view units along the sun, depth window 0.025..0.42, fade 32..75 units from camera, darkening up to 34% | `contactShadows` on/off |
| Cloud shadows | Projects each pixel along the sun onto the cloud plane (`CLOUD_Y`), darkening `cloudShadowDarkness × density` | on when `clouds && cloudShadows` |
| Bloom (`BloomNode`) | `setResolutionScale(0.25)`; radius `bloomRadius`, threshold `bloomThreshold` | strength = [`BLOOM_STRENGTH`](../../src/render/postPipeline.ts#L67) (0.18) × `bloomStrength / 0.35` |
| TRAA (`TRAANode`) | Uses depth + velocity | `antialias` on/off |
| God rays | Analytic shafts around the projected sun, colour `(1.0, 0.86, 0.62)`, intensity `0.28 × godRayStrength × elevation factor × facing factor` | `godRays` on/off; zero when the sun is below ~0.08 or behind the camera |
| Grade | shadow tint `(0.93, 0.98, 1.08)`, highlight tint `(1.06, 1.0, 0.9)` at setting 1 | `saturation`; tints lerp from white by `shadowTint` / `highlightTint`; `vignette` |

The scene pass disables MSAA (`samples: 0`) so depth sampling and TRAA work on both backends.
When no effect is needed, `worldView.ts` skips the pipeline and renders directly (the canvas keeps the renderer's default `antialias: true`).

## What to change

| Goal | Where |
|---|---|
| AO radius/quality | `aoPass.radius`, `scale`, `samples`, `resolutionScale` in `createPostPipeline`. |
| Bloom look | `BLOOM_STRENGTH`, the `bloom(litColor, strength, 0.55, 1.1)` call. |
| Grade | `uShadowTint`, `uHighTint`, `uVignette`. |
| God ray strength | `0.28` in `setClouds`, `uRayColor`. |
| Contact shadow reach | `CS_STEPS`, step `0.085`, depth window in `makeLitNode`. |
