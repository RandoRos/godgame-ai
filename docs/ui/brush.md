# Brush, input wiring and feedback (`brush.ts`, `brushFeedback.ts`, `highlight.ts`)

## Pointer input: `brush.ts`

[`attachInput`](../../src/ui/brush.ts#L171)`(dom, picker, powers, emit, opts)` wires pointer events on the canvas to `PlayerAction`s for tribe 0.
The logic is in the DOM-free state machine [`createInputController`](../../src/ui/brush.ts#L87):

- **Left press** decides a mode with [`decideInputMode`](../../src/ui/inputLogic.ts#L26) ([input logic](input-logic.md)).
- **RTS order** (Gather/Attack armed): one click emits `placeBanner` + `setStance`, then `onOrderIssued` disarms targeting.
- **Power** selected: one click emits a `power` action if `affordable(id)` is true.
- **Raise/lower**: emits immediately, then repeats while held. A timer runs every `max(16, intervalMs / 2)` ms and a throttle
  allows one action per `intervalMs` (default **90 ms**). Each repeat re-picks under the last pointer position, so a moving
  camera or a still pointer always targets the current tile.
- A second `pointerdown` cancels the previous gesture first; `pointerup`, `pointercancel`, `lostpointercapture`,
  a window `pointerup` fallback and window `blur` all end it.

[`PowerSource`](../../src/ui/brush.ts#L35) is the slice of the power bar and command bar the input needs (`selected`, `affordable`,
`terrainMode`, `orderTarget`, `onOrderIssued`); `main.ts` builds it. [`attachBrush`](../../src/ui/brush.ts#L224) is a deprecated wrapper.

To change the drag repeat rate, pass `intervalMs` in the `attachInput` options in `main.ts`.

## Cursor feedback: `brushFeedback.ts`

[`createBrushFeedback`](../../src/ui/brushFeedback.ts#L213)`(scene, { groundY, size, radius?, trackShift? })` draws glowing 3D feedback with TSL
additive materials. It never touches sim state.

- **Raise/lower**: a golden column on exactly the target tile ([`BOX_H`](../../src/ui/brushFeedback.ts#L65) = 1.05 above its highest corner):
  draped outline, pillars, rim, level lines, wall curtains, top glow, and 3 arrows rising (raise) or sinking (lower, orange).
- **Power**: a pulsing ring in the power's colour (swamp green, earthquake orange, flood blue; red-grey when unaffordable).
  Radius defaults to [`SWAMP_RADIUS`](../../src/sim/powers.ts#L19), [`EARTHQUAKE_RADIUS`](../../src/sim/powers.ts#L15), and 3 for flood.
- `pulse()` flashes when an action is emitted (`main.ts` calls it in `emit`).
- With `trackShift` (default true) holding Shift previews the opposite terrain tool. Ctrl also inverts the action in
  `decideInputMode`, but the preview tracks only Shift.

[`brushModeOf`](../../src/ui/brushFeedback.ts#L42)`(powerSource)` maps the power bar state to a `BrushMode`; `main.ts` calls it each frame.

## Tile outline: `highlight.ts`

[`createTileHighlighter`](../../src/ui/highlight.ts#L19) draws a thin outline on a tile that follows its corner heights. It is exported but not
used by `main.ts` at this commit (brush feedback replaced it).

Tests: `tests/brush.test.ts`, `tests/input.test.ts`.
