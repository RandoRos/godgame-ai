# AGENTS.md — godgame-ai

Rules for every agent (orchestrator, builders, reviewer, tester, runner) working in this repo.
This file is the single source of project rules. Don't duplicate them in `.kiro/steering/`.

## Project
A modern-3D god game inspired by Populous (working title; don't ship under the "Populous" name).
The player shapes terrain; followers settle flat land, build houses, grow, and compete with a rival tribe.

Stack: Vite, TypeScript (strict), three.js, Vitest, pnpm. Node 24.

## Commands
- `pnpm dev` — dev server. `preview.html` = render-only preview with a fake world.
- `pnpm typecheck` — must be clean.
- `pnpm test` — Vitest, headless.
- `pnpm build` — production build.

## Architecture
| Folder | Owns | May import |
|---|---|---|
| `src/sim/` | Terrain, people, world tick. Pure TypeScript. | nothing outside `src/sim` |
| `src/render/` | Draws `WorldState` with three.js. Never mutates sim state. | `three`, `src/sim` types |
| `src/ui/` | Camera, picking, brush, HUD. Calls sim actions. | `three`, `src/sim` |
| `src/main.ts` | Wiring and the fixed-timestep loop. Orchestrator only. | everything |
| `tests/` | Vitest tests. Tester agent only. | everything |

Hard rules:
- Never import `three` in `src/sim/**`. The sim must run headless in Vitest.
- `src/sim/types.ts` is the contract between modules. Change it only with orchestrator approval, and say so in your report.
- The sim is deterministic: all randomness comes from a seeded `mulberry32` rng passed in. No `Math.random()`, no `Date.now()` in `src/sim`.
- The sim advances only in `tickWorld` at a fixed step (`TICK_MS` in `main.ts`), never per frame.
- No new dependencies without the user's approval.

## Art direction
Targets: `docs/art/reference-target-3.jpg` is the current main target; `docs/art/README.md` lists every reference, including the detail sheets for terrain, riverbanks and buildings, the texture sheets for grass, rock, dirt, cobble and sand, and the seamless building and foliage textures in `docs/art/textures/`. Stylized-realistic premium fantasy god game, high detail, warm sunlight.
- **Multiple passes (owner decision):** art and graphics work runs in several passes, not one. After each pass, compare fixed screenshots against the references, with an independent review in a fresh context, and list the gaps; the next pass fixes them. Stop when the remaining gaps are minor or the perf budget is reached, and say which.
- **Fidelity target (owner decision):** the four end-goal images `docs/art/reference-endgoal-{fortified,terraform,citadel-knight,burning-raid}.jpg`, at 60 FPS on High (see Verification scope). Their debug-panel FPS and HUD numbers are not targets.
- Tribe identity must stay readable at the default zoom: units, banners and shields in clear blue and red.
- Terrain keeps the Populous terraced look, but each height step reads as a cliff with layered rock and earth strata, topped by lush grass with a soft grass lip. Sandy beaches, rocks in the surf.
- Water: clear turquoise shallows, deep teal-blue sea, white surf foam along coasts, soft clouds and haze.
- Buildings: dense medieval villages (thatched and timber-framed cottages, stone houses, natural thatch/shingle/slate roofs with tribe identity on banners, flags, shields, units and trim, castles with banners), fences, fields, animals, trees.
- UI: ornate dark teal/navy glass panels with gilded bevelled frames, hand-made SVG icons, glowing gold brush feedback.

## Coordinate conventions
- Vertex `(x, z)` sits at world position `(x, height, z)`. One world unit = one tile. The terrain mesh has no offset.
- Tile `(x, z)` spans vertices `x..x+1`, `z..z+1`. Its centre is `(x + 0.5, z + 0.5)`.
- `heights` is row-major: index `z * (size + 1) + x`. Integer levels, `MIN_HEIGHT..MAX_HEIGHT`.
- Neighbouring vertices (8-neighbour) differ by at most 1 level. Change heights only through `raise`/`lower`, never by writing `heights` directly.
- `Terrain.heightAt` rounds to the nearest vertex. For a smooth surface height at a continuous position, use `groundY` in `src/render/worldView.ts`.
- A tile is buildable when `isFlat(x, z)`: all four corners equal and above `WATER_LEVEL`.
- Tribe 0 = player (blue), tribe 1 = rival (red).
- House levels are 1..`HOUSE_LEVELS` (5): tent, hut, cottage, manor, castle.
- Player raise/lower act on one tile (see `PlayerAction` in types.ts); the brush marker shows exactly that tile.
- Use `terrain.size`, not `GRID_SIZE`, in code that receives a terrain.

## Workflow
- Merging and verification happen in the `verify` worktree on branch `integration` (dev server on port 5181). Don't switch branches in the main repo folder.
- One git worktree and branch per agent: `/Users/rrostok/Development/godgame-ai-worktrees/<branch>`.
- Stay inside your module's folder. If you need a change elsewhere, report it; don't make it.
- The orchestrator merges branches into `integration` (or a round branch such as `next`); those reach `main` only through a reviewed pull request.
- Small commits with an imperative subject line, e.g. `Add flood power to sim`.
- Never force-push, rewrite `main`, or delete branches or worktrees you didn't create.

## Definition of done (builders)
1. `pnpm typecheck && pnpm test` pass in your worktree.
2. New sim behaviour has unit tests in `tests/`.
3. Committed on your branch.
4. Report back: files changed, public API, test results, open concerns. Say plainly what you did not verify (e.g. "not checked in a browser").

## Verification scope
Verify what the change touches, and nothing more. Long game runs are slow and expensive; they belong to sim work.

| Change | Verify with | Don't |
|---|---|---|
| Graphics: `src/render/**`, models, materials, shaders, water, lighting, post | `preview.html` scenes (`view=village`, `red`, `river`; `shot=`, `tier=`, `sunT=`, `q=`) or a new fixture in `src/render/preview.ts`. Always verify on **WebGPU** (screenshots, console errors, `preview.html?perf=1` for draws, triangles and frame time). Render unit tests. For shader/MRT/post or renderer-init changes, also do one WebGL2 load (`navigator.gpu` hidden) and check for console errors; exact WebGL2 visual parity is not required. | Play the game, run debug speed, wait for game time to pass, or chase pixel-exact WebGL2 parity on routine PRs. |
| UI widgets and HUD look | `ui-preview.html`, plus one load of `/` on WebGPU for layout in context. | Long sessions or WebGL2 runs. |
| Simulation and mechanics: `src/sim/**`, AI, pacing, combat, ecology, hydrology | Headless Vitest runs over several seeds and long game spans (10–60 game minutes), determinism tests. Run one short WebGPU browser smoke (at most 60 s at 20×) only when the change is visibly player-facing. | Rely on a browser session to judge balance, or run a browser smoke for pure internal sim guards with headless coverage. |
| Boot and wiring: `src/main.ts`, `worldView.ts` wiring, settings plumbing | One full load of `/` on **WebGPU**, console errors, a short look around (check WebGL2 only if renderer init or fallback code changed). | Long sessions or redundant WebGL2 runs. |

- Measure `renderer.info` once per frame, after the outermost `render()` returns. Its counters accumulate across nested render passes.
- A full playtest happens once per round, by the tester, after merging. Builders don't repeat it.

### Comparable screenshots (art, graphics, UI)
Keep visual checks reproducible so before/after diffs are real:
- **Fixed capture spec**: viewport `1280×800`, quality `q=high`, and frozen sun `sunT=0` so framing and lighting stay identical across commits.
- **Before / after pairs**: capture the same canonical URL on `main` (or the base branch) and on the feature branch (`/tmp/before-<shot>.png`, `/tmp/after-<shot>.png`) and inspect side-by-side — plus against `docs/art/reference-target-3.jpg` for art/look work.
- **Canonical shot URLs (capture only what changed)**:
  - Terrain, lighting, shaders, village look: `preview.html?view=village&sunT=0&q=high` (and `view=red` for rival colours).
  - Building or unit models: `preview.html?tier=<1..5>&sunT=0&q=high` (add `&red=1` if tribe-tinted).
  - Rivers, lakes, bridges, water: `preview.html?view=river&shot=wide&sunT=0&q=high` plus the relevant close-up (`shot=falls|lake|meander|delta`).
  - UI & HUD: `ui-preview.html` plus one fixed load of `/` at `1280×800`.
- **Primary backend (WebGPU)**: always verify on native WebGPU (`WebGPURenderer`). For shader/MRT/post or renderer-init/fallback changes, also do one WebGL2 load (`navigator.gpu` hidden) and check for console errors — minor visual differences on WebGL2 are acceptable, and WebGL2 screenshots/perf are not needed on routine PRs.
- **Perf budget (owner decision): 60 FPS on High.** On the reference machine (Apple M3 Pro, WebGPU, 1280×800, `q=high`): frame ≤ 16.7 ms, GPU ≤ ~12 ms, CPU `cpuAvgMs` ≤ ~6 ms. The 28 FPS in the art targets' debug panels is not a target.
- **Perf delta**: every render PR includes a before/after delta from `preview.html?perf=1&sunT=0` on WebGPU (`calls`, `triangles`, `cpuAvgMs`, GPU pass times), and from the end-goal stress preset `preview.html?perf=1&scale=endgoal&sunT=0&q=high` (180 houses, 30 fires, 250 walkers; baseline in `docs/render/perf-harness.md`). A PR that breaks the budget optimises first or moves the cost to a lower quality preset; it doesn't merge over budget.

## Roles and models
Pick the cheapest tier that fits the task's ambiguity; escalate up one tier only when blocked, touching shaders or `src/sim/types.ts` contracts, or making open-ended architecture/design calls.

| Tier | Models (Claude / Google) | Roles & task scope |
|---|---|---|
| **Top** (flagship reasoning) | `claude-opus-5.5` / `Gemini Neon (High)` | **Orchestrator** (architecture, contracts, planning, hard debugging), **Art director** (shaders/TSL, lighting, visual look), **Complex Builder** (hydrology, AI, pathfinding, renderer rewrites). |
| **Mid** (balanced workhorse) | `claude-sonnet-5.5` / `Gemini Carbon (Medium)` or `Gemini Neon (Medium)` | **Standard Builder** (well-scoped features, tooltips, tuning, fixtures, clear bug fixes), **UI designer** (HUD, CSS, icons; escalate to Top only for new visual systems), **Reviewer** (diff & invariant review), **Tester** (Vitest tests, browser verification, repros). |
| **Fast** (cheap, high-volume) | `claude-haiku-5.5` / `Gemini Helium` (`flash` / `flash_lite`) | **Runner** (`typecheck`, `test`, `build`, git chores, scripted screenshot runs, filing/listing GitHub issues, opening PRs from a written summary) and simple codebase grep/lookups. |

| Role | Agent | Default tier |
|---|---|---|
| Orchestrator | this chat | Top |
| Builder (complex: architecture, shaders, sim core) | `godgame-builder` | Top |
| Builder (scoped: features, tuning, wiring, fixes) | `godgame-builder` | Mid |
| Art director (render look, models, shaders) | `godgame-art-director` | Top |
| UI designer (HUD, icons, camera framing) | `godgame-ui-designer` | Mid |
| Reviewer | `semantic_reviewer` | Mid |
| Tester | `godgame-tester` | Mid |
| Runner (install, lint, build, git & GH chores) | `godgame-runner` | Fast |

- Reviewer: reads the diff, edits nothing, returns a verdict with findings by severity and `file:line`.
- Tester: edits only `tests/**`. Reports bugs with a minimal repro instead of fixing `src/`. Browser checks use `/Applications/Orca.app/Contents/Resources/agent-browser-darwin-arm64`; screenshots go to `/tmp`.
- Runner: runs commands and reports output. Doesn't change code.

### Model and effort for graphics work (owner decision)
- **Graphics epic #78 and its sub-issues always run on the Top tier at the highest effort**, including small look tweaks. Claude: `godgame-art-director` on `claude-opus-5.5`. Gemini: `Gemini Neon (High)`. Never a Mid or Fast model for this work.
- **Reviews** of #78 PRs also run on the Top tier.
- **Effort comes from the chat, not the agent.** Kiro agent configs (`~/.kiro/agents/*.json`) set `model` only; there is no effort field. Before dispatching #78 work, the orchestrator checks that the chat's **Effort** slider (under the model picker) is at the top level. If it isn't, ask the owner to raise it first.
- **Don't downgrade the agent configs.** `godgame-art-director`, `godgame-builder` and `godgame-ui-designer` stay on `claude-opus-5.5`; change them only with the owner's approval.
- If Kiro workflows get enabled later (`kiroAgent.workflows.enabled`), pin `effortLevel` to the highest level in the recipe for these steps.

## GitHub
Repo: https://github.com/RandoRos/godgame-ai (public). Applies to every agent, including Gemini.
- Never push to `main`. A ruleset enforces it: pull request required, no force push, no deletion. Changes reach `main` only by a pull request that the user merges.
- Push feature or round branches, then open a pull request. Base it on `main`, or on the branch it builds on (stacked PRs). Say so in the description.
- Pull request description: what changed and why, how it was verified (commands, browser checks, backends), and what was not verified. Link issues with `Fixes #N` or `Refs #N`.
- Known bugs, open questions and follow-ups go in the issue tracker, not in this file or in code comments. Search before filing to avoid duplicates. One problem per issue, with `file:line` pointers, repro steps and the expected result.
- Keep the backlog roadmap in sync: whenever you file a new issue or open a PR that fixes/closes an existing issue, update `ISSUES` and `ROADMAP` in `scripts/roadmap-svg.mjs`, run `node scripts/roadmap-svg.mjs` (regenerates `docs/roadmap-effort-map-{light,dark}.svg` and `docs/roadmap.html`), and update the matching entries in `README.md`.
- Labels: `bug`, `enhancement`, `design` (needs a user decision), `sim`, `render`, `ui`, `art`, `performance`, `tech-debt`, `dev-tools`, `build`, `documentation`.
- Don't merge pull requests, close other people's issues, or change repo settings unless the user asks.
- Authentication: pushes and API calls use a fine-grained token scoped to this repo (Contents, Pull requests, Issues), stored in the macOS Keychain as `godgame-ai-gh`. Read it only at the point of use; never print it, log it, commit it, or put it in a command line or a file.

## Known issues
Tracked in GitHub issues: https://github.com/RandoRos/godgame-ai/issues
