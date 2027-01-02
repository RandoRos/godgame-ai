# Tuning cookbook: where do I change X?

Each entry gives the file and symbol, the current value, what it does, and what to watch out for.
Time values are in ticks: `TICK_MS = 100`, so **10 ticks = 1 s** and **600 ticks = 1 min** at 1× speed.
The live page [`docs.html`](../docs.html) shows the same values imported from the code, plus a pacing calculator.

After any sim change run `pnpm test`. Several tests check whole-game pacing targets, not just single values.

## Game speed and pacing

| What | Where | Current | Effect | Caveats |
|---|---|---|---|---|
| Length of one tick | [`TICK_MS`](../src/main.ts#L18) in main.ts | 100 ms | Real time per sim tick at 1×. Halving it doubles game speed everywhere. | Not exported. [`TICKS_PER_SECOND`](../src/ui/debugPanelLogic.ts#L11) (10) in the debug panel and the comments in pacing.ts assume 100; change them together. |
| Catch-up cap | [`MAX_STEPS_PER_FRAME`](../src/main.ts#L19) | 8 | Max ticks per frame; extra backlog is dropped. | Limits the effective top speed at low frame rates ([debug panel](ui/debug-panel.md#speed)). |
| Speed slider range | [`SPEED_MIN`](../src/ui/debugPanelLogic.ts#L3), [`SPEED_MAX`](../src/ui/debugPanelLogic.ts#L4), [`SPEED_SNAPS`](../src/ui/debugPanelLogic.ts#L5) | 0.1×..20× | Debug panel speed control. | `tests/debugPanel.test.ts`. The chosen speed is stored in `gg.debugPanel`. |
| All gameplay timings | [`PACING`](../src/sim/pacing.ts#L6) | see [pacing](sim/pacing.md) | Walker speed, build and growth times, mana, AI timing. | `tests/pacing.test.ts` checks: first house < 60 s; no house above cottage after 10 min idle; castle in 4..15 min; Swamp affordable in 3..8 min, Earthquake ≥ 1.5 min later, no Tsunami in 10 min. |
| Walker step time | [`walkerMoveTicks`](../src/sim/pacing.ts#L11), [`marchMoveTicks`](../src/sim/pacing.ts#L13) | 15 (1.5 s), 10 (1 s) | Ticks per tile while settling / under orders. ×0.75 on roads (min 4). | `tests/pacing.test.ts` "walkers move at most one tile per walkerMoveTicks". |
| Where settlers build | [`settleSiteChance`](../src/sim/pacing.ts#L22), [`settleChoosyHouses`](../src/sim/pacing.ts#L27), [`settleSiteScore`](../src/sim/pacing.ts#L32) | `[0, 0.002, 1, 1, 1, 1]`, 8, `[0, 0.3, 1.5, 3, 3.5, 4]` | Settlers head for building sites with room to grow and found tent-only sites reluctantly once their tribe has 8 houses (#114). | Raising the tent-only chance floods the map with tents (0.01: ~60 rival houses at 30 min instead of ~38). `tests/settlerSites.test.ts`, `tests/pacing.test.ts` (a). |
| House upgrade times | [`upgradeTicks`](../src/sim/pacing.ts#L149) | `[0, 0, 450, 850, 1500, 1800]` | Hut 45 s, cottage 1 min 25 s, manor 2.5 min, castle 3 min (7 min 40 s total). | Castle total must stay in 4..15 min for the pacing test. Woodland nearby speeds up by up to 20%. |
| Population growth | [`growthTicks`](../src/sim/pacing.ts#L159), [`capacity`](../src/sim/pacing.ts#L157) | `[0, 600, 500, 400, 320, 250]`, `[0, 3, 5, 8, 12, 18]` | Ticks per new person; cap per tier. | Affects mana income and thus power timing tests. |
| Mana income | [`manaPerPop`](../src/sim/pacing.ts#L179), [`manaPerWalker`](../src/sim/pacing.ts#L181) | 0.00065, 0.0001 per tick | Income per housed person / walker strength (10 housed people = 0.065 mana/s). | Pacing test windows for Swamp/Earthquake/Tsunami. |
| Starting mana | [`startMana`](../src/sim/pacing.ts#L167) | 5 | Mana per tribe at the start. | Enough for 5 edits. |
| Sculpt cost | [`sculptCost`](../src/sim/pacing.ts#L169) | 1 mana per edit | Charged when a raise/lower moves a corner. | The power bar pill and inspect warning read `SCULPT_COST`. See [sculpt cost](sim/sculpt-cost-and-territory.md). |
| Enemy territory | [`enemyHouseProtectRadius`](../src/sim/pacing.ts#L171), [`territoryRadius`](../src/sim/pacing.ts#L173) | 2, 4 tiles (Chebyshev) | No edits near enemy houses (4 unless your house is strictly closer, 2 always). | Checks every corner the edit moves, including step-rule propagation (`editTouchesEnemyTerritory`, fixed in #80). |
| Mana cap | [`maxMana`](../src/sim/pacing.ts#L183) | 500 | Stored mana per tribe. | Tsunami costs 300 and the rival needs 1.4× (420); keep the cap above that. |

## Powers

| What | Where | Current | Effect | Caveats |
|---|---|---|---|---|
| Costs | [`POWER_COST`](../src/sim/powers.ts#L12) | swamp 25, earthquake 60, tsunami 300 | Mana per cast. Power bar shows them automatically. | Pacing test windows; AI tests use cost × spare factor. |
| Earthquake area | [`EARTHQUAKE_RADIUS`](../src/sim/powers.ts#L25), [`EARTHQUAKE_CHANCE`](../src/sim/powers.ts#L27), [`quakeEpicentreJitter`](../src/sim/pacing.ts#L209), [`quakeCoreVertices`](../src/sim/pacing.ts#L211), [`quakeCoreSteps`](../src/sim/pacing.ts#L213) | 4, 0.35, 2.5, 1-2, 2 | Ring radius, per-vertex ±1 chance, how far the epicentre drifts from the aim, and the small crack at the epicentre. | Brush ring uses the radius. `tests/powers.test.ts`, `tests/earthquake.test.ts`. |
| Earthquake casualties | [`quakeMaxKillShare`](../src/sim/pacing.ts#L204), [`quakeHouseLossShare`](../src/sim/pacing.ts#L197), [`quakeHouseLevelDrop`](../src/sim/pacing.ts#L199), [`quakeWalkerHitChance`](../src/sim/pacing.ts#L190), [`quakeWalkerLoss`](../src/sim/pacing.ts#L192) | 30%, 20–40%, 1, 10–50%, 1–3 | Kill cap per quake, house losses (edge to epicentre), level drop of flat houses, walker hit chance and loss ([powers](sim/powers.md#earthquake-casualties)). | The rival quakes the player too: stronger values end passive games earlier ([pacing](sim/pacing.md#measured-pacing-default-game)). |
| Power cooldowns | [`powerCooldownTicks`](../src/sim/pacing.ts#L218) | Earthquake 600 ticks (1 min), others 0 | Time before the same power can be cast again, for both tribes. Shown on the power button. | `tests/earthquake.test.ts` (power cooldown). |
| Swamp area | [`SWAMP_RADIUS`](../src/sim/powers.ts#L29), [`SWAMP_TILES`](../src/sim/powers.ts#L31) | 2, 4 | Candidate radius, tiles per cast. | |
| Tsunami shape | [`tsunamiCoastRadius`](../src/sim/pacing.ts#L220), [`tsunamiHalfWidth`](../src/sim/pacing.ts#L222), [`tsunamiReach`](../src/sim/pacing.ts#L224), [`tsunamiMaxHeight`](../src/sim/pacing.ts#L226), [`tsunamiRiverCost`](../src/sim/pacing.ts#L228) | 4, 7, 8, 2, 0.7 | How close to open sea the target must be, half-width of the band (~14 tiles), tiles inland, highest land it crosses (levels above sea), step cost along rivers ([powers](sim/powers.md#tsunami)). | The brush preview follows automatically (`predictTsunami`). `tests/tsunami.test.ts`. |
| Tsunami timing | [`tsunamiTravelTicks`](../src/sim/pacing.ts#L230), [`tsunamiTicksPerTile`](../src/sim/pacing.ts#L232), [`tsunamiRecedeTicks`](../src/sim/pacing.ts#L234) | 30, 3, 40 ticks | Cast to landfall (the warning time), time per tile inland, drain-back time kept for the visual. | The wave visual reads these ticks from `world.tsunamis`. |
| Tsunami casualties | [`tsunamiMaxKillShare`](../src/sim/pacing.ts#L244), [`tsunamiHouseLossShare`](../src/sim/pacing.ts#L242), [`tsunamiWalkerHitChance`](../src/sim/pacing.ts#L238), [`tsunamiWalkerLoss`](../src/sim/pacing.ts#L240) | 100% (no cap), 75–95%, 85–100%, 8 (`maxStrength`) | Kill cap per hit batch, house losses and walker hits (full reach to coast); a hit walker drowns. Most people in the path die (about 85%). Houses in the path are always destroyed; survivors walk out. | Rival Tsunamis hit coastal player villages; check `BALANCE_REPORT=60`. |
| Hotkeys | `createPowerBar` call in [`main.ts`](../src/main.ts) | `1` raise, `2` lower, `3` swamp, `4` earthquake, `5` tsunami | | Avoid letters used elsewhere (see [controls](#controls-and-key-bindings)). |

## Rival AI

| What | Where | Current | Effect |
|---|---|---|---|
| Decision period | [`aiPeriod`](../src/sim/pacing.ts#L262) | 50 ticks (5 s) | How often `stepAI` runs. Keep power grace and period multiples of it. |
| Terrain edits per step | [`aiEditsPerStep`](../src/sim/pacing.ts#L264) | 1 | How fast the AI flattens. |
| Repair after a power | [`aiRepairEditsPerStep`](../src/sim/pacing.ts#L269), [`aiRepairJobTicks`](../src/sim/pacing.ts#L271) | 3, 5 min | Edits per step while repairing damage to its land (no mana-saving pause), and how long a repair job stays open ([repair jobs](sim/ai.md#repair-jobs)). |
| Power grace | [`aiPowerGraceTicks`](../src/sim/pacing.ts#L273), [`aiEarthquakeGraceTicks`](../src/sim/pacing.ts#L275) | 6 min, 10 min | No powers / no Earthquake before these, unless provoked. |
| Earthquake spacing | [`aiEarthquakeCooldownTicks`](../src/sim/pacing.ts#L280) | 3 min | At least this long between two rival Earthquakes. |
| Power frequency | [`aiPowerPeriodTicks`](../src/sim/pacing.ts#L282), [`aiPowerChance`](../src/sim/pacing.ts#L284), [`aiManaSpareFactor`](../src/sim/pacing.ts#L286) | 1 min, 0.6, 1.4× | Consider a power every minute, cast with 60% if mana ≥ 1.4× cost. |
| Attack grace | [`aiAttackGraceTicks`](../src/sim/pacing.ts#L299), [`aiProvokeRadius`](../src/sim/pacing.ts#L301) | 8 min, 6 tiles | No wave before 8 min unless the player provokes (attack order, a burn under an Attack order, power near rival houses, a Tsunami whose path reaches a rival house). Settler fights and raids count only inside the rival's heartland ([combat](sim/combat-stances-banners.md#settlers-fight-without-orders)). |
| When it attacks | [`aiAttackStrengthRatio`](../src/sim/pacing.ts#L305), [`aiAttackMinWalkers`](../src/sim/pacing.ts#L303) | 1.05×, 6 | Needs 5% more people than the player and 6 walkers out. Raise the ratio for a calmer rival ([#65](https://github.com/RandoRos/godgame-ai/issues/65)). |
| Wave size | [`musterShare`](../src/sim/pacing.ts#L94)`[1]`, [`aiWaveMaxRaiders`](../src/sim/pacing.ts#L320) | 35%, 16 | Share of rival people (at the wave's start) and walkers a wave drafts in total; fallen raiders are not replaced; the rest keep settling. |
| Wave length and rest | [`aiWaveMaxTicks`](../src/sim/pacing.ts#L314), [`aiWaveCooldownTicks`](../src/sim/pacing.ts#L322), [`aiMaxDominance`](../src/sim/pacing.ts#L310), [`aiRetreatWalkers`](../src/sim/pacing.ts#L312) | 1 min, 3 min, 1.5, 4 | Length × dominance at launch, cooldown ÷ dominance; ends early at ≤ 4 raiders. |
| Burn lethality | [`raidMinGarrison`](../src/sim/pacing.ts#L96), [`raidLevelDefence`](../src/sim/pacing.ts#L98), [`burnMinStrength`](../src/sim/pacing.ts#L104) | 3, 0.5, 9 | Min defenders, per-level defence, siege strength to take the last defender and burn the house. Applies to both tribes; settlers without orders burn only in the enemy heartland. Keep `burnMinStrength` above `maxStrength` (8). |
| Fire | [`fireStageTicks`](../src/sim/pacing.ts#L111), [`fireFleeShare`](../src/sim/pacing.ts#L116) | 8 s, 20 s, 2 min; 0.5 | Ignition, engulfed, ruin (blocks building on the tile). Share of the people who flee a burning house. |
| Fire spread | [`fireSpread`](../src/sim/pacing.ts#L119), [`fireSpreadHouseChance`](../src/sim/pacing.ts#L120), [`fireSpreadForestChance`](../src/sim/pacing.ts#L122), [`fireSpreadRadius`](../src/sim/pacing.ts#L124), [`fireWaterBreak`](../src/sim/pacing.ts#L126) | off; 0.003, 0.004 per tick; 2 tiles; on | Off by default. For tuning and difficulty (#66). |
| Settler combat | [`settleAggroRadius`](../src/sim/pacing.ts#L59), [`alarmRadius`](../src/sim/pacing.ts#L64), [`alarmTicks`](../src/sim/pacing.ts#L66) | 3, 8 tiles, 30 s | Settlers of both tribes engage enemy walkers and raid enemy houses within 3 tiles without orders; an enemy hit on a house or settler calls settlers within 8 tiles for 30 s. |
| River guard | [`aiRiverGuardRadius`](../src/sim/pacing.ts#L291) + [`wouldFloodTiles`](../src/sim/hydrology.ts#L515) | 4 tiles + trial hydrology | `riskyEdit` skips local river edits within 4 tiles of an own house (#61), and `wouldFloodTiles` runs a scratch `routeWater` trial before queueing each edit so far-away reroutes can't flood any own house either ([#86](https://github.com/RandoRos/godgame-ai/issues/86)). |
| Bigger AI towns | [`aiBigYardAfterTick`](../src/sim/pacing.ts#L293) | 8 min | From then on it flattens 5×5 yards around cottages. |
| Which powers | [`AI_POWERS`](../src/sim/ai.ts#L27) in ai.ts | tsunami, earthquake, swamp | Tsunami only at a coastal player village with at least [`aiTsunamiMinHouses`](../src/sim/pacing.ts#L246) (3) houses in its path and none of the rival's ([`tsunamiTarget`](sim/ai.md#functions)). |

## Orders and auto-engage

| What | Where | Current | Effect |
|---|---|---|---|
| Defend area | [`defendAggroRadius`](../src/sim/pacing.ts#L68), [`defendLeashRadius`](../src/sim/pacing.ts#L70) | 8, 10 tiles | Intercept range around each defender, and the leash around the Defend banner. |
| Recall | [`recallDurationTicks`](../src/sim/pacing.ts#L72), [`recallHomeRadius`](../src/sim/pacing.ts#L74) | 450 (45 s), 5 tiles | How long and from how far walkers march home after Recall. |
| Expand | [`expandSettleRadius`](../src/sim/pacing.ts#L76), [`expandMinPioneers`](../src/sim/pacing.ts#L78), [`expandMaxPioneers`](../src/sim/pacing.ts#L80) | 4 tiles, 3, 4 | Where pioneers start settling, the walker count below which everyone goes, and the cap on flagged pioneers. |

See [orders](sim/orders.md).

## Rivers and bridges

| What | Where | Current | Effect |
|---|---|---|---|
| Which water blocks walkers | [`riverBlockFlow`](../src/sim/pacing.ts#L250) | 1.5 flow | Flowing water at or above it blocks unless bridged; lakes always block. A single mountain stream (flow 1) is a ford. |
| Bridge size and spacing | [`bridgeMaxSpan`](../src/sim/pacing.ts#L252), [`bridgeMinSpacing`](../src/sim/pacing.ts#L254) | 3 tiles, 5 tiles | Longest span; minimum gap between bridges. |
| Bridge build time | [`bridgeBuildEffort`](../src/sim/pacing.ts#L256) | 12 | Work per bridge; each walker turn adds `clamp(strength, 1, 4)`. Progress resets only where the river, bridges or terrain changed within 4 tiles of the bank. |
| Stranded walkers | [`strandedRescueRadius`](../src/sim/pacing.ts#L45) | 3 tiles (Chebyshev) | A walker left on a lake or deep river moves to dry land this close, or drowns. |
| Bridge slope limit | [`BRIDGE_MAX_SLOPE`](../src/sim/hydrology.ts#L645) | 1 level | Steeper river tiles (cascades) can't hold a bridge. |

See [water barriers, bridges and pathfinding](sim/bridges-and-pathfinding.md).

## House tiers

| What | Where | Current | Effect |
|---|---|---|---|
| Number of tiers | [`HOUSE_LEVELS`](../src/sim/types.ts#L31) | 5 | Contract constant. Changing it touches every level-indexed `PACING` array, `levelFor`, render models and UI names. |
| Land per tier | [`hutFree3x3`](../src/sim/pacing.ts#L138), [`cottageFree3x3`](../src/sim/pacing.ts#L140), [`manorFree5x5`](../src/sim/pacing.ts#L142), [`castleFree5x5`](../src/sim/pacing.ts#L144) | 7, 9, 24, 25 | Free flat tiles needed. `tests/pacing.test.ts` "houseLevelFor follows the land". |
| Spacing | [`minHouseSpacing`](../src/sim/pacing.ts#L130), [`yardFromLevel`](../src/sim/pacing.ts#L136), [`HOUSE_YARD_RADIUS`](../src/sim/people.ts#L24) | 2, 3, 2 | Gap between houses; which houses reserve a 5×5 yard. |
| Downgrade delay | [`downgradeTicks`](../src/sim/pacing.ts#L155) | 50 (5 s) | Grace before a house loses a level after its land changes. |
| Consolidation | [`houseMergePeriodTicks`](../src/sim/pacing.ts#L151), [`houseMergeBuildBonus`](../src/sim/pacing.ts#L153) | 300 (30 s), 100 | How often cottages/manors absorb a crowding friendly house, and the build bonus per absorb ([consolidation](sim/house-consolidation.md)). |
| Veteran strength | [`houseVeteranTicks`](../src/sim/pacing.ts#L161), [`houseMaxBonus`](../src/sim/pacing.ts#L163), [`maxStrength`](../src/sim/pacing.ts#L38) | 1200 (2 min), `[0, 1, 2, 3, 4, 5]`, 8 | +1 combat-only walker/garrison strength per 2 min standing, capped by tier; adds no people ([veterans](sim/veterans-and-soldiers.md)). |
| Names | [`HOUSE_LEVEL_NAMES`](../src/ui/debugPanelLogic.ts#L12) | Tent..Castle | Debug panel labels. |
| Model size per tier | [`TIER_SCALE`](../src/render/models.ts#L28) | `[1.35, 1.5, 1.65, 1.55, 1.8]` | Render only. |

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
| Road threshold | [`ROAD_THRESHOLD`](../src/sim/ecology.ts#L13) | 55 / 255 | Wear for a tile to count as a road (faster walking, preferred path, no trees). |
| Footpath / sapling bands | [`ROAD_CLEAR_THRESHOLD`](../src/sim/ecology.ts#L11), [`FOREST_TREE_THRESHOLD`](../src/sim/ecology.ts#L15) | 32, 32 | Render only: wear that clears bushes and grass, forest density that grows trees. They sit on the sim's `>> 5` band edges. |
| Woodland threshold | [`FOREST_THRESHOLD`](../src/sim/ecology.ts#L17) | 95 / 255 | Density for the timber bonus. |
| Ecology publish cadence | [`ECO_PUBLISH_PERIOD`](../src/sim/ecology.ts#L26) | 60 ticks (6 s) | How often visible forest/road changes bump `ecoVersion` (at most 100 bumps per 10-minute game). Lower = forest and roads show up sooner in the renderer, more vegetation re-scatters. Keep it a multiple of `ECO_PERIOD`; the check runs inside `stepEcology`. Terrain-edit forest clearing ignores it. Render only: sim results don't depend on it. See [ecology](sim/ecology.md#publishing-cadence). |
| Timber bonus | [`timberMultiplier`](../src/sim/ecology.ts#L182) | up to +20% with ≥ 5 woodland tiles within 3 | Upgrade speed. |
| Fertility | [`fertilityMultiplier`](../src/sim/hydrology.ts#L627) | 0.85×..1.35× | Growth speed from soil moisture. |
| Springs | [`seedSprings`](../src/sim/hydrology.ts#L129) | great springs + lake springs + 1..4 streams (1 on 64 with 2 great rivers), avg height ≥ 3 | Number and spacing of streams. |
| Great river size | [`GREAT_RIVER_DISCHARGE`](../src/sim/hydrology.ts#L59) | 6 | Flow of each great river; `riverWidth(6)` = 3.1 tiles, and the wet footprint covers sloped banks from flow 4. |
| Flow → width | [`riverWidth`](../src/sim/hydrology.ts#L76) | `0.6 + 0.5 × (flow − 1)`, 0.6..4 tiles | Channel width renderers draw; also sets the wet footprint. |
| Lake springs | [`LAKE_SPRING_DISCHARGE`](../src/sim/hydrology.ts#L61) | 1.5 | Outflow stream of each off-river lake. |
| Wetted banks | [`RIVER_BANK_TOLERANCE`](../src/sim/hydrology.ts#L63) | 0.5 levels | How far up sloped banks a wide river reaches. Higher = wider wet strips, less land. |
| Great rivers per island | [`GREAT_RIVER_COUNT`](../src/sim/terrain.ts#L317) | 2 | 0 disables valleys. Maps under [`GREAT_RIVER_MIN_SIZE`](../src/sim/terrain.ts#L315) (48) get none. |
| Valley depth | [`RIVER_VALLEY_DEPTH`](../src/sim/terrain.ts#L336) | 1 level | Deeper = more dramatic valleys and fewer flat tiles (2 cost about another 10% of flat land and stalled villages in tests). |
| Valley floor width | [`RIVER_FLOOR_HALF_WIDTH`](../src/sim/terrain.ts#L332) | 2.2 tiles | Flat, buildable floodplain each side of the channel. |
| Bank steepness | [`RIVER_BANK_RUN`](../src/sim/terrain.ts#L334) | 1.2 tiles per level | Higher = gentler, wider banks. |
| Meander | [`RIVER_MEANDER_AMPLITUDE`](../src/sim/terrain.ts#L338), [`RIVER_MEANDER_WAVELENGTH`](../src/sim/terrain.ts#L340) | 2.6, 13 tiles | Sideways swing and bend spacing. |
| Delta | [`RIVER_DELTA_LENGTH`](../src/sim/terrain.ts#L342), [`RIVER_DELTA_SPREAD`](../src/sim/terrain.ts#L344) | 6 tiles, 0.55 rad | Fan length and mouth angle; 2-3 mouths. |
| Lakes | [`LAKE_COUNT`](../src/sim/terrain.ts#L346), [`RIVER_LAKE`](../src/sim/terrain.ts#L348), [`LAKE_RADIUS_MIN`](../src/sim/terrain.ts#L350)..[`LAKE_RADIUS_MAX`](../src/sim/terrain.ts#L351) | 2 off-river + 1 on-river, radius 2.5..3.5 | Number and size of lake basins (when a site fits). |
| Start sites | [`START_MIN_FLAT`](../src/sim/world.ts#L30), [`START_SITE_RADIUS`](../src/sim/world.ts#L25) | 35 flat tiles within 4 | Higher = roomier starts but fewer candidates. The fixed-seed pacing tests are sensitive to it (30, 38, 40, 42 and 45 each failed one of them). |

Tests: `tests/ecology.test.ts`, `tests/rivers.test.ts`.

## Graphics presets and settings

| What | Where | Current | Notes |
|---|---|---|---|
| Field list | [`RenderSettings`](../src/render/settings.ts#L7) | 26 fields | Contract owned by the orchestrator. |
| Presets | [`PRESETS`](../src/render/settings.ts#L84) | low / medium / high / ultra | Overrides of `BASE`. See [render settings](render/settings.md). |
| Default | [`DEFAULT_SETTINGS`](../src/render/settings.ts#L93) | `PRESETS.high` | Stored settings in `gg.renderSettings` override it on load. |
| UI ranges and grouping | [`SETTING_SPECS`](../src/ui/settingsPanelLogic.ts#L38) | | `tests/settingsPanelLogic.test.ts` requires presets to stay within these ranges and be distinct. |
| Fog baseline | [`FOG_DENSITY`](../src/render/worldView.ts#L111) | 0.0024 | `fogDensity` multiplies it. |
| Terrain LOD target | [`TERRAIN_PIXEL_ERROR`](../src/render/worldView.ts#L113) | 2 px | Lower = more triangles. |
| Vegetation re-scatter | [`VEG_CHUNK`](../src/render/vegetation.ts#L720), [`VEG_BUDGET_MS`](../src/render/vegetation.ts#L722), [`VEG_SCAN_INTERVAL_MS`](../src/render/vegetation.ts#L724) | 16 tiles, 1 ms, 100 ms | Chunk size, per-frame CPU budget, minimum time between change scans. See [vegetation](render/vegetation.md#incremental-re-scatter). |
| River detail rebuilds | [`RIVER_DETAIL_INTERVAL`](../src/render/rivers.ts#L49) | 1 s | Minimum time between river rebuilds caused only by roads or houses near water. |
| Draw distances | [`HOUSE_LOD_DISTANCE`](../src/render/models.ts#L762), [`WALKER_LOD_DISTANCE`](../src/render/models.ts#L758), [`WALKER_MAX_DISTANCE`](../src/render/models.ts#L760), [`VEG_LOD_DISTANCE`](../src/render/vegetation.ts#L717), [`GRASS_RADIUS`](../src/render/vegetation.ts#L718) | 40, 18, 160, 26, 34 | World units. |

## Water look

| What | Where | Current |
|---|---|---|
| Runtime knobs | settings `waveHeight`, `waveChoppiness`, `waterClarity`, `foam`, `reflections`, `reflectionScale` | 1, 1, 0.7, 1, on, 0.5 |
| Wave spectrum | [`makeSpectrum`](../src/render/oceanWaves.ts#L24), [`WAVE_COUNT`](../src/render/oceanWaves.ts#L4) | 12 waves, wavelengths 15..0.7 |
| Water colours | [`DEFAULT_LOOK`](../src/render/look.ts#L115) / [`seaWaterPalette`](../src/render/look.ts#L279) (`ocean.ts` `uShallowCol`/`uDeepCol`/`uSubsurfaceCol` + adaptive `uAbsorb`) | `#14ada8`: shallow `(0.08, 0.68, 0.66)` → deep `(0.032, 0.21, 0.36)` sRGB |
| What reflects | [`DEFAULT_REFLECTION_CULL`](../src/render/ocean.ts#L84) | small props, grass, walkers, VFX, river mist and bank rocks excluded |
| Water height | [`WATER_Y`](../src/render/worldView.ts#L94) | `WATER_LEVEL + 0.2` |
| Freshwater colours | [`DEFAULT_LOOK`](../src/render/look.ts#L115) / [`riverWaterPalette`](../src/render/look.ts#L310) (`freshwater.ts` `uShallowCol`/`uMidCol`/`uDeepCol`) | `#0d8070`: `(0.24, 0.74, 0.62)` → `(0.05, 0.5, 0.44)` → `(0.02, 0.29, 0.28)` sRGB, by depth 0.04..0.4 and 0.35..1.3 |
| Freshwater clarity | `uAbsorb` in `createFreshwater`, scaled by `lerp(1.8, 0.6, waterClarity)` | `(2.6, 0.85, 0.7)` per unit of depth |
| Freshwater foam | `uFoamAmt` (the `foam` setting, 0..2); fall-face share of lip/plunge churn `face × 0.75` in the `cov` term | 1; churn kept at 25% on fall faces |
| Channel depth look | [`riverLift`](../src/render/freshwaterField.ts#L51) | `min(0.28, 0.1 + 0.03 × (flow − 1))` above the sim surface |
| Estuary blend | [`ESTUARY_TILES`](../src/render/freshwaterField.ts#L301) | 2.5 tiles from fresh to sea |
| Bank rocks | [`MAX_BANK_ROCKS`](../src/render/riverProps.ts#L277); density in the bank-rock block of `rebuild` in rivers.ts | 768; hash < 0.6 per side, one per 0.3-tile cell |
| River prop caps | [`PROP_CAPS`](../src/render/riverProps.ts#L268) | shrine 16, bridge 64, watermill 32, boulder 192, reeds 256, lilies 192 |

## Lighting and time of day

| What | Where | Current |
|---|---|---|
| Sun direction | settings `sunAzimuth`, `sunElevation` | 2.0 rad, 0.66 rad (≈ 38°) |
| Sun strength / colour | Look `sunIntensity`, `sunColorLow`, `sunColorMid`, `sunColorHigh` ([`DEFAULT_LOOK`](../src/render/look.ts#L115)) | 3.5; `#ff9a52` → `#ffd3a0` → `#fff1d6` |
| Shadow softness | Look `shadowSoftness` | 2.0 (PCF radius on High; ×0.75 Medium, ×0.5 Low) |
| Ambient (hemisphere) | Look `hemiSkyColor`, `hemiGroundColor`, `hemiBase`, `hemiRange` | `#88b2e0` / `#6b5a3a`; 0.12 + 0.13 × elevation |
| Exposure, saturation | settings `exposure`, `saturation` | 1.0, 1.1 |
| Sky colours | Look `skyGain`, `skyHorizonDay`, `skyHorizonDusk`, `skyZenithDay`, `skyZenithDusk` | 0.22; `#9ec4e6` / `#c98862`, `#1d5ca8` / `#203864` |
| Fog colour | follows the sky horizon; Look `fogTint` | `#ffffff` (no tint) |
| IBL strength | `scene.environmentIntensity` in [`createWorldView`](../src/render/worldView.ts#L120) | 0.75 |
| Shadow cascades | [`cascadeSizeFor`](../src/render/envLight.ts#L85), `makeCsm` | 3 cascades, 512/1024/2048 px |
| Shadow cache margin | [`CASCADE_MARGIN`](../src/render/envLight.ts#L54) | 0.15 | Extra cascade half-width. Wider = camera can move further before a forced re-render, but fewer texels per world unit. |
| Shadow cache sun threshold | [`SHADOW_SUN_EPS`](../src/render/envLight.ts#L56) | 0.002 rad | Sun turn that marks cascades stale. Raise it if a slowly moving sun re-renders too often. |
| Shadow refreshes per frame | [`SHADOW_BUDGET`](../src/render/envLight.ts#L58) | 1 | Stale (not view-forced) cascade re-renders per frame. |
| Shadow caster coalescing | [`CASTER_REFRESH_MS`](../src/render/envLight.ts#L63) | 250 ms | Caster changes (houses, trees, banners, river props) apply at most this often. Lower = new shadows appear sooner, more re-renders at high game speed. |
| Early refresh point | [`SOFT_MOVE`](../src/render/shadowCache.ts#L27) | 0.5 | Fraction of the margin after which a cascade becomes a budgeted refresh candidate. |
| Grade | `uShadowTint`, `uHighTint`, `uVignette` in [`createPostPipeline`](../src/render/postPipeline.ts#L88) | |

There is no automatic day/night cycle in the game. To animate the sun, call `view.setSunAngles(az, el)` from the frame loop
(the render preview animates `view.sun.position` directly).

## Camera limits

Defaults in [`createCameraController`](../src/ui/camera.ts#L60); override by passing options in `main.ts`:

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
| `W A S D` / arrows | Pan camera | [`KEYS`](../src/ui/camera.ts#L55) in camera.ts |
| Middle/right drag, wheel | Rotate, zoom | camera.ts |
| Left click/drag | Nothing with no tool (inspect cursor); with Raise/Lower armed, sculpt (Shift/Ctrl inverts); cast a selected power; place an armed order | [`decideInputMode`](../src/ui/inputLogic.ts#L27) |
| Quick right-click | Disarm order, else deselect tool | `onEnd` in [`attachInput`](../src/ui/brush.ts#L311) |
| `1` / `2` | Toggle Raise / Lower tool | `main.ts` power bar config |
| `3` / `4` / `5` | Swamp / Earthquake / Tsunami | `main.ts` power bar config |
| `Esc` | Deselect power and terrain tool; disarm order | [`matchHotkey`](../src/ui/inputLogic.ts#L77), commandBar.ts |
| `Q` / `F` / `E` / `R` / `X` | Recall / Expand / Defend / Attack / Cancel | `onKey` in [`createCommandBar`](../src/ui/commandBar.ts#L75) |
| `` ` `` | Toggle debug panel | [`createDebugPanel`](../src/ui/debugPanel.ts#L96) |
| `Space` / `.` | Pause / single step | debugPanel.ts |
| `F2` / `G` | Toggle settings panel | [`createSettingsPanel`](../src/ui/settingsPanel.ts#L233) |
| `q` (preview.html only) | Toggle high/low preset | [`startPreview`](../src/render/preview.ts#L197) |

Raise/lower hold: [`createInputController`](../src/ui/brush.ts#L146) steps at once, waits [`HOLD_DELAY_MS`](../src/ui/brush.ts#L60) (330 ms), then repeats every [`HOLD_REPEAT_MS`](../src/ui/brush.ts#L62) (200 ms) ([#116](https://github.com/RandoRos/godgame-ai/issues/116)).

## localStorage keys

| Key | Written by | Content | Reset |
|---|---|---|---|
| `gg.renderSettings` | settings panel ([`SETTINGS_STORAGE_KEY`](../src/ui/settingsPanelLogic.ts#L8)) | Full `RenderSettings` JSON | Delete the key, or `ui-preview.html?fresh=1`. |
| `gg.lookSettings` | dev Look panel ([`LOOK_STORAGE_KEY`](../src/ui/lookPanelLogic.ts#L8)) | Dev-only `LookSettings` JSON (`#83`, ignored in production unless `?look`) | Click **Reset** in Look, delete the key, or `ui-preview.html?fresh=1`. |
| `gg.debugPanel` | debug panel ([`STORAGE_KEY`](../src/ui/debugPanel.ts#L43) in debugPanel.ts) | `{ "open": bool, "speed": number }` | Delete the key. `ui-preview.html?open=1` writes `{open: true, speed: 1}`. |
| `gg.settingsPanelOpen` | settings panel ([`OPEN_KEY`](../src/ui/settingsPanel.ts#L61) in settingsPanel.ts) | `'1'` or `'0'` | Delete the key. |

In the browser console: `localStorage.removeItem('gg.renderSettings')`.
