# Powers (`src/sim/powers.ts`, `src/sim/tsunami.ts`)

**Purpose.** The divine powers Swamp, Earthquake and Tsunami. They run only from the action queue inside `tickWorld`;
a Tsunami then travels for a few seconds and is advanced by `tickWorld` (`stepTsunamis`).

## Constants

| Symbol | Value | Effect |
|---|---|---|
| [`POWER_COST`](../../src/sim/powers.ts#L12) | `{ swamp: 25, earthquake: 60, tsunami: 300 }` | Mana deducted on a successful cast. |
| [`MAJOR_POWERS`](../../src/sim/powers.ts#L22) | `earthquake`, `tsunami` | Rival casts of these show a danger alert ([alerts](../ui/alerts.md)). New major powers (Volcano, Armageddon) opt in here. Swamp is minor: no alert. |
| [`EARTHQUAKE_RADIUS`](../../src/sim/powers.ts#L25) | 4 | Vertices within this distance of the target are shaken. |
| [`EARTHQUAKE_CHANCE`](../../src/sim/powers.ts#L27) | 0.35 | Per vertex: raise with 0.35, lower with 0.35, else untouched. |
| [`SWAMP_RADIUS`](../../src/sim/powers.ts#L29) | 2 | Tiles whose centre is within this distance can become swamp. |
| [`SWAMP_TILES`](../../src/sim/powers.ts#L31) | 4 | Maximum swamp tiles per cast. |
| [`QUAKE_CASUALTIES`](../../src/sim/powers.ts#L98) | from `PACING.quake*` | The `CasualtyParams` an Earthquake passes to `applyDisasterCasualties`. |
| [`TSUNAMI_CASUALTIES`](../../src/sim/tsunami.ts#L12) | from `PACING.tsunami*` | The `CasualtyParams` a Tsunami passes per hit batch (no level drop: the houses are destroyed). |

Earthquake tuning lives in [`PACING`](pacing.md#powers): `quakeEpicentreJitter`, `quakeCoreVertices` and `quakeCoreSteps` for the shaking and
`quakeWalkerHitChance`, `quakeWalkerLoss`, `quakeHouseLossShare`, `quakeHouseLevelDrop`, `quakeMaxKillShare` for the casualties.

Tsunami tuning is `PACING.tsunami*` ([pacing](pacing.md#powers)).

`PowerId` is `'earthquake' | 'swamp' | 'tsunami'` ([`PowerId`](../../src/sim/types.ts#L66)).

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`canCast`](../../src/sim/powers.ts#L48) | `(world, tribe, power, x, z) => boolean` | Valid tribe, known power, finite target within `0..size` (inclusive), enough mana, and the power's cooldown is over. |
| [`powerCooldownLeft`](../../src/sim/powers.ts#L38) | `(world, tribe, power) => number` | Ticks until `tribe` can cast `power` again; 0 = ready. A successful cast sets `world.powerReadyAt[tribe][power] = tick + PACING.powerCooldownTicks[power]` (Earthquake 600 = 1 game minute, both tribes). |
| [`castPower`](../../src/sim/powers.ts#L64) | `(world, tribe, power, x, z, rng) => boolean` | Validates, applies, deducts mana and emits `powerCast` on success. Returns false and changes nothing otherwise. |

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
- **Tsunami** (#44). A wave from the open sea runs inland from a coastal target. It fails (no cost, no event) when
  [`predictTsunami`](#tsunami) has no plan, e.g. for an inland target. See [Tsunami](#tsunami) below.

## Tsunami

[`src/sim/tsunami.ts`](../../src/sim/tsunami.ts). Terrain is never changed, so a Tsunami leaves no repair jobs.

| Symbol | Signature | Notes |
|---|---|---|
| [`predictTsunami`](../../src/sim/tsunami.ts#L87) | `(world, x, z, sea?) => TsunamiPlan \| null` | Pure (no rng, no mutation). The cast, the rival AI, `powerProvokes` and the brush preview all call it, so the preview is exactly what the cast does. |
| [`openSeaMask`](../../src/sim/tsunami.ts#L40) | `(terrain) => Uint8Array` | Water tiles (`isWaterTile`) connected to the map border, row-major (1 = sea). Pass it as `sea` to reuse it across many predictions. |
| [`castTsunami`](../../src/sim/tsunami.ts#L166) | `(world, tribe, x, z) => boolean` | Called by `castPower` after the mana check. Pushes a `Tsunami` to `world.tsunamis` and emits `tsunamiIncoming`. |
| [`stepTsunamis`](../../src/sim/tsunami.ts#L190) | `(world, rng) => void` | Called by `tickWorld` right after the action queue. |

`TsunamiPlan` = `{ x, z, originX, originZ, dirX, dirZ, tiles: { x, z, d }[] }`: tiles are land only, sorted by `d`, then
row-major. `d` is the distance the wave ran inland, in tiles (0 = first land tile).

**Prediction.**
1. *Direction.* In the circle of radius `tsunamiCoastRadius` (4) around the target, the wave runs from the centroid of the
   open-sea tiles toward the centroid of the other tiles. No sea or no land in the circle: no plan (not a coastal target).
2. *Band.* Tiles whose centre lies within `tsunamiHalfWidth` (7) of the line through the target along that direction,
   about 14 tiles wide, and at most 1 tile behind the sea centroid.
3. *Reach.* A shortest-path search from the open-sea tiles in the band within `max(tsunamiCoastRadius, tsunamiHalfWidth) + 1`
   (8) tiles of the target, so the band's edges start at the coast like its centre: 8 neighbours, diagonal steps cost
   √2, no squeezing between two blocked orthogonal tiles. Stepping from the sea onto land costs 0, every other step 1,
   times `tsunamiRiverCost` (0.7) onto a river or lake tile, so rivers carry the wave about 11 tiles instead of 8. Only
   tiles whose highest corner is at most `WATER_LEVEL + tsunamiMaxHeight` (2) are entered, so plateaus stop the wave and
   low land behind a full-width wall is spared; the wave flows around a small hill. Land tiles with `d < tsunamiReach` (8)
   are hit. No land tile: no plan.
4. *Origin.* `origin` = sea centroid − direction × `tsunamiOffshore` (8): where the wave rises at sea, for the renderer.

**Travel and impact.** The cast creates a [`Tsunami`](../../src/sim/types.ts#L83) in `world.tsunamis` (read-only outside
the sim):

| Field | Meaning |
|---|---|
| `id`, `tribe`, `x`, `z` | Wave id (same as in its events), caster, target. |
| `originX`, `originZ`, `dirX`, `dirZ` | Where it rises at sea, and its unit direction inland. |
| `castTick`, `landfallTick`, `endTick`, `recedeTick` | Cast; first land (`castTick + tsunamiTravelTicks`, 30 = 3 s); last tile; drained and removed (`endTick + tsunamiRecedeTicks`, 40). |
| `phase` | `'incoming'` until landfall, `'landed'` while tiles are hit, `'receding'` after the last tile. |
| `tiles` | `{ x, z, d, tick }[]` in hit order: `tick = landfallTick + round(d × tsunamiTicksPerTile)` (3 per tile). |
| `next`, `hitWalkers` | Sim bookkeeping: next tile index, walkers already hit. |
| `killed`, `housesDestroyed` | Running totals per tribe. |

Each tick, `stepTsunamis` emits `tsunamiHit` at landfall, then hits together every tile whose `tick` has come:
1. People on those tiles die: `applyDisasterCasualties` with `TSUNAMI_CASUALTIES`, intensity `1 − d / tsunamiReach`
   (1 at the coast). A walker is hit at most once per wave. `tsunamiMaxKillShare` is 1 (no cap per batch). Walkers: hit
   chance 85% to 100%, and a hit walker drowns outright (`tsunamiWalkerLoss` = `maxStrength`, cause `tsunami`). Houses
   lose 75% to 95% of their people, keeping at least one. About 85% of the people in the path die (20-seed test, range
   about 80–92%); the survivors are mostly in the far half of the reach.
2. Every house on those tiles is destroyed ([`destroyHouse`](../../src/sim/people.ts#L326)): `houseDestroyed`, and its
   survivors walk out on the nearest land tile (as when a tile tilts). They are not hit again by the same wave.

After the last tile: `tsunamiEnded` with the wave's totals; the wave stays in `world.tsunamis` in phase `'receding'` until
`recedeTick`. Both tribes are hit, the caster's people too.

## Earthquake casualties

[`applyDisasterCasualties`](../../src/sim/disasters.ts#L36)`(world, cx, cz, intensity, params, rng) => [killed0, killed1]`
in `src/sim/disasters.ts` is shared with the Tsunami ([#44](https://github.com/RandoRos/godgame-ai/issues/44)), which passes its
own area and [`CasualtyParams`](../../src/sim/disasters.ts#L7), plus a `spare` set of walker ids it has already hit. `intensity(x, z)` is 1 at the centre, 0 at the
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
- AI: casts Tsunami at coastal player villages (`tsunamiTarget`), else Earthquake or Swamp ([rival AI](ai.md)); Earthquakes
  at least `aiEarthquakeCooldownTicks` (3 min) apart. A player Tsunami provokes the rival when it is aimed within
  `aiProvokeRadius` of a rival house or its path reaches one (`powerProvokes`). It repairs damage to its own land ([repair jobs](ai.md#repair-jobs)).
- Events: `walkerDied` (cause `quake` or `tsunami`), `houseDamaged`, `houseDowngraded`, `houseDestroyed` and
  `disasterCasualties` let render and the alert feed show losses; `tsunamiIncoming`, `tsunamiHit` and `tsunamiEnded`
  mark the wave's cast, landfall and end. Rival major powers raise danger alerts ([alerts](../ui/alerts.md)); house damage on a tick with
  `disasterCasualties` is not reported as "Your house is under attack!".
- Render: `powerCast` events trigger effects and, for Earthquake, a terrain rebuild. The Tsunami wave is drawn from
  `world.tsunamis` by the [Tsunami layer](../render/effects.md#tsunami-layer-tsunamifxts). The brush ring radius uses `SWAMP_RADIUS` and `EARTHQUAKE_RADIUS`;
  Tsunami previews the predicted wave ([brush](../ui/brush.md)).

## What to change

| Goal | Where | Caveat |
|---|---|---|
| Costs | `POWER_COST` | Also shown in the power bar (`main.ts` reads `POWER_COST`). `tests/pacing.test.ts` checks when Swamp/Earthquake/Tsunami become affordable; AI tests use `POWER_COST × AI_MANA_SPARE_FACTOR`. |
| Earthquake size/strength | `EARTHQUAKE_RADIUS`, `EARTHQUAKE_CHANCE`, `PACING.quakeEpicentreJitter`, `quakeCoreVertices`, `quakeCoreSteps` | `tests/powers.test.ts`, `tests/earthquake.test.ts`. |
| Earthquake casualties | `PACING.quakeMaxKillShare`, `quakeHouseLossShare`, `quakeHouseLevelDrop`, `quakeWalkerHitChance`, `quakeWalkerLoss` | Stronger quakes make the rival harder; check `BALANCE_REPORT=60` ([pacing](pacing.md#measured-pacing-default-game)). `tests/earthquake.test.ts`. |
| Swamp size | `SWAMP_RADIUS`, `SWAMP_TILES` | Brush ring follows `SWAMP_RADIUS` automatically. |
| Tsunami size, speed, strength | `PACING.tsunami*`, `aiTsunamiMinHouses` | The preview follows automatically (it calls `predictTsunami`). Check `BALANCE_REPORT=60`. `tests/tsunami.test.ts`. |
| New power | `PowerId` (contract), `POWER_COST`, a `case` in `castPower`, a power bar entry in `main.ts`, an icon in `src/ui/icons.ts`, a label in `POWER_LABEL` (`src/ui/alertsLogic.ts`); add it to `MAJOR_POWERS` if it should alert. | |
