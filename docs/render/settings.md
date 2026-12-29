# Render settings and presets (`src/render/settings.ts`)

**Purpose.** The contract between the settings panel and the renderer. [`RenderSettings`](../../src/render/settings.ts#L7) lists every
graphics option; [`PRESETS`](../../src/render/settings.ts#L52) gives four quality levels; [`DEFAULT_SETTINGS`](../../src/render/settings.ts#L61) is `PRESETS.high`.
The file has no three.js import, so the docs page and tests can import it.

Apply with `view.applySettings(partialSettings)`; every field is safe to change at runtime.

## Fields

UI ranges come from [`SETTING_SPECS`](../../src/ui/settingsPanelLogic.ts#L38) in the settings panel; the renderer clamps some values again.

| Field | Range | Default (high) | Applied in | Effect |
|---|---|---|---|---|
| `renderScale` | 0.5..1 (UI), clamped 0.25..1 by worldView | 1 | `worldView.resize` | Pixel ratio = `min(devicePixelRatio, 2) × renderScale`. |
| `shadows` | bool | true | `rig.setShadowsEnabled` | Sun shadows (CSM). |
| `shadowMapSize` | 1024 / 2048 / 4096 | 4096 | `rig.setShadowMapSize` | Per-cascade 512 / 1024 / 2048 px. |
| `ao`, `aoIntensity` | bool, 0..2 | true, 1 | post | GTAO on/off and strength. |
| `contactShadows` | bool | true | post | Screen-space contact shadows. |
| `bloom`, `bloomStrength` | bool, 0..1.5 | true, 0.35 | post | Bloom; 0.35 maps to node strength 0.18. |
| `godRays` | bool | true | post | Sun shafts in the grade pass. |
| `clouds`, `cloudShadows` | bool | true, true | cloud layer, post | Cloud layer visibility; cloud shadows need clouds on. |
| `antialias` | bool | true | post | TRAA. |
| `reflections`, `reflectionScale` | bool, 0.25..1 | true, 0.5 | ocean | Planar reflection and its resolution fraction. |
| `waveHeight`, `waveChoppiness` | 0..2 | 1, 1 | ocean | Wave amplitude and horizontal chop. |
| `waterClarity` | 0..1 | 0.7 | ocean | How far you see into shallows. |
| `foam` | 0..2 | 1 | ocean | Surf and whitecap amount. |
| `vegetationDensity` | 0..1.5 | 1 | vegetation | Subset below 1, extras above 1. |
| `grass` | bool | true | vegetation | Tufts and flowers. |
| `props` | bool | true | entity layer | Fields, animals, fences, mills. |
| `fogDensity` | 0..2 | 1 | `scene.fog.density = 0.0024 × v` | Aerial haze. |
| `exposure` | 0.5..2 | 1.1 | `renderer.toneMappingExposure` | Brightness before AgX. |
| `saturation` | 0..2 | 1.1 | post grade | Colour saturation. A value other than 1 forces the post pipeline on. |
| `sunAzimuth` | 0..2π (wraps) | 2.0 | `setSunAngles` | Sun direction, radians, 0 = +x toward +z. |
| `sunElevation` | 0.05..1.5 | 0.73 | `setSunAngles` (clamped) | Sun height, radians. |

## Presets

`BASE` (private) holds the high values above. Overrides per preset:

| Preset | Overrides from `BASE` |
|---|---|
| `low` | `renderScale 0.75`, `shadowMapSize 1024`, `ao false`, `contactShadows false`, `bloom false`, `godRays false`, `cloudShadows false`, `reflections false`, `reflectionScale 0.25`, `vegetationDensity 0.5`, `grass false` |
| `medium` | `renderScale 1`, `shadowMapSize 2048`, `ao true`, `contactShadows true`, `godRays false`, `reflectionScale 0.35`, `vegetationDensity 0.8` |
| `high` | none (`BASE`) |
| `ultra` | `shadowMapSize 4096`, `reflectionScale 1`, `vegetationDensity 1.3`, `aoIntensity 1.2` |

The [`docs.html`](../../docs.html) page renders this comparison live from `PRESETS`, with differences highlighted.

## Persistence

The settings panel stores the current settings as JSON under `localStorage['gg.renderSettings']`
([`SETTINGS_STORAGE_KEY`](../../src/ui/settingsPanelLogic.ts#L8)) and restores them on load over `DEFAULT_SETTINGS` ([settings panel](../ui/settings-panel.md)).
If you change defaults and don't see the change, clear that key (or open `ui-preview.html?fresh=1`).

## Caveats

- `tests/settingsPanelLogic.test.ts` checks that every preset survives `sanitizeSettings` unchanged and that `matchPreset`
  identifies each preset, so presets must stay distinct and inside the spec ranges.
- Adding a field: add it to `RenderSettings`, `BASE`, a `SETTING_SPECS` entry, and handle it in `WorldView.applySettings`.
  The file is a contract owned by the orchestrator.
