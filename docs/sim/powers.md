# Powers (`src/sim/powers.ts`)

**Purpose.** The divine powers Swamp, Earthquake and Flood. They run only from the action queue inside `tickWorld`.

## Constants

| Symbol | Value | Effect |
|---|---|---|
| [`POWER_COST`](../../src/sim/powers.ts#L11) | `{ swamp: 25, earthquake: 60, flood: 300 }` | Mana deducted on a successful cast. |
| [`EARTHQUAKE_RADIUS`](../../src/sim/powers.ts#L18) | 4 | Vertices within this distance of the target are shaken. |
| [`EARTHQUAKE_CHANCE`](../../src/sim/powers.ts#L20) | 0.35 | Per vertex: raise with 0.35, lower with 0.35, else untouched. |
| [`SWAMP_RADIUS`](../../src/sim/powers.ts#L22) | 2 | Tiles whose centre is within this distance can become swamp. |
| [`SWAMP_TILES`](../../src/sim/powers.ts#L24) | 4 | Maximum swamp tiles per cast. |
| [`QUAKE_CASUALTIES`](../../src/sim/powers.ts#L90) | from `PACING.quake*` | The `CasualtyParams` an Earthquake passes to `applyDisasterCasualties`. |

Earthquake tuning lives in [`PACING`](pacing.md#powers): `quakeEpicentreJitter`, `quakeCoreVertices` and `quakeCoreSteps` for the shaking and
`quakeWalkerHitChance`, `quakeWalkerLoss`, `quakeHouseLossShare`, `quakeHouseLevelDrop`, `quakeMaxKillShare` for the casualties.

`PowerId` is `'earthquake' | 'swamp' | 'flood'` ([`PowerId`](../../src/sim/types.ts#L66)).

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`canCast`](../../src/sim/powers.ts#L41) | `(world, tribe, power, x, z) => boolean` | Valid tribe, known power, finite target within `0..size` (inclusive), enough mana, and the power's cooldown is over. |
| [`powerCooldownLeft`](../../src/sim/powers.ts#L31) | `(world, tribe, power) => number` | Ticks until `tribe` can cast `power` again; 0 = ready. A successful cast sets `world.powerReadyAt[tribe][power] = tick + PACING.powerCooldownTicks[power]` (Earthquake 600 = 1 game minute, both tribes). |
| [`castPower`](../../src/sim/powers.ts#L56) | `(world, tribe, power, x, z, rng) => boolean` | Validates, applies, deducts mana and emits `powerCast` on success. Returns false and changes nothing otherwise. |

## What each power does

- **Earthquake** (#99). Always succeeds once `canCast` passes. In order:
  1. The epicentre lands at a random point up to `quakeEpicentreJitter` (2.5) tiles from the aimed `(x, z)`, in a
     random direction, always inside the ring. The player can't place it exactly.
  2. Every vertex within `EARTHQUAKE_RADIUS` (4) of `(x, z)`, in row-major order, rolls the rng once: `< 0.35` raise 1,
     `< 0.7` lower 1, else nothing. Then the `quakeCoreVertices` (1-2) vertices nearest the epicentre are lowered to
     `quakeCoreSteps` (2) below their starting height: a small crack, and the only place that moves 2. Edits go through
     `terrain.raise/lower`, so the step rule (and its propagation) holds; the crack's neighbours can follow by 1.
  3. Tiles that were flat before and no longer are become [repair jobs](ai.md#repair-jobs) for every tribe with a house
     within 2 tiles of one of them ([`recordRepairJobs`](../../src/sim/repair.ts#L28)).
  4. People in the ring die, most near the epicentre ([casualties](#earthquake-casualties) below). Houses whose tile tilted are destroyed on the
     next `stepPeople` and release all their survivors ([people](people-and-houses.md#steppeopleworld-rng-in-order)).
- **Swamp.** Candidates are flat tiles without swamp or house whose centre lies within `SWAMP_RADIUS`.
  Up to `SWAMP_TILES` are picked with the rng and pushed to `world.swamps` owned by the caster
  (`swampCreated` per tile). Fails if there are no candidates. Enemy walkers that step on a swamp die and consume it
  ([people](people-and-houses.md)); the owner's walkers avoid their own swamps.
- **Flood.** Global: every vertex above `WATER_LEVEL` drops by exactly 1 (land moves down instead of the sea rising,
  because `WATER_LEVEL` is a constant). Target coordinates only need to pass validation. Fails if there is no land.
  Houses whose tile becomes non-flat or water are destroyed on the next `stepPeople`. Flat tiles in each house's 3×3
  that go under or tilt become [repair jobs](ai.md#repair-jobs).

## Earthquake casualties

[`applyDisasterCasualties`](../../src/sim/disasters.ts#L35)`(world, cx, cz, intensity, params, rng) => [killed0, killed1]`
in `src/sim/disasters.ts` is shared with future disasters (Tsunami, [#44](https://github.com/RandoRos/godgame-ai/issues/44),
can pass its own area and [`CasualtyParams`](../../src/sim/disasters.ts#L7)). `intensity(x, z)` is 1 at the centre, 0 at the
edge and negative outside; for the quake it is `1 − distance / EARTHQUAKE_RADIUS`. Pairs in the params are
[at the edge, at the centre], linear in between.

- **Cap.** At most `quakeMaxKillShare` (30%, rounded down) of the people in the area (house population plus walker
  strength) die per quake. Victims are visited by intensity, centre first, so when the cap runs out the edge is spared.
- **Walkers.** Each rolls once: hit with `quakeWalkerHitChance` (10% at the edge to 50% at the epicentre), then loses
  `quakeWalkerLoss` (1 to 3, uniform) strength. A walker at 0 dies (`walkerDied`, cause `quake`).
- **Houses** (no rng). Every house in the area loses `round(population × quakeHouseLossShare)` (20% at the edge to 40%
  at the epicentre) and keeps at least one person (`houseDamaged`). A house whose tile is still flat also drops
  `quakeHouseLevelDrop` (1) level, never below tent, and loses its build progress (`houseDowngraded`). A house on a tilted
  tile keeps its level; it is destroyed on the next tick and its survivors walk out.
- One `disasterCasualties` event (`cause: 'quake', x, z, killed: [player, rival]`) when anyone died.

Both tribes are hit: a quake on a border also hurts the caster's people.

## How it connects

- Player: power bar buttons and hotkeys `3`/`4`/`5` select a power ([power bar](../ui/power-bar.md)); a left click casts it
  through `queueAction`. The UI checks affordability first, but the sim re-checks with `canCast`.
- AI: casts Earthquake or Swamp, never Flood ([rival AI](ai.md)); Earthquakes at least `aiEarthquakeCooldownTicks` (3 min)
  apart. It repairs damage to its own land ([repair jobs](ai.md#repair-jobs)).
- Events: `walkerDied` (cause `quake`), `houseDamaged`, `houseDowngraded` and `disasterCasualties` let render and the alert
  feed show losses. At this commit the alert feed still reports a quake's `houseDamaged` on a player house as
  "Your house is under attack!" (a UI follow-up).
- Render: `powerCast` events trigger effects and, for Earthquake and Flood, a terrain rebuild.
  The brush ring radius uses `SWAMP_RADIUS` and `EARTHQUAKE_RADIUS`; flood uses a fixed 3 ([brush](../ui/brush.md)).

## What to change

| Goal | Where | Caveat |
|---|---|---|
| Costs | `POWER_COST` | Also shown in the power bar (`main.ts` reads `POWER_COST`). `tests/pacing.test.ts` checks when Swamp/Earthquake/Flood become affordable; AI tests use `POWER_COST × AI_MANA_SPARE_FACTOR`. |
| Earthquake size/strength | `EARTHQUAKE_RADIUS`, `EARTHQUAKE_CHANCE`, `PACING.quakeEpicentreJitter`, `quakeCoreVertices`, `quakeCoreSteps` | `tests/powers.test.ts`, `tests/earthquake.test.ts`. |
| Earthquake casualties | `PACING.quakeMaxKillShare`, `quakeHouseLossShare`, `quakeHouseLevelDrop`, `quakeWalkerHitChance`, `quakeWalkerLoss` | Stronger quakes make the rival harder; check `BALANCE_REPORT=60` ([pacing](pacing.md#measured-pacing-default-game)). `tests/earthquake.test.ts`. |
| Swamp size | `SWAMP_RADIUS`, `SWAMP_TILES` | Brush ring follows `SWAMP_RADIUS` automatically. |
| New power | `PowerId` (contract), `POWER_COST`, a `case` in `castPower`, a power bar entry in `main.ts`, an icon in `src/ui/icons.ts`, alert label in `alerts.ts`. | |
