# Effects (`src/render/effects.ts`)

**Purpose.** Pooled particles and ground rings for sim events. Two draw calls total (one particle `InstancedMesh`,
one ring `InstancedMesh`). Driven only by drained `SimEvent`s; never mutates sim state.

## API

[`createEffectsLayer`](../../src/render/effects.ts#L44)`(scene)` returns an [`EffectsLayer`](../../src/render/effects.ts#L6) with `onEvents(events, world, ground)`,
`update(dt)` and `dispose()`. `worldView.ts` calls `onEvents` when a frame has events and `update` every frame.

Pools: [`MAX_PARTICLES`](../../src/render/effects.ts#L14) = 512, [`MAX_RINGS`](../../src/render/effects.ts#L15) = 48.

## Event → effect

| Event | Effect |
|---|---|
| `combatHit` | Spark burst (gold and bigger on high ground) and a ring in the attacker's tribe colour. |
| `walkerDied` | Burst in tribe colour (combat), water colour (drown) or swamp green (swamp). |
| `houseDamaged` | Smoke and gold sparks, red ring. |
| `houseIgnited` | Ember burst and a ring in the burning house's tribe colour. The fire itself is drawn by the [fire layer](#fire-layer-firefxts). |
| `houseDestroyed` | Smoke burst. |
| `bannerPlaced` | Two rings and a burst in tribe colour. |
| `powerCast` | Earthquake: dust ring (radius 4.4) and dust burst. Swamp: green ring and burst. Flood: water ring (radius 5.0) and more. |

Colours: `C_BLUE #4ca8ff`, `C_RED #ff4f3d`, `C_GOLD #ffd45a`, `C_SPARK #fff0b5`, `C_SMOKE #5a544c`, `C_WATER #7ee8ff`,
`C_SWAMP #6de042`, `C_DUST #c49862`, `C_EMBER #ff8a2a`.

## What to change

Burst counts, speeds and lifetimes are the arguments of `spawnBurst(x, y, z, count, speed, lift, life, size, gravity, colour)`
and `spawnRing(x, y, z, r0, r1, life, colour)` in the `onEvents` switch.

## Fire layer (`fireFx.ts`)

Burning houses, ruins and forest fires (#77, art targets [`reference-fire.jpg`](../art/reference-fire.jpg) and
[`reference-fire-sequence.jpg`](../art/reference-fire-sequence.jpg)). Unlike the event effects above, the fire layer is drawn
from `world.fires` every frame: [`createFireLayer`](../../src/render/fireFx.ts#L176)`(scene)` returns a
[`FireLayer`](../../src/render/fireFx.ts#L30) with `update(fires, dt, ground, camera, tierBounds)`, `stats()` and `dispose()`.
`worldView.ts` calls `update` every frame on both update paths, with the entity layer's `tierBounds` (top height and
footprint of each house tier).

Four `InstancedMesh`es, one draw each, hidden while there are no fires:

| Mesh | Cap | Look |
|---|---|---|
| `fire-flames` | 384 | Upright camera-facing quads with an animated TSL flame (two scrolling noise layers, tapered body, small hot core). Alpha blended with colour above 1 for bloom; additive flames washed out to beige over grass. |
| `fire-smoke` | 512 | Camera-facing puffs that rise, drift with a fixed breeze, grow and fade. Thin and light on ignition, a heavy dark column with a warm underglow when engulfed, thinning out over the ruin. |
| `fire-embers` | 512 | Small additive sparks rising with a swirl. |
| `fire-scorch` | 128 | Dark ground decal under the fire, with glowing ember spots while it smolders. |

Per stage (placements are fractions of the tier's height and footprint, in the house's rotated frame):

| Stage | Flames | Smoke and embers |
|---|---|---|
| 1 ignition | 1 flame on a roof corner, a second from halfway; they grow with progress | 2-5 thin light puffs/s from the corner, a few embers |
| 2 engulfed | 5 large roof flames, 2 at windows and doorway, 2 small yard/fence fires | 9 dark puffs/s, 16 embers/s |
| 3 ruin | 3 small flames at the base, gone by mid-stage | Puffs and embers fade with `(1 − progress)^1.3` |
| forest fire | 3 flames at crown height | as above, × 0.6 |

All four materials are node materials with `mrtNode = overlayMRT()` ([post pipeline](post-pipeline.md#scene-normals-mrt));
`vec4(0)` leaves the normal and velocity attachments unchanged under both additive and alpha blending, so GTAO draws no
dark box under smoke or flames. There are no point lights: the glow comes from the emissive charred houses
([models](models-and-props.md#burning-houses-and-ruins)) and bloom. Per-instance data is one `vec4` attribute per mesh
(`aFlame`, `aPuff`, `aEmber`, `aScorch`); every mesh stays within the vertex-buffer budget.

Smoke and embers are CPU particles with a render-only LCG (not the sim rng). Cost measured on WebGPU with
`preview.html?perf=1&sunT=0&view=fire&fires=all&tier=3` and a fixed camera: 30 fires add 7 draw calls and about 0.9 ms
CPU per frame. Tests: `tests/fireRender.test.ts`.

