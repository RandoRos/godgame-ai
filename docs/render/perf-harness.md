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
| `run(frames = 120, warmup = 20, opts?)` | Resolves with a [`PerfReport`](../../src/render/perfHarness.ts#L26): CPU avg/p95, update vs render CPU, rAF interval avg/p95, draw calls and triangles from `renderer.info`, plus `timedOut` and `wallMs`. Also logged as `[perf]`. |
| `bench(n = 60, variants = { full: [] }, reps = 3)` | Renders `n` frames back to back per variant and reports the median ms/frame. Logged as `[perf bench]`. |

`run` limits ([`PerfRunOptions`](../../src/render/perfHarness.ts#L55)):

- Warmup ends after `warmup` frames or `opts.warmupMs` (default 2000 ms), whichever comes first.
- The whole run (warmup + collection) is capped at `opts.maxMs` (default 15 000 ms). When the cap is hit the report has
  however many frames were collected and `timedOut: true`, so slow scenes (1–8 fps) still print a report.
- A `setTimeout` at `maxMs + 2000` finishes the run if frames stop arriving (hidden tab, GPU stall).
- Calling `run` while another run is collecting finishes the old one first, as timed out.

What the code does not do, despite the file's header comment:

- No GPU timer queries: `gpuTimer` is always `false` and `gpuAvgMs`/`gpuP95Ms` are 0.
- `bench` iterates the variant names but does not use the pass lists to skip anything, so every variant measures the full frame.
- `passes` contains only a `frame` entry.
- `opts.sync` is accepted but ignored; the report always has `sync: false` and zero sync times.

Usage, in the browser console on `preview.html?perf=1`:

```js
await __perf.run()                       // 120 vsynced frames after 20 warmup frames, max 15 s
await __perf.run(300, 60, { maxMs: 30000 })
await __perf.bench(40, { full: [] }, 5)
```

Tests: `tests/renderPerf.test.ts` "perf harness" (partial report on time limit).

## Historical measurements

[architecture/rendering.md](../architecture/rendering.md#historical-performance-notes-webgl-renderer) keeps the before/after tables measured on the
earlier WebGL renderer (`EffectComposer`, SMAA, single 4096 shadow map). They predate the WebGPU/TSL migration and were measured with
an older version of this harness that had per-pass GPU timing; treat them as history, not as current numbers.
