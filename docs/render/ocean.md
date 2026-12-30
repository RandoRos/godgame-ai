# Ocean, waves and reflections (`ocean.ts`, `oceanWaves.ts`, `oceanTextures.ts`, `water.ts`)

**Purpose.** A sea to the horizon with Gerstner waves, turquoise shallows, deep teal water, surf foam, and planar
reflections. `water.ts` only re-exports `createOcean`, `applyOceanSettings` and `makeWaterNormalTexture`.

## `createOcean(hf, waterY)` → [`Ocean`](../../src/render/ocean.ts#L42)

[`createOcean`](../../src/render/ocean.ts#L117) builds a TSL `MeshBasicNodeMaterial` (lighting is done in the shader) on a camera-following
radial grid. Grid spacing starts at [`GRID_S0`](../../src/render/ocean.ts#L71) = 0.22 units and grows by `GRID_A` and `GRID_B` per unit out to
[`GRID_R`](../../src/render/ocean.ts#L74) = 3200.

Shader features (from the file header and code): 12 Gerstner components with per-vertex and per-pixel LOD, analytic normals,
Jacobian whitecaps, shore-parallel breakers from a signed distance-to-shore field, three scrolling detail normal layers,
Schlick Fresnel, GGX sun specular, planar reflection with an oblique clip plane, Beer–Lambert absorption, caustics and Worley foam.

`Ocean` methods: `setMapSize`, `updateCamera(camera)`, `renderReflection(renderer, scene, camera)`, `setReflections(on)`,
`setSize(w, h)`, `applySettings(OceanSettings)`, `applyLook(look)`, `reflectionCull` (name prefixes skipped in the reflection pass), `dispose`.

## Shared water lighting

The freshwater material ([rivers](rivers.md#material-createfreshwater)) reads the ocean's sun direction, sun colour, horizon and
zenith uniforms (`waterUniforms` in [world view](world-view.md)) and the same smoothed height texture, and uses the same water
normal and foam textures. Both waters therefore shift together with time of day and the sky.

## Estuary blend

`uniforms.uFreshMask` holds the estuary mask written by `rivers.ts` (freshwaterField `estuaryMask`, RG half-float, one texel per
tile). The ocean multiplies its alpha by `1 − R` (fresh share), so it steps aside over inland channels and fades across a river
mouth over `ESTUARY_TILES` = 2.5 tiles. Since #32 the material is premultiplied (`premultipliedAlpha`), so the shader divides its
colour by `max(alpha, 0.02)` before returning it; without that, shallows and river mouths darkened twice. An `alphaTest` of 0.01
keeps fully faded fragments out of the depth buffer (the material writes depth), and the wave displacement is scaled by `1 − R`
as well, so the sea surface lies flat under freshwater. The freshwater surface fades out by G (sea share) with break noise, and a churn foam band
sits where both shares meet below `SEA_Y + 0.55`. Outside the map and with no rivers the mask is empty and the ocean is unchanged.

## Settings → shader

| Setting | Effect in `applySettings` |
|---|---|
| `reflections` | Reflection pass on/off (`uReflOn`). |
| `reflectionScale` | Reflection target size as a fraction of the drawing buffer, clamped 0.25..1. |
| `waveHeight` | Clamped 0..2; rebuilds the spectrum amplitudes. |
| `waveChoppiness` | Clamped 0..2; horizontal Gerstner displacement. |
| `waterClarity` | Absorption `(2.2, 0.42, 0.3) × lerp(2.0, 0.6, clarity)`: higher clarity = see deeper. |
| `foam` | Foam amount, clamped 0..2. |

## Constants worth knowing

| Symbol | Value | Meaning |
|---|---|---|
| [`WAVE_COUNT`](../../src/render/oceanWaves.ts#L4) | 12 | Gerstner components. |
| [`makeSpectrum`](../../src/render/oceanWaves.ts#L24) | `maxLen = 15`, `minLen = 0.7` | Wavelengths spaced geometrically; steepness 0.034 per component; total horizontal steepness kept below 1. |
| `G` (oceanWaves.ts) | `9.8 × 0.32` | Game-scale gravity (one unit is a tile). |
| `windAngle` (ocean.ts) | 0.62 rad | Wind direction for the spectrum. |
| [`DEFAULT_REFLECTION_CULL`](../../src/render/ocean.ts#L67) | list of prefixes | Grass, flowers, bushes, rocks, walkers, small props, animals, VFX, river mist and river bank rocks (`river-rocks`, since #32) are not reflected. |
| Water colours | `uShallowCol` / `uDeepCol` / `uSubsurfaceCol` + adaptive `uAbsorb` from [`seaWaterPalette`](../../src/render/look.ts#L158) | Default `#14ada8`: shallow `(0.08, 0.68, 0.66)` to deep `(0.032, 0.21, 0.36)` (sRGB converted to linear) by depth 0.45..3.2; live-overridable via `applyLook`. |

## Textures (`oceanTextures.ts`)

Generated once on the CPU with fixed seeds: [`makeWaterNormalTexture`](../../src/render/oceanTextures.ts#L43) (256², seed 7),
[`makeFoamTexture`](../../src/render/oceanTextures.ts#L123) (256² Worley, seed 11), and [`computeShoreDistance`](../../src/render/oceanTextures.ts#L213)
(signed distance to shore via a 2D distance transform of the height field, rebuilt when the height texture changes).

## What to change

| Goal | Where |
|---|---|
| Wave size and chop at runtime | `waveHeight`, `waveChoppiness` settings. |
| Wavelength range | `maxLen`/`minLen` defaults of `makeSpectrum`. |
| Water colour | [`DEFAULT_LOOK`](../../src/render/look.ts#L25) / [`seaWaterPalette`](../../src/render/look.ts#L158) (or live via `ocean.applyLook`). |
| What appears in reflections | `DEFAULT_REFLECTION_CULL`. |
| Reflection cost | `reflectionScale`, or turn `reflections` off (the `low` preset does). |
