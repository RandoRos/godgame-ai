# godgame-ai

A modern-3D, god-game inspired by Populous (working title). Player shapes terrain; followers settle flat land, build houses, grow, and fight a rival tribe.

## Stack
Vite, TypeScript (strict), three.js, Vitest, pnpm. No new dependencies without asking.

## Architecture rules
- `src/sim/**` is pure TypeScript. NEVER import `three` there. It must run headless in Vitest.
- `src/render/**` reads `WorldState` and draws it. It never mutates sim state.
- `src/ui/**` handles camera, picking, and input; it calls sim actions (raise/lower, powers).
- Contracts live in `src/sim/types.ts`. Changing them needs the conductor's approval.
- Simulation uses a fixed timestep (tick), independent of frame rate.

## Workflow
- One git worktree + branch per agent. Stay inside your module's folder.
- Run `pnpm typecheck && pnpm test` before reporting done.
- Reviewer agent checks the diff before merge to `main`. Tester agent only edits `tests/**`.
- Commits small and descriptive.

## Roles
terrain (src/sim/terrain), people (src/sim/people), render (src/render), ui (src/ui), tester (tests/**), cheap runner for installs/lint/build.
