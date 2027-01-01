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
| `walkerDied` | Burst in tribe colour (combat), water colour (drown, tsunami) or swamp green (swamp, quake). |
| `houseDamaged` | Smoke and gold sparks, red ring. |
| `houseIgnited` | Ember burst and a ring in the burning house's tribe colour. The fire itself is drawn by the [fire layer](#fire-layer-firefxts). |
| `houseDestroyed` | Smoke burst. |
| `bannerPlaced` | Two rings and a burst in tribe colour. |
| `powerCast` | Earthquake: dust ring (radius 4.4) and dust burst. Swamp: green ring and burst. |
| `tsunamiHit` | Placeholder landfall splash at the Tsunami's target (#44): water ring (radius 5.0) and spray. The wave visual will replace it. |

Colours: `C_BLUE #4ca8ff`, `C_RED #ff4f3d`, `C_GOLD #ffd45a`, `C_SPARK #fff0b5`, `C_SMOKE #5a544c`, `C_WATER #7ee8ff`,
`C_SWAMP #6de042`, `C_DUST #c49862`, `C_EMBER #ff8a2a`.

## What to change

Burst counts, speeds and lifetimes are the arguments of `spawnBurst(x, y, z, count, speed, lift, life, size, gravity, colour)`
and `spawnRing(x, y, z, r0, r1, life, colour)` in the `onEvents` switch.

## Fire layer (`fireFx.ts`)

