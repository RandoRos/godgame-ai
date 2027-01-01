# Simulation: data layout and performance

Background for the sim modules documented under [`docs/sim/`](../sim/). Behaviour and tunables are described there;
this page covers data layout, the spatial index design and benchmarks.

## Data layout

`WorldState` (`src/sim/types.ts`) holds the simulation state. A snapshot of it is almost a full save; the exceptions are listed
below the list:

- `terrain.heights`: a `Float32Array` of `(size+1)²` vertex heights, row-major (`z * (size+1) + x`).
- `walkers`, `houses`, `swamps`: plain arrays of small objects (array of structs). Houses also carry
  sim-private fields (`pop`, `build`, `decay`, `age`) and walkers the optional flags `raider`, `soldier`, `pioneer`,
  all added in `people.ts`.
- `actions`: the FIFO of player/AI intents, drained at the start of `tickWorld`.
- `ecology`: hydrology and ecology arrays, including the settler `bridges`.
- `repairs`: open terrain [repair jobs](../sim/ai.md#repair-jobs) (#98), plain data, so the rival keeps repairing after a clone.

State kept in per-world (or per-ecology) `WeakMap`s instead, and therefore lost by a clone or a JSON round trip: the id counter,
the AI memory (provocation, wave timing and draft, recall window; `aiState.ts`), bridge construction progress and the per-tribe
flow fields (`people.ts`). Of these only the flow fields are rebuilt from `WorldState`; a clone continues with a fresh AI
memory and no bridge progress.

Array order matters: walkers are processed in array order and each one draws from the seeded rng. Removals
therefore use in-place, order-preserving compaction (`compactMarked` in `spatial.ts`) rather than swap-remove.
Swap-remove would be O(1), but it would reorder walkers and change every game after the first death.

## Spatial index (`src/sim/spatial.ts`)

`SimIndex` is a derived cache kept in a `WeakMap<WorldState, SimIndex>`, like the id allocator. It is not part
of `WorldState`, and it never decides anything that the world arrays don't already imply.

| Grid | Type | Per tile | Maintained |
|---|---|---|---|
| `houseCount` | `Int32Array(size²)` | houses on the tile | rebuilt by `syncIndex`, then `+1` per new house and `−1` per house absorbed by consolidation in `stepPeople` |
| `swampCount` | `Int32Array(size²)` | swamps on the tile | rebuilt by `syncIndex`, `+1/-1` on cast / trigger |
| `yardCover` | `Int32Array(size²)` | claimed 5x5 yards covering the tile | recomputed once per `stepPeople` |
| `flatGen`/`flatH` | `Int32Array`/`Float32Array` | memoised `isFlat ? height : NaN` | lazily filled, invalidated per pass by a generation counter |
| `mergeGen`/`mergeSlot` | `Int32Array(2·size²)` | first unmerged walker per tribe and tile | written during the merge pass, generation-stamped, never cleared |

How the cache is kept valid:

- **Sync on entry.** `stepPeople`, `castPower` (swamp), `stepAI` and `houseLevelFor` call `syncIndex(world)` first.
  The sync clears only the tiles it stamped last time and re-stamps every house and swamp, so it costs
  O(houses + swamps) and never O(tiles). Code outside the sim (render preview, tests) may therefore keep pushing
  into `world.houses` / `world.swamps` directly.
- **Incremental inside a tick.** Within `stepPeople`, new houses and consumed swamps update the grids in place.
  Houses are removed in `removeInvalidHouses`, which runs a sync right after it compacts the array, and by house
  consolidation, which decrements the tile with `removeHouseTile`.
- **Flatness memo.** Terrain never changes inside `stepPeople`, so each call starts a new flatness pass. Every
  `isFlat` + `heightAt` pair is then computed at most once per tile per tick.
- **Determinism.** The index stores only counts and per-pass scratch data. Every query returns the same answer
  as the old linear scan (`tests/spatial.test.ts` checks this on random worlds, including after `stepPeople`'s
  incremental updates). Before the tile-edit change landed, 6 long runs (8000-tick island games with powers,
  a 6000-tick plateau, and 1500 ticks of the stress scenario) produced byte-identical snapshots with the old and
  new code.

Queries that became O(1) or O(r²) instead of O(houses) or O(swamps): house on tile, swamp on tile, house
spacing (3x3), cottage yards (1 lookup), the 25-tile `houseLevelFor` scan, swamp candidates, AI house corners,
and the walker merge (an `Int32Array` slot instead of a `Map` with string keys).

The per-tick paths no longer build filtered arrays, `Set`s, `Map`s or string keys. What remains per tick is
`removeInvalidHouses`' (usually empty) result array and a 2-element counter. Other allocations happen only when
something does: a house is evicted, founded, or releases a walker, or the AI steps (every `PACING.aiPeriod`, now 50 ticks;
it was 60 when this section was measured).

Since #53, `findNearbyEnemy` in people.ts scanned every enemy walker and house for each settling walker every tick, and
again on each move; on one late-game state (75 houses, 158 walkers) the last 15 game minutes cost 239–282 µs/tick against
131–153 µs/tick before #53. The per-tribe flow-field cache also rebuilt often when walkers had different goals. #80 fixed
both ([#60](https://github.com/RandoRos/godgame-ai/issues/60)): enemy lookups use per-tribe
[people grids](../sim/spatial-index.md#people-grids) with a ring search, and each tribe caches up to 8 flow fields keyed by
goal ([pathfinding](../sim/bridges-and-pathfinding.md#flow-field-pathfinding-tribeflowdist)). `tests/simPerf.test.ts`
has the crowded-border benchmark; run it for current numbers (none are recorded here after #80).

`densestSpot` (AI targeting) is still O(E²). It runs when the AI considers a power (at most once per
`PACING.aiPowerPeriodTicks`, now 1 minute) and when the AI switches to attack or re-places its banner (~1 ms at
800 entities), so it was left alone.

## Benchmark

`tests/simPerf.test.ts` (runs in `pnpm test`; `SIM_BENCH_TICKS=1000 pnpm vitest run tests/simPerf.test.ts`
gives steadier numbers). Node 24, Apple Silicon, mean µs per `tickWorld`:

| Scenario | Before | After index | After index + tile edits |
|---|---|---|---|
| Early game: 64x64 island, 8 walkers, first 1200–4000 ticks | 44 | 13 | 14 |
| Late game: flat 128x128, 300 houses, 500 walkers, 20 swamps | 1060 | 287 | 295 |

The last column includes the AI behaviour change from tile edits and `aiPeriod` 50 → 60, so it is not a pure
perf comparison. A profile of the late game shows `houseLevelFor` (25 tile reads per house, about 1.6 times
per house per tick) as the main remaining cost, followed by the flatness memo misses.

A third scenario, "war game", covers ecology and combat: the default 64×64 map (terrain and world seed 1) run to
`PACING.aiAttackGraceTicks` (now 8 min; 20 min when the numbers below were taken), then both tribes ordered to `attack`, measured
over 800 ticks of fighting. The test asserts combat hits happen and more than 20 walkers are out, and logs the number of
`ecoVersion` bumps. The benchmark tables on this page predate #47 and #53 (water barriers, bridges, auto-engage); they were not
re-measured for this revision. One run on this machine while writing this page: 42.9 µs/tick, up to 43 walkers, 96 combat hits, 15 `ecoVersion` bumps in 800 ticks (early game 27.1, late
game 346.2 in the same run; these vary between runs). The late-game and war-game cases fail only above 16 000 µs/tick.

Scaling, same layout and flat map, 100 ticks each:

| Map | Houses | Walkers | µs/tick |
|---|---|---|---|
| 128 | ~340 | ~320 | ~350 |
| 256 | ~1800 | ~1250 | ~1600 |
| 512 | ~7200 | ~5200 | ~6200 |

Cost is close to linear: about 0.4–0.5 µs per entity per tick.

## Is a full ECS or a Web Worker worth it?

**Not at our entity counts.** Pacing caps walkers at 60 per tribe, and a 64x64 map holds at most a few hundred
houses at the spacing rules. That is well under 1000 entities and under 0.3 ms per tick. At 10 ticks per
second the sim uses less than 0.3% of the main thread. The renderer is the more likely bottleneck.

- **Struct-of-arrays ECS (bitECS style).** The remaining cost is grid reads around each house, not object
  field access. SoA would mainly speed up the walker loop, perhaps by 1.5–2x. It would also replace
  `WorldState`'s object arrays (a contract change touching render, UI and every test), complicate snapshots,
  and lose the readable house/walker objects. It becomes worth it if we need around 20k or more moving entities,
  or if profiling shows GC or cache misses from the object arrays. Even then, a cheaper first step is
  per-house caching of `houseLevelFor`, invalidated by terrain edits near the house.
- **Web Worker.** A worker is only useful once one tick costs a noticeable part of a frame, since a tick that
  lands inside a frame delays that frame. With a ~4 ms threshold (a quarter of a 60 fps frame), that is roughly
  8–10k entities at the measured cost. Below that, the price outweighs the gain: posting or transferring a
  snapshot every tick, render interpolation on stale data, an async action queue, and harder debugging. If we
  ever get there, the sim is already a good fit: it is pure, deterministic, headless, and driven by a queue.
