# Rivers, lakes and waterfalls (`rivers.ts`, `freshwater.ts`, `freshwaterField.ts`, `riverProps.ts`)

**Purpose.** Draw the sim's freshwater ([hydrology](../sim/hydrology.md)): great rivers, streams, lakes, waterfalls and
delta mouths. The water is one continuous surface lit like the sea. Waterfalls add veil sheets, churn, mist and rocks,
and riverside landmarks come from the prop kit.

## Files

| File | Owns |
|---|---|
| [`freshwater.ts`](../../src/render/freshwater.ts) | [`createFreshwater`](../../src/render/freshwater.ts#L49): the shared TSL water material (rivers, lakes, ponds, veils). |
| [`freshwaterField.ts`](../../src/render/freshwaterField.ts) | Pure helpers: the per-tile field, bank tiles, channel lift, surface grid, estuary mask, sandbars, terrain splat. No three.js. |
| [`rivers.ts`](../../src/render/rivers.ts) | [`createRiverLayer`](../../src/render/rivers.ts#L264): builds the meshes and places props on hydrology changes. |
| [`riverProps.ts`](../../src/render/riverProps.ts) | Landmark and rock geometry, drawn by one `BatchedMesh` and two `InstancedMesh`es. |
| [`freshwaterFixture.ts`](../../src/render/freshwaterFixture.ts) | A hand-built 64×64 test map with every feature, for the preview and tests. |

## Field: what water sits where

[`buildFreshField`](../../src/render/freshwaterField.ts#L88) turns `ecology.waterSurface`, `flow` and `flowDir` into a
[`FreshField`](../../src/render/freshwaterField.ts#L11): surface height per tile (NaN where dry), still-water tiles (`pool`),
wetted bank tiles (`bank`) and a render `lift`.

- **Bank tiles.** The sim gives the wetted banks of a wide river `RIVER_BANK_FLOW_SHARE` of their channel's flow and points
  their `flowDir` sideways into it. [`bankTiles`](../../src/render/freshwaterField.ts#L59) detects them by rule: flowing, no
  inflow, not a spring, flow equals `flow[target] × RIVER_BANK_FLOW_SHARE` (1e-4 relative) and the same surface as the target.
  Bank tiles take the channel's level and never seed flow directions or ribbons, so they don't draw as sideways streams.
- **Lift.** The sim fills a channel to its tile's mean ground, which reads as a milky film. Flowing tiles are lifted by
  [`riverLift`](../../src/render/freshwaterField.ts#L51)`(flow) = min(0.28, 0.1 + 0.03 × max(0, flow − 1))`. The lift never
  rises downstream, is capped by neighbouring still water and fades to 0 within 0.6 of `SEA_Y`.
- **Width.** [`riverHalfWidth`](../../src/render/freshwaterField.ts#L194)`(flow) = riverWidth(max(1, flow)) / 2`, from the sim's
  `riverWidth` (stream 0.6 tiles, great river about 3.1, max 4).
- Without `waterSurface` (old saves, hand-built worlds) the field falls back to ground + `FALLBACK_LIFT` (0.07) ribbons.

## Surface grid

[`buildSurfaceGrid`](../../src/render/freshwaterField.ts#L457) builds one vertex grid (2 subdivisions per tile) over every wet
tile plus a one-tile shore ring. Rivers, lakes and their junctions share it, so tight meanders never fold. The terrain
hides the ring: the shoreline is where the flat surface meets the ground. The ring is pulled down by
`min(0.7, depth × 0.8 + lift × 1.2)` so lifted channels don't show a ledge.

Where water sits above a lower terrace, the grid follows the cliff face (like [`fallSurface`](../../src/render/freshwaterField.ts#L204))
and the per-vertex `fade` hides the film on the sides of a fall sheet and on perched rims (soft drop ramp, no blocky tile edges).
Each vertex carries steepness, lip and plunge churn, flow direction and speed, a still flag and an optical depth floor.

## Material (`createFreshwater`)

A `MeshBasicNodeMaterial` lit in the shader with the ocean's sun and sky uniforms, so both waters match. It compiles to WGSL and
GLSL. Inputs: `uv`, `aWater` (steep, foam, depth bias, fade) and `aInfo` (speed, kind 0 river / 1 lake / 2 veil, flow dir).

- **Depth** comes from the shared smoothed height texture (`uHeightTex`), so colour, clarity and shore foam follow the real ground.
- **Flow map**: two phases of the ripple and foam textures advected along the flow direction and cross-faded; lakes drift with the wind.
- **Lighting**: analytic sky reflection, bank occlusion (two steps along the reflected ray over the height field), GGX sun glints,
  Beer–Lambert body colour over the bed, caustics in the shallows.
- **White water**: fall-face streaks, rapids on fast reaches, chutes on sloped reaches, lip and plunge churn (`aWater.y`, reduced to
  25% on fall faces so cascades don't turn into a flat white sheet), shore foam, and an estuary churn band.
- **Veils** (kind 2): aerated curtains with gaps, fading at the sheet edges.
- **Estuary**: with a mask set (`setEstuaryMask`), freshwater fades out by the mask's sea share, broken by noise so mouths don't end
  on a straight seam. Without it, freshwater fades by height just above sea level.

Tuning knobs are listed in [tuning](../tuning.md#water-look).

## Meshes

| Name | What | Draws |
|---|---|---|
| `rivers` | Surface grid (measured water) or fallback ribbons, plus pool discs. | 1 |
| `river-falls` | Two layered veil sheets per fall, standing off the face, and a flat plunge-pool churn ring at the base. Same material, kind 2. | 1 |
| `river-mist` | Rising soft quads at each fall base (spray). | 1 |
| `river-props` | `BatchedMesh` of shrines, bridges, watermills, boulders, reeds and lily pads. | 1 |
| `river-wheels` | `InstancedMesh` of spinning watermill wheels. | 1 |
| `river-rocks` | `InstancedMesh` of bank rocks (3 wet stones per instance, per-instance yaw, scale and squash). | 1 |

Every mesh stays within 7 vertex buffers ([`countVertexBuffers`](../../src/render/propsKit.ts#L137)); `tests/renderFreshwater.test.ts`
checks it on the fixture.

## Falls

A fall is detected along each traced chain where the surface steepness drops from above 0.45 to 0.32 or below. At each plunge
(above `SEA_Y − 0.1`, so the last cascade onto the beach counts):

- veil sheets over the steep samples,
- a mist cluster,
- a plunge ring: an 18-segment annulus flat at pool level, stretched 35% downstream, faded out where it would climb the face or a dry bank,
- two flanking boulders and up to 9 rocks round the pool rim (on the shore or just breaking the surface).

Lip churn sits on the 0.45 tiles above each fall, plunge churn decays over about 0.55 tiles below it.

## Estuary

[`openSeaTiles`](../../src/render/freshwaterField.ts#L217) flood-fills sea-level tiles from the map edge, so inland sea-level
valleys don't count as sea. [`estuaryMask`](../../src/render/freshwaterField.ts#L257) writes an RG half-float texture, one texel
per tile: R = fresh share (ramps over [`ESTUARY_TILES`](../../src/render/freshwaterField.ts#L248) = 2.5 tiles), G = sea share.
`rivers.ts` uploads it and hands it to the ocean through the `estuary` option; the ocean multiplies its alpha by `1 − R`
([ocean](ocean.md#estuary-blend)). Between braided mouths, dry tiles near the sea with fresh water on both sides become sandbars.

## Dressing (`rebuild`)

Traced from each spring along `flowDir` (chains stop when they merge into an existing trunk):

| Kind | Where |
|---|---|
| `shrine` | At each springhead. |
| `boulder` | Flanking plunge pools, and breaking the surface in rapids. |
| bank rocks | Both banks along steep reaches (steepness > 0.06) and for 1.6 tiles below a fall, at 0.95..1.45 × half-width; one per 0.3-tile cell, never inside a landmark. |
| `bridge` | Where a road tile (`roads` wear) crosses a calm river tile; spaced apart. |
| `watermill` | Next to a flowing river when a level 2+ house is nearby; on a dry bank tile without a house. Its wheel spins. |
| `reeds`, `lilies` | Calm plateau meanders, river pools, and estuary sandbars. |

Capacities: [`MAX_RIVER_PROPS`](../../src/render/riverProps.ts#L268) = 512, `MAX_WHEELS` = 32,
[`MAX_BANK_ROCKS`](../../src/render/riverProps.ts#L270) = 768.

## Rebuilds

`update(world, time)` rebuilds in two cases:

- **Hydrology**: `ecology.hydroVersion` or the map size changed. Rebuilds at once and recomputes
  [`riverReach`](../../src/render/rivers.ts#L52) (tiles within `BRIDGE_REACH` = 2, `BLOCK_REACH` = 3 and `MILL_REACH` = 5 of a flowing tile).
- **Detail**: [`riverDetailKey`](../../src/render/rivers.ts#L82) changed. It hashes road wear bands (≥ 40, ≥ 50) on tiles near rivers
  (bridges), level 2+ houses within `MILL_REACH` (watermills) and any house within `BLOCK_REACH`. These rebuilds are rate-limited
  to one per `RIVER_DETAIL_INTERVAL` = 1 s.

`version` bumps on every rebuild (river props cast shadows, so the world view uses it to invalidate the shadow cache);
`renderStats().riverRebuilds` reports it. `animate(time)` advances the shader time and spins waterwheels every frame.

Tests: `tests/renderFreshwater.test.ts`, `tests/renderPerf.test.ts` "river rebuild gating".

## Fixture and preview

`preview.html?view=river&shot=wide|falls|lake|meander|delta` renders [`createRiverFixture`](../../src/render/freshwaterFixture.ts#L144)
with a framed camera per shot (other camera params override; add `sunT=20` for a fixed sun). The fixture has a spring, a
tiered cascade, a lake, a meander and a braided delta.

## What to change

| Goal | Where |
|---|---|
| Water colour, clarity, foam | `shallowC` / `midC` / `deepC`, `uAbsorb` and the white-water terms in `freshwater.ts` (see [tuning](../tuning.md#water-look)). |
| Channel depth look | `riverLift` in freshwaterField.ts. |
| Channel width | The sim's `riverWidth`; the renderer follows it through `riverHalfWidth`. |
| Estuary blend length | `ESTUARY_TILES`. |
| Falls dressing | `emitVeils`, `emitPlungeRing`, `addMistCluster` and the plunge block in `rebuild` (rivers.ts). |
| Rock density | The bank-rock block in `rebuild` (hash threshold 0.6, cell size 0.3) and `makeBankRockGeo` in riverProps.ts. |
| Where rivers are | The sim: [hydrology](../sim/hydrology.md). |
