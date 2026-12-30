# Perf harness and render preview (`perfHarness.ts`, `preview.ts`)

## Render preview: `preview.ts`

[`startPreview`](../../src/render/preview.ts#L124)`(container)` runs the renderer on a fake world, without the sim:

- `FakeTerrain`: a fixed 64×64 ([`SIZE`](../../src/render/preview.ts#L10)) island with flat village plateaus and a raised castle terrace.
- [`PREVIEW_HOUSES`](../../src/render/preview.ts#L49): the `VILLAGE` template (one castle, two manors, cottages, huts, tents) placed for blue
  (north-west) and red (south-east, mirrored). With `perf=1` two more villages are added (60 houses total).
- Walkers commute between houses of their village in 100 ms steps; a 3×3 swamp patch sits at tile (27, 54).
- The sun follows a slow arc unless `sunT` is given. With `perf=1` and no `sunT` the sun is frozen at `t = 0`, so runs are
  comparable and the [shadow cache](sky-light-shadows.md#shadow-cache) measures camera motion rather than
  a sun that moves every frame. The camera orbits unless `angle` is given.
- It calls `view.update(world)` without events, so the world view diffs state itself.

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

## Historical measurements

[architecture/rendering.md](../architecture/rendering.md#historical-performance-notes-webgl-renderer) keeps the before/after tables measured on the
earlier WebGL renderer (`EffectComposer`, SMAA, single 4096 shadow map). They predate the WebGPU/TSL migration and were measured with
an older version of this harness that had its own per-pass GPU timing; treat them as history, not as current numbers.
