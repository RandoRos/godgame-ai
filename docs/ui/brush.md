# Brush, input wiring and feedback (`brush.ts`, `brushFeedback.ts`, `highlight.ts`)

## Pointer input: `brush.ts`

[`attachInput`](../../src/ui/brush.ts#L311)`(dom, picker, powers, emit, opts)` wires pointer events on the canvas to `PlayerAction`s for tribe 0.
The logic is in the DOM-free state machine [`createInputController`](../../src/ui/brush.ts#L146):

- **Left press** decides a mode with [`decideInputMode`](../../src/ui/inputLogic.ts#L27) ([input logic](input-logic.md)). With no tool
  selected (the neutral [inspect cursor](inspect-tooltip.md)) it does nothing.
- **RTS order** (Expand/Defend/Attack armed): one click emits `placeBanner` + `setStance`, then `onOrderIssued` disarms targeting.
- **Power** selected: one click emits a `power` action if `affordable(id)` is true.
- **Raise/lower** ([#116](https://github.com/RandoRos/godgame-ai/issues/116)): pointerdown edits the tile under the cursor at once.
  Holding on that tile waits [`HOLD_DELAY_MS`](../../src/ui/brush.ts#L60) (**330 ms**), then repeats every
  [`HOLD_REPEAT_MS`](../../src/ui/brush.ts#L62) (**200 ms**), so a normal click is exactly one step. A pointer move onto a
  different tile edits that tile at once and restarts the hold delay; moves within the same tile edit nothing. A move only counts
  as a new tile once the pointer is [`DRAG_DEADZONE_PX`](../../src/ui/brush.ts#L68) (3 px) from where the current tile was last
  targeted, so jitter on the edge of a just-raised tile can't double-step. Repeat ticks re-pick under the last pointer position
  (a panning camera keeps working), but a re-pick that lands on a neighbour keeps the current cadence instead of firing an extra
  step. Every emit first asks `canEdit(x, z, op)`; a blocked tile (the edit would move a corner inside enemy territory, or too
  little mana, from [`canEditTile`](../../src/sim/actions.ts#L92)) emits nothing and uses up no timing
  ([sculpt cost](../sim/sculpt-cost-and-territory.md)).
- **Drag-to-level** ([#117](https://github.com/RandoRos/godgame-ai/issues/117), when `cornerHeights` is passed, as `main.ts` and
  `previewMain.ts` do): the first tile gets the armed op (a click is one step, a hold repeats it). When the pointer first moves
  onto another tile, the target height is captured from the first tile with [`levelTarget`](../../src/ui/inputLogic.ts#L91)
  (its height if flat, else its highest corner for raise and lowest for lower, after Shift/Ctrl inversion, clamped to
  `MIN_HEIGHT..MAX_HEIGHT`). From then on every tile entered, and every repeat while holding, steps one level toward the target
  in either direction ([`levelStepOp`](../../src/ui/inputLogic.ts#L100)) and stops once all four corners match, so a sweep
  terraces a slope without spikes or pits. `canEdit` is asked about the op that actually fires. A tile already at the target
  is re-checked after `intervalMs` instead of on every 20 ms poll (a `canEdit` refusal is still retried on the next poll). A step
  can disturb shared corners of tiles already passed; re-entering a tile corrects it.
  - **Queued edits.** Emitted actions wait in `world.actions` until the next `tickWorld` (100 ms at 1×, longer when slowed,
    never while paused). `cornerHeights` must therefore return the heights *after* the queue: `main.ts` and `previewMain.ts` pass
    [`createQueuedHeights`](../../src/sim/actions.ts#L371)`().cornerHeights(world, x, z)` ([actions](../sim/actions.md#projecting-the-queue)).
    Without that, a fast drag or a paused hold would queue steps against stale heights and overshoot the target. The controller
    keeps no prediction of its own.
  - **`levelOp()`** on the handle returned by `attachInput` (and on the controller) reports, once the target is captured, the op
    the next step on the hovered tile would fire (`'raise'`/`'lower'`), `'level'` when that tile is already at the target, and
    `null` otherwise (no gesture, still on the first tile, or no `cornerHeights`). It does not consult `canEdit`.
- A second `pointerdown` cancels the previous gesture first; `pointerup`, `pointercancel`, `lostpointercapture`,
  a window `pointerup` fallback and window `blur` all end it.
- **Right button**: `attachInput` records where it went down. On release, if the pointer moved less than 5 px, it calls
  `onRightCancel` (`main.ts`: disarm an armed order, else deselect the power or terrain tool). A longer right-drag is left to
  the camera.
- `onHover(pick, screen)` reports the picked tile and the pointer position on every pick; `main.ts` feeds it to the brush
  feedback and the inspect tooltip.

[`PowerSource`](../../src/ui/brush.ts#L36) is the slice of the power bar and command bar the input needs (`selected`, `affordable`,
`terrainMode`, `canEdit`, `orderTarget`, `onOrderIssued`, `onRightCancel`); `main.ts` builds it. A missing `terrainMode` now
means no tool (it used to mean `'raise'`). [`attachBrush`](../../src/ui/brush.ts#L380) is a deprecated wrapper.

To change the hold timing, edit `HOLD_DELAY_MS` and `HOLD_REPEAT_MS`, or pass `holdDelayMs` and `intervalMs` in the `attachInput` options in `main.ts`.

## Cursor feedback: `brushFeedback.ts`

[`createBrushFeedback`](../../src/ui/brushFeedback.ts#L265)`(scene, { groundY, size, radius?, trackShift? })` draws glowing 3D feedback with TSL
additive materials. It never touches sim state.

- **None** (`{ kind: 'none' }`, the inspect cursor, or any armed order): nothing is drawn.
- **Raise/lower**: a golden column on exactly the target tile ([`BOX_H`](../../src/ui/brushFeedback.ts#L104) = 1.05 above its highest corner):
  draped outline, pillars, rim, level lines, wall curtains, top glow, and 3 arrows rising (raise) or sinking (lower, orange).
- **Power**: a pulsing ring in the power's colour (swamp green, earthquake orange, tsunami turquoise; red-grey when
  unaffordable). Radius defaults to [`SWAMP_RADIUS`](../../src/sim/powers.ts#L29), [`EARTHQUAKE_RADIUS`](../../src/sim/powers.ts#L25), and 1.2 for tsunami.
  A mode with `invalid: true` (the hovered spot is not a valid target) draws the red-grey ring with a cross through it.
- **Tsunami preview** (#44): while Tsunami is armed, `main.ts` asks [`createTsunamiPreviewCache`](../../src/ui/tsunamiPreview.ts#L18)
  for the wave a click would send (the sim's [`predictTsunami`](../sim/powers.md#tsunami) at the tile centre, rerun only when
  the tile or tick changes) and passes it to `setTsunamiPlan(plan)`. With a plan the brush matches
  `docs/art/reference-endgoal-flooded-coast.jpg`: on land it draws smoothed, terrain-draped turquoise perimeter loops
  ([`tsunamiBoundaryLoops`](../../src/ui/tsunamiPreview.ts#L82)) around the predicted flood zone with a soft seamless
  interior wash (no tile checkerboard), and offshore ([`tsunamiReticleAnchor`](../../src/ui/tsunamiPreview.ts#L51)) it draws
  concentric golden-to-cyan arcane targeting rings, a center flare, and a bold hollow outlined arrow pointing inland along
  the wave's direction; red-grey when unaffordable. No plan (inland or open-sea spot): `invalid: true`, the crossed red-grey
  ring. All of it goes into the existing ribbon and glow meshes (two-tone via per-vertex tint, node materials with
  `mrtNode = overlayMRT()`), so no draw calls are added.
- `pulse()` flashes when an action is emitted (`main.ts` calls it in `emit`).
- **Blocked** raise/lower (`blocked: true`): the column turns red-grey (`POOR`) with lower gains, and the arrows are hidden.
- **Warning** raise/lower (`warn: true`, [#115](https://github.com/RandoRos/godgame-ai/issues/115)): the edit is allowed but would destroy or flood the player's houses. The
  column turns amber (`WARN`) with a ~1.4 Hz pulse, and `setWarnTiles(tiles)` draws an outline, corner posts and a halo on each
  house at risk (at most 32), built into the existing brush meshes so no draw calls are added. `blocked` wins over `warn`.
- With `trackShift` (default true) holding Shift or Ctrl previews the opposite terrain tool, matching `decideInputMode`.
  A mode with `exact: true` is the op that will fire, so it is never inverted.
- **Idle** raise/lower (`idle: true`, drag-to-level on a tile already at the target): a dimmed gold column with no arrows.

[`brushModeOf`](../../src/ui/brushFeedback.ts#L64)`(powerSource, blocked = false, level = null, warn = false)` maps the power bar state to a
[`BrushMode`](../../src/ui/brushFeedback.ts#L24) (`none`, `raise`/`lower` with `blocked`/`exact`/`idle`/`warn`, or `power`). With `level`
from `input.levelOp()`, a `'raise'`/`'lower'` is shown as that exact op and `'level'` as the idle column. Each frame `main.ts`
uses `{ kind: 'none' }` while an order is armed, else `brushModeOf(powerBar, blocked, level, warn)`. `blocked` comes from
`canEditTile(world, 0, x, z, op)` for the hovered tile, where `op` is the levelling op during a drag-to-level and otherwise the op a
click would fire (the armed op, inverted while Shift/Ctrl is held, via `effectiveTerrainOp`); there is no check for `'level'`. So only
the edit that would fire is checked. When it is allowed, `warn` and the marked houses come from the
[house-loss warning](../sim/sculpt-cost-and-territory.md#house-loss-warning-115).

## Tile outline: `highlight.ts`

[`createTileHighlighter`](../../src/ui/highlight.ts#L19) draws a thin outline on a tile that follows its corner heights. It is exported but not
used by `main.ts` at this commit (brush feedback replaced it).

Tests: `tests/brush.test.ts`, `tests/input.test.ts`.
