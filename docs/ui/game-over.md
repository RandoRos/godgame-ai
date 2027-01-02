# Game over (`src/ui/gameOver.ts`)

**Purpose.** The ornate Victory / Defeat modal shown when `world.winner !== null`.

[`createGameOverOverlay`](../../src/ui/gameOver.ts#L35)`(container, { onRestart })` returns `update(world)` and `dispose()`.

- Title "Victory" (winner 0) or "Defeat" (winner 1) with a one-line subtitle.
- Stats: game time ([`formatGameTime`](../../src/ui/debugPanelLogic.ts#L53)), your population, your houses, rival houses.
- **Play Again** calls `onRestart`; `main.ts` passes `location.reload()`.
- **Keep Watching** dismisses the modal; the sim keeps running (`tickWorld` keeps ticking with a winner set, but the AI stops).

The winner is decided in [`tickWorld`](../../src/sim/world.ts#L94) ([world and tick](../sim/world-and-tick.md)).
