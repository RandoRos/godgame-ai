# Brush, input wiring and feedback (`brush.ts`, `brushFeedback.ts`, `highlight.ts`)

## Pointer input: `brush.ts`

[`attachInput`](../../src/ui/brush.ts#L178)`(dom, picker, powers, emit, opts)` wires pointer events on the canvas to `PlayerAction`s for tribe 0.
The logic is in the DOM-free state machine [`createInputController`](../../src/ui/brush.ts#L91):

- **Left press** decides a mode with [`decideInputMode`](../../src/ui/inputLogic.ts#L26) ([input logic](input-logic.md)). With no tool
  selected (the neutral [inspect cursor](inspect-tooltip.md)) it does nothing.
- **RTS order** (Expand/Defend/Attack armed): one click emits `placeBanner` + `setStance`, then `onOrderIssued` disarms targeting.
- **Power** selected: one click emits a `power` action if `affordable(id)` is true.
- **Raise/lower**: emits immediately, then repeats while held. Every emit first asks `canEdit(x, z, op)` with the armed `'raise'` or
  `'lower'`; a blocked tile (the edit would move a corner inside enemy territory, or too little mana, from [`canEditTile`](../../src/sim/actions.ts#L88)) emits nothing
  ([sculpt cost](../sim/sculpt-cost-and-territory.md)). A timer runs every `max(16, intervalMs / 2)` ms and a throttle
  allows one action per `intervalMs` (default **90 ms**). Each repeat re-picks under the last pointer position, so a moving
  camera or a still pointer always targets the current tile.
- A second `pointerdown` cancels the previous gesture first; `pointerup`, `pointercancel`, `lostpointercapture`,
  a window `pointerup` fallback and window `blur` all end it.
- **Right button**: `attachInput` records where it went down. On release, if the pointer moved less than 5 px, it calls
  `onRightCancel` (`main.ts`: disarm an armed order, else deselect the power or terrain tool). A longer right-drag is left to
  the camera.
- `onHover(pick, screen)` reports the picked tile and the pointer position on every pick; `main.ts` feeds it to the brush
  feedback and the inspect tooltip.

[`PowerSource`](../../src/ui/brush.ts#L35) is the slice of the power bar and command bar the input needs (`selected`, `affordable`,
`terrainMode`, `canEdit`, `orderTarget`, `onOrderIssued`, `onRightCancel`); `main.ts` builds it. A missing `terrainMode` now
means no tool (it used to mean `'raise'`). [`attachBrush`](../../src/ui/brush.ts#L244) is a deprecated wrapper.

To change the drag repeat rate, pass `intervalMs` in the `attachInput` options in `main.ts`.

## Cursor feedback: `brushFeedback.ts`

[`createBrushFeedback`](../../src/ui/brushFeedback.ts#L229)`(scene, { groundY, size, radius?, trackShift? })` draws glowing 3D feedback with TSL
additive materials. It never touches sim state.

- **None** (`{ kind: 'none' }`, the inspect cursor, or any armed order): nothing is drawn.
- **Raise/lower**: a golden column on exactly the target tile ([`BOX_H`](../../src/ui/brushFeedback.ts#L80) = 1.05 above its highest corner):
  draped outline, pillars, rim, level lines, wall curtains, top glow, and 3 arrows rising (raise) or sinking (lower, orange).
- **Power**: a pulsing ring in the power's colour (swamp green, earthquake orange, flood blue; red-grey when unaffordable).
  Radius defaults to [`SWAMP_RADIUS`](../../src/sim/powers.ts#L22), [`EARTHQUAKE_RADIUS`](../../src/sim/powers.ts#L18), and 3 for flood.
- `pulse()` flashes when an action is emitted (`main.ts` calls it in `emit`).
- **Blocked** raise/lower (`blocked: true`): the column turns red-grey (`POOR`) with lower gains, and the arrows are hidden.
- **Warning** raise/lower (`warn: true`, [#115](https://github.com/RandoRos/godgame-ai/issues/115)): the edit is allowed but would destroy or flood the player's houses. The
  column turns amber (`WARN`) with a ~1.4 Hz pulse, and `setWarnTiles(tiles)` draws an outline, corner posts and a halo on each
  house at risk (at most 32), built into the existing brush meshes so no draw calls are added. `blocked` wins over `warn`.
- With `trackShift` (default true) holding Shift or Ctrl previews the opposite terrain tool, matching `decideInputMode`.

[`brushModeOf`](../../src/ui/brushFeedback.ts#L48)`(powerSource, blocked = false, warn = false)` maps the power bar state to a
[`BrushMode`](../../src/ui/brushFeedback.ts#L15) (`none`, `raise`/`lower` with `blocked` and `warn`, or `power`). Each frame `main.ts`
uses `{ kind: 'none' }` while an order is armed, else `brushModeOf(powerBar, blocked)` with `blocked` from `canEditTile(world, 0, x, z, op)` for
the hovered tile and the op a click would fire (the armed op, inverted while Shift/Ctrl is held, via `effectiveTerrainOp`), so only
the edit you would make is checked. When it is allowed, `warn` and the marked houses come from the
[house-loss warning](../sim/sculpt-cost-and-territory.md#house-loss-warning-115).

## Tile outline: `highlight.ts`

[`createTileHighlighter`](../../src/ui/highlight.ts#L19) draws a thin outline on a tile that follows its corner heights. It is exported but not
used by `main.ts` at this commit (brush feedback replaced it).

Tests: `tests/brush.test.ts`, `tests/input.test.ts`.
