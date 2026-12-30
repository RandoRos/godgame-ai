# Settings panel (`src/ui/settingsPanel.ts`, `src/ui/settingsPanelLogic.ts`, `src/ui/lookPanelLogic.ts`)

**Purpose.** The collapsible visual settings panel under the minimap. It edits [`RenderSettings`](../../src/render/settings.ts#L7) live
and persists them, and in dev builds (or with `?look`) shows a separate **Look** colour-tuning section ([#83](https://github.com/RandoRos/godgame-ai/issues/83)).

## Opening

Gear button, `F2`, or `G` (ignored with modifiers, key repeat, or while typing). The debug panel's Quality row also opens it.
Open/closed state persists in `localStorage['gg.settingsPanelOpen']` (`'1'` / `'0'`).

## Contents

- Preset buttons Low / Medium / High / Ultra ([`PRESET_ORDER`](../../src/ui/settingsPanelLogic.ts#L13)) and Reset (to `opts.defaults`, default `PRESETS.high`).
  The active preset is highlighted when the current settings match one exactly ([`matchPreset`](../../src/ui/settingsPanelLogic.ts#L161)).
- One control per field from [`SETTING_SPECS`](../../src/ui/settingsPanelLogic.ts#L38), grouped into
  [`SETTING_GROUPS`](../../src/ui/settingsPanelLogic.ts#L10) Performance, Lighting, Effects, Water, World. Controls with a `dep` grey out while that toggle is off
  (e.g. AO intensity needs AO).
- An FPS readout with a sparkline (polled 4× per second while open) and a backend badge (`webgpu` / `webgl2`).
- A copy button that copies the settings as JSON.
- An **Audio** group when `opts.audio` is passed (see [Audio](#audio)).
- **Dev-only Look section (`#83`):** rendered only when `opts.look` is passed (`main.ts` enables it via [`isLookEnabled`](../../src/ui/lookPanelLogic.ts#L54)
  when `import.meta.env.DEV` is true or `?look` is in the URL). Exposes `<input type="color">` pickers from
  [`LOOK_SPECS`](../../src/ui/lookPanelLogic.ts#L14) (shadow/highlight tint, god-ray colour, sea and river water colours),
  **Copy values** / **Paste values** JSON buttons, and **Reset** to [`DEFAULT_LOOK`](../../src/render/look.ts#L25), stored
  separately in `localStorage['gg.lookSettings']` so presets and player settings stay untouched.

## Audio

The Audio group has **Master volume** (range 0–1, default 0.6) and a **Sound effects** switch (default on). These are
[`AudioSettings`](../../src/ui/audioLogic.ts#L5), kept apart from `RenderSettings`: they are stored under their own key
`localStorage['gg.audioSettings']` (debounced 200 ms), and presets, Reset and Copy settings ignore them. On creation the
stored value is restored with [`parseStoredAudio`](../../src/ui/audioLogic.ts#L26) and `opts.audio.onChange` fires once;
every change fires it again. `main.ts` forwards it to the [audio engine](audio.md).

## Data flow

1. On creation, `parseStoredSettings(localStorage['gg.renderSettings'], opts.initial)` restores stored values; if they differ,
   `onChange` fires once with the difference so the renderer starts in sync.
2. Every change calls `onChange(patch)` with only the changed fields; sliders are throttled to about 30 Hz
   ([`createPatchThrottle`](../../src/ui/settingsPanelLogic.ts#L205)). `main.ts` forwards the patch to `view.applySettings`.
3. The full settings are written back to `gg.renderSettings`, debounced by 200 ms (and flushed on dispose).

Values are validated and clamped with [`sanitizeValue`](../../src/ui/settingsPanelLogic.ts#L88) / [`sanitizeSettings`](../../src/ui/settingsPanelLogic.ts#L106).

## API

[`createSettingsPanel`](../../src/ui/settingsPanel.ts#L231)`(container, opts)`. Options ([`SettingsPanelOptions`](../../src/ui/settingsPanel.ts#L26)): `initial`, `presets`,
`onChange`, `look`, `audio`, `getFps`, `getBackend`, `defaults`, `open`. Returns `set(patch)`, `get()`, `setOpen`, `toggle`, `isOpen`, `element`, `dispose`.

## What to change

- Slider ranges, steps, labels, hints, grouping: [`SETTING_SPECS`](../../src/ui/settingsPanelLogic.ts#L38).
- Dev Look colour pickers: [`LOOK_SPECS`](../../src/ui/lookPanelLogic.ts#L14) and [`LookSettings`](../../src/render/look.ts#L9).
- Preset values: [render settings](../render/settings.md).
- Storage keys: [`SETTINGS_STORAGE_KEY`](../../src/ui/settingsPanelLogic.ts#L8), [`LOOK_STORAGE_KEY`](../../src/ui/lookPanelLogic.ts#L5).

Tests: `tests/settingsPanelLogic.test.ts`, `tests/lookPanelLogic.test.ts`.
