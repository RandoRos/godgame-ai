# Rivers and riverside props (`rivers.ts`, `riverProps.ts`)

**Purpose.** Draw the sim's rivers ([hydrology](../sim/hydrology.md)) as flowing water ribbons with waterfalls, plunge
pools and mist, plus riverside landmarks built from the prop kit.

## `createRiverLayer(scene)` → [`RiverLayer`](../../src/render/rivers.ts#L16)

[`createRiverLayer`](../../src/render/rivers.ts#L201) creates:

- `rivers` mesh: ribbons with a TSL shader. Per-vertex attributes `aSteep` (waterfall-ness), `aFlow` (discharge) and
  `aPool` (1 on spring and plunge pools). Flow speed is `1.1 + 2.8 × aSteep + clamp(0.22 × aFlow, 0, 0.7)`.
  Colours shade from shallow `(0.24, 0.74, 0.72)` through mid `(0.11, 0.54, 0.59)` to deep `(0.055, 0.36, 0.49)` across the
  channel, with caustics, white-water strands on steep sections and animated foam rings on pools.
- `river-mist` mesh: three crossed soft quads at each waterfall base.
- A river props layer (`river-props`, a `BatchedMesh`) from [`createRiverPropsLayer`](../../src/render/riverProps.ts#L247).

`update(world, time)` rebuilds in two cases:

- **Hydrology**: `ecology.hydroVersion` or the map size changed. Rebuilds at once and recomputes
  [`riverReach`](../../src/render/rivers.ts#L45) (tiles within [`BRIDGE_REACH`](../../src/render/rivers.ts#L32) = 2,
  [`BLOCK_REACH`](../../src/render/rivers.ts#L30) = 3 and [`MILL_REACH`](../../src/render/rivers.ts#L28) = 5 of a flowing tile).
- **Detail**: [`riverDetailKey`](../../src/render/rivers.ts#L75) changed. It hashes road wear bands (≥ 40, ≥ 50) on tiles near rivers
  (bridges), level 2+ houses within `MILL_REACH` (position, tribe; watermills) and any house within `BLOCK_REACH` (blocks a mill
  spot). These rebuilds are rate-limited to one per [`RIVER_DETAIL_INTERVAL`](../../src/render/rivers.ts#L37) = 1 s.

Forest growth, roads away from water and house upgrades beyond level 2 no longer rebuild rivers. The key reads `ecology.roads`
directly every frame, so it does not wait for `ecoVersion`. `version` bumps on every rebuild (river props cast shadows, so the
world view uses it to invalidate the shadow cache); `renderStats().riverRebuilds` reports it.
`animate(time)` advances the shader time and spins waterwheels every frame.

Tests: `tests/renderPerf.test.ts` "river rebuild gating".

## What `rebuild` places

Traced from each spring along `flowDir` (chains stop when they merge into an existing trunk):

| Kind ([`RiverPropKind`](../../src/render/riverProps.ts#L211)) | Where |
|---|---|
| `shrine` | At each springhead. |
| `boulder` | Flanking waterfall plunge pools. |
| `bridge` | Where a road tile (`roads` wear) crosses a calm river tile; spaced apart. |
| `watermill` | Next to a flowing river when a level 2+ house is nearby; on a dry bank tile without a house. Its wheel spins. |
| `reeds`, `lilies` | Calm plateau meanders, river pools, and estuary sandbars. |

At sea outlets the river splits into two braided branches with a reed sandbar. Closed highland basins become ponds.
Capacities: [`MAX_RIVER_PROPS`](../../src/render/riverProps.ts#L239) = 512, [`MAX_WHEELS`](../../src/render/riverProps.ts#L240) = 32.

The exact spacing rules are inline in `rebuild` (lines around the `04a` / `04b` comments); I did not tabulate every constant.

## What to change

| Goal | Where |
|---|---|
| River colour or flow speed | `riverShade` in rivers.ts. |
| Channel width | Width logic near the `ACROSS` constant in `rebuild`. |
| Prop look | Geometry builders at the top of riverProps.ts (`makeSpringShrineGeo`, ...). |
| Where rivers are | The sim: [hydrology](../sim/hydrology.md). |
