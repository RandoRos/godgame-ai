# Alerts (`src/ui/alerts.ts`)

**Purpose.** Top-centre clickable toasts for things the player should react to. Driven by drained `SimEvent`s.

[`createAlertFeed`](../../src/ui/alerts.ts#L54)`(container, { onFocus })` returns an [`AlertFeed`](../../src/ui/alerts.ts#L9) with
`pushEvents(events, nowMs)`, `update(nowMs)` and `dispose()`. Clicking a toast with a position calls `onFocus(x, z)`; `main.ts`
moves the camera there.

| Event | Toast | Tone |
|---|---|---|
| `bannerPlaced` by tribe 1 | "Rival tribe planted a war banner!" | danger |
| `stanceChanged` to `attack` by tribe 1 | "Rival tribe is attacking!" | danger |
| `powerCast` by tribe 1 | "Rival deity cast Swamp/Earthquake/Flood!" | danger |
| `houseDamaged` on a player house | "Your house is under attack!" | warn |
| `houseCaptured` | "Rival captured one of your houses!" / "You captured a rival house!" | danger / good |

| Constant | Value |
|---|---|
| [`MAX_TOASTS`](../../src/ui/alerts.ts#L24) | 3 visible at once |
| [`LIFETIME_MS`](../../src/ui/alerts.ts#L25) | 5200 ms |
| [`DAMAGE_THROTTLE_MS`](../../src/ui/alerts.ts#L26) | 8000 ms |

Throttling in `pushEvents`: the rival banner and rival attack toasts share one 4000 ms window (a literal), and "Your house is under attack!"
shows at most once per `DAMAGE_THROTTLE_MS`. Power casts and captures are not throttled. Times are real milliseconds (`performance.now()`),
not game ticks, so they don't scale with game speed.
