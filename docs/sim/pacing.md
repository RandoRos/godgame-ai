# Pacing (`src/sim/pacing.ts`)

**Purpose.** Every gameplay timing and balance number in one object, [`PACING`](../../src/sim/pacing.ts#L6). Other sim files
read from it (some re-export a field under an older constant name, listed below).

**Units.** Times are in ticks. [`TICK_MS`](../../src/main.ts#L18) = 100 in `main.ts`, so at 1× speed
10 ticks = 1 s and 600 ticks = 1 min. The debug panel speed slider multiplies this (0.1× to 20×).
Arrays indexed by house level have a dummy entry at index 0, so `PACING.capacity[3]` is the cottage.

The interactive [`docs.html`](../../docs.html) page lists these values live and has a calculator for game speed.

## Walkers

| Field | Value | Unit | Seconds at 1× | Effect | Read by |
|---|---|---|---|---|---|
| [`startWalkers`](../../src/sim/pacing.ts#L9) | 4 | walkers | | Walkers per tribe from `createWorld`. | `START_WALKERS` in world.ts |
| [`walkerMoveTicks`](../../src/sim/pacing.ts#L11) | 15 | ticks | 1.5 s | Step period of a settling walker. On a road tile the period is `max(4, round(period × 0.75))`. | `stepPeople` |
| [`marchMoveTicks`](../../src/sim/pacing.ts#L13) | 10 | ticks | 1.0 s | Step period under `gather` or `attack`, and for settle-stance walkers that are engaging an enemy, recalling, or marching to an Expand banner. Same road rule. | `stepPeople` |
| [`settleChance`](../../src/sim/pacing.ts#L18) | 0.05 | per tick | ~2 s mean wait | Chance a walker standing on a valid building site founds a tent this tick (settle stance, not engaging, recalling or expanding away). | `stepPeople` |
| [`settleSiteChance`](../../src/sim/pacing.ts#L22) | `[0, 0.002, 1, 1, 1, 1]` | × settleChance, by supported level | tent-only land: ~17 min of standing on it | Multiplier on `settleChance` by the level the site's land supports (#114). Below 1 the walker does not wait on the site: it rolls while standing there and otherwise walks on, so roomy land fills first. | `stepPeople` |
| [`settleChoosyHouses`](../../src/sim/pacing.ts#L27) | 8 | houses | | Below this many houses a tribe is less choosy: `settleSiteChance` rises linearly toward 1 as its house count falls to 0, so a young village settles rough land at once (#114). Expand pioneers at their banner always use 1. | `stepPeople` |
| [`settleSiteScore`](../../src/sim/pacing.ts#L32) | `[0, 0.3, 1.5, 3, 3.5, 4]` | chooseStep score, by supported level | | Score for stepping onto a building site whose land supports that level (#114): settlers head for room to grow. Tiles with no free site get none. | `chooseStep` |
| [`mergeChance`](../../src/sim/pacing.ts#L34) | 0.2 | per tick | | Chance two same-tribe walkers on one tile merge (settle/attack). | merge pass |
| [`gatherMergeChance`](../../src/sim/pacing.ts#L36) | 0.55 | per tick | | Merge chance under `gather` (Defend). | merge pass |
| [`maxStrength`](../../src/sim/pacing.ts#L38) | 8 | strength | | Cap for merges, releases and evictions; people plus the combat-only veteran bonus never exceed it. Exported as `MAX_STRENGTH` in people.ts. Was 5 before #42. | people.ts |
| [`maxWalkersPerTribe`](../../src/sim/pacing.ts#L40) | 60 | walkers | | Houses stop releasing walkers while the tribe has this many out. | `stepPeople` |
| [`strandedRescueRadius`](../../src/sim/pacing.ts#L45) | 3 | tiles (Chebyshev) | | A walker left on a lake or deep river moves to the nearest dry tile this close, or drowns ([stranded walkers](bridges-and-pathfinding.md#stranded-walkers), #59). | `stepPeople` |

## Combat and orders

| Field | Value | Unit | Seconds | Effect |
|---|---|---|---|---|
| [`combatPeriodTicks`](../../src/sim/pacing.ts#L49) | 5 | ticks | 0.5 s | Walker-vs-walker melee resolves on ticks divisible by this. |
| [`raidPeriodTicks`](../../src/sim/pacing.ts#L51) | 10 | ticks | 1.0 s | Raids on adjacent enemy houses resolve on ticks divisible by this. |
| [`highGroundBonus`](../../src/sim/pacing.ts#L53) | 0.25 | per level | | Combat power multiplier per height level above the opponent, clamped to −0.25..+0.5. |
| [`settleAggroRadius`](../../src/sim/pacing.ts#L59) | 3 | tiles (Manhattan) | | Settlers (and Expand pioneers) engage enemy walkers and raid enemy houses this close, in any territory, from the first minute ([combat](combat-stances-banners.md#settlers-fight-without-orders)). |
| [`alarmRadius`](../../src/sim/pacing.ts#L64) | 8 | tiles (Manhattan) | | When an enemy damages a house or hits a settler, the tribe's settlers this close to the spot go there and fight. |
| [`alarmTicks`](../../src/sim/pacing.ts#L66) | 300 | ticks | 30 s | How long a village alarm lasts after the last enemy hit near it. |
| [`defendAggroRadius`](../../src/sim/pacing.ts#L68) | 8 | tiles (Manhattan) | | Defend (`gather`) walkers intercept enemies this close... |
| [`defendLeashRadius`](../../src/sim/pacing.ts#L70) | 10 | tiles (Manhattan) | | ...if the enemy is within this distance of the Defend banner (or the home hub). |
| [`recallDurationTicks`](../../src/sim/pacing.ts#L72) | 450 | ticks | 45 s | Length of the recall window opened by `setStance: 'settle'` without a banner ([orders](orders.md#recall)). |
| [`recallHomeRadius`](../../src/sim/pacing.ts#L74) | 5 | tiles (Manhattan) | | Walkers this close to any own house don't recall. |
| [`expandSettleRadius`](../../src/sim/pacing.ts#L76) | 4 | tiles (Manhattan) | | Expand pioneers don't settle until this close to the banner. |
| [`expandMinPioneers`](../../src/sim/pacing.ts#L78) | 3 | walkers | | With this many or fewer walkers out, every walker of the tribe is a pioneer. |
| [`expandMaxPioneers`](../../src/sim/pacing.ts#L80) | 4 | walkers | | `recruitPioneers` flags walkers already out as pioneers up to this many; houses release pioneers only while fewer walkers count as pioneers ([Expand](orders.md#expand)). |
| [`attackAggroRadius`](../../src/sim/pacing.ts#L82) | 3 | tiles (Manhattan) | | Under `attack`, walkers divert to enemies this close. Also the distance beyond which marching walkers use the [flow field](bridges-and-pathfinding.md#flow-field-pathfinding-tribeflowdist). |
| [`musterPeriodTicks`](../../src/sim/pacing.ts#L84) | 35 | ticks | 3.5 s | Under `gather`/`attack`, a house with ≥ 2 people sends a fighter when `(tick + id) % 35 === 0`. Under Expand, a house with ≥ 3 people sends pioneers on the same phase. |
| [`musterMaxWalkers`](../../src/sim/pacing.ts#L86) | 24 | walkers | | Muster pauses while the tribe has this many walkers out (partial-wave tribes under `attack` count only raiders, against `aiWaveMaxRaiders`). |
| [`musterShare`](../../src/sim/pacing.ts#L94) | `[1, 0.35]` | share of people, per tribe | | Share of a tribe's people (house population + walker strength) that goes to war under `attack`. 1 (player) = every walker follows the order. Below 1 (rival) = partial waves: walkers already out are called up as raiders first, then houses muster, until the wave has drafted this share of the people counted at its start or `aiWaveMaxRaiders` walkers (fallen raiders are not replaced); all other walkers keep settling. See [combat](combat-stances-banners.md#attack-waves-partial-musters). The doc comment in pacing.ts still says "rival 0.25"; the value is 0.35. |
| [`raidMinGarrison`](../../src/sim/pacing.ts#L96) | 3 | people | | A raided house defends with at least this many people. |
| [`raidLevelDefence`](../../src/sim/pacing.ts#L98) | 0.5 | × per level above tent | | Garrison multiplier `1 + 0.5 × (level − 1)`: castle 3×. |
| [`burnMinStrength`](../../src/sim/pacing.ts#L104) | 9 | people | | The last defender only falls, and the house burns down (#77), while enemy walkers with this total combat strength (people + veteran bonus) stand orthogonally next to the house. Settlers without orders also need to be in the house tribe's heartland. More than `maxStrength` (8), so one walker can never burn a house. Was `captureMinStrength` (6 before #42). |

## Fire

See [burning houses](combat-stances-banners.md#burning-houses-77).

| Field | Value | Unit | Seconds | Effect |
|---|---|---|---|---|
| [`fireStageTicks`](../../src/sim/pacing.ts#L111) | `[0, 80, 200, 1200]` | ticks, per stage | 8 s, 20 s, 2 min | Ignition, fully engulfed, smoldering ruin. The ruin blocks building on its tile until it clears. |
| [`fireFleeShare`](../../src/sim/pacing.ts#L116) | 0.5 | share of people | | `floor(people × share)` flee as one walker when the house ignites; the rest die. |
| [`fireSpread`](../../src/sim/pacing.ts#L119) | false | on/off | | Fire spread to houses and forest. Off: fires never spread. |
| [`fireSpreadHouseChance`](../../src/sim/pacing.ts#L120) | 0.003 | chance per tick per house | | With spread on: each burning fire ignites each reachable house within the radius with this chance. |
| [`fireSpreadForestChance`](../../src/sim/pacing.ts#L122) | 0.004 | chance per tick per tile | | With spread on: same for wooded tiles (`forest ≥ FOREST_TREE_THRESHOLD`). |
| [`fireSpreadRadius`](../../src/sim/pacing.ts#L124) | 2 | tiles (Chebyshev) | | 2 reaches the nearest possible neighbour house (`minHouseSpacing`). |
| [`fireWaterBreak`](../../src/sim/pacing.ts#L126) | true | on/off | | With spread on: sea, lakes and rivers stop fire (a land path inside the radius is needed). |

## Houses

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`minHouseSpacing`](../../src/sim/pacing.ts#L130) | 2 | tiles (Chebyshev) | No new house within distance 1 of another. Exported as `MIN_HOUSE_SPACING`. |
| [`yardFromLevel`](../../src/sim/pacing.ts#L136) | 3 | level | Houses at this level (cottage) or above keep their 5×5 yard free of new tents. Houses whose land already supports a manor also keep it. |
| [`hutFree3x3`](../../src/sim/pacing.ts#L138) | 7 | tiles | Free flat tiles needed in the 3×3 for a hut (house tile included). |
| [`cottageFree3x3`](../../src/sim/pacing.ts#L140) | 9 | tiles | Whole 3×3 free and flat for a cottage. |
| [`manorFree5x5`](../../src/sim/pacing.ts#L142) | 24 | tiles | Cottage 3×3 plus this many free tiles in the 5×5 for a manor. |
| [`castleFree5x5`](../../src/sim/pacing.ts#L144) | 25 | tiles | Whole 5×5 free and flat for a castle. |
| [`upgradeTicks`](../../src/sim/pacing.ts#L149) | `[0, 0, 450, 850, 1500, 1800]` | ticks per level | Build time to reach level L from L−1: hut 45 s, cottage 1 min 25 s, manor 2.5 min, castle 3 min (7 min 40 s total). Woodland nearby speeds this up by up to 20% ([ecology](ecology.md)). Was `[0, 0, 450, 900, 1800, 2400]` before #55. |
| [`houseMergePeriodTicks`](../../src/sim/pacing.ts#L151) | 300 | ticks (30 s) | Period of the [house consolidation](house-consolidation.md) check; also the minimum hub age. |
| [`houseMergeBuildBonus`](../../src/sim/pacing.ts#L153) | 100 | build ticks | Build progress a hub gains for each house it absorbs. |
| [`downgradeTicks`](../../src/sim/pacing.ts#L155) | 50 | ticks (5 s) | How long a house keeps a level its land no longer supports before dropping one level. |
| [`capacity`](../../src/sim/pacing.ts#L157) | `[0, 3, 5, 8, 12, 18]` | people | Population cap per level. |
| [`growthTicks`](../../src/sim/pacing.ts#L159) | `[0, 600, 500, 400, 320, 250]` | ticks per person | Time to grow one person at fertility 1.0: tent 60 s, hut 50 s, cottage 40 s, manor 32 s, castle 25 s. Moisture scales this by 0.85×..1.35× ([hydrology](hydrology.md)). |
| [`houseVeteranTicks`](../../src/sim/pacing.ts#L161) | 1200 | ticks (2 min) | House age per +1 [veteran](veterans-and-soldiers.md) combat strength (adds no people). |
| [`houseMaxBonus`](../../src/sim/pacing.ts#L163) | `[0, 1, 2, 3, 4, 5]` | strength, per level | Veteran bonus cap: tent +1 .. castle +5. |

## Mana and sculpting

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`startMana`](../../src/sim/pacing.ts#L167) | 5 | mana | Mana per tribe at `createWorld` (was 0). |
| [`sculptCost`](../../src/sim/pacing.ts#L169) | 1 | mana per edit | Cost of a raise/lower that moves a corner of its tile ([sculpt cost](sculpt-cost-and-territory.md)). |
| [`enemyHouseProtectRadius`](../../src/sim/pacing.ts#L171) | 2 | tiles (Chebyshev) | Tiles this close to an enemy house can never be edited. |
| [`territoryRadius`](../../src/sim/pacing.ts#L173) | 4 | tiles (Chebyshev) | Tiles this close to an enemy house can't be edited unless one of your houses is strictly closer. |
| [`manaPerPop`](../../src/sim/pacing.ts#L179) | 0.00065 | mana per tick per person | 10 housed people give 0.0065/tick = 0.065 mana/s (was 0.0012 before #47). |
| [`manaPerWalker`](../../src/sim/pacing.ts#L181) | 0.0001 | mana per tick per strength | Walkers produce little (was 0.0002). |
| [`maxMana`](../../src/sim/pacing.ts#L183) | 500 | mana | Hard cap per tribe. |

Power costs are separate: [`POWER_COST`](../../src/sim/powers.ts#L12) in powers.ts (swamp 25, earthquake 60, tsunami 300).

## Powers

Earthquake tuning (#99). Pairs are [at the edge of the radius, at the epicentre], linear in distance. See
[powers](powers.md#earthquake-casualties).

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`quakeWalkerHitChance`](../../src/sim/pacing.ts#L190) | [0.1, 0.5] | chance | Chance a walker in the radius is hit. |
| [`quakeWalkerLoss`](../../src/sim/pacing.ts#L192) | [1, 3] | people | Strength a hit walker loses (uniform); at 0 it dies. |
| [`quakeHouseLossShare`](../../src/sim/pacing.ts#L197) | [0.2, 0.4] | share of people | Share of every house's people who die; each keeps at least one. |
| [`quakeHouseLevelDrop`](../../src/sim/pacing.ts#L199) | 1 | levels | A house still flat after the quake drops this many levels (not below tent) and loses its build progress. |
| [`quakeMaxKillShare`](../../src/sim/pacing.ts#L204) | 0.3 | share of people | Cap on people killed per quake, of all people in the radius. |
| [`quakeEpicentreJitter`](../../src/sim/pacing.ts#L209) | 2.5 | tiles | The epicentre lands up to this far from the aimed point, in a random direction, inside the ring. |
| [`quakeCoreVertices`](../../src/sim/pacing.ts#L211) | [1, 2] | vertices | How many vertices at the epicentre crack. |
| [`quakeCoreSteps`](../../src/sim/pacing.ts#L213) | 2 | levels | How deep the epicentre crack goes; the rest of the ring moves at most 1. |
| [`powerCooldownTicks`](../../src/sim/pacing.ts#L218) | `{ swamp: 0, earthquake: 600, tsunami: 0 }` | ticks | Cooldown after a successful cast, per power, for both tribes. Earthquake 1 game minute. The power bar shows it as a dark sweep with the seconds left. |

Tsunami tuning (#44). Pairs are [at full reach, at the coast], linear in the distance run inland. See
[powers](powers.md#tsunami).

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`tsunamiCoastRadius`](../../src/sim/pacing.ts#L220) | 4 | tiles | The target must have open sea within this distance; the wave's direction is measured in this circle. |
| [`tsunamiHalfWidth`](../../src/sim/pacing.ts#L222) | 7 | tiles | Half the width of the wave's band (about 14 tiles wide). |
| [`tsunamiReach`](../../src/sim/pacing.ts#L224) | 8 | tiles | How far inland the wave runs on plain land. |
| [`tsunamiMaxHeight`](../../src/sim/pacing.ts#L226) | 2 | levels | The wave enters only tiles whose highest corner is at most this far above `WATER_LEVEL`. |
| [`tsunamiRiverCost`](../../src/sim/pacing.ts#L228) | 0.7 | × step | Step cost on river and lake tiles, so rivers carry the wave about 11 tiles instead of 8. |
| [`tsunamiTravelTicks`](../../src/sim/pacing.ts#L230) | 70 | ticks | Cast/warning to landfall (7 s); the warning alert shows immediately and the visible wave rolls in over the final 3.5 s. |
| [`tsunamiTicksPerTile`](../../src/sim/pacing.ts#L232) | 3 | ticks | Time per tile inland (8 tiles = 2.4 s). |
| [`tsunamiRecedeTicks`](../../src/sim/pacing.ts#L234) | 40 | ticks | The wave stays in `world.tsunamis` this long after its last tile, for the drain-back visual. |
| [`tsunamiOffshore`](../../src/sim/pacing.ts#L236) | 8 | tiles | How far out at sea the wave rises (its `origin`, for the renderer). |
| [`tsunamiWalkerHitChance`](../../src/sim/pacing.ts#L238) | [0.85, 1] | chance | Chance a walker in the path is hit (once per wave). |
| [`tsunamiWalkerLoss`](../../src/sim/pacing.ts#L240) | [8, 8] | people | Strength a hit walker loses: both are `maxStrength`, so a hit walker always drowns (cause `tsunami`). |
| [`tsunamiHouseLossShare`](../../src/sim/pacing.ts#L242) | [0.75, 0.95] | share of people | Share of a house's people who die before the house is destroyed; each keeps at least one. |
| [`tsunamiMaxKillShare`](../../src/sim/pacing.ts#L244) | 1 | share of people | Cap on people killed per hit batch (the tiles the front reaches on one tick); 1 = no cap. |
| [`aiTsunamiMinHouses`](../../src/sim/pacing.ts#L246) | 3 | houses | The rival casts Tsunami only where the predicted path holds at least this many player houses. |

## Rivers and bridges

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`riverBlockFlow`](../../src/sim/pacing.ts#L250) | 1.5 | flow | Flowing water at or above this blocks walkers unless bridged; below it is a ford. Lakes always block ([bridges](bridges-and-pathfinding.md)). |
| [`bridgeMaxSpan`](../../src/sim/pacing.ts#L252) | 3 | tiles | Longest bridge. |
| [`bridgeMinSpacing`](../../src/sim/pacing.ts#L254) | 5 | tiles (Chebyshev) | No new bridge this close to an existing one. |
| [`bridgeBuildEffort`](../../src/sim/pacing.ts#L256) | 12 | work | Work on one bank tile to finish a bridge; each walker turn adds `clamp(strength, 1, 4)`. |

## Rival AI

| Field | Value | Unit | Seconds | Effect |
|---|---|---|---|---|
| [`aiPeriod`](../../src/sim/pacing.ts#L262) | 50 | ticks | 5 s | `stepAI` runs when `tick % 50 === 0`. Exported as `AI_PERIOD`. Was 75. |
| [`aiEditsPerStep`](../../src/sim/pacing.ts#L264) | 1 | actions | | Raise/lower actions per AI step. |
| [`aiRepairEditsPerStep`](../../src/sim/pacing.ts#L269) | 3 | actions | | Per AI step while a [repair job](ai.md#repair-jobs) has a safe edit (#98); the mana-saving gate is skipped, each edit still costs `sculptCost`. |
| [`aiRepairJobTicks`](../../src/sim/pacing.ts#L271) | 3000 | ticks | 5 min | A repair job ends this long after the power, even with tiles left. |
| [`aiPowerGraceTicks`](../../src/sim/pacing.ts#L273) | 3600 | ticks | 6 min | No AI powers before this, unless provoked. |
| [`aiEarthquakeGraceTicks`](../../src/sim/pacing.ts#L275) | 6000 | ticks | 10 min | No AI Earthquake before this, unless provoked (Swamp only). |
| [`aiEarthquakeCooldownTicks`](../../src/sim/pacing.ts#L280) | 1800 | ticks | 3 min | At least this long between two rival Earthquakes (#99); in between it casts Swamp if it can. 0 = no spacing. |
| [`aiPowerPeriodTicks`](../../src/sim/pacing.ts#L282) | 600 | ticks | 1 min | After the grace period, the AI considers a power on ticks where `(tick − grace) % 600 === 0`; once provoked, also on every `tick % 600 === 0`. |
| [`aiPowerChance`](../../src/sim/pacing.ts#L284) | 0.6 | probability | | Chance it casts on such a tick. |
| [`aiManaSpareFactor`](../../src/sim/pacing.ts#L286) | 1.4 | × cost | | It casts only with at least 1.4× the power's cost in mana. |
| [`aiRiverGuardRadius`](../../src/sim/pacing.ts#L291) | 4 | tiles (Chebyshev) | | Fast local river guard: skips edits reshaping a river or its banks with an own house this close (`riskyEdit`, #61); `wouldFloodTiles` catches far-away reroutes (#86, see [flattening safety](ai.md#flattening-safety)). |
| [`aiBigYardAfterTick`](../../src/sim/pacing.ts#L293) | 4800 | ticks | 8 min | From then on it flattens the 5×5 around its cottages (radius 2 instead of 1). |
| [`aiAttackGraceTicks`](../../src/sim/pacing.ts#L299) | 4800 | ticks | 8 min | Grace period: no attack wave before this tick unless the player provoked the rival (see [AI](ai.md#grace-period-and-provocation)). Was 20 min. |
| [`aiProvokeRadius`](../../src/sim/pacing.ts#L301) | 6 | tiles (Chebyshev) | | A player power aimed this close to a rival house provokes; a Tsunami also provokes when its path reaches a rival house. |
| [`aiAttackMinWalkers`](../../src/sim/pacing.ts#L303) | 6 | walkers | | A wave needs at least this many rival walkers out. |
| [`aiAttackStrengthRatio`](../../src/sim/pacing.ts#L305) | 1.05 | × player population | | A wave needs rival population ≥ 1.05 × the player's (dominance ≥ 1). |
| [`aiMaxDominance`](../../src/sim/pacing.ts#L310) | 1.5 | | | Cap on dominance = (population ratio) / `aiAttackStrengthRatio`. |
| [`aiRetreatWalkers`](../../src/sim/pacing.ts#L312) | 4 | walkers | | A wave ends at or below this many raiders (checked from `2 × aiPeriod` = 100 ticks after launch). |
| [`aiWaveMaxTicks`](../../src/sim/pacing.ts#L314) | 600 | ticks | 1 min | A wave ends after `600 × dominance` ticks (1 to 1.5 min), with dominance taken at launch. |
| [`aiWaveMaxRaiders`](../../src/sim/pacing.ts#L320) | 16 | walkers | | Most walkers drafted over one rival wave (replaces `musterMaxWalkers` for partial-wave tribes); fallen raiders are not replaced. Non-raiders ignore the attack banner and keep settling at home. |
| [`aiWaveCooldownTicks`](../../src/sim/pacing.ts#L322) | 1800 | ticks | 3 min | No new wave for `1800 / dominance` ticks after one ends (3 min down to 2 min). |

Note on alignment: `aiMayCastPower` is true only on ticks 3600, 4200, 4800, ... but `stepAI` runs only on multiples of 50.
3600 and 600 are both multiples of 50, so the two line up. If you change `aiPeriod`, keep
`aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of it, or the AI never casts.

## Other exports

- [`MAX_HOUSE_LEVEL`](../../src/sim/pacing.ts#L326) = [`HOUSE_LEVELS`](../../src/sim/types.ts#L31) = 5. Arrays `upgradeTicks`, `capacity` and `growthTicks`
  need `HOUSE_LEVELS + 1` entries.

## Tests that pin pacing

[`tests/pacing.test.ts`](../../tests/pacing.test.ts) checks whole-game targets on four seeds ((1, 1), (2, 7), (42, 3), (3, 5)), not exact numbers:

- (a) With no player input, more than 4 houses and none above cottage after 10 min.
- (b) A lone house on a flat 7×7 plateau climbs one level at a time; each step takes at least `upgradeTicks[L] − 1`,
  and the castle arrives after 4 min and before 15 min.
- (c) The first house appears within 60 s.
- Mana: Swamp becomes affordable after 3 min and before 8 min, Earthquake more than 1.5 min later, Tsunami not within 10 min.
- House tiers follow the 3×3/5×5 land rules; downgrade after `downgradeTicks`; [consolidation](house-consolidation.md) on a
  crowded plateau; veteran bonus and castle soldiers; walkers never settle in a cottage's yard.
- AI casts nothing before `aiPowerGraceTicks`, then once per `aiPowerPeriodTicks`.

[`tests/aiPacing.test.ts`](../../tests/aiPacing.test.ts) pins the rival's behaviour: no wave before `aiAttackGraceTicks`
unless provoked (attack order, a burn under an Attack order, power near rival houses), no wave without dominance ≥ 1, capped partial
waves, a fixed draft per wave (fallen raiders not replaced), wave length fixed at launch, banners on land, burning needing
a siege, settlers fighting each other and raiding nearby houses, village alarms, Defend interception within the leash, Recall and Expand. The default-game test (main.ts
seeds) requires that the player is alive at 15 min, no player house burns and no wave starts before the grace
period, the rival casts at least 2 powers, and the rival **wins** within 45 min against a passive player.

### Measured pacing, default game

Measured headless after #77 (house burning, on top of `main` at `04ea6f4`) with
`BALANCE_REPORT=60 pnpm vitest run tests/balanceReport.test.ts`: 60 game minutes per seed, tick rng `mulberry32(12345)`,
a completely passive player (no input). Default seeds are terrain 1, world 1. Selected columns of the printed table
("Burned" counts houses set on fire, per tribe that lost them; houses are counted at 15, 30 and 60 min):

| Seeds (terrain, world) | Rival provoked | First wave | Waves | First rival power | Player eliminated | Burned player / rival | Houses player / rival @15 / @30 / @60 | People player / rival |
|---|---|---|---|---|---|---|---|---|
| (1, 1) default | 11.2 min | 8.1 min | 5 | 7.0 min | 20.2 min | 13 / 0 | 3/42, -, - | 0 / 373 |
| (2, 7) | never | 9.5 min | 4 | 7.0 min | 18.4 min | 11 / 0 | 8/34, -, - | 0 / 246 |
| (42, 3) | 51.1 min | 18.1 min | 7 | 7.0 min | alive at 60 min | 36 / 3 | 16/10, 26/16, 26/32 | 123 / 286 |
| (3, 5) | never | 8.0 min | 3 | 8.0 min | 12.8 min | 8 / 0 | (ended at 12.8 min with 0/36) | 0 / 157 |
| (7, 11) | 49.3 min | 17.1 min | 9 | 11.0 min | alive at 60 min | 30 / 7 | 16/13, 27/16, 25/52 | 192 / 502 |
| (10, 3) | 23.0 min | 16.1 min | 7 | 9.0 min | 34.5 min | 25 / 0 | 19/14, 13/41, - | 0 / 510 |

Before #77 (captures, `04ea6f4`) the passive player was eliminated at 16.6, 15.4, alive, 13.0, 35.1 and 34.7 min on the
same seeds. Burning moves elimination 3-4 min later on (1, 1) and (2, 7), and the passive player on (7, 11) now survives the
full hour, because the rival no longer gains the houses it takes and settler raids at contested borders stop at one
defender. The pre-#77 table (with capture counts) is in the git history of this page.

No walker was trapped on water on any seed. "Rival provoked" comes from player settlers fighting or raiding inside the rival's heartland,
since the player gives no orders. No rival house was lost to water on any seed in this run (the earlier (10, 3) losses
were the river reroute of [#86](https://github.com/RandoRos/godgame-ai/issues/86)). This run did not record when the player could afford Swamp or
Earthquake; the earlier table with those columns (measured at `a6e991f`, before #80) is in the git history of this page.

After #99 and #98 (stronger Earthquake with casualties, rival repair, Earthquake cooldown), same command and seeds:

| Seeds (terrain, world) | Player eliminated, before → after | Waves | Rival quakes | Player people killed by quakes | Rival houses lost to water |
|---|---|---|---|---|---|
| (1, 1) default | 16.6 → 16.6 min | 4 → 4 | 3 → 2 | 8 | 0 → 0 |
| (2, 7) | 15.4 → 15.4 min | 3 → 3 | 0 → 0 | 0 | 0 → 0 |
| (42, 3) | alive at 60 → 31.0 min | 7 → 4 | 28 → 2 | 11 | 0 → 0 |
| (3, 5) | 13.0 → 13.0 min | 3 → 3 | 0 → 0 | 0 | 0 → 0 |
| (7, 11) | 35.1 → 28.3 min | 6 → 4 | 6 → 2 | 18 | 0 → 0 |
| (10, 3) | 34.7 → 28.6 min | 7 → 5 | 7 → 2 | 8 | 0 → 0 |

"Before" is `main` at `04ea6f4` (the (10, 3) row differs from the older table above because #86 has landed since).
Seeds lost to early waves (before about 20 min) don't change. Where the rival's quakes land before the end, the passive
player now falls about 6 to 7 minutes earlier, and (42, 3) is no longer survived. Over 36 games (these 6 seeds × tick rngs
12345, 7, 99, 3, 21, 555) the mean elimination time drops from 26.1 to 23.9 min (60 = alive). In the same sample
`aiAttackStrengthRatio` 1.15 brings it back to 25.6 min; that is a design decision for
[#65](https://github.com/RandoRos/godgame-ai/issues/65) and not applied.
This harsh curve is tracked as a design question in [#65](https://github.com/RandoRos/godgame-ai/issues/65).
The earlier, calmer tuning (20-minute grace, 1.2× strength ratio) is in the git history of this page.

[`tests/settlerCombat.test.ts`](../../tests/settlerCombat.test.ts) pins settler combat: settlers engage enemies within
`settleAggroRadius`, answer village alarms within `alarmRadius`, raid inside enemy territory (and provoke), don't provoke
when defending at home. [`tests/fire.test.ts`](../../tests/fire.test.ts) pins the burn rules (#77).
[`tests/balance.test.ts`](../../tests/balance.test.ts) guards six passive-player seeds: no house ever changes tribe,
at most 20 fires and ruins at once, no trapped walkers, no wave before the grace period unless
provoked first. It plays 30 game minutes per seed by default and 60 with `BALANCE_LONG=1`, and checks that a replay of
seed (42, 3) is deterministic. `BALANCE_REPORT=60 pnpm vitest run tests/balanceReport.test.ts` prints the full table
(the number is game minutes). [`tests/aiRivers.test.ts`](../../tests/aiRivers.test.ts) checks that seeds (1, 1) and (7, 11)
lose no rival house to rivers in 20 minutes, and [`tests/territory.test.ts`](../../tests/territory.test.ts),
[`tests/veteran.test.ts`](../../tests/veteran.test.ts), [`tests/stranded.test.ts`](../../tests/stranded.test.ts) and
[`tests/expand.test.ts`](../../tests/expand.test.ts) cover #57, #58, #59 and #63.

Changing mana, growth or upgrade numbers can break these. Run `pnpm test` after every change.
