# Technologies and workflow

## Stack

Versions are from `package.json` and the installed `node_modules` at commit `9f45868`.

| Technology | Version | Used for | Why (as far as the code and AGENTS.md show) |
|---|---|---|---|
| [Vite](https://vite.dev) | `^8.4.5` (8.4.6 installed) | Dev server with HMR, production build. | Fast TS dev loop with no bundler config beyond the page list. `main.ts` uses `import.meta.hot.dispose` to tear down on hot reload. |
| TypeScript | `~7.1.2` | All code. `pnpm typecheck` runs `tsc --noEmit`; `pnpm build` runs `tsc && vite build`. | Type-safe contracts between modules (`src/sim/types.ts`, `RenderSettings`). |
| three.js | `^0.188.0` (r188) | Rendering via `three/webgpu` (`WebGPURenderer`, node materials, `RenderPipeline`) and `three/tsl`; addons `SkyMesh`, `CSMShadowNode`, `GTAONode`, `BloomNode`, `TRAANode`, `BufferGeometryUtils`. | WebGPU with a built-in WebGL2 fallback, one shading language (TSL) for both backends, and node-based post effects. See [backend](render/backend.md) and [webgpu-migration.md](architecture/webgpu-migration.md). |
| Vitest | `^5.1.2` | Headless unit tests in `tests/` (`pnpm test` = `vitest run`). | Same TS/ESM pipeline as Vite. The sim has no three.js dependency so it runs in Node. |
| pnpm | | Package manager (`pnpm-lock.yaml`). | AGENTS.md. |
| Node | 24 | Runtime for tooling and tests. | AGENTS.md. |

`@types/three` `^0.188.0` is the only other dev dependency. AGENTS.md forbids new dependencies without the user's approval;
`scripts/docs-links.mjs` and the docs page use none.

### TypeScript settings ([`tsconfig.json`](../tsconfig.json))

`target es2023`, `module esnext`, `moduleResolution bundler`, `types: ["vite/client"]`, `noEmit`, `verbatimModuleSyntax`,
`erasableSyntaxOnly`, `noUnusedLocals`, `noUnusedParameters`, `noFallthroughCasesInSwitch`, `include: ["src"]`.
`strict` is not set explicitly. AGENTS.md says the project is strict; with TypeScript 7.1 strict checks are on by default
(I checked: a scratch file with an implicit `any` parameter and `let x: string = null` fails to compile with this compiler).
`tests/` is not in `include`, so `pnpm typecheck` does not type-check tests; Vitest transpiles them without type checks.

### Vite multi-page build ([`vite.config.ts`](../vite.config.ts))

`build.rolldownOptions.input` lists every HTML entry: `main` (`index.html`), `preview` (`preview.html`),
`uiPreview` (`ui-preview.html`) and `docs` (`docs.html`). The dev server serves any root `.html` without this list;
the list matters only for `pnpm build`.

## Module rules in one line each

- `src/sim` is pure TS: no three.js, deterministic, seeded rng only, advances only in `tickWorld`.
- `src/render` reads the world and never mutates it.
- `src/ui` changes the world only through queued actions.
- `src/sim/types.ts` and `src/render/settings.ts` are contracts; changes need orchestrator approval.

See [AGENTS.md](../AGENTS.md) for the full list and [architecture overview](architecture/overview.md) for how they fit together.

## Agent workflow (brief)

The project is built by several AI agents coordinated by an orchestrator chat. [AGENTS.md](../AGENTS.md) is the single source
of rules for all of them.

- **One worktree and branch per agent** under `/Users/rrostok/Development/godgame-ai-worktrees/<branch>`. Agents stay inside their
  module folder and report needed changes elsewhere instead of making them.
- **Integration.** The orchestrator merges branches into `integration` in the `verify` worktree (dev server on port 5181),
  then `integration` into `main` after review and tests pass. No force pushes, no rewriting `main`.
- **Custom agents** (configs in `~/.kiro/agents/`): `godgame-builder` (code and design, one module per worktree),
  `godgame-tester` (edits only `tests/**`, browser smoke checks), `godgame-runner` (installs, typecheck, test, build, git chores; no code edits),
  `godgame-art-director` (render look and models), `godgame-ui-designer` (HUD, icons, camera framing), plus a `semantic_reviewer` that reads diffs
  and returns findings by severity. Models per role are listed in AGENTS.md.
- **Definition of done for builders:** `pnpm typecheck && pnpm test` pass, new sim behaviour has tests, work committed on the branch,
  and a report of files, public API, test results, open concerns and what was not verified.
- **Browser checks** use the agent browser at `/Applications/Orca.app/Contents/Resources/agent-browser-darwin-arm64`, with screenshots in `/tmp`.
