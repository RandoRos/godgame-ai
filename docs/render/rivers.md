# Rivers and riverside props (`rivers.ts`, `riverProps.ts`)

**Purpose.** Draw the sim's rivers ([hydrology](../sim/hydrology.md)) as flowing water ribbons with waterfalls, plunge
pools and mist, plus riverside landmarks built from the prop kit.

## `createRiverLayer(scene)` → [`RiverLayer`](../../src/render/rivers.ts#L16)

[`createRiverLayer`](../../src/render/rivers.ts#L125) creates:

- `rivers` mesh: ribbons with a TSL shader. Per-vertex attributes `aSteep` (waterfall-ness), `aFlow` (discharge) and
  `aPool` (1 on spring and plunge pools). Flow speed is `1.1 + 2.8 × aSteep + clamp(0.22 × aFlow, 0, 0.7)`.
  Colours shade from shallow `(0.24, 0.74, 0.72)` through mid `(0.11, 0.54, 0.59)` to deep `(0.055, 0.36, 0.49)` across the
  channel, with caustics, white-water strands on steep sections and animated foam rings on pools.
- `river-mist` mesh: three crossed soft quads at each waterfall base.
- A river props layer (`river-props`, a `BatchedMesh`) from [`createRiverPropsLayer`](../../src/render/riverProps.ts#L247).

`update(world, time)` rebuilds only when `ecology.hydroVersion`, `ecology.ecoVersion`, the house count or the map size
changed. `animate(time)` advances the shader time and spins waterwheels every frame.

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
