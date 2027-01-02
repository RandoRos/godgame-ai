# Sky, light, clouds and shadows (`envSky.ts`, `envLight.ts`, `shadowCache.ts`, `envClouds.ts`)

## Sky and image-based lighting: `envSky.ts`

[`createSkyEnvironment`](../../src/render/envSky.ts#L92) returns a [`SkyEnvironment`](../../src/render/envSky.ts#L19): a visible TSL `SkyMesh` dome
and a sun-disc-free copy baked into a PMREM cube map for `scene.environment`.

| Symbol | Value | Meaning |
|---|---|---|
| Look `skyGain` | 0.22 | Brightness scale of the raw sky (uniform on both sky meshes). |
| [`REBAKE_ANGLE`](../../src/render/envRebake.ts#L13) | 2° | Re-bake the environment map only when the sun moved more than this... |
| [`REBAKE_MIN_INTERVAL`](../../src/render/envRebake.ts#L14) | 0.5 s | ...and at most this often. |
| [`LOOK_REBAKE_SETTLE`](../../src/render/envRebake.ts#L15) | 0.15 s | A sky Look change bakes once the value has rested this long... |
| [`LOOK_REBAKE_MAX_WAIT`](../../src/render/envRebake.ts#L16) | 0.5 s | ...or, during a continuous drag, this long after the first un-baked change. |
| [`ENV_SIZE`](../../src/render/envSky.ts#L41) | 128 | Requested PMREM cube size (r188's `PMREMGenerator` rounds it up to its 256 minimum). |
| Look `skyHorizonDay` / `skyHorizonDusk` | `#9ec4e6` / `#c98862` | Horizon colour by sun elevation (analytic, no GPU readback). |
| Look `skyZenithDay` / `skyZenithDusk` | `#1d5ca8` / `#203864` | Zenith colour. |
| Look `fogTint` | `#ffffff` | Brightness-neutral hue tint (`tintFromHex`) on the fog colour, which otherwise equals `horizon`. |

The "Look" rows are dev Look settings ([`DEFAULT_LOOK`](../../src/render/look.ts#L115)), tuned live in the settings panel's
Look section ([settings-panel.md](../ui/settings-panel.md)). `worldView.applyLook` passes them to `SkyEnvironment.setLook`.

### Re-bake throttle

[`shouldRebake`](../../src/render/envRebake.ts#L51) decides per frame whether to re-render the PMREM map. Sun moves keep the
old rule (first frame, then > `REBAKE_ANGLE` and > `REBAKE_MIN_INTERVAL`). A sky Look change updates the visible sky dome,
`horizon`/`zenith`, fog, water and clouds at once, and only the IBL waits for the debounce above, so a slider drag bakes
about twice a second plus one trailing bake after release.

Each bake renders into the same PMREM target (`fromScene(..., { renderTarget })`) and keeps `scene.environment` pointing
at the same texture. Before #84 every bake allocated a new target; the new texture gave every lit material a new
environment node and pipeline, a ~120 ms hitch per bake on an M3 Pro (about two per second with the preview's moving
sun). A bake now costs under 2 ms CPU and no visible hitch: sky slider drags measured max 19–20 ms frames at q=high.
`renderStats().envBakes` counts bakes.

`makeSky()` sets the `SkyMesh` parameters: rayleigh 1.1, mie coefficient 0.0035, mie G 0.82, cloud coverage 0.32, density 0.45.
`horizon` and `zenith` feed fog colour, water and clouds so they match.

## Sun, hemisphere light and CSM: `envLight.ts`

[`createSunRig`](../../src/render/envLight.ts#L91) returns a [`SunRig`](../../src/render/envLight.ts#L17).

| Item | Value |
|---|---|
| Hemisphere light | sky Look `hemiSkyColor` `#88b2e0` (cool sky bounce), ground Look `hemiGroundColor` `#6b5a3a` (warm earth bounce). Intensity `hemiBase + hemiRange × smooth(0, 0.6, elevation)` = 0.12..0.25 per frame (0.25 at start). Kept low because r188's hemisphere light also adds specular and the PMREM environment gives most ambient light. |
| Sun | `DirectionalLight`, Look `sunIntensity` = 3.5, faded to 0 as the sun sets. Colour from Look `sunColorLow` `#ff9a52` (horizon) via `sunColorMid` `#ffd3a0` to `sunColorHigh` `#fff1d6` (high). |
| Shadow bias | `bias −0.0002`, `normalBias 0.03`. |
| Cascades | `CSMShadowNode` with 3 cascades, `mode 'practical'`, `lightMargin 60`, `fade = true`, `maxFar = max(160, size × 2.8)`. |
| Cascade resolution | [`cascadeSizeFor`](../../src/render/envLight.ts#L85): setting 4096 → 2048 px per cascade, 2048 → 1024, 1024 → 512. Filter radius [`shadowRadiusFor`](../../src/render/look.ts#L109)`(size, shadowSoftness)` = Look `shadowSoftness` (2.0) × 1 / 0.75 / 0.5 = 2.0 / 1.5 / 1.0. |

All of these are dev Look settings (#84). `SunRig.setLook` writes them into mutable colours and numbers that `update()` reads
every frame; the PCF radius is a `reference()` uniform in r188, so no change rebuilds a shader or re-renders a shadow map.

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
