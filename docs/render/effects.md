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
[`reference-endgoal-tsunami.jpg`](../art/reference-endgoal-tsunami.jpg) (the incoming wall and landfall),
[`reference-endgoal-flooded-coast.jpg`](../art/reference-endgoal-flooded-coast.jpg) (the flood over the village), palette from
[`reference-water.jpg`](../art/reference-water.jpg) and [`reference-riverbanks.jpg`](../art/reference-riverbanks.jpg):
turquoise to deep teal, white foam, no outlines. [`createTsunamiLayer`](../../src/render/tsunamiFx.ts#L117)`(scene, light?)`
returns a [`TsunamiLayer`](../../src/render/tsunamiFx.ts#L63) with
`update(waves, tick, alpha, terrain, ground, camera, terrainChanged, houses?)`, `applySettings`, `applyLook`, `stats()` and
`dispose()`. `worldView.ts` calls `update` on both update paths; `main.ts` passes the sub-tick fraction
`clock.acc / TICK_MS` as the third argument of `view.update`, so the wave moves smoothly at every game speed. Pure maths
(phases, wave frame, arrival field, water height and foam) lives in [`tsunamiFxLogic.ts`](../../src/render/tsunamiFxLogic.ts)
and is unit-tested (`tests/tsunamiFx.test.ts`).

### How it is built

| Mesh | Cap | What it draws |
|---|---|---|
| `vfx-tsunami-0..2` | [`MAX_WAVES`](../../src/render/tsunamiFx.ts#L37) = 3 | One pooled grid sheet per wave in the wave's own frame, 32 tiles wide ([`GRID_HALF_W`](../../src/render/tsunamiFxLogic.ts#L51) = 16: the sim band's [`CREST_HALF_W`](../../src/render/tsunamiFxLogic.ts#L41) = `PACING.tsunamiHalfWidth` = 7 plus `CREST_END_W` = 9 tiles of tapered ends, wider than the band so the swell's ends break as surf on the shore beside it), spaced 0.25 tiles along `dir` (up to 128 rows) and 1/3 tile across ([`GRID_DV`](../../src/render/tsunamiFxLogic.ts#L39); 97 columns, as many as the old 24-tile grid at 0.25, so the per-frame CPU cost stays put). |
| `vfx-tsunami-spray` | [`MAX_SPRAY`](../../src/render/tsunamiFx.ts#L39) = 1536 (rates halved on Low; one wave over the 14-tile band peaks at about 720 with no house hits) | Instanced spray sprites from a procedural spray atlas ([`tsunamiTextures.ts`](../../src/render/tsunamiTextures.ts): clump, sheet, droplets, burst; 512² RGBA8, painted once from a fixed seed). Each particle is a stateless hash of (wave, emitter, index) and the timeline, so frozen or fast-forwarded ticks give the same picture. |
| `vfx-tsunami-wreck` | [`MAX_WRECK`](../../src/render/tsunamiFx.ts#L45) = 512 pieces, [`MAX_HOUSE_REC`](../../src/render/tsunamiFx.ts#L47) = 48 houses (about twice the old 7-tile band's) | One instanced box mesh (+1 draw while any piece shows): [`wreckPieces`](../../src/render/tsunamiFxLogic.ts) = 10 + 3 × level pieces per house (a wave over more houses than fit gets an even share, at least 6 each: [`wreckBudget`](../../src/render/tsunamiFxLogic.ts#L786), fixed per wave so no piece pops): beams and planks 0.3-0.55 tiles long and 0.06-0.08 thick (readable at the game camera) in light weathered timber, soaked thatch and stone, plus one roof panel (0.5 × 0.4) per cottage and two per manor or castle, half of them in the tribe roof colour. [`WRECK_STRAND`](../../src/render/tsunamiFxLogic.ts) = 40% of the pieces ride the front to the flood's reach and stay stranded on the tideline. About one beam or plank in six is snagged upright, rolled up to ~70°. Houses are snapshotted (`TsunamiHouse`, from `world.houses` passed by `worldView`) when a wave takes a slot and resolved at their tile's hit tick, so no sim event or sim change is needed. Pieces are thrown up with the splash, float on the flood surface drifting with the flow, strand at the tideline as it drains and fade a few seconds after the recede. No persistent ruin. |

- **Arrival field.** [`buildWaveField`](../../src/render/tsunamiFxLogic.ts#L296) runs once per wave (and on terrain
  change). Land vertices take their arrival time only from the sim's hit tiles (`tiles[].tick`, minus
  [`ARRIVAL_LEAD`](../../src/render/tsunamiFxLogic.ts#L62) ticks). Sea vertices follow the sea timeline from `castTick` at
  the origin to `landfallTick` at the coast plus [`crestLag`](../../src/render/tsunamiFxLogic.ts#L205) (`field.seaArr`):
  the crest's ends lag its centre by up to `CREST_BOW` = 5.33 ticks (4 × `GRID_HALF_W` / 12, so the wider wave keeps the old bow shape), so the crest line bows toward the coast.
- **Flood outline.** A signed box distance to the hit tiles (5×5 search) is pushed in and out by two scales of value
  noise and a spill/back-off term from the ground slope ([`outlineEdge`](../../src/render/tsunamiFxLogic.ts#L215)), then
  clamped to at most [`OUTLINE_SPILL`](../../src/render/tsunamiFxLogic.ts#L200) = 1 tile past a hit tile and
  [`OUTLINE_SHRINK`](../../src/render/tsunamiFxLogic.ts#L202) = 0.7 tiles inside one (a hit tile's centre always stays
  wet). Spill vertices arrive a little after their nearest hit tile. The shader breaks the edge further with a third,
  broad noise scale (over about a tile at sea and on land, so the band's side edges and terrace strips never run ruler-straight)
  and draws a thin foam rim. The drained wet ground uses the same outline, so it is never a rectangle.
- **Shore and surf.** Two masks on the sea vertices, a 2-pass box blur (8 columns, ±2.7 tiles) across the wave plus a chamfer distance to the
  nearest dry land vertex: `shore` lowers the swell against a dry cliff beside the band over about 3 tiles, `burst` turns it into a churned
  white surf band at the rock foot. Where the taper or `shore` lowers the swell, `endFoam` turns its end into tumbling
  white water, and the sea edge alpha comes in 2.5× faster than the taper, so the wave never ends in a vertical glass cut. Sea vertices are never cut by the cliff mask, so the wave's foot has no sawtooth.
- **Wave shape.** The crest grows from 0.28 to 1 × [`CREST_HEIGHT`](../../src/render/tsunamiFxLogic.ts#L68) = 5.2
  (about four cottages) as it nears the coast, is full height across [`CREST_HALF_W`](../../src/render/tsunamiFxLogic.ts#L41)
  = 7 tiles either side of the centre line (the sim band) and thins to a rounded point over the next 8.25 tiles, 0.75 tiles before the grid side
  ([`crestTaper`](../../src/render/tsunamiFxLogic.ts#L603), no blunt ends); two noise octaves (~2.2 and ~0.8 tiles) make the crest line rise and dip in lumps. The profile is built in tiles from the crest
  speed (`WaveClock.speed`): a concave front face, a lip thrown forward over the top ~30% (`curl`) with a shaded
  underside, a long back slope. The face under the lip is pulled forward with it but never past the row ahead, so the
  grid doesn't fold. Breaking (`breaking`) runs from 2.5 ticks before landfall to 0.5 after; then the crest holds for
  `COLLAPSE_HOLD` = 1 tick and collapses into the land bore by [`COLLAPSE_TICKS`](../../src/render/tsunamiFxLogic.ts#L79) = 8.5 ticks
  after landfall, so a blue body still shows inside the break under the landfall plume. The swell is gated off dry land
  ahead of the front and ramps up over ~3 ticks behind it, sinks inland (about half height a tile in) and tapers over the
  band's side tiles, so it spills onto the land as a tumbling surge instead of a wall with a ruled base.
- **Face colour.** A near-navy foot, a teal middle and a bright, see-through green-cyan upper third lit through from
  behind (`glow`, `back`; opacity drops by up to 0.2 there), white only on the lip (cap foam). The lip foam is broken
  along the crest into breaking sections ~6-10 tiles long with gaps and peaks (a 1D noise along the crest), at the foot and in the breaking zone. Thin streaks from
  two warped noise scales drag down the face from the lip and fade toward the foot. CPU normals are not flipped to +y:
  under the lip the face goes past vertical, and a flip lit those patches as open sea (blocky pale patches). On the
  swell's back and foot at sea (`seaCalm`: sea, below ~40% up the face) the ripple normals are cut to 28%: seen at a
  grazing angle, the sky Fresnel turned the tiled ripple into a dotted lattice of glints ahead of the plume. The running
  front's base is notched where it meets the ground (`footCut`, a two-scale noise along the crest cutting up to ~1.1
  units of depth), so the white curtain never stands on a ruler-straight seam.
- **Fingered front.** Land vertices arrive `ARRIVAL_LEAD` = 2 ticks plus up to [`FRONT_JITTER`](../../src/render/tsunamiFxLogic.ts#L198) = 1
  tick early by value noise (`field.jit`), never late, so water already runs inland on the tick after landfall and the
  leading edge is irregular but always over a tile when the sim hits it. Lead plus jitter stay within 3 ticks (about one
  tile at the flood's speed; a test holds that bound).
- **Cascades.** A ground step between two wet vertices stays in the sheet; the shader turns steep land water that runs
  downhill (flow direction against the slope's normal) into falling white water (`fallFoam`); water surging up a slope
  keeps the normal land shading, including while the running front itself passes over the step (no crest gate: it
  zeroed the falls exactly then and left one white sheet). The falls are split into 2-3 per terrace step by
  [`fallNoise`](../../src/render/tsunamiFxLogic.ts#L258), a sine along the lip
  ([`fallAxis`](../../src/render/tsunamiFxLogic.ts#L245), across the flow with a fixed sign so the falls stay put while
  the water drains) at [`FALL_FREQ`](../../src/render/tsunamiFxLogic.ts#L233) = 0.36/tile with a hashed phase warp,
  evaluated the same on CPU and GPU (a 2D value noise turned whole 8-tile lips white). A foam-noise wobble lets each
  fall's sides wander down the face. The gaps are dark glassy water: calm normals, full sky Fresnel, a sun glint, and the
  land foam, flow streaks, face streaks and rim all gated off with no floor. Each fall's white ends in broken tongues
  above the foot (`footK`, the height within the step eroded by a noise along the lip). [`MAX_FALLS`](../../src/render/tsunamiFxLogic.ts#L83) cascade points (`field.falls`) emit a falling sheet
  and mist puffs at each fall's foot, none in the gaps. Only a step up to dry land cuts the sheet, so terraces never show glassy walls.
- **Spray emitters** (all rates × `sprayScale`; the crest emitters also × `CREST_K` = 1.37, the grid-width ratio to the old grid, and the landfall and front emitters × `nCoast / 7` clamped to 1..2.5, the wave's coast tiles over the old band's 7, so the wider wave keeps the same spray per tile instead of thinning out): crest whitewater riding the lip, spindrift torn up and back, and
  sky-tinted mist off the back while incoming; lip clumps fade by a soft ramp on the sheet's own crest height and lip foam
  under them, so none floats as a round disc over a sinking, foamless crest end (low alpha, stretched along the wind); landfall plumes 1.5-3× the wave's height (stretch capped at 2×, low alpha, grey-blue cores on the side away from the
  sun, a 512 px clump atlas with an anti-aliased `fwidth` edge) whose bases are scattered along and up the collapsing crest and that lean inland over the houses and fall back (droplet
  cells soften into puffs in their outer rim and as they age), about 20 large, faint mist puffs around the plume's envelope, a few
  white-water sheets leaning inland along the coast (half height, each base jittered ±0.5 tile along `dir` by its own hash), and a low whitewater sheet thrown 2-3 tiles inland on the landfall tick
  (only over tiles the sim floods); front spray along the tiles the sim is hitting; a fan of lifted clumps at each house the wave
  destroys; mist at cascade points. Every sprite fades over its last 0.55 tiles above the ground (`aSpray.w` = ground
  height), so spray never hard-cuts where it meets the terrain.
- **Drained ground.** After the drain (`recedeTick`; [`DRAIN_SHARE`](../../src/render/tsunamiFxLogic.ts#L66)) the flood
  outline leaves a translucent silt film (alpha 0.2-0.62, about 0.3 on average, from two noise scales that also lighten
  it to a greyer fresh silt where it is thick; faded over the outline's last half tile) with a wet sheen, so it reads as
  muddy grass; many small puddles in the low cells (`field.low`, broken by a finer noise) with soft edges over a wide
  band of the mask: a dark silt bed, darker toward the middle, with a thin wet ring, taking the sky only by the real
  Fresnel (small floor, ripple noise), so they read as dark wet pools with a sheen rather than blue paint; and a thin (~0.3 tile) tideline of scum broken into short lengths, all fading out over
  [`LINGER_TICKS`](../../src/render/tsunamiFxLogic.ts#L64).
- **Per frame.** [`waveClock`](../../src/render/tsunamiFxLogic.ts#L567) and
  [`sampleWater`](../../src/render/tsunamiFxLogic.ts#L630) rewrite `position`, `aTsu` and `aFlow` over the live rows only
  (`addUpdateRange`, `setDrawRange`). Dry land vertices are tucked under the sea so no triangle stands up against the rock.
  No allocations per frame.
- **Material.** `MeshBasicNodeMaterial` with the freshwater shading and `seaWaterPalette` (foam and normal textures
  sampled in a frame rotated off the tile grid), premultiplied alpha, `mrtNode = overlayMRT()`, `forceSinglePass`. The
  foam amount follows `settings.foam`. Land water is saturated turquoise (`#3fb8b0`-ish) in the shallows to teal
  (`#1f6f7a`-ish) where it runs deep (from 0.03 to 0.35 depth), minimum opacity 0.6, with weak sky reflection; white
  water and churned foam streaks stretched along the flow are strong only near the running front and the band's edges, a broken foam line at the front, ragged noise edges, and puddle break-up as it
  drains; the geometric normal (`normalWorldGeometry`) is used so the double-sided sheet never shades upside down. The
  spray is a second `MeshBasicNodeMaterial` (instanced `aSpray`, `depthWrite: false`, `overlayMRT`). No point lights. The `vfx-` prefix keeps both meshes out of the reflection pass.

### Preview

`preview.html?view=tsunami&tt=<ticks since cast>&sunT=0&q=high`: a deterministic wave on the village island. `tt=loop`
replays it, `tt=-1` shows the idle scene (no wave, so the default camera). Landfall is at `tt=70` (`tsunamiTravelTicks`;
the visible wave rises at `tt=35` after the 3.5 s warning lead, default `tt=58`). Target `tx`, `tz`;
camera `x`, `z`, `angle`, `dist`, `height`, `lookY` (close shot: `&tt=67&dist=9&height=8&lookY=1.5`). The default
camera is framed for the 14-tile band: `dist` 17, `height` 18, looking 2 tiles inland of the target (was 15, 16 and 4
for the 7-tile band), so the whole swell with its tapered ends fits at `tt=24`.
`window.__tsunami()` returns the wave.

- `scale=endgoal`: the stress map; the wave now aims at the east coast below the red village (51.5, 43.5), where the
  sim floods 125 lowland tiles (one house). The end-goal villages sit inland: no target on that map reaches more than
  two houses. The default map's target (4 houses, 83 tiles) is already the most any target there reaches.
- `terrace=1` (default map only): the south coast is terraced (levels 0 1 1 2 2 1 1 2 2 3 inland) and the wave aims
  there (22.5, 60.5), so the flood climbs two steps, pours down into a trough and climbs again, with cascades (120
  tiles, no houses).

### Budget and performance

Hidden when no wave is active (0 draws). One active wave adds 2 draws (sheet and spray), +1 while wreckage shows. Measured
on WebGPU (Apple M3 Pro, 1280×800, `perf=1&sunT=0&q=high`, `__perf.run(120, 30, { warmupMs: 3000 })`, one run
per page load). Idle is the same URL at a `tt` after the linger (same camera, no wave); `tt=-1` has no wave and so a different
camera.

| Scene (`scale=endgoal&view=tsunami`) | Calls | CPU avg | GPU avg |
|---|---|---|---|
| `tt=300` (idle, 3 runs) | 161 | 3.30 / 3.62 / 3.73 ms (mean 3.55) | 7.58 / 10.29 / 11.31 ms |
| `tt=33` (landfall) | 163 | 4.33 ms (+0.78) | 8.61 ms |
| `tt=29` (breaking wall) | 163 | 3.84 ms (+0.29) | 7.15 ms |
| `tt=45` (flood, wreckage) | 163 | 4.42 ms (+0.87) | 7.41 ms |

Measured after widening the wave to the 14-tile band (run order 300, 33, 300, 29, 45, 300 in one session, one fresh
page load per run). The preview camera moved back for the wider wave, so these rows don't compare with earlier tables.
Idle GPU drifted from 7.6 to 11.3 ms between runs in this session, more than the tsunami's own cost, so its GPU cost
can't be read off closer than "within the noise" (every wave run is inside the idle range). The tsunami adds +0.3 to
+0.9 ms CPU and +2 draw calls (+3 while wreckage shows, as on the default map at `tt=45`; the end-goal runs drew no
wreckage). At 0.25-tile spacing across, the 32-tile grid (129 columns) cost +1.2 to +1.6 ms CPU;
the 1/3-tile spacing across and a `Math.sqrt` normal (instead of `Math.hypot`) brought the sheet update from about
1.1 to 0.7 ms per frame.
