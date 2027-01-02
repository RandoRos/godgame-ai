# Debug panel (`src/ui/debugPanel.ts`, `src/ui/debugPanelLogic.ts`)

**Purpose.** Bottom-right collapsible panel with game time, FPS, counts, mana, a speed control, pause/step and a button that
opens the visual settings panel. It also owns the fixed-timestep clock helper used by `main.ts`.

## Developer docs link

At the bottom of the panel, **📖 Developer docs ↗** opens `docs.html` (the live reference, built with the game) in a new
tab. The link uses `import.meta.env.BASE_URL`, so it works under a sub-path deploy too.

## Keys

| Key | Action |
|---|---|
| `` ` `` (Backquote) | Toggle the panel. |
| `Space` | Pause / resume (ignored when a button has focus). |
| `.` | Step one tick while paused (holding repeats). |

Keys are ignored with Ctrl/Meta/Alt or while typing in an input.

## Speed

| Symbol | Value | Meaning |
|---|---|---|
| [`SPEED_MIN`](../../src/ui/debugPanelLogic.ts#L3) / [`SPEED_MAX`](../../src/ui/debugPanelLogic.ts#L4) | 0.1 / 20 | Speed multiplier range. |
| [`SPEED_SNAPS`](../../src/ui/debugPanelLogic.ts#L5) | `0.1, 0.25, 0.5, 1, 2, 5, 10, 20` | The log slider snaps to these within [`SNAP_TOLERANCE`](../../src/ui/debugPanelLogic.ts#L10) (3% of travel). |
| [`SPEED_QUICK`](../../src/ui/debugPanelLogic.ts#L6) | `0.25, 1, 5, 20` | Quick buttons. |
| [`SLIDER_STEPS`](../../src/ui/debugPanelLogic.ts#L8) | 1000 | Integer slider resolution. |
| [`TICKS_PER_SECOND`](../../src/ui/debugPanelLogic.ts#L11) | 10 | Used for game time display. Must agree with `TICK_MS` in `main.ts`. |
| [`HOUSE_LEVEL_NAMES`](../../src/ui/debugPanelLogic.ts#L12) | Tent, Hut, Cottage, Manor, Castle | Labels for the houses-by-level row. |

At high speed the real rate is capped: `main.ts` runs at most `MAX_STEPS_PER_FRAME` = 8 ticks per frame, so at 60 fps
the sim can do at most 480 ticks/s = 48× real time in theory, but at 20× it needs 200 ticks/s, which fits. Lower frame rates
lower the cap (at 20 fps: 160 ticks/s, so 20× slows to 16×).

## Clock: `advanceClock`

[`advanceClock`](../../src/ui/debugPanelLogic.ts#L87)`(clock, dtMs, speed, paused, tickMs, maxSteps)` adds `dtMs × speed` to `clock.acc`, returns
`floor(acc / tickMs)` steps capped at `maxSteps`, and drops the backlog when the cap is hit (`dropped: true`). Paused clears it.

## Persistence

`localStorage['gg.debugPanel']` holds `{ open, speed }` as JSON ([`parseSettings`](../../src/ui/debugPanelLogic.ts#L63) tolerates bad data).
On creation the panel fires `onSpeed` once with the restored speed. It always starts unpaused.

## API

[`createDebugPanel`](../../src/ui/debugPanel.ts#L96)`(container, opts)`: options `onSpeed`, `onPause`, `onStep`, `onOpenSettings`, deprecated `onQuality`,
`initialSpeed`. Returns `update(stats)`, `setSpeed(m)`, `dispose()`. `main.ts` passes `onStep: step`, one `tickWorld(world, rng)` (plus the
sandbox cheats below when the sandbox is on).

## Dev sandbox: `/?sandbox`

A premade world for testing expensive powers such as Tsunami, in dev builds only (`pnpm dev`, then open `/?sandbox`).
[`parseSandbox`](../../src/ui/devSandboxLogic.ts#L25) reads the URL and returns null in production builds, so the
parameter does nothing there.

- **World:** the default island with world seed [`SANDBOX_WORLD_SEED`](../../src/ui/devSandboxLogic.ts#L14) = 3, which
  starts both villages on the coast.
- **Warp:** `boot()` simulates [`SANDBOX_WARP_MINUTES`](../../src/ui/devSandboxLogic.ts#L16) = 5 game minutes headless
  before the reveal (about 0.15 s), so both villages have grown. The game starts at 05:00, before the rival's power grace
  (6 min) and attack grace (8 min) end. Events from the warp are dropped.
- **Cheats for blue:** [`applySandboxCheats`](../../src/ui/devSandboxLogic.ts#L44) runs after every tick and holds the
  player's mana at `MAX_MANA` (500) and clears the player's power cooldowns, so Tsunami (300) and Earthquake can be cast
  back to back. It writes world state directly, outside the action queue. The rival plays normally.
- **Camera:** opens on the rival's coastal village (`startingCameraFor(world, 1)`), which is a Tsunami target.
- **Overrides:** `seed=<world seed>` (positive integer) and `warp=<game minutes>` (0 to
  [`SANDBOX_MAX_WARP_MINUTES`](../../src/ui/devSandboxLogic.ts#L18) = 30). Past 6 minutes the rival can cast powers
  back, and past 8 minutes it can attack. `sandbox=0` or `sandbox=false` turn the sandbox off.

Tests: `tests/debugPanel.test.ts`, `tests/devSandbox.test.ts` (parsing, cheats, and a guard that the default sandbox still
gives both tribes a Tsunami target).
