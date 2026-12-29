# Pacing (`src/sim/pacing.ts`)

**Purpose.** Every gameplay timing and balance number in one object, [`PACING`](../../src/sim/pacing.ts#L6). Other sim files
read from it (some re-export a field under an older constant name, listed below).

**Units.** Times are in ticks. [`TICK_MS`](../../src/main.ts#L14) = 100 in `main.ts`, so at 1× speed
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
| [`musterPeriodTicks`](../../src/sim/pacing.ts#L35) | 35 | ticks | 3.5 s | Under `gather`/`attack`, a house with ≥ 2 people sends a fighter when `(tick + id) % 35 === 0`. |
| [`musterMaxWalkers`](../../src/sim/pacing.ts#L37) | 24 | walkers | | Muster pauses while the tribe has this many walkers out (partial-wave tribes under `attack` count only raiders, against `aiWaveMaxRaiders`). |
| [`musterShare`](../../src/sim/pacing.ts#L44) | `[1, 0.25]` | share of people, per tribe | | Share of a tribe's people (house population + walker strength) that goes to war under `attack`. 1 (player) = every walker follows the order. Below 1 (rival) = partial waves: walkers already out are called up as raiders first, then houses muster, until raiders carry this share or number `aiWaveMaxRaiders`; all other walkers keep settling. See [combat](combat-stances-banners.md#attack-waves-partial-musters). |
| [`raidMinGarrison`](../../src/sim/pacing.ts#L46) | 3 | people | | A raided house defends with at least this many people. |
| [`raidLevelDefence`](../../src/sim/pacing.ts#L48) | 0.5 | × per level above tent | | Garrison multiplier `1 + 0.5 × (level − 1)`: castle 3×. |
| [`captureMinStrength`](../../src/sim/pacing.ts#L53) | 6 | people | | The last defender only falls (capture) while enemy walkers with this total strength stand orthogonally next to the house. More than `maxStrength`, so one walker can never capture. |

## Houses

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`minHouseSpacing`](../../src/sim/pacing.ts#L57) | 2 | tiles (Chebyshev) | No new house within distance 1 of another. Exported as `MIN_HOUSE_SPACING`. |
| [`yardFromLevel`](../../src/sim/pacing.ts#L63) | 3 | level | Houses at this level (cottage) or above keep their 5×5 yard free of new tents. Houses whose land already supports a manor also keep it. |
| [`hutFree3x3`](../../src/sim/pacing.ts#L65) | 7 | tiles | Free flat tiles needed in the 3×3 for a hut (house tile included). |
| [`cottageFree3x3`](../../src/sim/pacing.ts#L67) | 9 | tiles | Whole 3×3 free and flat for a cottage. |
| [`manorFree5x5`](../../src/sim/pacing.ts#L69) | 24 | tiles | Cottage 3×3 plus this many free tiles in the 5×5 for a manor. |
| [`castleFree5x5`](../../src/sim/pacing.ts#L71) | 25 | tiles | Whole 5×5 free and flat for a castle. |
| [`upgradeTicks`](../../src/sim/pacing.ts#L76) | `[0, 0, 450, 900, 1800, 2400]` | ticks per level | Build time to reach level L from L−1: hut 45 s, cottage 1.5 min, manor 3 min, castle 4 min (9.25 min total). Woodland nearby speeds this up by up to 20% ([ecology](ecology.md)). |
| [`downgradeTicks`](../../src/sim/pacing.ts#L78) | 50 | ticks (5 s) | How long a house keeps a level its land no longer supports before dropping one level. |
| [`capacity`](../../src/sim/pacing.ts#L80) | `[0, 3, 5, 8, 12, 18]` | people | Population cap per level. |
| [`growthTicks`](../../src/sim/pacing.ts#L82) | `[0, 600, 500, 400, 320, 250]` | ticks per person | Time to grow one person at fertility 1.0: tent 60 s, hut 50 s, cottage 40 s, manor 32 s, castle 25 s. Moisture scales this by 0.85×..1.35× ([hydrology](hydrology.md)). |

## Mana

| Field | Value | Unit | Effect |
|---|---|---|---|
| [`manaPerPop`](../../src/sim/pacing.ts#L90) | 0.0012 | mana per tick per person | 10 housed people give 0.012/tick = 0.12 mana/s. |
| [`manaPerWalker`](../../src/sim/pacing.ts#L92) | 0.0002 | mana per tick per strength | Walkers produce little. |
| [`maxMana`](../../src/sim/pacing.ts#L94) | 500 | mana | Hard cap per tribe. |

Power costs are separate: [`POWER_COST`](../../src/sim/powers.ts#L8) in powers.ts (swamp 25, earthquake 60, flood 300).

## Rival AI

| Field | Value | Unit | Seconds | Effect |
|---|---|---|---|---|
| [`aiPeriod`](../../src/sim/pacing.ts#L101) | 75 | ticks | 7.5 s | `stepAI` runs when `tick % 75 === 0`. Exported as `AI_PERIOD`. |
| [`aiEditsPerStep`](../../src/sim/pacing.ts#L103) | 1 | actions | | Raise/lower actions per AI step. |
| [`aiPowerGraceTicks`](../../src/sim/pacing.ts#L105) | 12000 | ticks | 20 min | No AI powers before this (same as the attack grace period). |
| [`aiEarthquakeGraceTicks`](../../src/sim/pacing.ts#L107) | 15000 | ticks | 25 min | No AI Earthquake before this (Swamp only). |
| [`aiPowerPeriodTicks`](../../src/sim/pacing.ts#L109) | 1800 | ticks | 3 min | After the grace period, the AI considers a power only on ticks where `(tick − grace) % 1800 === 0`. |
| [`aiPowerChance`](../../src/sim/pacing.ts#L111) | 0.4 | probability | | Chance it casts on such a tick. |
| [`aiManaSpareFactor`](../../src/sim/pacing.ts#L113) | 2.5 | × cost | | It casts only with at least 2.5× the power's cost in mana. |
| [`aiBigYardAfterTick`](../../src/sim/pacing.ts#L115) | 5400 | ticks | 9 min | From then on it flattens the 5×5 around its cottages (radius 2 instead of 1). |
| [`aiAttackGraceTicks`](../../src/sim/pacing.ts#L121) | 12000 | ticks | 20 min | Grace period: no attack wave before this tick unless the player provoked the rival (see [AI](ai.md#grace-period-and-provocation)). |
| [`aiProvokeRadius`](../../src/sim/pacing.ts#L123) | 6 | tiles (Chebyshev) | | A player Earthquake or Swamp aimed this close to a rival house provokes. Flood always does. |
| [`aiAttackMinWalkers`](../../src/sim/pacing.ts#L125) | 10 | walkers | | A wave needs at least this many rival walkers out. |
| [`aiAttackStrengthRatio`](../../src/sim/pacing.ts#L127) | 1.2 | × player population | | A wave needs rival population ≥ 1.2 × the player's (dominance ≥ 1). |
| [`aiMaxDominance`](../../src/sim/pacing.ts#L132) | 3 | | | Cap on dominance = (population ratio) / `aiAttackStrengthRatio`. |
| [`aiRetreatWalkers`](../../src/sim/pacing.ts#L134) | 4 | walkers | | A wave ends at or below this many raiders (checked from 150 ticks after launch). |
| [`aiWaveMaxTicks`](../../src/sim/pacing.ts#L136) | 600 | ticks | 1 min | A wave ends after `600 × dominance` ticks (1 to 3 min). |
| [`aiWaveMaxRaiders`](../../src/sim/pacing.ts#L141) | 12 | walkers | | Most raiders in one rival wave under `attack` (replaces `musterMaxWalkers` for partial-wave tribes). Non-raiders ignore the attack banner and keep settling at home. |
| [`aiWaveCooldownTicks`](../../src/sim/pacing.ts#L143) | 3000 | ticks | 5 min | No new wave for `3000 / dominance` ticks after one ends (5 min down to 1 min 40 s). |

Note on alignment: `aiMayCastPower` is true only on ticks 12000, 13800, 15600, ... but `stepAI` runs only on multiples of 75.
12000 and 1800 are both multiples of 75, so the two line up. If you change `aiPeriod`, keep
`aiPowerGraceTicks` and `aiPowerPeriodTicks` multiples of it, or the AI never casts.

## Other exports

- [`MAX_HOUSE_LEVEL`](../../src/sim/pacing.ts#L147) = [`HOUSE_LEVELS`](../../src/sim/types.ts#L31) = 5. Arrays `upgradeTicks`, `capacity` and `growthTicks`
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
waves, wave length and cooldown, banners on land, capture needing a siege, and the default game (main.ts seeds) where a
passive player is not attacked during the grace period and is still alive at 30 min.

### Measured pacing, default game

Default seeds (terrain 1, world 1, tick rng `mulberry32(12345)`), measured headless over 60 game minutes:

| Player | Before (7 min grace, everyone attacks) | After |
|---|---|---|
| Passive (no input) | first wave 8.1 min, eliminated at tick 6250 (10 min 25 s) | first wave 20.5 min, 7 waves, eliminated at tick 31480 (52 min 28 s) |
| Active builder (flattens around its houses) | | never attacked in 60 min; the rival never reaches 1.2× its population |
| Weak (raises bumps around its own houses) | | first wave 20 min, eliminated at tick 24800 (41 min 20 s) |

On seeds (2, 7), (42, 3) and (3, 5) the passive player is attacked at most once in 60 min and survives. Weak
players lose there between 25 and 36 min, except on (42, 3), where they survive 60 min.

Changing mana, growth or upgrade numbers can break these. Run `pnpm test` after every change.
