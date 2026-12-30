# Tuning cookbook: where do I change X?

Each entry gives the file and symbol, the current value, what it does, and what to watch out for.
Time values are in ticks: `TICK_MS = 100`, so **10 ticks = 1 s** and **600 ticks = 1 min** at 1× speed.
The live page [`docs.html`](../docs.html) shows the same values imported from the code, plus a pacing calculator.

After any sim change run `pnpm test`. Several tests check whole-game pacing targets, not just single values.

## Game speed and pacing

| What | Where | Current | Effect | Caveats |
|---|---|---|---|---|
| Length of one tick | [`TICK_MS`](../src/main.ts#L15) in main.ts | 100 ms | Real time per sim tick at 1×. Halving it doubles game speed everywhere. | Not exported. [`TICKS_PER_SECOND`](../src/ui/debugPanelLogic.ts#L11) (10) in the debug panel and the comments in pacing.ts assume 100; change them together. |
| Catch-up cap | [`MAX_STEPS_PER_FRAME`](../src/main.ts#L16) | 8 | Max ticks per frame; extra backlog is dropped. | Limits the effective top speed at low frame rates ([debug panel](ui/debug-panel.md#speed)). |
| Speed slider range | [`SPEED_MIN`](../src/ui/debugPanelLogic.ts#L3), [`SPEED_MAX`](../src/ui/debugPanelLogic.ts#L4), [`SPEED_SNAPS`](../src/ui/debugPanelLogic.ts#L5) | 0.1×..20× | Debug panel speed control. | `tests/debugPanel.test.ts`. The chosen speed is stored in `gg.debugPanel`. |
| All gameplay timings | [`PACING`](../src/sim/pacing.ts#L6) | see [pacing](sim/pacing.md) | Walker speed, build and growth times, mana, AI timing. | `tests/pacing.test.ts` checks: first house < 60 s; no house above cottage after 10 min idle; castle in 4..15 min; Swamp affordable in 3..8 min, Earthquake ≥ 1.5 min later, no Flood in 10 min. |
| Walker step time | [`walkerMoveTicks`](../src/sim/pacing.ts#L11), [`marchMoveTicks`](../src/sim/pacing.ts#L13) | 15 (1.5 s), 10 (1 s) | Ticks per tile while settling / under orders. ×0.75 on roads (min 4). | `tests/pacing.test.ts` "walkers move at most one tile per walkerMoveTicks". |
| House upgrade times | [`upgradeTicks`](../src/sim/pacing.ts#L77) | `[0, 0, 450, 900, 1800, 2400]` | Hut 45 s, cottage 1.5 min, manor 3 min, castle 4 min. | Castle total must stay in 4..15 min for the pacing test. Woodland nearby speeds up by up to 20%. |
| Population growth | [`growthTicks`](../src/sim/pacing.ts#L83), [`capacity`](../src/sim/pacing.ts#L80) | `[0, 600, 500, 400, 320, 250]`, `[0, 3, 5, 8, 12, 18]` | Ticks per new person; cap per tier. | Affects mana income and thus power timing tests. |
| Mana income | [`manaPerPop`](../src/sim/pacing.ts#L91), [`manaPerWalker`](../src/sim/pacing.ts#L93) | 0.0012, 0.0002 per tick | Income per housed person / walker strength. | Pacing test windows for Swamp/Earthquake/Flood. |
| Mana cap | [`maxMana`](../src/sim/pacing.ts#L95) | 500 | Stored mana per tribe. | Flood costs 300; keep the cap above it. |

## Powers

| What | Where | Current | Effect | Caveats |
|---|---|---|---|---|
| Costs | [`POWER_COST`](../src/sim/powers.ts#L8) | swamp 25, earthquake 60, flood 300 | Mana per cast. Power bar shows them automatically. | Pacing test windows; AI tests use cost × spare factor. |
| Earthquake area | [`EARTHQUAKE_RADIUS`](../src/sim/powers.ts#L15), [`EARTHQUAKE_CHANCE`](../src/sim/powers.ts#L17) | 4, 0.35 | Radius and per-vertex raise/lower chance. | Brush ring uses the radius. `tests/powers.test.ts`. |
| Swamp area | [`SWAMP_RADIUS`](../src/sim/powers.ts#L19), [`SWAMP_TILES`](../src/sim/powers.ts#L21) | 2, 4 | Candidate radius, tiles per cast. | |
| Hotkeys | `createPowerBar` call in [`main.ts`](../src/main.ts) | `1` raise, `2` lower, `3` swamp, `4` earthquake, `5` flood | | Avoid letters used elsewhere (see [controls](#controls-and-key-bindings)). |

## Rival AI

| What | Where | Current | Effect |
|---|---|---|---|
| Decision period | [`aiPeriod`](../src/sim/pacing.ts#L102) | 75 ticks (7.5 s) | How often `stepAI` runs. Keep power grace and period multiples of it. |
| Terrain edits per step | [`aiEditsPerStep`](../src/sim/pacing.ts#L104) | 1 | How fast the AI flattens. |
| Power grace | [`aiPowerGraceTicks`](../src/sim/pacing.ts#L106), [`aiEarthquakeGraceTicks`](../src/sim/pacing.ts#L108) | 20 min, 25 min | No powers / no Earthquake before these. |
| Power frequency | [`aiPowerPeriodTicks`](../src/sim/pacing.ts#L110), [`aiPowerChance`](../src/sim/pacing.ts#L112), [`aiManaSpareFactor`](../src/sim/pacing.ts#L114) | 3 min, 0.4, 2.5× | Consider a power every 3 min, cast with 40% if mana ≥ 2.5× cost. |
| Attack grace | [`aiAttackGraceTicks`](../src/sim/pacing.ts#L122), [`aiProvokeRadius`](../src/sim/pacing.ts#L124) | 20 min, 6 tiles | No wave before 20 min unless the player provokes (attack order, capture, power near rival houses, any Flood). |
| When it attacks | [`aiAttackStrengthRatio`](../src/sim/pacing.ts#L128), [`aiAttackMinWalkers`](../src/sim/pacing.ts#L126) | 1.2×, 10 | Needs 20% more people than the player and 10 walkers out. Raise the ratio for a calmer rival. |
| Wave size | [`musterShare`](../src/sim/pacing.ts#L45)`[1]`, [`aiWaveMaxRaiders`](../src/sim/pacing.ts#L144) | 25%, 12 | Share of rival people (at the wave's start) and walkers a wave drafts in total; fallen raiders are not replaced; the rest keep settling. |
| Wave length and rest | [`aiWaveMaxTicks`](../src/sim/pacing.ts#L138), [`aiWaveCooldownTicks`](../src/sim/pacing.ts#L146), [`aiMaxDominance`](../src/sim/pacing.ts#L134), [`aiRetreatWalkers`](../src/sim/pacing.ts#L136) | 1 min, 6 min, 1.5, 4 | Length × dominance at launch, cooldown ÷ dominance; ends early at ≤ 4 raiders. |
| Capture lethality | [`raidMinGarrison`](../src/sim/pacing.ts#L47), [`raidLevelDefence`](../src/sim/pacing.ts#L49), [`captureMinStrength`](../src/sim/pacing.ts#L54) | 3, 0.5, 6 | Min defenders, per-level defence, siege strength to take the last defender. Applies to both tribes. |
| Settler combat | [`settleAggroRadius`](../src/sim/pacing.ts#L42), [`alarmRadius`](../src/sim/pacing.ts#L47), [`alarmTicks`](../src/sim/pacing.ts#L49) | 3, 8 tiles, 30 s | Settlers of both tribes engage enemy walkers and raid enemy houses within 3 tiles without orders; an enemy hit on a house or settler calls settlers within 8 tiles for 30 s. |
| Capture ping-pong | [`recaptureCooldownTicks`](../src/sim/pacing.ts#L91) | 2 min | A captured house can't change owner again for 2 min (it can still be damaged). |
| Bigger AI towns | [`aiBigYardAfterTick`](../src/sim/pacing.ts#L116) | 9 min | From then on it flattens 5×5 yards around cottages. |
| Which powers | [`AI_POWERS`](../src/sim/ai.ts#L24) in ai.ts | earthquake, swamp | Flood is excluded on purpose. |

## House tiers

| What | Where | Current | Effect |
|---|---|---|---|
| Number of tiers | [`HOUSE_LEVELS`](../src/sim/types.ts#L31) | 5 | Contract constant. Changing it touches every level-indexed `PACING` array, `levelFor`, render models and UI names. |
| Land per tier | [`hutFree3x3`](../src/sim/pacing.ts#L66), [`cottageFree3x3`](../src/sim/pacing.ts#L68), [`manorFree5x5`](../src/sim/pacing.ts#L70), [`castleFree5x5`](../src/sim/pacing.ts#L72) | 7, 9, 24, 25 | Free flat tiles needed. `tests/pacing.test.ts` "houseLevelFor follows the land". |
| Spacing | [`minHouseSpacing`](../src/sim/pacing.ts#L58), [`yardFromLevel`](../src/sim/pacing.ts#L64), [`HOUSE_YARD_RADIUS`](../src/sim/people.ts#L21) | 2, 3, 2 | Gap between houses; which houses reserve a 5×5 yard. |
| Downgrade delay | [`downgradeTicks`](../src/sim/pacing.ts#L79) | 50 (5 s) | Grace before a house loses a level after its land changes. |
| Names | [`HOUSE_LEVEL_NAMES`](../src/ui/debugPanelLogic.ts#L12) | Tent..Castle | Debug panel labels. |
| Model size per tier | [`TIER_SCALE`](../src/render/models.ts#L25) | `[1.35, 1.5, 1.65, 1.55, 1.8]` | Render only. |

## Map size and seeds

| What | Where | Current | Caveats |
|---|---|---|---|
| Default map size | [`GRID_SIZE`](../src/sim/types.ts#L2) | 64 tiles | Contract constant. Prefer passing `size` to `createTerrain` in `main.ts`. Render chunking, springs, camera bounds and minimap all read `terrain.size`. The render preview's `FakeTerrain` is fixed at 64. |
| Terrain seed | `createTerrain(size, seed)` in [`main.ts`](../src/main.ts) | default 1 | Different island. |
| Spawn/ecology seed | `createWorld(terrain, seed)` in `main.ts` | default 1 | Start positions, stream springs, forest. Great rivers and lakes come from the terrain seed. |
| Tick rng seed | `mulberry32(12345)` in `main.ts` | 12345 | All per-tick randomness. |
| Height limits | [`MIN_HEIGHT`](../src/sim/terrain.ts#L3), [`MAX_HEIGHT`](../src/sim/terrain.ts#L4) | −4, 12 | Render colour bands and vegetation thresholds assume about this range. |

## Ecology and hydrology

| What | Where | Current | Effect |
|---|---|---|---|
| Ecology tick | [`ECO_PERIOD`](../src/sim/ecology.ts#L9) | 20 ticks (2 s) | Forest growth, road decay cadence. |
| Road threshold | [`ROAD_THRESHOLD`](../src/sim/ecology.ts#L11) | 55 / 255 | Wear for a tile to count as a road (faster walking, preferred path). |
| Woodland threshold | [`FOREST_THRESHOLD`](../src/sim/ecology.ts#L13) | 95 / 255 | Density for the timber bonus. |
| Ecology publish cadence | [`ECO_PUBLISH_PERIOD`](../src/sim/ecology.ts#L22) | 60 ticks (6 s) | How often visible forest/road changes bump `ecoVersion` (at most 100 bumps per 10-minute game). Lower = forest and roads show up sooner in the renderer, more vegetation re-scatters. Keep it a multiple of `ECO_PERIOD`; the check runs inside `stepEcology`. Terrain-edit forest clearing ignores it. Render only: sim results don't depend on it. See [ecology](sim/ecology.md#publishing-cadence). |
| Timber bonus | [`timberMultiplier`](../src/sim/ecology.ts#L178) | up to +20% with ≥ 5 woodland tiles within 3 | Upgrade speed. |
| Fertility | [`fertilityMultiplier`](../src/sim/hydrology.ts#L526) | 0.85×..1.35× | Growth speed from soil moisture. |
| Springs | [`seedSprings`](../src/sim/hydrology.ts#L127) | great springs + lake springs + 1..4 streams (1 on 64 with 2 great rivers), avg height ≥ 3 | Number and spacing of streams. |
| Great river size | [`GREAT_RIVER_DISCHARGE`](../src/sim/hydrology.ts#L57) | 6 | Flow of each great river; `riverWidth(6)` = 3.1 tiles, and the wet footprint covers sloped banks from flow 4. |
| Flow → width | [`riverWidth`](../src/sim/hydrology.ts#L74) | `0.6 + 0.5 × (flow − 1)`, 0.6..4 tiles | Channel width renderers draw; also sets the wet footprint. |
| Lake springs | [`LAKE_SPRING_DISCHARGE`](../src/sim/hydrology.ts#L59) | 1.5 | Outflow stream of each off-river lake. |
| Wetted banks | [`RIVER_BANK_TOLERANCE`](../src/sim/hydrology.ts#L61) | 0.5 levels | How far up sloped banks a wide river reaches. Higher = wider wet strips, less land. |
| Great rivers per island | [`GREAT_RIVER_COUNT`](../src/sim/terrain.ts#L227) | 2 | 0 disables valleys. Maps under [`GREAT_RIVER_MIN_SIZE`](../src/sim/terrain.ts#L225) (48) get none. |
| Valley depth | [`RIVER_VALLEY_DEPTH`](../src/sim/terrain.ts#L246) | 1 level | Deeper = more dramatic valleys and fewer flat tiles (2 cost about another 10% of flat land and stalled villages in tests). |
| Valley floor width | [`RIVER_FLOOR_HALF_WIDTH`](../src/sim/terrain.ts#L242) | 2.2 tiles | Flat, buildable floodplain each side of the channel. |
| Bank steepness | [`RIVER_BANK_RUN`](../src/sim/terrain.ts#L244) | 1.2 tiles per level | Higher = gentler, wider banks. |
| Meander | [`RIVER_MEANDER_AMPLITUDE`](../src/sim/terrain.ts#L248), [`RIVER_MEANDER_WAVELENGTH`](../src/sim/terrain.ts#L250) | 2.6, 13 tiles | Sideways swing and bend spacing. |
| Delta | [`RIVER_DELTA_LENGTH`](../src/sim/terrain.ts#L252), [`RIVER_DELTA_SPREAD`](../src/sim/terrain.ts#L254) | 6 tiles, 0.55 rad | Fan length and mouth angle; 2-3 mouths. |
| Lakes | [`LAKE_COUNT`](../src/sim/terrain.ts#L256), [`RIVER_LAKE`](../src/sim/terrain.ts#L258), [`LAKE_RADIUS_MIN`](../src/sim/terrain.ts#L260)..[`LAKE_RADIUS_MAX`](../src/sim/terrain.ts#L261) | 2 off-river + 1 on-river, radius 2.5..3.5 | Number and size of lake basins (when a site fits). |
| Start sites | [`START_MIN_FLAT`](../src/sim/world.ts#L25), [`START_SITE_RADIUS`](../src/sim/world.ts#L20) | 35 flat tiles within 4 | Higher = roomier starts but fewer candidates. The fixed-seed pacing tests are sensitive to it (30, 38, 40, 42 and 45 each failed one of them). |

Tests: `tests/ecology.test.ts`, `tests/rivers.test.ts`.

## Graphics presets and settings

| What | Where | Current | Notes |
|---|---|---|---|
| Field list | [`RenderSettings`](../src/render/settings.ts#L7) | 26 fields | Contract owned by the orchestrator. |
| Presets | [`PRESETS`](../src/render/settings.ts#L52) | low / medium / high / ultra | Overrides of `BASE`. See [render settings](render/settings.md). |
| Default | [`DEFAULT_SETTINGS`](../src/render/settings.ts#L61) | `PRESETS.high` | Stored settings in `gg.renderSettings` override it on load. |
| UI ranges and grouping | [`SETTING_SPECS`](../src/ui/settingsPanelLogic.ts#L38) | | `tests/settingsPanelLogic.test.ts` requires presets to stay within these ranges and be distinct. |
| Fog baseline | [`FOG_DENSITY`](../src/render/worldView.ts#L76) | 0.0024 | `fogDensity` multiplies it. |
| Terrain LOD target | [`TERRAIN_PIXEL_ERROR`](../src/render/worldView.ts#L78) | 2 px | Lower = more triangles. |
| Vegetation re-scatter | [`VEG_CHUNK`](../src/render/vegetation.ts#L641), [`VEG_BUDGET_MS`](../src/render/vegetation.ts#L643), [`VEG_SCAN_INTERVAL_MS`](../src/render/vegetation.ts#L645) | 16 tiles, 1 ms, 100 ms | Chunk size, per-frame CPU budget, minimum time between change scans. See [vegetation](render/vegetation.md#incremental-re-scatter). |
| River detail rebuilds | [`RIVER_DETAIL_INTERVAL`](../src/render/rivers.ts#L44) | 1 s | Minimum time between river rebuilds caused only by roads or houses near water. |
| Draw distances | [`HOUSE_LOD_DISTANCE`](../src/render/models.ts#L614), [`WALKER_LOD_DISTANCE`](../src/render/models.ts#L610), [`WALKER_MAX_DISTANCE`](../src/render/models.ts#L612), [`VEG_LOD_DISTANCE`](../src/render/vegetation.ts#L638), [`GRASS_RADIUS`](../src/render/vegetation.ts#L639) | 40, 18, 160, 26, 34 | World units. |

## Water look

| What | Where | Current |
|---|---|---|
| Runtime knobs | settings `waveHeight`, `waveChoppiness`, `waterClarity`, `foam`, `reflections`, `reflectionScale` | 1, 1, 0.7, 1, on, 0.5 |
| Wave spectrum | [`makeSpectrum`](../src/render/oceanWaves.ts#L24), [`WAVE_COUNT`](../src/render/oceanWaves.ts#L4) | 12 waves, wavelengths 15..0.7 |
| Water colours | `deepAlb` in the ocean shader ([`createOcean`](../src/render/ocean.ts#L114)) | shallow `(0.08, 0.68, 0.66)` → deep `(0.032, 0.21, 0.36)` |
| What reflects | [`DEFAULT_REFLECTION_CULL`](../src/render/ocean.ts#L64) | small props, grass, walkers, VFX excluded |
| Water height | [`WATER_Y`](../src/render/worldView.ts#L73) | `WATER_LEVEL + 0.2` |
| Freshwater colours | `shallowC` / `midC` / `deepC` in [`createFreshwater`](../src/render/freshwater.ts#L49) | `(0.24, 0.74, 0.62)` → `(0.05, 0.5, 0.44)` → `(0.02, 0.29, 0.28)` sRGB, by depth 0.04..0.4 and 0.35..1.3 |
| Freshwater clarity | `uAbsorb` in `createFreshwater`, scaled by `lerp(1.8, 0.6, waterClarity)` | `(2.6, 0.85, 0.7)` per unit of depth |
| Freshwater foam | `uFoamAmt` (the `foam` setting, 0..2); fall-face share of lip/plunge churn `face × 0.75` in the `cov` term | 1; churn kept at 25% on fall faces |
| Channel depth look | [`riverLift`](../src/render/freshwaterField.ts#L51) | `min(0.28, 0.1 + 0.03 × (flow − 1))` above the sim surface |
| Estuary blend | [`ESTUARY_TILES`](../src/render/freshwaterField.ts#L248) | 2.5 tiles from fresh to sea |
| Bank rocks | [`MAX_BANK_ROCKS`](../src/render/riverProps.ts#L270); density in the bank-rock block of `rebuild` in rivers.ts | 768; hash < 0.6 per side, one per 0.3-tile cell |

## Lighting and time of day

| What | Where | Current |
|---|---|---|
| Sun direction | settings `sunAzimuth`, `sunElevation` | 2.0 rad, 0.73 rad (≈ 42°) |
| Sun strength / colour | [`SUN_INTENSITY`](../src/render/envLight.ts#L42), [`SUN_LOW`](../src/render/envLight.ts#L39), [`SUN_MID`](../src/render/envLight.ts#L40), [`SUN_HIGH`](../src/render/envLight.ts#L41) | 3.2; `#ff9a52` → `#ffd3a0` → `#fff1de` |
| Exposure, saturation | settings `exposure`, `saturation` | 1.1, 1.1 |
| Sky colours | [`SKY_GAIN`](../src/render/envSky.ts#L29), `HORIZON_*`, `ZENITH_*` in envSky.ts | 0.22 |
| IBL strength | `scene.environmentIntensity` in [`createWorldView`](../src/render/worldView.ts#L85) | 0.75 |
| Shadow cascades | [`cascadeSizeFor`](../src/render/envLight.ts#L76), `makeCsm` | 3 cascades, 512/1024/2048 px |
| Shadow cache margin | [`CASCADE_MARGIN`](../src/render/envLight.ts#L45) | 0.15 | Extra cascade half-width. Wider = camera can move further before a forced re-render, but fewer texels per world unit. |
| Shadow cache sun threshold | [`SHADOW_SUN_EPS`](../src/render/envLight.ts#L47) | 0.002 rad | Sun turn that marks cascades stale. Raise it if a slowly moving sun re-renders too often. |
| Shadow refreshes per frame | [`SHADOW_BUDGET`](../src/render/envLight.ts#L49) | 1 | Stale (not view-forced) cascade re-renders per frame. |
| Shadow caster coalescing | [`CASTER_REFRESH_MS`](../src/render/envLight.ts#L54) | 250 ms | Caster changes (houses, trees, banners, river props) apply at most this often. Lower = new shadows appear sooner, more re-renders at high game speed. |
| Early refresh point | [`SOFT_MOVE`](../src/render/shadowCache.ts#L27) | 0.5 | Fraction of the margin after which a cascade becomes a budgeted refresh candidate. |
| Grade | `uShadowTint`, `uHighTint`, `uVignette` in [`createPostPipeline`](../src/render/postPipeline.ts#L66) | |

There is no automatic day/night cycle in the game. To animate the sun, call `view.setSunAngles(az, el)` from the frame loop
(the render preview animates `view.sun.position` directly).

## Camera limits

Defaults in [`createCameraController`](../src/ui/camera.ts#L58); override by passing options in `main.ts`:

| Option | Default |
|---|---|
| `minDist` / `maxDist` | 8 / 150 |
| `distance` (start) | 22 |
| `pitch` | 47° |
| `fov` | 40° |
| `yaw` (start) | π/4 |
| `panSpeed` | 30 units/s at distance 30 |
| `rotateSpeed` | 0.006 rad/px |
| `damping` | 10 |
| `bounds` | 0..size |

## Controls and key bindings

None of the bindings are exported constants; they are literals in the files below.

| Key | Action | Where |
|---|---|---|
| `W A S D` / arrows | Pan camera | [`KEYS`](../src/ui/camera.ts#L53) in camera.ts |
| Middle/right drag, wheel | Rotate, zoom | camera.ts |
| Left click/drag | Raise (or Lower tool); Shift/Ctrl inverts | [`decideInputMode`](../src/ui/inputLogic.ts#L26) |
| `1` / `2` | Raise / Lower tool | `main.ts` power bar config |
| `3` / `4` / `5` | Swamp / Earthquake / Flood | `main.ts` power bar config |
| `Esc` | Deselect power; disarm order | [`matchHotkey`](../src/ui/inputLogic.ts#L70), commandBar.ts |
| `Q` / `E` / `R` / `X` | Settle / Gather / Attack / Cancel | `onKey` in [`createCommandBar`](../src/ui/commandBar.ts#L68) |
| `` ` `` | Toggle debug panel | [`createDebugPanel`](../src/ui/debugPanel.ts#L95) |
| `Space` / `.` | Pause / single step | debugPanel.ts |
| `F2` / `G` | Toggle settings panel | [`createSettingsPanel`](../src/ui/settingsPanel.ts#L193) |
| `q` (preview.html only) | Toggle high/low preset | [`startPreview`](../src/render/preview.ts#L124) |

Drag repeat: [`createInputController`](../src/ui/brush.ts#L87) `intervalMs` default 90 ms.

## localStorage keys

| Key | Written by | Content | Reset |
|---|---|---|---|
| `gg.renderSettings` | settings panel ([`SETTINGS_STORAGE_KEY`](../src/ui/settingsPanelLogic.ts#L8)) | Full `RenderSettings` JSON | Delete the key, or `ui-preview.html?fresh=1`. |
| `gg.debugPanel` | debug panel ([`STORAGE_KEY`](../src/ui/debugPanel.ts#L43) in debugPanel.ts) | `{ "open": bool, "speed": number }` | Delete the key. `ui-preview.html?open=1` writes `{open: true, speed: 1}`. |
| `gg.settingsPanelOpen` | settings panel ([`OPEN_KEY`](../src/ui/settingsPanel.ts#L39) in settingsPanel.ts) | `'1'` or `'0'` | Delete the key. |

In the browser console: `localStorage.removeItem('gg.renderSettings')`.
