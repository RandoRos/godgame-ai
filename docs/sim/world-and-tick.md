# World and tick (`src/sim/world.ts`)

**Purpose.** Creates a `WorldState` and advances it by one fixed step. Everything the sim does
happens inside [`tickWorld`](../../src/sim/world.ts#L94).

## Exports

| Symbol | Kind | Value / signature | Notes |
|---|---|---|---|
| [`createWorld`](../../src/sim/world.ts#L33) | function | `(terrain, seed = 1) => WorldState` | Spawns walkers and initialises ecology. |
| [`tickWorld`](../../src/sim/world.ts#L94) | function | `(world, rng) => void` | One fixed tick. |
| [`START_WALKERS`](../../src/sim/world.ts#L14) | const | `PACING.startWalkers` (4) | Walkers per tribe at start. |
| [`START_SITE_RADIUS`](../../src/sim/world.ts#L25) | const | 4 | Chebyshev radius of the window checked around a start site. |
| [`START_MIN_FLAT`](../../src/sim/world.ts#L30) | const | 35 | Flat, river-free tiles (of 81) a start site needs in that window. |
| [`START_MANA`](../../src/sim/world.ts#L16) | const | `PACING.startMana` (5) | Mana per tribe at start. |
| [`MANA_PER_POP`](../../src/sim/world.ts#L18) | const | `PACING.manaPerPop` (0.00065) | Mana per tick per housed person. |
| [`MANA_PER_WALKER`](../../src/sim/world.ts#L20) | const | `PACING.manaPerWalker` (0.0001) | Mana per tick per point of walker strength. |
| [`MAX_MANA`](../../src/sim/world.ts#L22) | const | `PACING.maxMana` (500) | Cap per tribe. |

The [`WorldState`](../../src/sim/types.ts#L271) shape is defined in `types.ts`: `tick`, `terrain`, `walkers`, `houses`,
`mana: [player, rival]`, `actions` (FIFO), `swamps`, `events` (FIFO), `stances`, `banners`, `winner`,
optional `ecology` and `bothTribesActive` (optional in the type; `createWorld` sets it to `false`).

## `createWorld(terrain, seed)`

1. Builds an empty world: tick 0, mana `[START_MANA, START_MANA]` (5 each), both stances `'settle'`, no banners, no swamps, fires or tsunamis, `winner: null`, `bothTribesActive: false`.
2. Collects every flat tile (`terrain.isFlat`) that is not covered by a great river or lake from map generation
   ([`featureWaterMask`](../../src/sim/hydrology.ts#L108), no rng). If there is none it returns the empty world (no walkers, no ecology).
3. Start sites are the flat tiles with at least [`START_MIN_FLAT`](../../src/sim/world.ts#L30) (35) such tiles within
   [`START_SITE_RADIUS`](../../src/sim/world.ts#L25) (4, a 9×9 window); if no tile qualifies, every flat tile is a site.
   With `mulberry32(seed)`: tribe 0 gets a random site. Tribe 1 gets the site farthest from it (all roomy sites are
   checked; in the fallback case 40 random samples, as before).
4. For each tribe, spawns `START_WALKERS` walkers of strength 1 on random flat, river-free tiles within 3 tiles
   (Chebyshev) of its start.
5. Calls [`initEcology`](../../src/sim/ecology.ts#L74)`(world, rng, seed * 31 + 17)`: springs, rivers, moisture and forest.

`main.ts` calls `createWorld(createTerrain())`, so both the map seed and the world seed are 1.

## `tickWorld(world, rng)`, step by step

1. `world.tick++`.
2. If both tribes have at least one house or walker, set `world.bothTribesActive = true`. The flag lives on `WorldState`,
   so a cloned or serialized world keeps it. A world without the field (hand-built in tests) is treated as not yet active.
3. [`applyQueuedActions`](../../src/sim/actions.ts#L209): drain `world.actions` FIFO ([actions](actions.md)), then
   [`stepTsunamis`](../../src/sim/tsunami.ts#L190): advance Tsunamis in flight ([powers](powers.md#tsunami)).
4. [`stepPeople`](../../src/sim/people.ts#L1300): evictions, drowning, swamps, settling, bridge building, movement, merging, combat,
   raids, house consolidation, house growth and releases ([people and houses](people-and-houses.md)).
   Then [`stepFires`](../../src/sim/fire.ts#L34): fire stages, ruins clearing and optional spread
   ([burning houses](combat-stances-banners.md#burning-houses-77)).
5. Every [`ECO_PERIOD`](../../src/sim/ecology.ts#L9) (20) ticks: [`stepEcology`](../../src/sim/ecology.ts#L209) ([ecology](ecology.md)).
   On ticks that are also multiples of [`ECO_PUBLISH_PERIOD`](../../src/sim/ecology.ts#L26) (60) it publishes pending visible
   forest/road changes by bumping `ecoVersion`.
6. Mana: each walker adds `MANA_PER_WALKER × strength`, each house adds `MANA_PER_POP × housePopulation(h)`.
   Both tribes are then clamped to `MAX_MANA`.
7. Win check, only while `winner === null` and `world.bothTribesActive === true`: if exactly one tribe has
   any house or walker left, it wins and a `gameOver` event is emitted.
8. If there is no winner and `world.tick % AI_PERIOD === 0` (50), [`stepAI`](../../src/sim/ai.ts#L39) runs for tribe 1. Powers are
   allowed when `aiMayCastPower(tick)` or (the rival is provoked and `tick % aiPowerPeriodTicks === 0`); Earthquake when
   `aiMayCastEarthquake(tick)` or provoked. The AI only queues actions, so they apply at the start of the next tick
   ([rival AI](ai.md)).

## Inputs and outputs

- Input: the `rng` passed in, and actions queued in `world.actions`.
- Output: mutated `world`, plus events appended to `world.events` (drain with [`drainEvents`](../../src/sim/events.ts#L19)).

## How it connects

`main.ts` calls `tickWorld` from the frame loop after [`advanceClock`](../../src/ui/debugPanelLogic.ts#L87) decides how many ticks are due.
[`TICK_MS`](../../src/main.ts#L18) = 100 lives in `main.ts`, so 10 ticks = 1 s at 1× speed.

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
