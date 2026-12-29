# Sky, light, clouds and shadows (`envSky.ts`, `envLight.ts`, `envClouds.ts`)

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

[`createSunRig`](../../src/render/envLight.ts#L82) returns a [`SunRig`](../../src/render/envLight.ts#L16).

| Item | Value |
|---|---|
| Hemisphere light | sky `#bcd6f2`, ground `#6b5a3a`, intensity 0.35 at start, then `0.2 + 0.2 × smooth(0, 0.6, elevation)` per frame. |
| Sun | `DirectionalLight`, [`SUN_INTENSITY`](../../src/render/envLight.ts#L42) = 3.2, faded to 0 as the sun sets. Colour from [`SUN_LOW`](../../src/render/envLight.ts#L39) `#ff9a52` (horizon) via [`SUN_MID`](../../src/render/envLight.ts#L40) `#ffd3a0` to [`SUN_HIGH`](../../src/render/envLight.ts#L41) `#fff1de` (high). |
| Shadow bias | `bias −0.0002`, `normalBias 0.03`. |
| Cascades | `CSMShadowNode` with 3 cascades, `mode 'practical'`, `lightMargin 60`, `fade = true`, `maxFar = max(160, size × 2.8)`. |
| Cascade resolution | [`cascadeSizeFor`](../../src/render/envLight.ts#L76): setting 4096 → 2048 px per cascade, 2048 → 1024, 1024 → 512. Filter radius 2.0 / 1.5 / 1.0. |

`setShadowsEnabled(false)` turns off `castShadow`; turning it back on creates a fresh `CSMShadowNode`.
`setBounds(size, ...)` recentres the sun target on the map and updates `maxFar`.

## Time of day

There is no day/night cycle in the game. The sun direction comes from `RenderSettings.sunAzimuth` (radians, 0 = +x toward +z)
and `sunElevation` (radians, clamped 0.05..1.5), applied through `WorldView.setSunAngles`. Defaults: azimuth 2.0, elevation 0.73
(about 42°). Sky, IBL, fog colour, water and cloud lighting follow the sun. The render preview animates the sun on its own.

## Clouds: `envClouds.ts`

[`CLOUD_Y`](../../src/render/envClouds.ts#L16) = 13: one horizontal cloud layer, shaded with 4-octave value noise and masked to a ring around the
map so the playfield stays clear ([`makeCloudDensityFn`](../../src/render/envClouds.ts#L43)). The same density function drives cloud shadows in the
post pipeline. The layer fades in only when the camera is above `CLOUD_Y + 3` (fully at `+15`).

## What to change

| Goal | Where |
|---|---|
| Time of day | Settings `sunAzimuth`, `sunElevation` (settings panel "Lighting" group). |
| Sun strength / colour | `SUN_INTENSITY`, `SUN_LOW/MID/HIGH` in envLight.ts. |
| Ambient level | Hemisphere intensity in envLight.ts; `scene.environmentIntensity` (0.75) in worldView.ts. |
| Sky colours | `HORIZON_*`, `ZENITH_*`, `makeSky()` parameters in envSky.ts. |
| Shadow sharpness | `shadowMapSize` setting; cascade count and `lightMargin` in `makeCsm`. |
| Cloud height or ring | `CLOUD_Y`, ring radii in `makeCloudDensityFn`. |
