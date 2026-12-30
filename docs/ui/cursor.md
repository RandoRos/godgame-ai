# Cursor (`src/ui/cursor.ts`)

**Purpose.** Custom gold pointer cursors as inline SVG data URIs.

| Symbol | Notes |
|---|---|
| [`CursorKind`](../../src/ui/cursor.ts#L3) | `'pointer' \| 'power' \| 'lower'`. The gem tint is cream, cyan (`#7fe8ff`) or orange (`#ffb45a`). |
| [`godCursorCss`](../../src/ui/cursor.ts#L23) | CSS `cursor` value; hotspot at the arrow tip (3, 2). |
| [`applyGodCursor`](../../src/ui/cursor.ts#L33) | Applies it to an element; `set(kind)` switches; `dispose()` restores the previous cursor. |

`main.ts` applies it to the game container and picks the kind each frame: `power` while a power is selected or an order is
armed, `lower` for the lower tool, else `pointer` (the Raise tool and the neutral [inspect cursor](inspect-tooltip.md)).
