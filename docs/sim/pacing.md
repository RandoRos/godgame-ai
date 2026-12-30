# Pacing (`src/sim/pacing.ts`)

**Purpose.** Every gameplay timing and balance number in one object, [`PACING`](../../src/sim/pacing.ts#L6). Other sim files
read from it (some re-export a field under an older constant name, listed below).

**Units.** Times are in ticks. [`TICK_MS`](../../src/main.ts#L15) = 100 in `main.ts`, so at 1× speed
10 ticks = 1 s and 600 ticks = 1 min. The debug panel speed slider multiplies this (0.1× to 20×).
Arrays indexed by house level have a dummy entry at index 0, so `PACING.capacity[3]` is the cottage.

The interactive [`docs.html`](../../docs.html) page lists these values live and has a calculator for game speed.

## Walkers

| Field | Value | Unit | Seconds at 1× | Effect | Read by |
|---|---|---|---|---|---|
| [`startWalkers`](../../src/sim/pacing.ts#L9) | 4 | walkers | | Walkers per tribe from `createWorld`. | `START_WALKERS` in world.ts |
| [`walkerMoveTicks`](../../src/sim/pacing.ts#L11) | 15 | ticks | 1.5 s | Step period while the tribe stance is `settle`. On a road tile the period is `max(4, round(period × 0.75))`. | `stepPeople` |
| [`marchMoveTicks`](../../src/sim/pacing.ts#L13) | 10 | ticks | 1.0 s | Step period under `gather` or `attack`. Same road rule. | `stepPeople` |
| [`settleChance`](../../src/sim/pacing.ts#L15) | 0.05 | per tick | ~2 s mean wait | Chance a walker standing on a valid building site founds a tent this tick (settle stance only). | `stepPeople` |
| [`mergeChance`](../../src/sim/pacing.ts#L17) | 0.2 | per tick | | Chance two same-tribe walkers on one tile merge (settle/attack). | merge pass |
| [`gatherMergeChance`](../../src/sim/pacing.ts#L19) | 0.55 | per tick | | Merge chance under `gather`. | merge pass |
| [`maxStrength`](../../src/sim/pacing.ts#L21) | 5 | strength | | Cap for merges and releases. Exported as `MAX_STRENGTH` in people.ts. | people.ts |
| [`maxWalkersPerTribe`](../../src/sim/pacing.ts#L23) | 60 | walkers | | Full houses stop releasing walkers while the tribe has this many out. | `stepPeople` |

## Combat

| Field | Value | Unit | Seconds | Effect |
|---|---|---|---|---|
| [`combatPeriodTicks`](../../src/sim/pacing.ts#L27) | 5 | ticks | 0.5 s | Walker-vs-walker melee resolves on ticks divisible by this. |
| [`raidPeriodTicks`](../../src/sim/pacing.ts#L29) | 10 | ticks | 1.0 s | Raids on adjacent enemy houses resolve on ticks divisible by this. |
| [`highGroundBonus`](../../src/sim/pacing.ts#L31) | 0.25 | per level | | Combat power multiplier per height level above the opponent, clamped to −0.25..+0.5. |
| [`attackAggroRadius`](../../src/sim/pacing.ts#L33) | 3 | tiles (Manhattan) | | Under `attack`, walkers divert to enemies this close. |
| [`settleAggroRadius`](../../src/sim/pacing.ts#L42) | 3 | tiles (Manhattan) | | Settlers (and Expand pioneers) engage enemy walkers and raid enemy houses this close, in any territory, from the first minute. See [combat](combat-stances-banners.md#settlers-fight-without-orders). |
| [`alarmRadius`](../../src/sim/pacing.ts#L47) | 8 | tiles (Manhattan) | | When an enemy damages a house or hits a settler, the tribe's settlers this close to the spot go there and fight. |
| [`alarmTicks`](../../src/sim/pacing.ts#L49) | 300 | ticks | 30 s | How long a village alarm lasts after the last enemy hit near it. |
| [`musterPeriodTicks`](../../src/sim/pacing.ts#L35) | 35 | ticks | 3.5 s | Under `gather`/`attack`, a house with ≥ 2 people sends a fighter when `(tick + id) % 35 === 0`. |
| [`musterMaxWalkers`](../../src/sim/pacing.ts#L37) | 24 | walkers | | Muster pauses while the tribe has this many walkers out (partial-wave tribes under `attack` count only raiders, against `aiWaveMaxRaiders`). |
| [`musterShare`](../../src/sim/pacing.ts#L45) | `[1, 0.25]` | share of people, per tribe | | Share of a tribe's people (house population + walker strength) that goes to war under `attack`. 1 (player) = every walker follows the order. Below 1 (rival) = partial waves: walkers already out are called up as raiders first, then houses muster, until the wave has drafted this share of the people counted at its start or `aiWaveMaxRaiders` walkers (fallen raiders are not replaced); all other walkers keep settling. See [combat](combat-stances-banners.md#attack-waves-partial-musters). |
| [`raidMinGarrison`](../../src/sim/pacing.ts#L47) | 3 | people | | A raided house defends with at least this many people. |
| [`raidLevelDefence`](../../src/sim/pacing.ts#L49) | 0.5 | × per level above tent | | Garrison multiplier `1 + 0.5 × (level − 1)`: castle 3×. |
| [`captureMinStrength`](../../src/sim/pacing.ts#L54) | 6 | people | | The last defender only falls (capture) while enemy walkers with this total strength stand orthogonally next to the house. More than `maxStrength`, so one walker can never capture. |
| [`recaptureCooldownTicks`](../../src/sim/pacing.ts#L91) | 1200 | ticks | 2 min | A house that changed owner can't change owner again for this long; raids still damage it down to one defender. |

## Houses

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`minHouseSpacing`](../../src/sim/pacing.ts#L58) | 2 | tiles (Chebyshev) | No new house within distance 1 of another. Exported as `MIN_HOUSE_SPACING`. |
| [`yardFromLevel`](../../src/sim/pacing.ts#L64) | 3 | level | Houses at this level (cottage) or above keep their 5×5 yard free of new tents. Houses whose land already supports a manor also keep it. |
| [`hutFree3x3`](../../src/sim/pacing.ts#L66) | 7 | tiles | Free flat tiles needed in the 3×3 for a hut (house tile included). |
| [`cottageFree3x3`](../../src/sim/pacing.ts#L68) | 9 | tiles | Whole 3×3 free and flat for a cottage. |
| [`manorFree5x5`](../../src/sim/pacing.ts#L70) | 24 | tiles | Cottage 3×3 plus this many free tiles in the 5×5 for a manor. |
| [`castleFree5x5`](../../src/sim/pacing.ts#L72) | 25 | tiles | Whole 5×5 free and flat for a castle. |
| [`upgradeTicks`](../../src/sim/pacing.ts#L77) | `[0, 0, 450, 900, 1800, 2400]` | ticks per level | Build time to reach level L from L−1: hut 45 s, cottage 1.5 min, manor 3 min, castle 4 min (9.25 min total). Woodland nearby speeds this up by up to 20% ([ecology](ecology.md)). |
| [`downgradeTicks`](../../src/sim/pacing.ts#L79) | 50 | ticks (5 s) | How long a house keeps a level its land no longer supports before dropping one level. |
| [`capacity`](../../src/sim/pacing.ts#L80) | `[0, 3, 5, 8, 12, 18]` | people | Population cap per level. |
| [`growthTicks`](../../src/sim/pacing.ts#L83) | `[0, 600, 500, 400, 320, 250]` | ticks per person | Time to grow one person at fertility 1.0: tent 60 s, hut 50 s, cottage 40 s, manor 32 s, castle 25 s. Moisture scales this by 0.85×..1.35× ([hydrology](hydrology.md)). |

## Mana

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`manaPerPop`](../../src/sim/pacing.ts#L91) | 0.0012 | mana per tick per person | 10 housed people give 0.012/tick = 0.12 mana/s. |
| [`manaPerWalker`](../../src/sim/pacing.ts#L93) | 0.0002 | mana per tick per strength | Walkers produce little. |
| [`maxMana`](../../src/sim/pacing.ts#L95) | 500 | mana | Hard cap per tribe. |

Power costs are separate: [`POWER_COST`](../../src/sim/powers.ts#L8) in powers.ts (swamp 25, earthquake 60, flood 300).

## Rival AI

| Field | Value | Unit | Seconds | Effect |
|---|---|---|---|---|
| [`aiPeriod`](../../src/sim/pacing.ts#L102) | 75 | ticks | 7.5 s | `stepAI` runs when `tick % 75 === 0`. Exported as `AI_PERIOD`. |
| [`aiEditsPerStep`](../../src/sim/pacing.ts#L104) | 1 | actions | | Raise/lower actions per AI step. |
| [`aiPowerGraceTicks`](../../src/sim/pacing.ts#L106) | 12000 | ticks | 20 min | No AI powers before this (same as the attack grace period). |
| [`aiEarthquakeGraceTicks`](../../src/sim/pacing.ts#L108) | 15000 | ticks | 25 min | No AI Earthquake before this (Swamp only). |
| [`aiPowerPeriodTicks`](../../src/sim/pacing.ts#L110) | 1800 | ticks | 3 min | After the grace period, the AI considers a power only on ticks where `(tick − grace) % 1800 === 0`. |
| [`aiPowerChance`](../../src/sim/pacing.ts#L112) | 0.4 | probability | | Chance it casts on such a tick. |
| [`aiManaSpareFactor`](../../src/sim/pacing.ts#L114) | 2.5 | × cost | | It casts only with at least 2.5× the power's cost in mana. |
| [`aiBigYardAfterTick`](../../src/sim/pacing.ts#L116) | 5400 | ticks | 9 min | From then on it flattens the 5×5 around its cottages (radius 2 instead of 1). |
| [`aiAttackGraceTicks`](../../src/sim/pacing.ts#L122) | 12000 | ticks | 20 min | Grace period: no attack wave before this tick unless the player provoked the rival (see [AI](ai.md#grace-period-and-provocation)). |
| [`aiProvokeRadius`](../../src/sim/pacing.ts#L124) | 6 | tiles (Chebyshev) | | A player Earthquake or Swamp aimed this close to a rival house provokes. Flood always does. |
| [`aiAttackMinWalkers`](../../src/sim/pacing.ts#L126) | 10 | walkers | | A wave needs at least this many rival walkers out. |
| [`aiAttackStrengthRatio`](../../src/sim/pacing.ts#L128) | 1.2 | × player population | | A wave needs rival population ≥ 1.2 × the player's (dominance ≥ 1). |
| [`aiMaxDominance`](../../src/sim/pacing.ts#L134) | 1.5 | | | Cap on dominance = (population ratio) / `aiAttackStrengthRatio`. Was 3; at 3 a few bounded waves still came 1 min 40 s apart and wiped a passive player by 41 min. |
| [`aiRetreatWalkers`](../../src/sim/pacing.ts#L136) | 4 | walkers | | A wave ends at or below this many raiders (checked from 150 ticks after launch). |
| [`aiWaveMaxTicks`](../../src/sim/pacing.ts#L138) | 600 | ticks | 1 min | A wave ends after `600 × dominance` ticks (1 to 1.5 min), with dominance taken at launch. |
| [`aiWaveMaxRaiders`](../../src/sim/pacing.ts#L144) | 12 | walkers | | Most walkers drafted over one rival wave (replaces `musterMaxWalkers` for partial-wave tribes); fallen raiders are not replaced. Non-raiders ignore the attack banner and keep settling at home. |
| [`aiWaveCooldownTicks`](../../src/sim/pacing.ts#L146) | 3600 | ticks | 6 min | No new wave for `3600 / dominance` ticks after one ends (6 min down to 4 min). |

Note on alignment: `aiMayCastPower` is true only on ticks 12000, 13800, 15600, ... but `stepAI` runs only on multiples of 75.
12000 and 1800 are both multiples of 75, so the two line up. If you change `aiPeriod`, keep
`aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of it, or the AI never casts.

## Other exports

- [`MAX_HOUSE_LEVEL`](../../src/sim/pacing.ts#L150) = [`HOUSE_LEVELS`](../../src/sim/types.ts#L31) = 5. Arrays `upgradeTicks`, `capacity` and `growthTicks`
  need `HOUSE_LEVELS + 1` entries.

## Tests that pin pacing

[`tests/pacing.test.ts`](../../tests/pacing.test.ts) checks whole-game targets on four seeds, not exact numbers:

- (a) With no player input, no house is above cottage after 10 min, and there are more than 4 houses.
- (b) A lone house on a flat 7×7 plateau climbs one level at a time; each step takes at least `upgradeTicks[L] − 1`,
  and the castle arrives after 4 min and before 15 min.
- (c) The first house appears within 60 s.
- Mana: Swamp becomes affordable after 3 min and before 8 min, Earthquake at least 1.5 min later, Flood not within 10 min.
- House tiers follow the 3×3/5×5 land rules; downgrade after `downgradeTicks`.
- AI casts nothing before `aiPowerGraceTicks`, then once per `aiPowerPeriodTicks`.

[`tests/aiPacing.test.ts`](../../tests/aiPacing.test.ts) pins the rival's aggression: no wave before `aiAttackGraceTicks`
unless provoked (attack order, capture, power near rival houses), no wave without dominance ≥ 1, capped partial
waves, a fixed draft per wave (fallen raiders not replaced), wave length fixed at launch, settlers fighting each other
and raiding adjacent houses, banners on land, capture needing a siege, and the default game (main.ts seeds) where a passive
player is not attacked during the grace period, is alive at 40 min and is not eliminated before 45 min.

### Measured pacing, default game

Measured headless over 60 game minutes with the tick rng `mulberry32(12345)`. Default seeds are terrain 1, world 1.
The scripted players are: passive (no input); active builder (2 edits per 7.5 s flattening the 5×5 around its houses,
never moving a house corner); weak (1 edit per 7.5 s raising flat tiles two tiles from its houses). "Lost at" is the
elimination time; "alive" means the player still stands at 60 min.

| Seeds (terrain, world) | Passive: first wave, waves, result | Active builder | Weak: first wave, waves, result |
|---|---|---|---|
| (1, 1) default | 20.0 min, 9, alive (171 people vs 528) | never attacked | 37.1 min, 4, alive |
| (2, 7) | 25.4 min, 6, alive | never attacked | 20.0 min, 3, lost at 30.1 min |
| (42, 3) | 20.0 min, 8, alive | never attacked | 20.0 min, 9, alive |
| (3, 5) | 20.0 min, 7, lost at 47.6 min | never attacked | 20.0 min, 5, lost at 40.2 min |
| (7, 11) | 45.0 min, 3, alive | never attacked | 20.0 min, 7, alive |
| (10, 3) | 48.3 min, 3, alive | never attacked | 56.8 min, 1, alive |

Before this tuning, on the great-rivers terrain, the passive player lost at 29.6 (1, 1), 47.0 (2, 7), 31.2 (42, 3) and
21.9 min (3, 5). On the default seed the first wave drafted 176 people against a budget of 61, because muster kept
replacing fallen raiders, and settlers of both tribes kept fighting and capturing houses between waves.

[`tests/settlerCombat.test.ts`](../../tests/settlerCombat.test.ts) pins settler combat: settlers engage enemies within
`settleAggroRadius`, answer village alarms within `alarmRadius`, raid inside enemy territory (and provoke), don't provoke
when defending at home, and a captured house holds for `recaptureCooldownTicks`.
[`tests/balance.test.ts`](../../tests/balance.test.ts) guards six passive-player seeds: no house changes owner again within
the cooldown, at most 8 captures of one house per game, no trapped walkers, no wave before the grace period unless
provoked first. `BALANCE_REPORT=60 pnpm vitest run tests/balanceReport.test.ts` prints the full table.

Changing mana, growth or upgrade numbers can break these. Run `pnpm test` after every change.
