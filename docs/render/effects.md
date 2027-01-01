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

## Tsunami layer (`tsunamiFx.ts`)

The Tsunami wave (#44), drawn from `world.tsunamis` every frame (read-only). Art targets:
[`reference-tsunami-wave.jpg`](../art/reference-tsunami-wave.jpg) (the incoming wall and landfall),
[`reference-tsunami-flood.jpg`](../art/reference-tsunami-flood.jpg) (the flood over the village), palette from
[`reference-water.jpg`](../art/reference-water.jpg) and [`reference-riverbanks.jpg`](../art/reference-riverbanks.jpg):
turquoise to deep teal, white foam, no outlines. [`createTsunamiLayer`](../../src/render/tsunamiFx.ts#L85)`(scene, light?)`
returns a [`TsunamiLayer`](../../src/render/tsunamiFx.ts#L40) with
`update(waves, tick, alpha, terrain, ground, camera, terrainChanged)`, `applySettings`, `applyLook`, `stats()` and
`dispose()`. `worldView.ts` calls `update` on both update paths; `main.ts` passes the sub-tick fraction
`clock.acc / TICK_MS` as the third argument of `view.update`, so the wave moves smoothly at every game speed. Pure maths
(phases, wave frame, arrival field, water height and foam) lives in [`tsunamiFxLogic.ts`](../../src/render/tsunamiFxLogic.ts)
and is unit-tested (`tests/tsunamiFx.test.ts`).

### How it is built

| Mesh | Cap | What it draws |
|---|---|---|
| `vfx-tsunami-0..2` | [`MAX_WAVES`](../../src/render/tsunamiFx.ts#L34) = 3 | One pooled grid sheet per wave in the wave's own frame (0.25-tile spacing, 14 tiles wide (`GRID_HALF_W` = 7), up to 128 rows along `dir`). |
| `vfx-tsunami-spray` | [`MAX_SPRAY`](../../src/render/tsunamiFx.ts#L36) = 1024 (rates halved on Low) | Instanced spray sprites from a procedural spray atlas ([`tsunamiTextures.ts`](../../src/render/tsunamiTextures.ts): clump, sheet, droplets, burst; 256² RGBA8, painted once from a fixed seed). Each particle is a stateless hash of (wave, emitter, index) and the timeline, so frozen or fast-forwarded ticks give the same picture. |

- **Arrival field.** [`buildWaveField`](../../src/render/tsunamiFxLogic.ts#L179) runs once per wave (and on terrain
  change). Land vertices take their arrival time only from the sim's hit tiles (`tiles[].tick`, minus
  [`ARRIVAL_LEAD`](../../src/render/tsunamiFxLogic.ts#L43) ticks), so the water covers exactly the tiles the sim floods
  and never climbs a cliff beside the band. Sea vertices interpolate from `castTick` at the origin to `landfallTick` at the coast.
- **Wave shape.** The crest grows from 0.28 to 1 × [`CREST_HEIGHT`](../../src/render/tsunamiFxLogic.ts#L49) = 3.8
  (about three cottages) as it nears the coast, is full height across `CREST_HALF_W` = 2.4 tiles either side of the
  centre line with rounded shoulders and a noise-varied crest line (`crestTaper`), and fades out at the grid side. The
  profile is built in tiles from the crest speed (`WaveClock.speed`): a steep translucent front face, a lip that curls
  forward (`curl`), a long back slope, and cap, foot and breaking foam bands (`breaking`, over the last 4 ticks). It
  collapses into the land bore over 4 ticks after landfall.
- **Fingered front.** Land vertices arrive up to [`FRONT_JITTER`](../../src/render/tsunamiFxLogic.ts#L143) ticks early
  by value noise (`field.jit`), never late, so the leading edge is irregular but always over a tile when the sim hits it.
- **Cascades.** A ground step between two wet vertices stays in the sheet; the shader turns steep land water into falling
  white water, and [`MAX_FALLS`](../../src/render/tsunamiFxLogic.ts#L53) cascade points (`field.falls`) emit mist.
  Only a step up to dry land cuts the sheet, so terraces never show glassy walls.
- **Spray emitters** (all rates × `sprayScale`): crest whitewater and spindrift while incoming; tall landfall plumes
  and sheets (sharp clumps that erode by an age-driven alpha threshold, stretched along their velocity and turned to the
  camera about it); front spray along the tiles the sim is hitting; mist at cascade points while water runs over them.
- **Phases** ([`fxPhase`](../../src/render/tsunamiFxLogic.ts#L60)): incoming swell with a curling foam lip
  ([`CREST_HEIGHT`](../../src/render/tsunamiFxLogic.ts#L49) tiles, shoaling near the coast), landfall burst, a foamy sheet
  running inland over the hit tiles, then a drain (`recedeTick`; [`DRAIN_SHARE`](../../src/render/tsunamiFxLogic.ts#L47)) that
  leaves patchy wet ground and foam streaks for [`LINGER_TICKS`](../../src/render/tsunamiFxLogic.ts#L45).
- **Per frame.** [`waveClock`](../../src/render/tsunamiFxLogic.ts#L333) and
  [`sampleWater`](../../src/render/tsunamiFxLogic.ts#L385) rewrite `position`, `aTsu` and `aFlow` over the live rows only
  (`addUpdateRange`, `setDrawRange`). Dry land vertices are tucked under the sea so no triangle stands up against the rock.
  No allocations per frame.
- **Material.** `MeshBasicNodeMaterial` with the freshwater shading and `seaWaterPalette` (foam and normal textures
  sampled in a frame rotated off the tile grid), premultiplied alpha, `mrtNode = overlayMRT()`, `forceSinglePass`. The
  foam amount follows `settings.foam`. Land water is a clear turquoise film with weak sky reflection, churned foam
  streaks stretched along the flow, a broken foam line at the front, ragged noise edges, and puddle break-up as it
  drains; the geometric normal (`normalWorldGeometry`) is used so the double-sided sheet never shades upside down. The
  spray is a second `MeshBasicNodeMaterial` (instanced `aSpray`, `depthWrite: false`, `overlayMRT`). No point lights. The `vfx-` prefix keeps both meshes out of the reflection pass.

### Preview

`preview.html?view=tsunami&tt=<ticks since cast>&sunT=0&q=high`: a deterministic wave on the village island. `tt=loop`
replays it, `tt=-1` shows the idle scene. Landfall is at `tt=30`. Add `scale=endgoal` for the stress map (target
`tx`, `tz`; camera `x`, `z`, `angle`, `dist`, `height`, `lookY`). `window.__tsunami()` returns the wave.

### Budget and performance

Hidden when no wave is active (0 draws). One active wave adds 2 draws (sheet and spray). Measured on WebGPU (Apple M3 Pro,
1280×800, `sunT=0&q=high`, `__perf.run(120, 30, { warmupMs: 3000 })`, `scale=endgoal`):

| Scene | Calls | CPU avg | GPU avg |
|---|---|---|---|
| `view=tsunami&tt=100` (idle, wave done) | 137 | 3.76 ms | 6.33 ms |
| `tt=29` (breaking wall) | 139 | 3.84 ms | 6.95 ms |
| `tt=31` (landfall burst) | 139 | 4.15 ms | 7.53 ms |
| `tt=45` (flood, drain starting) | 139 | 4.31 ms | 7.29 ms |
