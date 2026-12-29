# Camera (`src/ui/camera.ts`, `src/ui/cameraMath.ts`)

**Purpose.** A god-game orbit camera: pan with keys, rotate with middle/right drag, zoom with the wheel, smooth damping,
and a look-at point that follows the ground height. The math is in `cameraMath.ts` (no DOM, no three.js) so it is unit tested.

## `createCameraController(camera, dom, opts)`

[`createCameraController`](../../src/ui/camera.ts#L58) returns a [`CameraController`](../../src/ui/camera.ts#L33).
`main.ts` passes `{ size: terrain.size, groundY }` and then calls `focus(size / 2, size / 2)`.

| Option ([`CameraOptions`](../../src/ui/camera.ts#L7)) | Default | Meaning |
|---|---|---|
| `pitch` | 47° | Fixed angle above the horizon. |
| `minDist` / `maxDist` | 8 / 150 | Zoom limits (world units from the target). |
| `distance` | 22 | Start distance. |
| `yaw` | π/4 | Start yaw (looking diagonally across the map). |
| `fov` | 40° | Applied to the camera (pass `null` to keep the camera's own FOV). |
| `panSpeed` | 30 | World units per second at distance 30; scales with distance. |
| `rotateSpeed` | 0.006 | Radians per pixel of horizontal mouse movement. |
| `damping` | 10 | Exponential smoothing rate (higher = snappier). The look-at height uses half this. |
| `bounds` | `{ min: 0, max: size }` | Clamp for the target x and z. |
| `groundY` | none | Ground height function; the camera looks at `max(0, groundY(x, z))`, so never below sea level. |

## Controls

| Input | Action |
|---|---|
| `W`/`A`/`S`/`D` or arrow keys (by `e.code`, ignored with Ctrl/Meta/Alt) | Pan relative to the camera yaw. |
| Middle or right mouse drag | Rotate yaw. The context menu is suppressed. |
| Mouse wheel | Zoom (`zoomDist`, sensitivity 0.0015, multiplicative). |
| Minimap click/drag, alert click | `focus(x, z)` glides the target there. |

Key bindings are the private [`KEYS`](../../src/ui/camera.ts#L53) map in camera.ts.

## Methods

`update(dt)`, `focus(x, z)`, `getTarget()`, `getYaw()`, `getDistance()`, `setDistance(d)`,
`getFrustumCorners(planeY = 0)` (ground footprint for the minimap; rays above the horizon are clamped to `4 × distance`), `dispose()`.

## `cameraMath.ts`

| Symbol | What it does |
|---|---|
| [`damp`](../../src/ui/cameraMath.ts#L12) / [`dampAngle`](../../src/ui/cameraMath.ts#L25) | Frame-rate independent exponential smoothing. |
| [`angleDelta`](../../src/ui/cameraMath.ts#L17) | Shortest signed angle difference. |
| [`panDelta`](../../src/ui/cameraMath.ts#L33) | World pan for right/forward input at a yaw. |
| [`zoomDist`](../../src/ui/cameraMath.ts#L47) | Wheel zoom, clamped. |
| [`orbitOffset`](../../src/ui/cameraMath.ts#L56) | Camera offset from yaw, pitch, distance. |
| [`rayToGround`](../../src/ui/cameraMath.ts#L68) | Ray/plane intersection with a distance clamp. |

## What to change

Pass different options in `main.ts` (`createCameraController(view.camera, dom, { ... })`), or change the defaults in
`createCameraController`. Tests: `tests/cameraMath.test.ts`.
