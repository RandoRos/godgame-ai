# Ocean, waves and reflections (`ocean.ts`, `oceanWaves.ts`, `oceanTextures.ts`, `waterViewport.ts`, `water.ts`)

**Purpose.** A refractive sea to the horizon with Gerstner waves, depth-guarded screen-space refraction, RGB Beer–Lambert
absorption, 3D caustics, surf foam, and planar + sky-cloud reflections. `water.ts` only re-exports `createOcean`,
`applyOceanSettings` and `makeWaterNormalTexture`.

## `createOcean(hf, waterY, opts)` → [`Ocean`](../../src/render/ocean.ts#L59)

[`createOcean`](../../src/render/ocean.ts#L134) builds a TSL `MeshBasicNodeMaterial` (lighting is done in the shader) on a camera-following
radial grid (`renderOrder = 1`, `transparent = true`, `premultipliedAlpha = false`, `depthWrite = true`). Grid spacing starts
at [`GRID_S0`](../../src/render/ocean.ts#L88) = 0.22 units and grows by `GRID_A` and `GRID_B` per unit out to
[`GRID_R`](../../src/render/ocean.ts#L91) = 3200.

Shader features (from the file header and code):
- **Waves & normals**: 12 Gerstner components with per-vertex and per-pixel LOD, analytic normals, Jacobian whitecaps,
  shore-parallel breakers from a signed distance-to-shore field, and three scrolling detail normal layers.
- **Screen-space refraction & Beer–Lambert optics** (since #126): when a shared [`WaterViewport`](../../src/render/waterViewport.ts#L42)
  is passed via `opts.viewport` (enabled on `medium` / `high` / `ultra`; bypassed on `low` with zero framebuffer copy), the
  shader refracts the opaque seabed, submerged cliffs, rocks and piers through [`sampleRefractedScene`](../../src/render/waterViewport.ts#L96),
  attenuates the refracted scene by wavelength-dependent RGB Beer–Lambert transmittance `exp(-uAbsorb × optDepth)`, and blends
  in scattered water body colour and subsurface wave-crest glow. On `ultra`, subtle chromatic micro-dispersion (±14% of the
  valid refraction offset, depth-guarded on the blue channel) is enabled.
- **3D caustics & contact foam**: refracted 3D seabed position (`bedWorld`) is reconstructed from scene depth via
  `getViewPosition`, driving Voronoi/Worley caustics projected along the sun ray onto submerged sand and rocks, plus a
  scene-depth contact foam collar around submerged rocks and piers alongside the shore-distance surf breakers.
- **Reflections & specular**: Schlick Fresnel, GGX sun specular, planar reflection with an oblique clip plane, and analytic
  sky + drifting cloud reflection fallback ([`makeSkyCloudReflFn`](../../src/render/waterViewport.ts#L152)) when planar
  reflections are off.
- **Deep-ocean fast paths**: because `vp.color` and `vp.depth` have `generateMipmaps = false`, every sample uses explicit
  `.level(float(0))` so non-uniform `If(...)` branches stay WGSL- and WebGL2-legal. Open sea skips refraction and caustics
  where `depth >= 4.2` or outside the map, skips shore slopes and shore foam where `sd >= 4.6`, and skips `skyCloudRefl`
  whenever planar reflections are active (`uReflOn > 0.5`).

`Ocean` methods: `setMapSize`, `updateCamera(camera)`, `renderReflection(renderer, scene, camera)`, `setReflections(on)`,
`setSize(w, h)`, `applySettings(OceanSettings)`, `applyLook(look)`, `reflectionCull` (name prefixes skipped in the reflection pass), `dispose`.

## Shared viewport snapshot & r188 learnings (`waterViewport.ts`)

[`createWaterViewport`](../../src/render/waterViewport.ts#L50) allocates one `FramebufferTexture` (`LinearFilter`,
`ClampToEdgeWrapping`, `generateMipmaps = false`) and wraps it in `viewportTexture(screenUV, null, fb)` +
`viewportDepthTexture(screenUV)`. Both `ocean` (`renderOrder = 1`) and `freshwater` (`renderOrder = 2`) sample via
`.sample(uv).level(float(0))` on those same two base nodes.

Why this specific pattern is required on three.js r188:
- **`viewportSharedTexture()` hazard**: r188's `ViewportSharedTextureNode` shares one global `_sharedFramebuffer` across all
  render targets (risking `sourceGPU.format !== destinationGPU.format` mismatches between HDR `scenePass` and the direct canvas)
  and overrides `updateReference()` to return `this`, so separate instances in `ocean` and `freshwater` do **not** deduplicate
  copies. Sharing one `viewportTexture(screenUV, null, fb)` node pair lets `NodeFrame` deduplicate `copyFramebufferToTexture`
  to **one opaque-scene copy per render pass (`renderId`)** while per-RenderTarget format caching keeps HDR post and direct
  canvas renders isolated.
- **WebGL2 texture completeness**: default `ViewportTextureNode()` uses `LinearMipmapLinearFilter` with `generateMipmaps = false`,
  which samples black on WebGL2. Explicitly setting `LinearFilter` and `generateMipmaps = false` on the `FramebufferTexture`
  avoids the trap on WebGL2 fallback.
- **Planar reflection pass**: `rivers` and `river-falls` are in `DEFAULT_REFLECTION_CULL` so the planar reflection pass never
  triggers redundant opaque-scene copies or WebGL2 depth blits.

## Shared water lighting

The freshwater material ([rivers](rivers.md#material-createfreshwater)) reads the ocean's sun direction, sun colour, horizon and
zenith uniforms (`waterUniforms` in [world view](world-view.md)), the same smoothed height texture, the same water normal and
foam textures, the same `WaterViewport` snapshot pair, and the shared `envClouds` uniforms. Both waters therefore shift
together with time of day, sky and drifting clouds.

## Estuary blend

`uniforms.uFreshMask` holds the estuary mask written by `rivers.ts` (freshwaterField `estuaryMask`, RG half-float, one texel per
tile). The ocean multiplies its alpha by `1 − R` (fresh share), so it steps aside over inland channels and fades across a river
mouth over `ESTUARY_TILES` = 2.5 tiles. Since #126 the material uses standard alpha blending (`premultipliedAlpha = false`)
because refractive mode composites the refracted opaque scene colour directly inside the shader (alpha is now 1 over open sea
and ramps smoothly only along the 0-depth hairline and estuary seam). An `alphaTest` of 0.01 keeps fully faded fragments out of
the depth buffer, and wave displacement is scaled by `1 − R` as well so the sea surface lies flat under freshwater. Shore foam
uses a noise-modulated lower edge floor (`0.16`) so the shallowest coastline stays broken and lacy rather than saturating into
a solid white band across river deltas. The freshwater surface fades out by G (sea share) with break noise, and a churn foam
band sits where both shares meet below `SEA_Y + 0.55`. Outside the map and with no rivers the mask is empty and the ocean is unchanged.

## Settings → shader

| Setting | Effect in `applySettings` |
|---|---|
| `reflections` | Reflection pass on/off (`uReflOn`). |
| `reflectionScale` | Reflection target size as a fraction of the drawing buffer, clamped 0.25..1. |
| `waveHeight` | Clamped 0..2; rebuilds the spectrum amplitudes. |
| `waveChoppiness` | Clamped 0..2; horizontal Gerstner displacement. |
| `waterClarity` | Absorption scaled by `lerp(1.85, 0.55, clarity)` around the palette's adaptive RGB coefficients: higher clarity = see deeper. |
| `foam` | Foam amount, clamped 0..2. |
| `refraction` / `dispersion` | Resolved via [`resolveWaterFeatures`](../../src/render/waterViewport.ts#L26): refraction follows `RenderSettings.waterRefraction` (off on `low` -> zero-copy height-field fallback; on for `medium`/`high`/`ultra`); Ultra chromatic dispersion enables when refraction, reflections and `reflectionScale >= 0.9` are active. Rebuilds the ocean and freshwater node graphs only when toggled. |

## Constants worth knowing

| Symbol | Value | Meaning |
|---|---|---|
| [`WAVE_COUNT`](../../src/render/oceanWaves.ts#L4) | 12 | Gerstner components. |
| [`makeSpectrum`](../../src/render/oceanWaves.ts#L24) | `maxLen = 15`, `minLen = 0.7` | Wavelengths spaced geometrically; steepness 0.034 per component; total horizontal steepness kept below 1. |
| `G` (oceanWaves.ts) | `9.8 × 0.32` | Game-scale gravity (one unit is a tile). |
| `windAngle` (ocean.ts) | 0.62 rad | Wind direction for the spectrum. |
| [`DEFAULT_REFLECTION_CULL`](../../src/render/ocean.ts#L84) | list of prefixes | Grass, flowers, bushes, rocks, walkers, small props, animals, VFX, `rivers`, `river-falls`, `river-mist` and `river-rocks` are not reflected. |
| Water colours | `uShallowCol` / `uDeepCol` / `uSubsurfaceCol` + adaptive `uAbsorb` from [`seaWaterPalette`](../../src/render/look.ts#L279) | Default `#14ada8`: shallow `(0.08, 0.68, 0.66)` to deep `(0.032, 0.21, 0.36)` (sRGB converted to linear) by depth; live-overridable via `applyLook`. |

## Textures (`oceanTextures.ts`)

Generated once on the CPU with fixed seeds: [`makeWaterNormalTexture`](../../src/render/oceanTextures.ts#L43) (256², seed 7),
[`makeFoamTexture`](../../src/render/oceanTextures.ts#L123) (256² Worley, seed 11), and [`computeShoreDistance`](../../src/render/oceanTextures.ts#L213)
(signed distance to shore via a 2D distance transform of the height field, rebuilt when the height texture changes).

## What to change

| Goal | Where |
|---|---|
| Wave size and chop at runtime | `waveHeight`, `waveChoppiness` settings. |
| Wavelength range | `maxLen`/`minLen` defaults of `makeSpectrum`. |
| Refraction / depth guard / dispersion | [`sampleRefractedScene`](../../src/render/waterViewport.ts#L96) in `waterViewport.ts`. |
| Water colour | [`DEFAULT_LOOK`](../../src/render/look.ts#L115) / [`seaWaterPalette`](../../src/render/look.ts#L279) (or live via `ocean.applyLook`). |
| What appears in reflections | `DEFAULT_REFLECTION_CULL`. |
| Reflection cost | `reflectionScale`, or turn `reflections` off (the `low` preset does). |
