# World and tick (`src/sim/world.ts`)

**Purpose.** Creates a `WorldState` and advances it by one fixed step. Everything the sim does
happens inside [`tickWorld`](../../src/sim/world.ts#L62).

## Exports

| Symbol | Kind | Value / signature | Notes |
|---|---|---|---|
| [`createWorld`](../../src/sim/world.ts#L19) | function | `(terrain, seed = 1) => WorldState` | Spawns walkers and initialises ecology. |
| [`tickWorld`](../../src/sim/world.ts#L62) | function | `(world, rng) => void` | One fixed tick. |
| [`START_WALKERS`](../../src/sim/world.ts#L10) | const | `PACING.startWalkers` (4) | Walkers per tribe at start. |
| [`MANA_PER_POP`](../../src/sim/world.ts#L12) | const | `PACING.manaPerPop` (0.0012) | Mana per tick per housed person. |
| [`MANA_PER_WALKER`](../../src/sim/world.ts#L14) | const | `PACING.manaPerWalker` (0.0002) | Mana per tick per point of walker strength. |
| [`MAX_MANA`](../../src/sim/world.ts#L16) | const | `PACING.maxMana` (500) | Cap per tribe. |

The [`WorldState`](../../src/sim/types.ts#L152) shape is defined in `types.ts`: `tick`, `terrain`, `walkers`, `houses`,
`mana: [player, rival]`, `actions` (FIFO), `swamps`, `events` (FIFO), `stances`, `banners`, `winner`,
optional `ecology` and `bothTribesActive` (optional in the type; `createWorld` sets it to `false`).

## `createWorld(terrain, seed)`

1. Builds an empty world: tick 0, mana `[0, 0]`, both stances `'settle'`, no banners, `winner: null`, `bothTribesActive: false`.
2. Collects every flat tile (`terrain.isFlat`). If there is none it returns the empty world (no walkers, no ecology).
3. With `mulberry32(seed)`: picks a random flat tile for tribe 0, then samples 40 more and keeps the one
   farthest from tribe 0 for tribe 1.
4. For each tribe, spawns `START_WALKERS` walkers of strength 1 on random flat tiles within 3 tiles
   (Chebyshev) of its start.
5. Calls [`initEcology`](../../src/sim/ecology.ts#L70)`(world, rng, seed * 31 + 17)`: springs, rivers, moisture and forest.

`main.ts` calls `createWorld(createTerrain())`, so both the map seed and the world seed are 1.

## `tickWorld(world, rng)`, step by step

1. `world.tick++`.
2. If both tribes have at least one house or walker, set `world.bothTribesActive = true`. The flag lives on `WorldState`,
   so a cloned or serialized world keeps it. A world without the field (hand-built in tests) is treated as not yet active.
3. [`applyQueuedActions`](../../src/sim/actions.ts#L110): drain `world.actions` FIFO ([actions](actions.md)).
4. [`stepPeople`](../../src/sim/people.ts#L373): evictions, drowning, swamps, settling, movement, merging, combat, raids,
   house growth and releases ([people and houses](people-and-houses.md)).
5. Every [`ECO_PERIOD`](../../src/sim/ecology.ts#L9) (20) ticks: [`stepEcology`](../../src/sim/ecology.ts#L205) ([ecology](ecology.md)).
   On ticks that are also multiples of [`ECO_PUBLISH_PERIOD`](../../src/sim/ecology.ts#L22) (60) it publishes pending visible
   forest/road changes by bumping `ecoVersion`.
6. Mana: each walker adds `MANA_PER_WALKER × strength`, each house adds `MANA_PER_POP × housePopulation(h)`.
   Both tribes are then clamped to `MAX_MANA`.
7. Win check, only while `winner === null` and `world.bothTribesActive === true`: if exactly one tribe has
   any house or walker left, it wins and a `gameOver` event is emitted.
8. If there is no winner and `world.tick % AI_PERIOD === 0` (75), [`stepAI`](../../src/sim/ai.ts#L32) runs for tribe 1. The AI only
   queues actions, so they apply at the start of the next tick ([rival AI](ai.md)).

## Inputs and outputs

- Input: the `rng` passed in, and actions queued in `world.actions`.
- Output: mutated `world`, plus events appended to `world.events` (drain with [`drainEvents`](../../src/sim/events.ts#L19)).

## How it connects

`main.ts` calls `tickWorld` from the frame loop after [`advanceClock`](../../src/ui/debugPanelLogic.ts#L87) decides how many ticks are due.
[`TICK_MS`](../../src/main.ts#L14) = 100 lives in `main.ts`, so 10 ticks = 1 s at 1× speed.

## What to change

| Goal | Change |
|---|---|
| More or fewer starting walkers | `PACING.startWalkers` in [pacing.ts](../../src/sim/pacing.ts). |
| Mana income or cap | `PACING.manaPerPop`, `manaPerWalker`, `maxMana` ([pacing](pacing.md)). |
| Map seed | `createTerrain(size, seed)` in `main.ts` (currently defaults). |
| World/spawn seed | `createWorld(terrain, seed)` in `main.ts`. |
| Tick rng seed | `mulberry32(12345)` in `main.ts`. |
| Tick order | `tickWorld` body. Changing the order changes every replay; tests in `tests/world.test.ts`, `tests/integration.test.ts` and `tests/pacing.test.ts` depend on it. |

Tests: `tests/world.test.ts` checks that a cloned world keeps the `bothTribesActive` gate and still declares a winner, and that
an undefined gate never ends the game. `tests/integration.test.ts` compares a full-state snapshot (walkers, houses, mana, swamps,
actions, events, stances, banners, winner, `bothTribesActive`, heights, and every ecology array plus `ecoVersion` and
`hydroVersion`) of two identical runs: 2000 ticks, and a 6000-tick game that includes combat, attack stances and banners.
