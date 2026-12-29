# Picking (`src/ui/picking.ts`)

**Purpose.** Turn a screen position into a terrain hit: the nearest vertex, the containing tile and the raw point.

| Symbol | Signature | Notes |
|---|---|---|
| [`createPicker`](../../src/ui/picking.ts#L40) | `(camera, dom, getTarget, size = GRID_SIZE) => Picker` | Raycasts against `getTarget()` (recursive). `main.ts` passes `() => view.terrainMesh` and `terrain.size`. |
| [`PickResult`](../../src/ui/picking.ts#L9) | `{ vertex, tile, point }` | `vertex` 0..size, `tile` 0..size−1, `point` world x/z. |
| [`worldToTile`](../../src/ui/picking.ts#L26) | `(x, z, size)` | Nearest vertex (rounded, clamped). Name kept for compatibility; it returns a vertex. |
| [`worldToCell`](../../src/ui/picking.ts#L32) | `(x, z, size)` | Containing tile (floored, clamped). |

`picker.pickTile(pos)` returns only the vertex and is kept for older callers.

All current actions use `pick.tile`: raise/lower target a tile, powers target the tile (shifted to its centre in `main.ts`),
banners target the tile. `terrainMesh` is an invisible proxy whose chunk children carry the drawn geometry; the raycast
hits those children.
