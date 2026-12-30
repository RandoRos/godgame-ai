# Settings panel (`src/ui/settingsPanel.ts`, `src/ui/settingsPanelLogic.ts`)

**Purpose.** The collapsible visual settings panel under the minimap. It edits [`RenderSettings`](../../src/render/settings.ts#L7) live
and persists them.

## Opening

Gear button, `F2`, or `G` (ignored with modifiers, key repeat, or while typing). The debug panel's Quality row also opens it.
Open/closed state persists in `localStorage['gg.settingsPanelOpen']` (`'1'` / `'0'`).

## Contents

- Preset buttons Low / Medium / High / Ultra ([`PRESET_ORDER`](../../src/ui/settingsPanelLogic.ts#L13)) and Reset (to `opts.defaults`, default `PRESETS.high`).
  The active preset is highlighted when the current settings match one exactly ([`matchPreset`](../../src/ui/settingsPanelLogic.ts#L160)).
- One control per field from [`SETTING_SPECS`](../../src/ui/settingsPanelLogic.ts#L38), grouped into
  [`SETTING_GROUPS`](../../src/ui/settingsPanelLogic.ts#L10) Performance, Lighting, Effects, Water, World. Controls with a `dep` grey out while that toggle is off
  (e.g. AO intensity needs AO).
- An FPS readout with a sparkline (polled 4× per second while open) and a backend badge (`webgpu` / `webgl2`).
- A copy button that copies the settings as JSON.

## Data flow

1. On creation, `parseStoredSettings(localStorage['gg.renderSettings'], opts.initial)` restores stored values; if they differ,
   `onChange` fires once with the difference so the renderer starts in sync.
2. Every change calls `onChange(patch)` with only the changed fields; sliders are throttled to about 30 Hz
   ([`createPatchThrottle`](../../src/ui/settingsPanelLogic.ts#L204)). `main.ts` forwards the patch to `view.applySettings`.
3. The full settings are written back to `gg.renderSettings`, debounced by 200 ms (and flushed on dispose).

Values are validated and clamped with [`sanitizeValue`](../../src/ui/settingsPanelLogic.ts#L87) / [`sanitizeSettings`](../../src/ui/settingsPanelLogic.ts#L105).

## API

[`createSettingsPanel`](../../src/ui/settingsPanel.ts#L193)`(container, opts)`. Options ([`SettingsPanelOptions`](../../src/ui/settingsPanel.ts#L11)): `initial`, `presets`,
`onChange`, `getFps`, `getBackend`, `defaults`, `open`. Returns `set(patch)`, `get()`, `setOpen`, `toggle`, `isOpen`, `element`, `dispose`.

## What to change

- Slider ranges, steps, labels, hints, grouping: [`SETTING_SPECS`](../../src/ui/settingsPanelLogic.ts#L38).
- Preset values: [render settings](../render/settings.md).
- Storage key: [`SETTINGS_STORAGE_KEY`](../../src/ui/settingsPanelLogic.ts#L8).

Tests: `tests/settingsPanelLogic.test.ts`.
