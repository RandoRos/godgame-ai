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
turquoise to deep teal, white foam, no outlines. [`createTsunamiLayer`](../../src/render/tsunamiFx.ts#L105)`(scene, light?)`
returns a [`TsunamiLayer`](../../src/render/tsunamiFx.ts#L51) with
`update(waves, tick, alpha, terrain, ground, camera, terrainChanged, houses?)`, `applySettings`, `applyLook`, `stats()` and
`dispose()`. `worldView.ts` calls `update` on both update paths; `main.ts` passes the sub-tick fraction
`clock.acc / TICK_MS` as the third argument of `view.update`, so the wave moves smoothly at every game speed. Pure maths
(phases, wave frame, arrival field, water height and foam) lives in [`tsunamiFxLogic.ts`](../../src/render/tsunamiFxLogic.ts)
and is unit-tested (`tests/tsunamiFx.test.ts`).

### How it is built

| Mesh | Cap | What it draws |
|---|---|---|
| `vfx-tsunami-0..2` | [`MAX_WAVES`](../../src/render/tsunamiFx.ts#L36) = 3 | One pooled grid sheet per wave in the wave's own frame (0.25-tile spacing, 24 tiles wide ([`GRID_HALF_W`](../../src/render/tsunamiFxLogic.ts#L39) = 12, wider than the sim band so the swell's ends break as surf on the shore beside it), up to 128 rows along `dir`). |
| `vfx-tsunami-spray` | [`MAX_SPRAY`](../../src/render/tsunamiFx.ts#L38) = 1024 (rates halved on Low) | Instanced spray sprites from a procedural spray atlas ([`tsunamiTextures.ts`](../../src/render/tsunamiTextures.ts): clump, sheet, droplets, burst; 256² RGBA8, painted once from a fixed seed). Each particle is a stateless hash of (wave, emitter, index) and the timeline, so frozen or fast-forwarded ticks give the same picture. |
| `vfx-tsunami-wreck` | [`MAX_WRECK`](../../src/render/tsunamiFx.ts#L40) = 160 pieces, [`MAX_HOUSE_REC`](../../src/render/tsunamiFx.ts#L42) = 32 houses | One instanced box mesh (+1 draw while any piece shows): beams, planks and roof slabs about half a tile long, in eight wet, desaturated timber, thatch and slate tones, with the tribe roof colour on only about a third of the pieces (muted). About one beam or plank in six is snagged upright, rolled up to ~70°. Houses are snapshotted (`TsunamiHouse`, from `world.houses` passed by `worldView`) when a wave takes a slot and resolved at their tile's hit tick, so no sim event or sim change is needed. Pieces are thrown up with the splash, float on the flood surface drifting with the flow, strand at the tideline as it drains and fade a few seconds after the recede. No persistent ruin. |

- **Arrival field.** [`buildWaveField`](../../src/render/tsunamiFxLogic.ts#L254) runs once per wave (and on terrain
  change). Land vertices take their arrival time only from the sim's hit tiles (`tiles[].tick`, minus
  [`ARRIVAL_LEAD`](../../src/render/tsunamiFxLogic.ts#L46) ticks). Sea vertices follow the sea timeline from `castTick` at
  the origin to `landfallTick` at the coast plus [`crestLag`](../../src/render/tsunamiFxLogic.ts#L174) (`field.seaArr`):
  the crest's ends lag its centre by up to `CREST_BOW` = 4 ticks, so the crest line bows toward the coast.
- **Flood outline.** A signed box distance to the hit tiles (5×5 search) is pushed in and out by two scales of value
  noise and a spill/back-off term from the ground slope ([`outlineEdge`](../../src/render/tsunamiFxLogic.ts#L184)), then
  clamped to at most [`OUTLINE_SPILL`](../../src/render/tsunamiFxLogic.ts#L169) = 1 tile past a hit tile and
  [`OUTLINE_SHRINK`](../../src/render/tsunamiFxLogic.ts#L171) = 0.7 tiles inside one (a hit tile's centre always stays
  wet). Spill vertices arrive a little after their nearest hit tile. The shader breaks the edge further with a third,
  broad noise scale (at sea over more than a tile, on land about half that, so terrace strips never run ruler-straight)
  and draws a thin foam rim. The drained wet ground uses the same outline, so it is never a rectangle.
- **Shore and surf.** Two masks on the sea vertices, a 2-pass box blur across the wave plus a chamfer distance to the
  nearest dry land vertex: `shore` lowers the swell against a dry cliff beside the band, `burst` turns it into a churned
  white surf band at the rock foot. Sea vertices are never cut by the cliff mask, so the wave's foot has no sawtooth.
- **Wave shape.** The crest grows from 0.28 to 1 × [`CREST_HEIGHT`](../../src/render/tsunamiFxLogic.ts#L52) = 5.2
  (about four cottages) as it nears the coast, is full height across [`CREST_HALF_W`](../../src/render/tsunamiFxLogic.ts#L54)
  = 5 tiles either side of the centre line and thins to a rounded point 0.75 tiles before the grid side
  ([`crestTaper`](../../src/render/tsunamiFxLogic.ts#L556), no blunt ends). The profile is built in tiles from the crest
  speed (`WaveClock.speed`): a concave front face, a lip thrown forward over the top ~30% (`curl`) with a shaded
  underside, a long back slope. The face under the lip is pulled forward with it but never past the row ahead, so the
  grid doesn't fold. Breaking (`breaking`) runs from 2.5 ticks before landfall to 0.5 after; then the crest collapses
  into the land bore over [`COLLAPSE_TICKS`](../../src/render/tsunamiFxLogic.ts#L61) = 6 ticks, so it still shows behind
  the landfall plume. The swell is gated off dry land ahead of the front, so no pale fins stand at the wave's foot.
- **Face colour.** A near-navy foot, a teal middle and a bright, see-through green-cyan upper third lit through from
  behind (`glow`, `back`; opacity drops by up to 0.2 there), white only on the lip (cap foam). The lip foam is broken
  along the crest into breaking sections ~6-10 tiles long with gaps and peaks (a 1D noise along the crest), at the foot and in the breaking zone. Thin streaks from
  two warped noise scales drag down the face from the lip and fade toward the foot. CPU normals are not flipped to +y:
  under the lip the face goes past vertical, and a flip lit those patches as open sea (blocky pale patches).
- **Fingered front.** Land vertices arrive up to [`FRONT_JITTER`](../../src/render/tsunamiFxLogic.ts#L167) ticks early
  by value noise (`field.jit`), never late, so the leading edge is irregular but always over a tile when the sim hits it.
- **Cascades.** A ground step between two wet vertices stays in the sheet; the shader turns steep land water into falling
  white water (`fallFoam`), split into 2-4 separate falls per terrace step by
  [`fallNoise`](../../src/render/tsunamiFxLogic.ts#L214) (a small-integer lattice hash at
  [`FALL_FREQ`](../../src/render/tsunamiFxLogic.ts#L202) = 0.45/tile, evaluated the same on CPU and GPU), with clear water
  between them. [`MAX_FALLS`](../../src/render/tsunamiFxLogic.ts#L63) cascade points (`field.falls`) emit a falling sheet
  and mist puffs at each fall's foot, none in the gaps. Only a step up to dry land cuts the sheet, so terraces never show glassy walls.
- **Spray emitters** (all rates × `sprayScale`): crest whitewater riding the lip, spindrift torn up and back, and
  sky-tinted mist off the back while incoming (low alpha, stretched along the wind); landfall plumes 1.5-3× the wave's height (stretch capped at 2×, low alpha, grey-blue cores on the side away from the
  sun, a 512 px clump atlas with an anti-aliased `fwidth` edge) that drift inland and fall back, white-water sheets along the coast, and a low whitewater sheet thrown 2-3 tiles inland on the landfall tick
  (only over tiles the sim floods); front spray along the tiles the sim is hitting; a fan of lifted clumps at each house the wave
  destroys; mist at cascade points. Every sprite fades over its last 0.55 tiles above the ground (`aSpray.w` = ground
  height), so spray never hard-cuts where it meets the terrain.
- **Drained ground.** After the drain (`recedeTick`; [`DRAIN_SHARE`](../../src/render/tsunamiFxLogic.ts#L50)) the flood
  outline leaves a silt-brown film with a wet sheen that dries first, puddles in the low cells (`field.low`) that reflect
  the sky and shrink as it dries, and a broken foam-scum tideline at the furthest reach, all fading out over
  [`LINGER_TICKS`](../../src/render/tsunamiFxLogic.ts#L48).
- **Per frame.** [`waveClock`](../../src/render/tsunamiFxLogic.ts#L524) and
  [`sampleWater`](../../src/render/tsunamiFxLogic.ts#L582) rewrite `position`, `aTsu` and `aFlow` over the live rows only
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
replays it, `tt=-1` shows the idle scene (no wave, so the default camera). Landfall is at `tt=30`. Target `tx`, `tz`;
camera `x`, `z`, `angle`, `dist`, `height`, `lookY` (close shot: `&tt=27&dist=9&height=8&lookY=1.5`).
`window.__tsunami()` returns the wave.

- `scale=endgoal`: the stress map; the wave now aims at the east coast below the red village (51.5, 43.5), where the
  sim floods ~60 lowland tiles.
- `terrace=1` (default map only): the south coast is terraced (levels 0 1 1 2 2 1 1 2 2 3 inland) and the wave aims
  there (22.5, 60.5), so the flood climbs two steps, pours down into a trough and climbs again, with cascades.

### Budget and performance

Hidden when no wave is active (0 draws). One active wave adds 2 draws (sheet and spray), +1 while wreckage shows. Measured
on WebGPU (Apple M3 Pro, 1280×800, `perf=1&sunT=0&q=high`, `__perf.run(120, 30, { warmupMs: 3000 })`, two runs
averaged). Idle is the same URL at a `tt` after the linger (same camera, no wave); `tt=-1` has no wave and so a different
camera.

| Scene | Calls | CPU avg | GPU avg |
|---|---|---|---|
| `scale=endgoal&view=tsunami&tt=300` (idle) | 161 | 2.93 ms | 5.33 ms |
| `tt=29` (breaking wall) | 164 | 3.75 ms | 5.44 ms |
| `tt=45` (flood, wreckage) | 164 | 3.82 ms | 5.51 ms |
| `view=tsunami&tt=200` (default map, idle) | 99 | 2.88 ms | 6.86 ms |
| `view=tsunami&tt=29` (default map) | 101 | 3.53 ms | 7.52 ms |

The end-goal rows are pass 3; the default-map rows are pass 2. GPU times drift between sessions on this machine (one
idle run read 8.45 ms, a repeat 5.33 ms), so compare deltas over idle measured in the same session: pass 3 adds
+0.8 ms CPU and +0.1-0.2 ms GPU at `tt=29` and `tt=45` (pass 2: +1.17 / +0.64 ms at `tt=29`).
