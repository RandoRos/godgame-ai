# Minimap (`src/ui/minimap.ts`, `src/ui/minimapLogic.ts`)

**Purpose.** Top-left map in an ornate frame: height-tinted terrain with cliff and hill shading, houses as tribe dots, walkers
as small dots, swamps, fires (burning houses flash, ruins are charcoal dots, #77), and the camera's ground footprint.
Click or drag to move the camera.

## API

[`createMinimap`](../../src/ui/minimap.ts#L53)`(container, opts)` returns a [`Minimap`](../../src/ui/minimap.ts#L25) with
`update(world, camera, nowMs)`, `invalidate()`, `element`, `dispose()`.

| Option ([`MinimapOptions`](../../src/ui/minimap.ts#L14)) | Default | Meaning |
|---|---|---|
| `onNavigate(x, z)` | none | Called on click/drag; `main.ts` passes `camCtl.focus`. |
| `intervalMs` | 150 | Minimum ms between redraws. Terrain colours are rebuilt only when heights change. |
| `rotate` | true | The map turns with the camera yaw so "forward" is up. |
| `sizePx` | 200 | Side length in CSS px at 900 px viewport height (scales with the HUD unit). |

Constants: `PPT = 4` terrain pixels per tile, house fill `#3d9bff` / `#ff4a3c`, walker fill `#bfe2ff` / `#ffc2b8`.

## `minimapLogic.ts` (pure)

| Symbol | What it does |
|---|---|
| [`mapTransform`](../../src/ui/minimapLogic.ts#L19) | Scale and rotation; when rotating, the map is zoomed to `px / (size × 1.2)`. |
| [`worldToMap`](../../src/ui/minimapLogic.ts#L26) / [`mapToWorld`](../../src/ui/minimapLogic.ts#L35) | Coordinate transforms. |
| [`heightColor`](../../src/ui/minimapLogic.ts#L74) | Deep/shallow water, sand below 1, grass bands to 9, rock above; cliffs blend toward earth. |
| [`terrainPixels`](../../src/ui/minimapLogic.ts#L89) | RGBA image of the terrain, `ppt` pixels per tile, with hillshade from the top-left. |
| [`fireMarker`](../../src/ui/minimapLogic.ts#L51) | Marker for a fire: burning houses (stages 1-2) alternate bright orange `#ffb23a` (slightly larger) and dark red `#9a1e10` every [`FIRE_FLASH_MS`](../../src/ui/minimapLogic.ts#L44)` / 2` (250 ms); ruins are a steady `#2a2320` dot; burnt-out forest has none. The flash advances only when the minimap redraws (`intervalMs`). |
