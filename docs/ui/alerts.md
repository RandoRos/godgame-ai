# Alerts (`src/ui/alerts.ts`)

**Purpose.** Top-centre clickable toasts for things the player should react to. Driven by drained `SimEvent`s.

[`createAlertFeed`](../../src/ui/alerts.ts#L56)`(container, { onFocus })` returns an [`AlertFeed`](../../src/ui/alerts.ts#L9) with
`pushEvents(events, nowMs)`, `update(nowMs)` and `dispose()`. Clicking a toast with a position calls `onFocus(x, z)`; `main.ts`
moves the camera there.

| Event | Toast | Tone |
|---|---|---|
| `bannerPlaced` by tribe 1 | "Rival tribe planted a war banner!" | danger |
| `stanceChanged` to `attack` by tribe 1 | "Rival tribe is attacking!" | danger |
| `powerCast` by tribe 1 | "Rival deity cast Swamp/Earthquake/Flood!" | danger |
| `houseDamaged` on a player house | "Your house is under attack!" | warn |
| `houseIgnited` on a player house | "Your house is burning!" | danger |
| `houseBurnedDown` on a rival house | "Rival house burned down" | good |

| Constant | Value |
|---|---|
| [`MAX_TOASTS`](../../src/ui/alerts.ts#L24) | 3 visible at once |
| [`LIFETIME_MS`](../../src/ui/alerts.ts#L25) | 5200 ms |
| [`DAMAGE_THROTTLE_MS`](../../src/ui/alerts.ts#L26) | 8000 ms |
| [`FIRE_THROTTLE_MS`](../../src/ui/alerts.ts#L28) | 8000 ms, separately for each fire toast |

Throttling in `pushEvents`: the rival banner and rival attack toasts share one 4000 ms window (a literal), and "Your house is under attack!"
shows at most once per `DAMAGE_THROTTLE_MS`. The two fire toasts each show at most once per `FIRE_THROTTLE_MS`, so a
burning village gives one toast, not one per house. Power casts are not throttled. Times are real milliseconds (`performance.now()`),
not game ticks, so they don't scale with game speed.
