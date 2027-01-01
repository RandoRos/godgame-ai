# Loading screen (`src/ui/loadingScreen.ts`)

**Purpose.** A full-screen themed screen that covers the page from the first paint until the first
rendered frame, with a progress bar driven by the real boot stages in `src/main.ts`.

## Two copies, one source

The screen must be visible before any JavaScript module loads, so `index.html` carries a static copy:

- `<style id="ggl-css">` holds [`LOADING_CSS`](../../src/ui/loadingScreen.ts#L228) verbatim.
- The block between `<!-- ggl:begin -->` and `<!-- ggl:end -->` holds [`LOADING_MARKUP`](../../src/ui/loadingScreen.ts#L205) verbatim.

`tests/loadingScreen.test.ts` fails when the copy drifts. After changing either string, regenerate the
copy and re-run the tests:

```sh
GGL_WRITE=1 pnpm vitest run tests/loadingScreen.test.ts
pnpm vitest run tests/loadingScreen.test.ts
```

[`createLoadingScreen`](../../src/ui/loadingScreen.ts#L352)`()` adopts the inline `#gg-loading` element, so the
take-over is invisible (same DOM, same CSS). If there is no inline copy (HMR re-run, other pages) it injects the
CSS and builds the markup itself. Extra copies are removed, so there is never more than one overlay.

The screen is self-contained: it does not need `theme.ts` to be injected. It has its own copies of the gilded
frame, corner ornaments and gem gradient (`ggl-*` ids) and only imports [`UNIT`](../../src/ui/theme.ts#L9) for sizing.

## Layout

- Emblem: hand-made SVG medallion (gold ring, four gems, sunburst, terraced island with a blue-roofed cottage over turquoise sea).
- Wordmark "Godgame" in a serif stack (Cinzel, Trajan, Iowan Old Style, Palatino, Georgia; no font download) with a gold gradient, and the line "Shape the land · Raise a people".
- Gilded glass panel: stage label, percentage, gold progress bar, and one gem per stage (gold = done, glowing cyan = current, dim = pending).
- Tip line at the bottom, crossfading every [`TIP_PERIOD_MS`](../../src/ui/loadingScreen.ts#L39) (4.5 s) through [`LOAD_TIPS`](../../src/ui/loadingScreen.ts#L30). `[[k]]` in a tip renders a key cap.

All animation is `transform`/`opacity` (rays rotate, emblem floats, bar sheen, current gem pulses), so it keeps
running on the compositor while the main thread is busy building the world. `prefers-reduced-motion: reduce`
turns off every animation and transition, and the reveal becomes instant.

## API

| Call | Effect |
|---|---|
| `stage(id)` | Starts a stage from [`LOAD_STAGES`](../../src/ui/loadingScreen.ts#L21). Stages may be skipped, never revisited. |
| `progress(f)` | Progress inside the current stage, 0..1, never backwards. |
| `fail(err)` | Error state: red bar, title, the error message in a code box, a hint and a **Reload** button. Tips stop. |
| `reveal()` | Fills the bar, fades out over [`REVEAL_MS`](../../src/ui/loadingScreen.ts#L40) (400 ms), removes the element and its `<style>`. |
| `timings()` | Measured duration of each finished stage. |
| `dispose()` | Removes the screen immediately (HMR). |

[`nextPaint`](../../src/ui/loadingScreen.ts#L331)`()` resolves after `requestAnimationFrame` plus a macrotask, so
the browser paints the updated bar before the next blocking step. It falls back to a 100 ms timer in hidden tabs.

Pure helpers, unit-tested: [`overallProgress`](../../src/ui/loadingScreen.ts#L45) (weighted stage progress),
[`createLoadTracker`](../../src/ui/loadingScreen.ts#L88) (stage order, monotonic progress, timings),
[`tipIndex`](../../src/ui/loadingScreen.ts#L56), [`tipHtml`](../../src/ui/loadingScreen.ts#L66) (escapes HTML, renders key caps) and
[`describeBootError`](../../src/ui/loadingScreen.ts#L127). Failures in the `renderer` or `shaders` stage, or messages
that mention WebGPU, WebGL, GPU, adapter or context, get the hint "WebGPU/WebGL2 not available".

## Stages and timings

Weights are relative shares of the bar, set from measurements in Chrome on an Apple Silicon Mac at 1600x900
(warm = second load, caches hot). The timings were taken before #32 replaced the plain `compileAsync` call with `warmUp`,
which also compiles initially hidden banners, effects and prop meshes; they were not re-measured.

| Stage | What `main.ts` does | Weight | WebGPU warm | WebGPU cold | WebGL2 |
|---|---|---|---|---|---|
| `land` Shaping the land | `createTerrain`, `createWorld` (hydrology, ecology) | 1 | 25 ms | 170 ms | 33 ms |
| `paint` Painting the world | `createWorldView` (texture bakes, sky, materials; starts `renderer.init()`), every HUD widget, first full `view.update(world)` | 6 | 800 ms | 860 ms | 900 ms |
| `renderer` Waking the renderer | awaits `view.ready`, logs the backend | 0.5 | 2 ms | 3 ms | 2 ms |
| `shaders` Compiling shaders | [`view.warmUp`](../../src/render/worldView.ts#L734): `renderer.compileAsync(scene, camera)` with hidden objects temporarily shown, per-pipeline progress | 4 | 170 ms | 1120 ms | 860 ms |
| `light` First light | two warm-up `update` + `render` frames | 2 | 260 ms | not logged | 780 ms (6060 ms cold) |

Time to reveal (from navigation): about 1.3 to 1.7 s warm on WebGPU, 2.9 s cold; 2.7 s warm on WebGL2, 8 s cold.
`renderer.init()` runs while `paint` builds the world, so `renderer` is nearly free.
On WebGL2 most shader compilation still happens in the first real frame (the post pipeline renders to
targets that `compileAsync(scene, camera)` does not cover), so "First light" is the long stage there. It is
hidden behind the screen instead of showing as a frozen first frame.

`main.ts` logs one line after the reveal, for example
`[boot] land 25ms, paint 804ms, renderer 2ms, shaders 162ms, light 251ms; reveal at 1295ms after navigation`,
and sets `performance.mark('gg-boot:<stage>')` and `gg-boot:reveal`.

## Boot contract in `main.ts`

See [architecture overview: boot sequence](../architecture/overview.md#boot-sequence). In short: the
animation loop, and with it the sim clock, starts only at the reveal, so no game time passes while loading.
The game timer reads 00:00 when the screen fades.
