# Sky, light, clouds and shadows (`envSky.ts`, `envLight.ts`, `shadowCache.ts`, `envClouds.ts`)

## Sky and image-based lighting: `envSky.ts`

[`createSkyEnvironment`](../../src/render/envSky.ts#L87) returns a [`SkyEnvironment`](../../src/render/envSky.ts#L17): a visible TSL `SkyMesh` dome
and a sun-disc-free copy baked into a PMREM cube map for `scene.environment`.

| Symbol | Value | Meaning |
|---|---|---|
| [`SKY_GAIN`](../../src/render/envSky.ts#L29) | 0.22 | Brightness scale of the raw sky. |
| [`REBAKE_ANGLE`](../../src/render/envSky.ts#L30) | 2° | Re-bake the environment map only when the sun moved more than this... |
| [`REBAKE_MIN_INTERVAL`](../../src/render/envSky.ts#L31) | 0.5 s | ...and at most this often. |
| [`ENV_SIZE`](../../src/render/envSky.ts#L32) | 128 | PMREM cube size. |
| `HORIZON_DAY` / `HORIZON_DUSK` | `#9ec4e6` / `#c98862` | Horizon colour by sun elevation (analytic, no GPU readback). |
| `ZENITH_DAY` / `ZENITH_DUSK` | `#1d5ca8` / `#203864` | Zenith colour. |

`makeSky()` sets the `SkyMesh` parameters: rayleigh 1.1, mie coefficient 0.0035, mie G 0.82, cloud coverage 0.32, density 0.45.
`horizon` and `zenith` feed fog colour, water and clouds so they match.

## Sun, hemisphere light and CSM: `envLight.ts`

[`createSunRig`](../../src/render/envLight.ts#L91) returns a [`SunRig`](../../src/render/envLight.ts#L16).

| Item | Value |
|---|---|
| Hemisphere light | sky [`HEMI_SKY`](../../src/render/envLight.ts#L48) `#88b2e0` (cool sky bounce), ground [`HEMI_GROUND`](../../src/render/envLight.ts#L49) `#6b5a3a` (warm earth bounce). Intensity `HEMI_BASE + HEMI_RANGE × smooth(0, 0.6, elevation)` = 0.12..0.25 per frame (0.25 at start). Kept low because r188's hemisphere light also adds specular and the PMREM environment gives most ambient light. |
| Sun | `DirectionalLight`, [`SUN_INTENSITY`](../../src/render/envLight.ts#L42) = 3.5, faded to 0 as the sun sets. Colour from [`SUN_LOW`](../../src/render/envLight.ts#L39) `#ff9a52` (horizon) via [`SUN_MID`](../../src/render/envLight.ts#L40) `#ffd3a0` to [`SUN_HIGH`](../../src/render/envLight.ts#L41) `#fff1d6` (high). |
| Shadow bias | `bias −0.0002`, `normalBias 0.03`. |
| Cascades | `CSMShadowNode` with 3 cascades, `mode 'practical'`, `lightMargin 60`, `fade = true`, `maxFar = max(160, size × 2.8)`. |
| Cascade resolution | [`cascadeSizeFor`](../../src/render/envLight.ts#L85): setting 4096 → 2048 px per cascade, 2048 → 1024, 1024 → 512. Filter radius 2.0 / 1.5 / 1.0. |

`setShadowsEnabled(false)` turns off `castShadow`; turning it back on creates a fresh `CSMShadowNode`.
`setBounds(size, ...)` recentres the sun target on the map and updates `maxFar`.
`setCamera(camera)` pins the cascades to the main camera (`createWorldView` passes its camera). `invalidateShadows()` and
`shadowStats()` belong to the shadow cache below.

## Shadow cache

Cascade maps are not re-rendered every frame. [`createSunRig`](../../src/render/envLight.ts#L91) wraps two methods of each
`CSMShadowNode` it creates: `updateFrustums` (fit the cascades, then widen them and invalidate every map) and `updateBefore`
(after three updates the cascade lights, decide which cascade maps render this frame). It drives this through each cascade
light's `shadow.autoUpdate = false` and `shadow.needsUpdate`.

| Constant | Value | Meaning |
|---|---|---|
| [`CASCADE_MARGIN`](../../src/render/envLight.ts#L54) | 0.15 | Each cascade's ortho frustum is widened by 15% of its fitted half-width on every side, so the cached map still covers the slice after small camera moves. |
| [`SHADOW_SUN_EPS`](../../src/render/envLight.ts#L56) | 0.002 rad | The sun has to turn more than this since a cascade was rendered to mark it stale ([`sunTurned`](../../src/render/shadowCache.ts#L53)). |
| [`SHADOW_BUDGET`](../../src/render/envLight.ts#L58) | 1 | Stale cascades refreshed per frame. Forced refreshes don't count against it. |
| [`CASTER_REFRESH_MS`](../../src/render/envLight.ts#L63) | 250 ms | `invalidateShadows()` calls are coalesced: pending caster changes mark the cascades stale at most once per 250 ms. |
| [`SOFT_MOVE`](../../src/render/shadowCache.ts#L27) | 0.5 | A cascade whose light moved more than half its margin becomes a (budgeted) refresh candidate. |

[`planCascadeUpdates`](../../src/render/shadowCache.ts#L35) (pure, no three.js) picks the cascades to render each main-camera frame:

1. **Forced**: a cascade with no valid map (first frame, map re-created, `setShadowMapSize`, `updateFrustums`) or whose light
   moved, perpendicular to the light direction, more than its margin since its last render.
2. **Budgeted**: among the rest, stale cascades (sun turned, casters changed) and those past `SOFT_MOVE` share `SHADOW_BUDGET`
   refreshes, longest-unrendered first, ties to the nearest cascade.

Frames rendered from other cameras (the ocean reflection) sample the cached maps and never refresh them.

`WorldView.render()` calls `rig.invalidateShadows()` when static casters may have changed: vegetation or entity chunks switched
LOD or visibility (`updateView` returned true), `vegetation.version`, `entities.version` or `rivers.version` changed, the terrain
changed, or banners moved. `renderStats().shadows` reports `{ cascadeRenders, lastFrame, cascades }`.

Tests: `tests/renderPerf.test.ts` covers `planCascadeUpdates` and `sunTurned`.

## Time of day

There is no day/night cycle in the game. The sun direction comes from `RenderSettings.sunAzimuth` (radians, 0 = +x toward +z)
and `sunElevation` (radians, clamped 0.05..1.5), applied through `WorldView.setSunAngles`. Defaults: azimuth 2.0, elevation 0.66
(about 38°). Sky, IBL, fog colour, water and cloud lighting follow the sun. The render preview animates the sun on its own.

## Clouds: `envClouds.ts`

[`CLOUD_Y`](../../src/render/envClouds.ts#L16) = 13: one horizontal cloud layer, shaded with 4-octave value noise and masked to a ring around the
map so the playfield stays clear ([`makeCloudDensityFn`](../../src/render/envClouds.ts#L43)). The same density function drives cloud shadows in the
post pipeline. The layer fades in only when the camera is above `CLOUD_Y + 3` (fully at `+15`).

## What to change

| Goal | Where |
|---|---|
| Time of day | Settings `sunAzimuth`, `sunElevation` (settings panel "Lighting" group). |
| Sun strength / colour | `SUN_INTENSITY`, `SUN_LOW/MID/HIGH` in envLight.ts. |
| Ambient level | `HEMI_BASE`, `HEMI_RANGE` in envLight.ts; setting `environmentIntensity` (default 0.55, drives `scene.environmentIntensity`); AO strength (settings `aoIntensity`, `aoRadius`). |
| Sky colours | `HORIZON_*`, `ZENITH_*`, `makeSky()` parameters in envSky.ts. |
| Shadow sharpness | `shadowMapSize` setting; cascade count and `lightMargin` in `makeCsm`. |
| Shadow refresh cost vs. lag | `CASCADE_MARGIN` (wider = fewer view-forced refreshes, blurrier maps), `SHADOW_SUN_EPS`, `SHADOW_BUDGET`, `CASTER_REFRESH_MS` in envLight.ts. |
| Cloud height or ring | `CLOUD_Y`, ring radii in `makeCloudDensityFn`. |

## Known limitations

- The shadow cache depends on `CSMShadowNode` internals in three r188: it replaces `updateFrustums` and `updateBefore` on the
  instance and reads `node.lights`, `node.camera` and each cascade light's `shadow.camera` and `shadow.map`. A three.js upgrade
  that renames or restructures these breaks the cache.
- Cached shadows freeze animated casters until the next refresh. Swaying trees (vertex-shader wind), spinning waterwheels
  (`river-wheels`, `castShadow = true`) and the flapping banner cloth all cast map shadows, but their shadows only move when a
  cascade re-renders. Walkers, animals and windmill sails do not cast map shadows.
- New static casters (a new house, re-scattered trees) appear in the shadow map up to `CASTER_REFRESH_MS` later, plus one frame
  per stale cascade (`SHADOW_BUDGET` = 1, three cascades).
