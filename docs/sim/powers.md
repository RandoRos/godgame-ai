# Powers (`src/sim/powers.ts`)

**Purpose.** The divine powers Swamp, Earthquake and Flood. They run only from the action queue inside `tickWorld`.

## Constants

| Symbol | Value | Effect |
|---|---|---|
| [`POWER_COST`](../../src/sim/powers.ts#L8) | `{ swamp: 25, earthquake: 60, flood: 300 }` | Mana deducted on a successful cast. |
| [`EARTHQUAKE_RADIUS`](../../src/sim/powers.ts#L15) | 4 | Vertices within this distance of the target are shaken. |
| [`EARTHQUAKE_CHANCE`](../../src/sim/powers.ts#L17) | 0.35 | Per vertex: raise with 0.35, lower with 0.35, else untouched. |
| [`SWAMP_RADIUS`](../../src/sim/powers.ts#L19) | 2 | Tiles whose centre is within this distance can become swamp. |
| [`SWAMP_TILES`](../../src/sim/powers.ts#L21) | 4 | Maximum swamp tiles per cast. |

`PowerId` is `'earthquake' | 'swamp' | 'flood'` ([`PowerId`](../../src/sim/types.ts#L41)).

## Functions

| Symbol | Signature | Notes |
|---|---|---|
| [`canCast`](../../src/sim/powers.ts#L27) | `(world, tribe, power, x, z) => boolean` | Valid tribe, known power, finite target within `0..size` (inclusive), enough mana. |
| [`castPower`](../../src/sim/powers.ts#L41) | `(world, tribe, power, x, z, rng) => boolean` | Validates, applies, deducts mana and emits `powerCast` on success. Returns false and changes nothing otherwise. |

## What each power does

- **Earthquake.** Every vertex within `EARTHQUAKE_RADIUS` of `(x, z)`, in row-major order, rolls the rng once:
  `< 0.35` raise, `< 0.7` lower, else nothing. Edits go through `terrain.raise/lower`, so the step rule holds.
  Always succeeds once `canCast` passes.
- **Swamp.** Candidates are flat tiles without swamp or house whose centre lies within `SWAMP_RADIUS`.
  Up to `SWAMP_TILES` are picked with the rng and pushed to `world.swamps` owned by the caster
  (`swampCreated` per tile). Fails if there are no candidates. Enemy walkers that step on a swamp die and consume it
  ([people](people-and-houses.md)); the owner's walkers avoid their own swamps.
- **Flood.** Global: every vertex above `WATER_LEVEL` drops by exactly 1 (land moves down instead of the sea rising,
  because `WATER_LEVEL` is a constant). Target coordinates only need to pass validation. Fails if there is no land.
  Houses whose tile becomes non-flat or water are destroyed on the next `stepPeople`.

## How it connects

- Player: power bar buttons and hotkeys `3`/`4`/`5` select a power ([power bar](../ui/power-bar.md)); a left click casts it
  through `queueAction`. The UI checks affordability first, but the sim re-checks with `canCast`.
- AI: casts Earthquake or Swamp, never Flood ([rival AI](ai.md)).
- Render: `powerCast` events trigger effects and, for Earthquake and Flood, a terrain rebuild.
  The brush ring radius uses `SWAMP_RADIUS` and `EARTHQUAKE_RADIUS`; flood uses a fixed 3 ([brush](../ui/brush.md)).

## What to change

| Goal | Where | Caveat |
|---|---|---|
| Costs | `POWER_COST` | Also shown in the power bar (`main.ts` reads `POWER_COST`). `tests/pacing.test.ts` checks when Swamp/Earthquake/Flood become affordable; AI tests use `POWER_COST × AI_MANA_SPARE_FACTOR`. |
| Earthquake size/strength | `EARTHQUAKE_RADIUS`, `EARTHQUAKE_CHANCE` | `tests/powers.test.ts`. |
| Swamp size | `SWAMP_RADIUS`, `SWAMP_TILES` | Brush ring follows `SWAMP_RADIUS` automatically. |
| New power | `PowerId` (contract), `POWER_COST`, a `case` in `castPower`, a power bar entry in `main.ts`, an icon in `src/ui/icons.ts`, alert label in `alerts.ts`. | |
