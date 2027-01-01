# Alerts (`src/ui/alerts.ts`)

**Purpose.** Top-centre clickable toasts for things the player should react to. Driven by drained `SimEvent`s.

[`createAlertFeed`](../../src/ui/alerts.ts#L54)`(container, { onFocus })` returns an [`AlertFeed`](../../src/ui/alerts.ts#L10) with
`pushEvents(events, nowMs)`, `update(nowMs)` and `dispose()`. Clicking a toast with a position calls `onFocus(x, z)`; `main.ts`
moves the camera there.

| Event | Toast | Tone |
|---|---|---|
| `bannerPlaced` by tribe 1 | "Rival tribe planted a war banner!" | danger |
| `stanceChanged` to `attack` by tribe 1 | "Rival tribe is attacking!" | danger |
| `powerCast` by tribe 1 of a major power except Tsunami (`MAJOR_POWERS`: Earthquake) | "Rival deity cast Earthquake!" | danger |
| `tsunamiIncoming` by tribe 1 (at the cast, about 3 s before the wave lands) | "Tsunami incoming! The rival deity called a wave" | danger |
| `tsunamiHit` by tribe 1 (landfall) | "Tsunami struck the coast!" | danger |
| `houseDamaged` on a player house, not on a tick with `disasterCasualties` ([`disasterTicks`](../../src/ui/alertsLogic.ts#L24)) | "Your house is under attack!" | warn |
| `houseIgnited` on a player house | "Your house is burning!" | danger |
| `houseBurnedDown` on a rival house | "Rival house burned down" | good |

| Constant | Value |
|---|---|
| [`MAX_TOASTS`](../../src/ui/alerts.ts#L25) | 3 visible at once |
| [`LIFETIME_MS`](../../src/ui/alerts.ts#L26) | 5200 ms |
| [`DAMAGE_THROTTLE_MS`](../../src/ui/alerts.ts#L27) | 8000 ms |
| [`FIRE_THROTTLE_MS`](../../src/ui/alerts.ts#L29) | 8000 ms, separately for each fire toast |

**Major powers** (#44). The power rows come from the pure [`powerAlert`](../../src/ui/alertsLogic.ts#L35)`(event)` in
`src/ui/alertsLogic.ts`, with names from `POWER_LABEL`. Only powers in [`MAJOR_POWERS`](../../src/sim/powers.ts#L22) (next to
`POWER_COST`) alert; Swamp does not. Volcano (#67) and Armageddon (#69) opt in by joining that set. Every power toast uses
the danger style and focuses the camera on the target when clicked. A Tsunami gets a warning at the cast and a second
alert at landfall; its `powerCast` is skipped so the warning isn't doubled. The player's own casts never alert.

Throttling in `pushEvents`: the rival banner and rival attack toasts share one 4000 ms window (a literal), and "Your house is under attack!"
shows at most once per `DAMAGE_THROTTLE_MS`. The two fire toasts each show at most once per `FIRE_THROTTLE_MS`, so a
burning village gives one toast, not one per house. Power casts are not throttled. Times are real milliseconds (`performance.now()`),
not game ticks, so they don't scale with game speed.
