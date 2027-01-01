# Audio (`src/ui/audio.ts`, `src/ui/audioLogic.ts`, `src/ui/fireAudio.ts`)

**Purpose.** The game's sound. So far there is one sound: the crackle of burning houses (#77). The engine is generic
(named looped buffers with a target gain each), but only what fire needs is built.

## Engine

[`createAudio`](../../src/ui/audio.ts#L43)`()` returns an [`AudioEngine`](../../src/ui/audio.ts#L11):

- One shared `AudioContext`, created and resumed on the first `pointerdown`, `keydown` or `touchstart` (browsers block
  audio before a gesture). `state()` is `'none'` until then, then the context state.
- `load(id, urls)` fetches and decodes a loop. [`pickPlayable`](../../src/ui/audio.ts#L32) takes the first URL whose
  type `canPlayType` accepts, so fire tries Opus `.ogg` first and falls back to AAC `.m4a`.
- `setGain(id, gain)` sets a loop's target gain (0..1, before master volume). The loop starts when the gain rises above
  0. Gains ramp with `setTargetAtTime` (τ 0.25 s, so fades take about 0.75 s), and a loop held at 0 is stopped after 2 s.
- The context is suspended while the tab is hidden (`visibilitychange`) and resumed when it is shown again.
- `setSettings(s)` applies the [Audio settings](settings-panel.md#audio): master volume and the sound-effects switch.
- `dispose()` removes the listeners and closes the context.

## Fire crackle

[`createFireAudio`](../../src/ui/fireAudio.ts#L20)`(audio, base)` loads `vfx/fire/crackle.{ogg,m4a}` (a 6 s
cross-faded mono loop, see [`public/vfx/fire/README.md`](../../public/vfx/fire/README.md)). `main.ts` calls its
`update(view.fireSounds(), view.camera)` every frame after `view.update`. There is one looped voice for all fires; its
gain is a mix ([`fireMix`](../../src/ui/audioLogic.ts#L78)):

- Each fire's loudness follows its smoothed stage levels ([`STAGE_LOUDNESS`](../../src/ui/audioLogic.ts#L36)):
  ignition 0.3, engulfed 1, ruin 0.12. Stage changes therefore fade as smoothly as the visuals.
- Distance from the camera's look-at point on the ground: `1 / (1 + (d / HALF_DISTANCE)²)` with
  [`HALF_DISTANCE`](../../src/ui/audioLogic.ts#L43) = 6 tiles.
- Fires add in power (√Σ g²), soft-clipped to at most 1, so many fires are louder than one but not proportionally.
- Zoom: full volume up to [`ZOOM_NEAR`](../../src/ui/audioLogic.ts#L45) = 12 units from the look-at point, then
  `ZOOM_NEAR / dist`, never below `ZOOM_FLOOR` = 0.15.

The output gain is mix × master, or 0 when sound effects are off ([`outputGain`](../../src/ui/audioLogic.ts#L92)).

`preview.html?view=fire` wires the same audio through `startPreview(container, { onFrame })` and plays only after a
click. It exposes `window.__audio` and `window.__fireAudio` (`level()`) for checks.

## What to change

- Stage loudness, distance and zoom falloff: the constants in [`audioLogic.ts`](../../src/ui/audioLogic.ts).
- Fade time: `RAMP_TAU` in [`audio.ts`](../../src/ui/audio.ts).
- The sound itself: re-run `scripts/vfx/prepare-fire.mjs`.

Tests: `tests/audio.test.ts` (settings parsing, loudness, mix, format picking).
