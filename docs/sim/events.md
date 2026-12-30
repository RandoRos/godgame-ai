# Events (`src/sim/events.ts`)

**Purpose.** A FIFO log of discrete things that happened in the sim, so render, UI (and later audio) can react
without diffing the whole world every frame.

## Exports

| Symbol | Signature / value | Notes |
|---|---|---|
| [`emitEvent`](../../src/sim/events.ts#L12) | `(world, event) => void` | Appends to `world.events`. Sim-internal. |
| [`drainEvents`](../../src/sim/events.ts#L19) | `(world) => SimEvent[]` | Returns all pending events and empties the buffer. |
| [`MAX_PENDING_EVENTS`](../../src/sim/events.ts#L9) | 4096 | When the buffer reaches this size, the oldest half is dropped (bounds memory in headless runs that never drain). |

## Event kinds ([`SimEvent`](../../src/sim/types.ts#L162))

Tile edits, banners and swamps use integer tile coordinates; houses, walkers and powers use world coordinates.
Every event has `tick`.

| Kind | Extra fields | Emitted by | Consumed by |
|---|---|---|---|
| `tileEdited` | `tribe, op, x, z` | actions | worldView (terrain rebuild) |
| `powerCast` | `tribe, power, x, z` | powers | worldView (terrain rebuild for earthquake/flood, effects), alerts (rival casts) |
| `stanceChanged` | `tribe, stance` | actions | worldView (banner colour), alerts (rival attack) |
| `bannerPlaced` | `tribe, x, z` | actions | worldView (banner, bounce, effects), alerts (rival war banner) |
| `bannerCleared` | `tribe` | actions, people (banner on water) | worldView |
| `houseBuilt` / `houseUpgraded` / `houseDowngraded` | `id, tribe, x, z, level` or `from, to` | people (`houseDowngraded` also from Earthquake casualties) | worldView (house layout) |
| `houseDestroyed` | `id, tribe, x, z, level` | people (tile no longer flat, or flooded by a river or lake; a house absorbed by [consolidation](house-consolidation.md)) | worldView, effects |
| `houseDamaged` | `id, tribe, x, z, remainingPop` | raids, Earthquake casualties | effects, alerts (player house; a quake hit also reads "under attack" at this commit) |
| `houseIgnited` | `id, tribe, byTribe, x, z, level, died, fled` | raids (`byTribe` = sieging tribe), fire spread (`byTribe` null) | worldView (house layout), effects (ember burst), alerts (player house) |
| `houseBurning` | `id, tribe, x, z, level, stage` | fires (stage 2 engulfed, 3 ruin) | worldView (house layout) |
| `houseBurnedDown` | `id, tribe, x, z, level` | fires (same tick as `houseBurning` stage 3) | alerts (rival house) |
| `ruinCleared` | `id, tribe, x, z, level` | fires (ruin cleared, or put out by water) | worldView (house layout) |
| `walkerSpawned` | `id, tribe, x, z, strength, reason` | people (`release`; `evict` for destroyed houses, consolidation overflow and people fleeing a burning house) | (none in render at this commit) |
| `walkerMerged` | `survivorId, absorbedId, tribe, x, z, strength` | merge pass | (none) |
| `walkerDied` | `id, tribe, x, z, cause` (`drown`, `swamp`, `combat`, `quake`) | people, Earthquake casualties | effects (colour by cause; `quake` has no colour of its own yet) |
| `disasterCasualties` | `cause` (`quake`), `x, z, killed: [player, rival]` | [`applyDisasterCasualties`](../../src/sim/disasters.ts#L35), once per quake that killed anyone | (none yet) |
| `combatHit` | `attackerId, defenderId, attackerTribe, x, z, damage, highGround` | combat, raids | effects (gold sparks on high ground) |
| `swampCreated` / `swampConsumed` | `tribe, x, z` (+ `reason`) | powers, people | worldView (swamp mesh) |
| `riversUpdated` | | hydrology (recompute after edits and powers; a finished settler bridge) | (render watches `ecology.hydroVersion` instead) |
| `gameOver` | `winner` | world | (the overlay reads `world.winner` directly) |

"Consumed by" lists the `switch` cases in [`WorldView.update`](../../src/render/worldView.ts#L451),
[`createEffectsLayer`](../../src/render/effects.ts#L44) and [`createAlertFeed`](../../src/ui/alerts.ts#L56) at this commit.

## How it connects

`main.ts` drains once per frame after the ticks and passes the array to `alerts.pushEvents` and `view.update(world, events)`.
If `view.update` is called without events (the render preview does this), it falls back to hashing heights and diffing.

Tests: `tests/events.test.ts`.
