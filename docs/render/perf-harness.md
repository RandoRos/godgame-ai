# Perf harness and render preview (`perfHarness.ts`, `preview.ts`)

## Render preview: `preview.ts`

[`startPreview`](../../src/render/preview.ts#L181)`(container)` runs the renderer on a fake world, without the sim:

- `FakeTerrain`: a fixed 64×64 ([`SIZE`](../../src/render/preview.ts#L12)) island with flat village plateaus and a raised castle terrace.
- [`PREVIEW_HOUSES`](../../src/render/preview.ts#L94): the `VILLAGE` template (one castle, two manors, cottages, huts, tents) placed for blue
  (north-west) and red (south-east, mirrored). With `perf=1` two more villages are added (60 houses total).
- Walkers commute between houses of their village in 100 ms steps; a 3×3 swamp patch sits at tile (27, 54).
- The sun follows a slow arc unless `sunT` is given. With `perf=1` and no `sunT` the sun is frozen at `t = 0`, so runs are
  comparable and the [shadow cache](sky-light-shadows.md#shadow-cache) measures camera motion rather than
  a sun that moves every frame. The camera orbits unless `angle` is given.
- It calls `view.update(world)` without events, so the world view diffs state itself.

### End-goal stress preset: `scale=endgoal`

Since #109. `preview.html?perf=1&scale=endgoal&sunT=0&q=high` (`scale=endgoal` alone also works; it implies `perf=1`)
measures the load of the end-goal art (`docs/art/reference-endgoal-*.jpg`) on the game's 64×64 map:

- Terrain and water: the `view=river` fixture ([`createRiverFixture`](../../src/render/freshwaterFixture.ts#L144)): a river
  stepping down the terraces in waterfalls, a lake, a pond and a delta into the sea.
- Houses: [`buildHouses`](../../src/render/preview.ts#L71) packs two villages, blue north of the river and red south of it,
  with [`packVillages`](../../src/render/previewLayout.ts#L29), which follows the sim's spacing rules (houses 2 tiles
  apart, cottages and up keep their 5×5 yard, manors and castles stay out of each other's yards). Each village gets
  [`ENDGOAL_TIERS`](../../src/render/preview.ts#L37) = 55 tents, 28 huts, 14 cottages, 6 manors and 2 castles (105 plots,
  210 in all). All 210 fit; no plot is dropped.
- Fires: [`ENDGOAL_FIRES`](../../src/render/preview.ts#L35) = 30 of those plots burn (10 each at stages 1, 2 and 3, half
  way through the stage, picked by [`pickFires`](../../src/render/previewLayout.ts#L143)). That leaves **180 standing
  houses**: 94 tents, 48 huts, 24 cottages, 11 manors, 3 castles.
- 250 walkers (125 per tribe) commuting inside their village, a 3×3 swamp, and a dense forest:
  [`forestCanopy`](../../src/render/previewLayout.ts#L117) fills `ecology.forest` on free land at least 3 tiles from a
  house and off the water (about 2 800 trees and bushes on High).
- Deterministic: no randomness, the sun is frozen (`sunT=0`) and the camera is fixed (angle 0.8, the whole island from
  the south-east). `angle=orbit` orbits like `perf=1`; `view=village|red` frames one village up close; `shot=` uses the
  river fixture's framings. Tests: `tests/previewLayout.test.ts`.

What it does not have yet: palisades, watchtowers and walls (#49), the Knight (#68) and the volcano (#67). Add them to
the preset when they land.

How to measure, in the browser console on that URL (WebGPU, 1280×800, nothing else using the GPU):

```js
for (let i = 0; i < 3; i++) console.log(await __perf.run(120, 30, { warmupMs: 3000 }))
```

URL parameters are listed in the [docs README](../README.md#how-to-run). Debug globals: `__view`, `__world`,
`__probe(u, v)` (what is under a normalised screen point), `__labels(cols, rows)` (grid of object names / surface ids),
`__presets`, and `__perf` with `perf=1`. Key `q` toggles `high`/`low`.

## Perf probe: `perfHarness.ts`

[`createPerfProbe`](../../src/render/perfHarness.ts#L239)`(renderer, scene, camera)` returns a [`PerfProbe`](../../src/render/perfHarness.ts#L223):

| Method | What it does |
|---|---|
| `frame(update, render)` | Wraps one preview frame and times update and render separately on the CPU. |
| `run(frames = 120, warmup = 20, opts?)` | Resolves with a [`PerfReport`](../../src/render/perfHarness.ts#L26): backend, CPU avg/p95, update vs render CPU, rAF interval avg/p95, draw calls and triangles from `renderer.info`, GPU frame time and per-pass stats (below), plus `timedOut` and `wallMs`. Also logged as `[perf]`. |
| `bench(n = 60, variants = { full: [] }, reps = 3)` | Renders `n` frames back to back per variant and reports the median ms/frame. Logged as `[perf bench]`. |
| `dispose()` | Stops a run and removes the pass timer. |

`run` limits ([`PerfRunOptions`](../../src/render/perfHarness.ts#L55)):

- Warmup ends after `warmup` frames or `opts.warmupMs` (default 2000 ms), whichever comes first.
- The whole run (warmup + collection) is capped at `opts.maxMs` (default 15 000 ms). When the cap is hit the report has
  however many frames were collected and `timedOut: true`, so slow scenes (1–8 fps) still print a report.
- A `setTimeout` at `maxMs + 2000` finishes the run if frames stop arriving (hidden tab, GPU stall).
- Calling `run` while another run is collecting finishes the old one first, as timed out.
- `opts.gpu: false` skips the GPU timers (CPU numbers only, no inspector installed). Default `true`.

### Per-pass GPU timing

Since #81. GPU timing runs only on WebGPU with the `timestamp-query` feature (`backend.hasTimestamp`). On WebGL2 every
GPU field reads `'n/a'` ([`GpuMs`](../../src/render/perfHarness.ts#L19)) and `gpuTimer` is `false`: ANGLE/Metal's
`EXT_disjoint_timer_query_webgl2` reports about 30 ms for every pass, so those numbers would mislead.

- While a timed run collects frames, the probe swaps `renderer.inspector` for a `PassTimerInspector` (an r188
  `InspectorBase`) that wraps every `renderer.render` call in its own r188 `GPUTimer`. The renderer's own inspector is
  restored when the run ends.
- [`classifyPass`](../../src/render/perfHarness.ts#L69) files each render under one of
  [`PASS_KINDS`](../../src/render/perfHarness.ts#L21): `shadows`, `reflection`, `scene`, `gtao`, `bloom`, `traa`, `output`,
  `other`, from the scene name and the render target's texture name. `ocean.ts` names its target `Ocean / Reflection` for this.
- [`exclusivePassTotals`](../../src/render/perfHarness.ts#L98) subtracts nested renders (shadow maps and post passes run
  inside the output pass) from their parent. With GPU timestamps it attributes time along the GPU timeline: each render
  owns the time from the previous render's end (or its own start, if later) to its own end, because tile-based GPUs report
  a pass's begin timestamp before the pass can run. A frame where any timer failed is left out.
- [`summarizePasses`](../../src/render/perfHarness.ts#L139) averages the timed frames into `passes` (per kind, plus `frame`
  for the whole frame; only kinds that ran), `gpuAvgMs` and `gpuP95Ms`. `gpuFrames` counts the frames whose timers were
  read back. Timer results arrive a few frames late; the report waits for them for at most 1 s.
- There is no forced GPU sync any more: the old `sync` option and the `sync`, `syncAvgMs`, `syncP95Ms` fields were removed.
  CPU render time is submit time, not GPU completion.

What the code still does not do: `bench` iterates the variant names but doesn't use the pass lists to skip anything, so
every variant measures the full frame, and `cpuSubmitMs` equals `msPerFrame`. So
[#18](https://github.com/RandoRos/godgame-ai/issues/18) is only partly fixed.

### Dev console handle: `window.__gg`

In dev builds (`import.meta.env.DEV`), `boot()` in [`main.ts`](../../src/main.ts) sets `window.__gg` to
`{ renderStats: () => view.renderStats(), info: view.renderer.info }` for testers on `/` (the game, not the preview), and
removes it on teardown. Production builds strip it. `renderStats()` returns GPU capabilities, terrain LOD, vegetation,
entity and shadow stats and the active post passes; `info` is the live `renderer.info`. Read `info` once per frame after
the outermost `render()` returns (see AGENTS.md).

Usage, in the browser console on `preview.html?perf=1`:

```js
await __perf.run()                       // 120 vsynced frames after 20 warmup frames, max 15 s
await __perf.run(300, 60, { maxMs: 30000 })
await __perf.run(120, 20, { gpu: false })  // CPU only
await __perf.bench(40, { full: [] }, 5)
```

Tests: `tests/renderPerf.test.ts` "perf harness": partial report on the time limit, GPU fields `n/a` without timestamps,
pass classification, nested-render subtraction with and without timestamps, untimed frames, and the per-pass summary.

## Baseline (#109)

Measured 2027-01-01 on `main` at ccfdf80 (plus the preset itself, which only adds preview code): Apple M3 Pro, headless
Chrome 159, WebGPU with `timestamp-query`, 1280×800 at pixel ratio 1, `sunT=0`. Each run is `__perf.run(120, 30,
{ warmupMs: 3000 })`; GPU columns are ms per frame, per-pass columns exclusive (see above). `–` = the pass didn't run.
`perf=1` orbits; the end-goal preset holds its fixed camera unless noted.

| Scene | q | Run | Calls | Triangles | cpuAvgMs | GPU frame ms (avg / p95) | shadows | reflection | scene | gtao | bloom | traa | output | rAF interval ms (avg / p95) |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `perf=1` | high | 1 | 235 | 1.82M | 3.36 | 6.62 / 8.19 | 0.01 | 0.09 | 5.35 | 0.27 | 0.32 | 0.24 | 0.35 | 16.67 / 16.9 |
| `perf=1` | high | 2 | 237 | 1.85M | 3.56 | 6.57 / 7.41 | 0.01 | 0.08 | 5.33 | 0.26 | 0.33 | 0.24 | 0.32 | 16.67 / 16.8 |
| `perf=1` | high | 3 | 246 | 1.82M | 3.65 | 6.78 / 9.96 | 0.03 | 0.07 | 5.55 | 0.27 | 0.31 | 0.23 | 0.31 | 16.67 / 16.8 |
| end-goal | high | 1 | 277 | 2.37M | 4.13 | 6.82 / 7.93 | – | 0.1 | 5.57 | 0.26 | 0.33 | 0.23 | 0.32 | 16.67 / 20.4 |
| end-goal | high | 2 | 277 | 2.37M | 4.16 | 6.67 / 7.73 | – | 0.1 | 5.44 | 0.25 | 0.32 | 0.23 | 0.32 | 16.69 / 20.5 |
| end-goal | high | 3 | 277 | 2.37M | 4.28 | 6.66 / 7.54 | – | 0.1 | 5.43 | 0.26 | 0.32 | 0.23 | 0.32 | 16.65 / 20.3 |
| `perf=1` | medium | 1 | 235 | 1.77M | 3.71 | 7.24 / 10.55 | 0.01 | 0.08 | 5.76 | 0.31 | 0.36 | 0.3 | 0.41 | 16.67 / 19.4 |
| `perf=1` | medium | 2 | 238 | 1.80M | 3.77 | 6.96 / 9.63 | 0.02 | 0.07 | 5.57 | 0.3 | 0.36 | 0.29 | 0.36 | 16.65 / 19.4 |
| `perf=1` | medium | 3 | 247 | 1.78M | 3.78 | 7.47 / 9.76 | 0.04 | 0.09 | 5.98 | 0.34 | 0.37 | 0.29 | 0.37 | 16.66 / 18.7 |
| end-goal | medium | 1 | 277 | 2.26M | 4.21 | 7.22 / 9.63 | – | 0.09 | 5.85 | 0.3 | 0.36 | 0.26 | 0.36 | 16.67 / 18.7 |
| end-goal | medium | 2 | 277 | 2.26M | 4.29 | 7.43 / 10.16 | – | 0.09 | 6.05 | 0.3 | 0.36 | 0.27 | 0.37 | 16.67 / 18.5 |
| end-goal | medium | 3 | 277 | 2.26M | 4.32 | 7.57 / 9.11 | – | 0.12 | 5.9 | 0.33 | 0.35 | 0.48 | 0.39 | 16.67 / 17.2 |
| `perf=1` | low | 1 | 212 | 1.57M | 3.38 | 6.15 / 7.60 | 0.01 | – | 5.58 | – | – | 0.38 | 0.18 | 16.67 / 17.4 |
| `perf=1` | low | 2 | 214 | 1.59M | 3.48 | 6.26 / 7.86 | 0.02 | – | 5.85 | – | – | 0.25 | 0.15 | 16.67 / 17.7 |
| `perf=1` | low | 3 | 224 | 1.59M | 3.50 | 6.59 / 9.50 | 0.04 | – | 6.16 | – | – | 0.24 | 0.15 | 16.67 / 17.0 |
| end-goal | low | 1 | 239 | 1.97M | 3.93 | 6.47 / 10.68 | – | – | 6.02 | – | – | 0.31 | 0.14 | 16.67 / 17.3 |
| end-goal | low | 2 | 239 | 1.97M | 3.98 | 6.93 / 9.70 | – | – | 6.44 | – | – | 0.31 | 0.18 | 16.67 / 16.9 |
| end-goal | low | 3 | 239 | 1.97M | 3.87 | 6.08 / 9.50 | – | – | 5.69 | – | – | 0.26 | 0.13 | 16.67 / 16.8 |
| end-goal `view=red` | high | 1 | 178 | 3.20M | 3.95 | 6.54 / 7.80 | – | 0.19 | 5.16 | 0.28 | 0.33 | 0.25 | 0.33 | 16.66 / 17.9 |
| end-goal `view=red` | high | 2 | 178 | 3.20M | 4.03 | 6.61 / 7.41 | – | 0.2 | 5.21 | 0.29 | 0.33 | 0.23 | 0.35 | 16.67 / 18.6 |
| end-goal `view=red` | high | 3 | 177 | 3.20M | 3.94 | 6.67 / 7.27 | – | 0.2 | 5.28 | 0.28 | 0.33 | 0.24 | 0.34 | 16.66 / 17.6 |
| end-goal `angle=orbit` | high | 1 | 286 | 2.46M | 4.44 | 8.07 / 10.62 | 0.04 | 0.12 | 6.55 | 0.32 | 0.37 | 0.28 | 0.39 | 16.66 / 20.1 |
| end-goal `angle=orbit` | high | 2 | 279 | 2.47M | 4.34 | 6.83 / 8.06 | 0.01 | 0.1 | 5.57 | 0.26 | 0.33 | 0.23 | 0.33 | 16.66 / 20.1 |
| end-goal `angle=orbit` | high | 3 | 286 | 2.59M | 4.57 | 6.96 / 9.44 | 0.03 | 0.11 | 5.7 | 0.25 | 0.32 | 0.23 | 0.32 | 16.67 / 19.8 |

**Budget (frame ≤ 16.7 ms, GPU ≤ ~12 ms, CPU ≤ ~6 ms on High): met.** The end-goal preset holds 60 FPS on High with
GPU 6.7 ms and CPU 4.2 ms. A 600-frame rAF sample without the probe had no frame over 16.8 ms, so the ~20 ms p95
intervals of the timed end-goal runs seem to come from the probe's timer inspector, not from the scene.

How to read these numbers:

- **GPU times at vsync are not costs.** Apple GPUs clock down until the frame just fits, so High, Medium and Low all
  read 6–7.5 ms, and turning layers off barely changes the number. For A/B work, measure at 2560×1600 (the agent
  browser's `set viewport 2560 1600`), where the GPU runs at full clock. There the end-goal preset on High reads
  14.1 ms GPU (scene 10.7, output 1.1, gtao 0.8, traa 0.7, bloom 0.5, reflection 0.2).
- **Other GPU work skews everything.** Another browser tab or agent rendering at the same time doubled every figure
  in these runs (bloom went from 0.3 to 5 ms). Check `ioreg -r -d 1 -c IOAccelerator | grep "Device Utilization"`
  before measuring, and distrust any run where reflection or bloom jumps.
- **`bench` doesn't measure frames.** Calls inside one animation frame don't advance `renderer.info.frame`, so
  per-frame node updates are skipped and a "frame" costs 0.5 ms of CPU instead of 3.6 ms.

Where the time goes (end-goal, High, 2560×1600, one layer off at a time with `applySettings` or `hide=`; GPU ms saved
from a 13.7–14.1 ms base, a range where the two methods disagree):

| Layer off | GPU saved | Notes |
|---|---|---|
| `renderScale` 0.75 | 4.1 | Fragment-bound: cost follows pixels, not triangles. |
| clouds and cloud shadows | 1.2 | |
| vegetation (`vegetationDensity: 0` or `hide=veg`) | 0.5–1.0 | −78 draws, −0.6 M triangles. |
| sun shadows (receiving; the cached maps don't re-render) | 0.9 | |
| props (`props: false` or `hide=props`: fields, animals, fences) | 0.4–0.8 | −22 draws, −0.7 M triangles. |
| AO | 0.8 | |
| bloom, contact shadows, TRAA | 0.5–0.6 each | |
| fires, rivers, terrain photo textures | 0.3–0.4 each | |
| houses, walkers | ~0 | LOD keeps them cheap at this distance. |

CPU (1280×800, High): 4.2 ms, of which update 0.5 and render submit 3.6. The 30 fires add about 0.5 ms, vegetation
about 0.5 ms and walkers about 0.2 ms.

## Historical measurements

[architecture/rendering.md](../architecture/rendering.md#historical-performance-notes-webgl-renderer) keeps the before/after tables measured on the
earlier WebGL renderer (`EffectComposer`, SMAA, single 4096 shadow map). They predate the WebGPU/TSL migration and were measured with
an older version of this harness that had its own per-pass GPU timing; treat them as history, not as current numbers.
