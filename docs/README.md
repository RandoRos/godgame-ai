# godgame-ai developer documentation

A Populous-inspired god game in TypeScript and three.js. The player raises and lowers terrain tiles,
followers settle flat land and grow houses, and a rival AI tribe competes for the island.

This folder explains how the code works, what each module does, and where to change things.
Every value quoted here was read from the source. Code links point at a file and line, for example
[`PACING`](../src/sim/pacing.ts#L6). Line anchors are kept correct by `pnpm docs:check` /
`pnpm docs:fix` (see [Keeping links correct](#keeping-links-correct)).

There is also an interactive page, [`docs.html`](../docs.html), that imports the real constants from
`src/` so its tables cannot go stale. Open it with `pnpm dev` at `/docs.html`.

## Reading order

1. [Architecture overview](architecture/overview.md): the sim/render/ui split and what happens in one frame.
2. [Tuning cookbook](tuning.md): "where do I change X", with current values and caveats.
3. The area you want to change:
   - Simulation: [world and tick](sim/world-and-tick.md), [pacing](sim/pacing.md),
     [terrain](sim/terrain.md), [people and houses](sim/people-and-houses.md),
     [actions](sim/actions.md), [powers](sim/powers.md), [rival AI](sim/ai.md),
     [combat, stances, banners](sim/combat-stances-banners.md), [orders: Recall, Expand, Defend, Attack](sim/orders.md),
     [veteran houses and castle soldiers](sim/veterans-and-soldiers.md), [house consolidation](sim/house-consolidation.md),
     [sculpt cost and enemy territory](sim/sculpt-cost-and-territory.md), [events](sim/events.md),
     [hydrology](sim/hydrology.md), [water barriers, bridges and pathfinding](sim/bridges-and-pathfinding.md),
     [ecology](sim/ecology.md), [spatial index](sim/spatial-index.md).
     Background on data layout and sim performance: [architecture/simulation.md](architecture/simulation.md).
   - Rendering: [backend](render/backend.md), [world view](render/world-view.md),
     [terrain](render/terrain.md), [ocean](render/ocean.md), [rivers](render/rivers.md),
     [sky, light, clouds, shadows](render/sky-light-shadows.md), [post pipeline](render/post-pipeline.md),
     [models and props](render/models-and-props.md), [vegetation](render/vegetation.md),
     [instance chunks](render/instance-chunks.md), [contact skirts](render/contact-shadows.md), [effects](render/effects.md),
     [perf harness and preview](render/perf-harness.md), [settings and presets](render/settings.md).
     Summary page: [architecture/rendering.md](architecture/rendering.md).
     Migration history: [architecture/webgpu-migration.md](architecture/webgpu-migration.md).
     Target look and technology: [render/graphics-spec.md](render/graphics-spec.md).
   - UI: [camera](ui/camera.md), [picking](ui/picking.md), [brush and feedback](ui/brush.md),
     [input logic](ui/input-logic.md), [inspect cursor and hover card](ui/inspect-tooltip.md),
     [power bar](ui/power-bar.md), [command bar](ui/command-bar.md),
     [HUD](ui/hud.md), [minimap](ui/minimap.md), [alerts](ui/alerts.md), [game over](ui/game-over.md),
     [cursor](ui/cursor.md), [theme and icons](ui/theme-and-icons.md), [debug panel](ui/debug-panel.md), [audio](ui/audio.md),
     [settings panel](ui/settings-panel.md), [loading screen](ui/loading-screen.md).
4. [Technologies and workflow](technologies.md) and the [glossary](glossary.md).

Project rules (module boundaries, determinism, workflow) live in [`AGENTS.md`](../AGENTS.md).
These docs describe the code; AGENTS.md decides what is allowed.

## Architecture at a glance

```mermaid
flowchart LR
  subgraph entry["Entry points"]
    main["src/main.ts<br/>wiring + fixed-timestep loop"]
    prev["src/render/previewMain.ts<br/>preview.html"]
    uiprev["src/ui/previewMain.ts<br/>ui-preview.html"]
    docs["src/docs/main.ts<br/>docs.html"]
  end
  subgraph sim["src/sim (pure TS, deterministic, no three.js)"]
    world["world.ts<br/>createWorld, tickWorld"]
    actions["actions.ts<br/>action queue"]
    people["people.ts<br/>walkers, houses, combat,<br/>bridges, pathfinding"]
    terrain["terrain.ts<br/>heights, raise/lower"]
    powers["powers.ts + disasters.ts"]
    ai["ai.ts + aiState.ts + repair.ts"]
    eco["hydrology.ts + ecology.ts"]
    events["events.ts<br/>event buffer"]
    pacing["pacing.ts<br/>PACING tunables"]
  end
  subgraph render["src/render (three.js WebGPU/TSL, read-only)"]
    wv["worldView.ts<br/>createWorldView"]
    layers["terrain, ocean, rivers, models,<br/>vegetation, effects, post, sky"]
    settings["settings.ts<br/>RenderSettings, PRESETS"]
  end
  subgraph ui["src/ui (DOM + three.js picking)"]
    input["brush.ts / inputLogic.ts"]
    widgets["powerBar, commandBar, hud, minimap, inspect tooltip,<br/>alerts, gameOver, debug + settings panels"]
    cam["camera.ts"]
  end
  main --> world
  main --> wv
  main --> widgets
  input -- "PlayerAction (queueAction)" --> actions
  world --> actions & people & powers & ai & eco
  people & powers & actions --> events
  events -- "drainEvents" --> main
  main -- "update(world, events)" --> wv
  wv --> layers
  widgets -- "applySettings" --> wv
  settings --> wv
  docs -. "imports constants only" .-> pacing & settings
```

Arrows show calls or data flow. The render and UI layers read `WorldState`; only the sim writes it,
and the UI changes the world only by queueing `PlayerAction`s.

## How to run

Requirements: Node 24 and pnpm (see [technologies.md](technologies.md)).

| Command | What it does |
|---|---|
| `pnpm install` | Install dependencies. |
| `pnpm dev` | Vite dev server (default port 5173; pass `--port N --strictPort` to pin one). |
| `pnpm typecheck` | `tsc --noEmit` over `src/` and `tests/` (strict). |
| `pnpm test` | Vitest, headless (`vitest run`). Tests live in `tests/`. |
| `pnpm build` | `tsc && vite build`: type-checks `src/` and `tests/`, then emits every HTML entry listed in [`vite.config.ts`](../vite.config.ts) (`index.html`, `preview.html`, `ui-preview.html`, `docs.html`) into `dist/`. |
| `pnpm docs:check` | Verify that every anchored code link in `docs/**/*.md` points at its symbol. |
| `pnpm docs:fix` | Rewrite drifted anchors to the symbol's declaration line. |

Pages served by the dev server:

| Page | Entry | Purpose |
|---|---|---|
| `/` (`index.html`) | [`src/main.ts`](../src/main.ts) | The game. |
| `/preview.html` | [`src/render/previewMain.ts`](../src/render/previewMain.ts) → [`startPreview`](../src/render/preview.ts#L197) | Render-only preview with a fake world (two villages, walkers, a swamp). No sim. |
| `/ui-preview.html` | [`src/ui/previewMain.ts`](../src/ui/previewMain.ts) | Real sim world with every HUD widget, for screenshots. |
| `/docs.html` | [`src/docs/main.ts`](../src/docs/main.ts) | Interactive live reference (no three.js, no game). |

`preview.html` URL parameters, read in [`startPreview`](../src/render/preview.ts#L197):

| Param | Effect |
|---|---|
| `angle`, `dist`, `height`, `x`, `z`, `lookY` | Fixed camera: orbit angle (radians), orbit distance, camera height, look-at x/z, look-at height. Without `angle` the camera orbits slowly. |
| `sunT` | Freeze the animated sun at time `t` seconds. |
| `tier=1..5` | Frame the blue house of that tier up close. Add `red=1` for the red one. |
| `view=village` / `view=red` | High three-quarter view over the blue / red village. |
| `view=river` | The freshwater fixture map ([rivers](render/rivers.md#fixture-and-preview)) instead of the village world. |
| `shot=wide\|falls\|lake\|meander\|delta` | With `view=river`: framed camera on the whole map, the tiered cascade, the lake, the meander or the braided delta. Camera params override it. |
| `view=tsunami` | A deterministic Tsunami on the village island (or the end-goal map with `scale=endgoal`). `tt=<ticks since cast>` (default 12 ticks before landfall, landfall at 70), `tt=loop` to replay, `tt=-1` idle; `tx`, `tz` set the target; `terrace=1` terraces the south coast so the flood crosses two steps with cascades. See [Tsunami layer](render/effects.md#tsunami-layer-tsunamifxts). |
| `walkers=N` | Number of preview walkers (default 80, 240 with `perf=1`). |
| `perf=1` | Four villages, 60 houses, 240 walkers, and `window.__perf` (see [perf harness](render/perf-harness.md)). The sun is frozen at `t = 0` unless `sunT` is given. |
| `scale=endgoal` | End-goal stress preset (#109, implies `perf=1`): river fixture with 180 houses, 30 fires, 250 walkers and a dense forest, fixed camera (`angle=orbit` to orbit). See [perf harness](render/perf-harness.md#end-goal-stress-preset-scaleendgoal). |
| `q=low\|medium\|high\|ultra` | Apply a render preset. |
| `hide=veg,walkers,...` | Hide scene objects whose name starts with one of the prefixes. |

Pressing `q` in the preview toggles between the `high` and `low` presets. The preview also exposes
`window.__view`, `__world`, `__probe(u, v)`, `__labels(cols, rows)` and `__presets` for screenshot reviews.

`ui-preview.html` URL parameters (documented at the top of [`src/ui/previewMain.ts`](../src/ui/previewMain.ts#L1)):
`ticks=N` (pre-run N sim ticks, default 1200), `mana=N` (player mana), `demo=raise|lower|swamp|earthquake|tsunami`
(pin the brush feedback near the player village), `tip=<id>` (show a power bar tooltip), `dist=N` (camera distance),
`open=1` (expand the debug panel), `settings=1` (open the settings panel), `fresh=1` (ignore stored render settings).

## The live reference page (`docs.html`)

`docs.html` loads [`src/docs/main.ts`](../src/docs/main.ts). It imports constants from `src/sim`, `src/render/settings.ts` and the
three.js-free UI helpers (`theme.ts`, `icons.ts`, `debugPanelLogic.ts`, `settingsPanelLogic.ts`), and bundles the source text of
`src/**/*.ts` with Vite's `?raw` imports to find line numbers, doc comments and module-private constants. It never imports three.js
and does not start the game. Sections (each has a `#hash` URL):

| Section | What it does | Code |
|---|---|---|
| `#tunables` | Search and filter every constant: value, unit, time at 1×, description (from the doc comment), GitHub source line, Markdown page. Values marked "parsed" are module-private and read from the source text. | [`allTunables`](../src/docs/data.ts#L279), [`renderTunables`](../src/docs/tunables.ts#L14) |
| `#calculator` | Sliders for game speed, frame rate, fertility, timber bonus and housed population; shows real-time durations for walker steps, upgrades, growth, mana, combat, AI and ecology, including the `MAX_STEPS_PER_FRAME` cap. | [`renderCalculator`](../src/docs/calculator.ts#L76) |
| `#presets` | `RenderSettings` across low/medium/high/ultra with differences highlighted, settings-panel ranges and hints, and your stored `gg.renderSettings` if present. | [`renderPresets`](../src/docs/presets.ts#L10) |
| `#modules` | SVG map of every source file. Click a module for its purpose, exports (with line links), imports and importers; search by export name. Checks the AGENTS.md import rules live. | [`renderModules`](../src/docs/modules.ts#L196) |
| `#keys` | Controls, each verified against a pattern in the source. | [`renderKeys`](../src/docs/keys.ts#L48) |

To extend it: add rows in `src/docs/data.ts` (exported values are imported, private ones use `constNumber`/`matchNumber`),
and add a one-line purpose for new files to `INFO` in `src/docs/modules.ts` (unknown files still appear, marked "no description").
The page is plain TypeScript and DOM with no framework, so it can grow into a standalone HTML docs site.

## Keeping links correct

`scripts/docs-links.mjs` scans `docs/**/*.md` (not `docs/art`). For each relative link with a `#Lnn`
anchor and a backticked symbol in the link text, it checks that the symbol appears on that line.

- `pnpm docs:check` lists mismatches and exits 1 if there are any.
- `pnpm docs:fix` moves each wrong anchor to the line where the symbol is declared
  (`export`/`function`/`const`/`interface`/`type`/`class`), else an object field or method definition,
  else the first occurrence.
- For dotted text like `` `PACING.maxMana` `` the last segment (`maxMana`) is the symbol checked.

Run `pnpm docs:fix && pnpm docs:check` after merging code changes. If a symbol was renamed or removed,
the check reports "not found" and the link text needs a manual edit.