Burning houses, ruins and forest fires (#77). Art targets: [`reference-fire-vfx.jpg`](../art/reference-fire-vfx.jpg)
(layered emitters, flipbook, heat ramp), plus [`reference-fire.jpg`](../art/reference-fire.jpg) and
[`reference-fire-sequence.jpg`](../art/reference-fire-sequence.jpg) for the stages. Unlike the event effects above, the
fire layer is drawn from `world.fires` every frame: [`createFireLayer`](../../src/render/fireFx.ts#L312)`(scene)` returns a
[`FireLayer`](../../src/render/fireFx.ts#L44) with `update(fires, dt, ground, camera, tiers?)`, `sounds()`, `stats()` and
`dispose()`. `worldView.ts` calls `update` every frame on both update paths and exposes `sounds()` as
`view.fireSounds()` for the [fire crackle](../ui/audio.md). Pure helpers (flipbook maths, stage targets, smoothing, LOD,
pools) live in [`fireFxLogic.ts`](../../src/render/fireFxLogic.ts) and are unit-tested.

### Assets

`public/vfx/fire/` (see its [README](../../public/vfx/fire/README.md)), built once by
[`scripts/vfx/prepare-fire.mjs`](../../scripts/vfx/prepare-fire.mjs) with Node and ffmpeg:

- `flames.webp`, 1024², 8×4 cells: rows 0–2 are a 24-frame seamless loop of the engulfed blaze from the owner's video,
  row 3 the sheet's eight flame tongues FR_01..08. The texture stores grey heat plus alpha; colour comes from the runtime
  heat ramp, so both sources share one palette ([`FLIPBOOK`](../../src/render/fireFxLogic.ts#L9)).
- `smoke.webp`, 512², 2×2 smoke sprites ([`SMOKE_ATLAS`](../../src/render/fireFxLogic.ts#L36)).
- Sparks, ash, scorch and ground glow are procedural TSL.

### Layers

Six `InstancedMesh`es, one draw each, hidden while empty. Per-instance data is one `vec4` attribute per mesh.

| Mesh | Cap | Layer | How it is built |
|---|---|---|---|
| `fire-flames` | 768 slots + 384 licks | Flame core and mid-flames | Billboards sampling the flipbook with a cross-fade between frames, per-instance frame offset, size and roll jitter. Heat ramp: deep red tips → orange → amber → white-yellow core. Fixed slots per stage (`SLOTS`) plus short-lived pooled licks. |
| `fire-smoke` | 640 | Smoke plume | Sprite puffs that rise, expand, rotate, drift with the wind (`WIND_X`, `WIND_Z`) and lose alpha. Warm orange underlight on young puffs near the fire, charcoal higher up. Thin and light on ignition, a heavy dark column when engulfed. |
| `fire-embers` | 1024 | Sparks and streaks | Additive glow points and velocity-stretched streaks that rise in a swirl around the fire axis with turbulence and wind. |
| `fire-ash` | 320 | Ash flakes | Irregular noise-cut dark flakes with a fading ember rim, drifting and tumbling. |
| `fire-scorch` | 128 | Charred ember base | Dark ground decal with flickering glowing coal cells; the coals glow hotter while engulfed. |
| `fire-glow` | 128 | Ground illumination | Additive radial decal with a per-fire CPU flicker. It replaces a point light. |

Flames face the camera with their up axis set to world-up projected onto the view plane (`faceUpright`), so the high game
camera does not foreshorten them. `pullToCamera` moves each flame toward the camera with a compensating scale so it burns
in front of the walls and roof instead of being clipped by them. Placement uses per-tier
[`FIRE_PROFILES`](../../src/render/fireFxLogic.ts#L46) (body and roof heights, flame height, spread) in the house's rotated
frame. The castle profile is set by hand because its bounding box includes towers and the banner pole, which used to
float the flames above the towers.

### Stages

| Stage | Flames | Smoke, sparks, ash, ground |
|---|---|---|
| 1 ignition | Small tongues on one roof corner that grow into a corner blaze with progress | Thin light smoke, a few sparks, faint glow and scorch |
| 2 engulfed | Video blaze over the body with two flanking blazes, tongues round the roof, walls, doors and yard | Heavy dark smoke, many sparks and streaks, ash, full glow |
| 3 ruin | Low flickering ember tongues among the wall stubs, fading out | Thin fading smoke, dark scorched ground with dying coals |
| forest fire | Profile 0 at crown height | as above |

[`stageTargets`](../../src/render/fireFxLogic.ts#L78) maps stage and progress to target levels (ignite, engulf, ruin,
smoke, dark, spark, ash, glow, scorch, ember). The current levels follow the targets exponentially with
[`LEVEL_TAU`](../../src/render/fireFxLogic.ts#L113) = 0.3 s, so stage changes ramp over about 1 s. Removed fires fade out
the same way.

### Colour and tone mapping

Flames use premultiplied blending (`ONE, ONE_MINUS_SRC_ALPHA`) and stay tone-mapped. The colour is emitted in full while
the alpha only partly hides the background, so cores read solid and red tips glow over grass and sky. Pure additive
flames washed out to beige over bright grass, and pure alpha flames went muddy. The ramp is authored for AgX: the orange
body stays at moderate linear values with near-zero blue, which AgX keeps saturated, and only the core goes HDR
(energy 0.7 → 2.3) so bloom on High picks out the hot centre. `toneMapped = false` was rejected because the flames would
then clip against a tone-mapped scene and lose the shared exposure. Flames skip fog, since fog would add its colour to the
premultiplied quad.

All six materials are node materials with `mrtNode = overlayMRT()` ([post pipeline](post-pipeline.md#scene-normals-mrt)),
so GTAO draws no dark box under smoke or flames. There are no point lights.

### Budget and performance

Particles are CPU-simulated in pooled typed arrays ([`ParticlePool`](../../src/render/fireFxLogic.ts#L146)) with a
render-only LCG (not the sim rng) and no per-frame allocations. Each fire has emission rates, and the global caps above
bound the total. Fires are ranked by distance to the camera: the nearest
[`FULL_FIRES`](../../src/render/fireFxLogic.ts#L133) = 10 get every slot and the full rates, the rest get
[`FAR_LOD`](../../src/render/fireFxLogic.ts#L135) = 0.35 of the rates and only the key slots.

Measured on WebGPU (Apple Silicon, 1280×800, `sunT=0&q=high`, `__perf.run(240, 30)`):

| Scene | Before (old fire layer) | After |
|---|---|---|
| `preview.html?perf=1` | 235 calls, 1.84 M tris, CPU 2.89 ms, GPU 8.05 ms | 235 calls, 1.84 M tris, CPU 3.30 ms, GPU 7.54 ms |
| `preview.html?perf=1&view=fire&fires=all` (30 fires) | 86 calls, 1.08 M tris, CPU 2.15 ms, GPU 5.93 ms | 92 calls, 1.08 M tris, CPU 2.78 ms, GPU 6.93 ms |

Tests: `tests/fireRender.test.ts`, `tests/fireFxLogic.test.ts`.
