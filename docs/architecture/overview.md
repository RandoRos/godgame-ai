# Architecture overview

The code is split into three modules with one-way dependencies, plus an entry file that wires them.

| Folder | Owns | Imports | Key entry points |
|---|---|---|---|
<<<<<<< HEAD
| `src/sim/` | Terrain, people, houses, powers, AI, hydrology, ecology, events. Pure TypeScript. | Nothing outside `src/sim`. | [`createWorld`](../../src/sim/world.ts#L33), [`tickWorld`](../../src/sim/world.ts#L94), [`queueAction`](../../src/sim/actions.ts#L106), [`drainEvents`](../../src/sim/events.ts#L19) |
| `src/render/` | Draws a `WorldState` with three.js `WebGPURenderer` (WebGPU, with automatic WebGL2 fallback). Never writes sim state. | `three`, sim types. | [`createWorldView`](../../src/render/worldView.ts#L120), [`RenderSettings`](../../src/render/settings.ts#L7) |
=======
| `src/sim/` | Terrain, people, houses, powers, AI, hydrology, ecology, events. Pure TypeScript. | Nothing outside `src/sim`. | [`createWorld`](../../src/sim/world.ts#L33), [`tickWorld`](../../src/sim/world.ts#L94), [`queueAction`](../../src/sim/actions.ts#L106), [`drainEvents`](../../src/sim/events.ts#L19) |
| `src/render/` | Draws a `WorldState` with three.js `WebGPURenderer` (WebGPU, with automatic WebGL2 fallback). Never writes sim state. | `three`, sim types. | [`createWorldView`](../../src/render/worldView.ts#L120), [`RenderSettings`](../../src/render/settings.ts#L7) |
>>>>>>> origin/main
| `src/ui/` | Camera, picking, pointer input, HUD widgets, debug and settings panels. Changes the world only by queueing actions. | `three`, `src/sim`. | [`createCameraController`](../../src/ui/camera.ts#L60), [`attachInput`](../../src/ui/brush.ts#L311) |
| `src/main.ts` | Creates terrain, world, view and every widget, runs the fixed-timestep loop. | Everything. | [`TICK_MS`](../../src/main.ts#L18), [`MAX_STEPS_PER_FRAME`](../../src/main.ts#L19) |
| `src/docs/` | The interactive `docs.html` reference. | `src/sim`, `src/render/settings.ts`, three.js-free UI helpers. | [`src/docs/main.ts`](../../src/docs/main.ts) |

The shared contract between modules is [`src/sim/types.ts`](../../src/sim/types.ts): [`WorldState`](../../src/sim/types.ts#L271),
[`Terrain`](../../src/sim/types.ts#L7), [`PlayerAction`](../../src/sim/types.ts#L132), [`SimEvent`](../../src/sim/types.ts#L210).
AGENTS.md says it changes only with orchestrator approval. [`RenderSettings`](../../src/render/settings.ts#L7) plays the same role between the settings panel and the renderer.

## Boot sequence

`index.html` paints a static copy of the [loading screen](../ui/loading-screen.md) before any module loads.
`main.ts` then adopts it with [`createLoadingScreen`](../../src/ui/loadingScreen.ts#L352) and runs `boot()`, an async
function that yields a paint ([`nextPaint`](../../src/ui/loadingScreen.ts#L331)) between stages so the bar moves:

1. **Shaping the land**: `createTerrain()`, `createWorld(terrain)`, the tick rng.
2. **Painting the world**: [`createWorldView`](../../src/render/worldView.ts#L120) (texture bakes, sky, materials; it also starts
   `renderer.init()`), every HUD widget and input handler, then a first full `view.update(world)`.
3. **Waking the renderer**: awaits [`view.ready`](../../src/render/worldView.ts#L879) and logs the backend (`webgpu` or `webgl2`).
4. **Compiling shaders**: [`view.warmUp`](../../src/render/worldView.ts#L756)`(onProgress)` (since #32), with pipeline progress on the bar.
   It temporarily shows hidden objects (banners, empty VFX and prop meshes, the swamp mesh with a placeholder triangle, all
   moved out of sight) so `renderer.compileAsync` builds their pipelines too, then restores them. The first attack or cast no
   longer stalls on a shader compile.
5. **First light**: two warm-up `update` + `render` frames behind the screen.

Only then is the animation loop registered, so the sim clock starts at the reveal and no game time passes
while loading. The screen fades out over 400 ms (instant with reduced motion) and is removed.
If any stage throws (for example no WebGPU and no WebGL2), the screen shows the error and a hint instead of a blank page.

Every widget and listener created in `boot()` pushes a disposer. The HMR `dispose` hook sets `disposed`, runs
them in reverse and clears `#app`; `boot()` checks `disposed` after every `await`, so a reload mid-boot stops cleanly.

## Data flow in one frame

`main.ts` registers one callback with `view.renderer.setAnimationLoop` at the end of the boot sequence, after
[`view.ready`](../../src/render/worldView.ts#L879) (the `WebGPURenderer.init()` promise) resolved and the first frames rendered. Each frame it does the following, in this order:

1. `dt` = time since the last frame, clamped to 0..250 ms. A smoothed FPS value is updated.
2. [`advanceClock`](../../src/ui/debugPanelLogic.ts#L87)`(clock, dt, speed, paused, TICK_MS, MAX_STEPS_PER_FRAME)` adds `dt × speed`
   to an accumulator and returns how many whole ticks of `TICK_MS` (100 ms) are due. At most
   `MAX_STEPS_PER_FRAME` (8) run; any extra backlog is dropped, so at high speed the game slows
   down instead of stalling a frame. While paused the accumulator is cleared.
3. [`tickWorld`](../../src/sim/world.ts#L94)`(world, rng)` runs that many times. It drains the action queue, steps people,
   ecology, mana, the win check and the AI (see [world and tick](../sim/world-and-tick.md)).
4. [`drainEvents`](../../src/sim/events.ts#L19)`(world)` takes every event emitted during those ticks (and by any direct sim call).
5. The events go to the alert feed (`alerts.pushEvents`), then the debug panel gets fresh stats.
6. `camCtl.update(dt)` moves the camera.
7. [`view.update`](../../src/render/worldView.ts#L486)`(world, events)` syncs render state. With `events` given it rebuilds only what
   the events say changed (terrain, houses, swamps, banners) and spawns effects.
8. Brush feedback, cursor and the [inspect tooltip](../ui/inspect-tooltip.md) follow the power bar and command bar state
   (with `queuedHeights.canEdit` / [`canEditTile`](../../src/sim/actions.ts#L92) on projected state for the hovered tile while
   Raise/Lower is armed), then minimap, power bar, command bar, HUD and game-over overlay update from `world` (power bar and HUD
   receive projected mana so queued spend while paused stays in sync).
9. [`view.render()`](../../src/render/worldView.ts#L589) draws: LOD and culling, sky and water uniforms, the optional ocean
   reflection pass, then either the post pipeline or a direct render.

Input does not touch the world directly. Pointer and key handlers call `emit`, which calls
[`queueAction`](../../src/sim/actions.ts#L106). Queued actions apply at the start of the next `tickWorld`.
Power actions arrive from the UI with integer tile coordinates; `emit` in `main.ts` shifts them to the
tile centre (`x + 0.5`, `z + 0.5`) because the sim treats power targets as continuous points.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser (setAnimationLoop)
  participant M as main.ts
  participant UI as UI widgets / input
  participant S as sim (tickWorld)
  participant V as WorldView
  UI->>S: queueAction(world, action)  (any time, from pointer/key handlers)
  B->>M: frame(now)
  M->>M: advanceClock(clock, dt, speed, paused, TICK_MS, MAX_STEPS_PER_FRAME)
  loop steps (0..8)
    M->>S: tickWorld(world, rng)
    S->>S: applyQueuedActions, stepPeople, stepEcology (every ECO_PERIOD), mana, win check, stepAI (every AI_PERIOD)
  end
  M->>S: drainEvents(world)
  S-->>M: SimEvent[]
  M->>UI: alerts.pushEvents(events), debug.update(stats)
  M->>UI: camCtl.update(dt)
  M->>V: update(world, events)
  M->>UI: brush, cursor, inspect tooltip, minimap, powerBar, commandBar, hud, gameOver .update(world)
  M->>V: render()
```

## Determinism rules

The sim must give the same result for the same seed and the same action sequence. The code enforces
this by convention, and the rules are listed in AGENTS.md:

- All randomness comes from [`mulberry32`](../../src/sim/terrain.ts#L7) generators passed in as `rng`. `main.ts` creates
  `createTerrain()` (seed 1), `createWorld(terrain)` (seed 1) and the tick rng `mulberry32(12345)`.
- No `Math.random()` or `Date.now()` in `src/sim`.
- The sim advances only inside `tickWorld`, at a fixed step. Frame rate never changes the outcome;
  only how many ticks run per frame.
- Player and AI intents go through the action queue (`world.actions`) and are applied inside the tick.
- Arrays are processed in order and removals keep order ([`compactMarked`](../../src/sim/spatial.ts#L200)), because every walker
  draws from the shared rng in array order. See [architecture/simulation.md](simulation.md).

Caveats visible in the code:

- The debug panel's single-step button calls `tickWorld(world, rng)` directly from `main.ts`
  (`onStep`). That is still a normal tick, so replay is unaffected.
- Some sim bookkeeping lives outside `WorldState`, in `WeakMap`s: the id counter ([`allocId`](../../src/sim/people.ts#L233)), the
  [spatial index](../sim/spatial-index.md) cache, the AI memory ([`aiMemory`](../../src/sim/aiState.ts#L53): provocation, waves,
  recall window), bridge construction progress and the pathfinding flow fields
  ([bridges](../sim/bridges-and-pathfinding.md)). A cloned world loses the AI memory and bridge progress. The win/loss gate `bothTribesActive` is a `WorldState` field, so cloned worlds keep it.
- `WorldEcology.ecoPending` is render bookkeeping inside the state: it only decides when `ecoVersion` is bumped and never
  feeds back into sim results ([ecology](../sim/ecology.md#publishing-cadence)).

`tests/integration.test.ts` checks determinism with a full-state snapshot, including every ecology array, `ecoVersion` and
`bothTribesActive`, over 2000 ticks and over a 6000-tick game with combat.

## Where to go next

- [Tuning cookbook](../tuning.md) for "where do I change X".
- [Rendering summary](rendering.md) and the per-module pages under `docs/render/`.
- [Simulation data layout and performance](simulation.md).
