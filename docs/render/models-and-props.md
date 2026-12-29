# Models, props, BatchedMesh and LOD (`models.ts`, `props.ts`, `propsKit.ts`)

All entity models are procedural: no model files. They are built from primitives with the `Kit` part merger and shaded
by one shared TSL entity material.

## Part kit and material: `propsKit.ts`

- [`Kit`](../../src/render/propsKit.ts#L160): add boxes, cylinders, prisms, logs and arbitrary geometries with a colour and a surface id;
  `build(scale, ao)` merges everything into one geometry and welds it with `mergeVertices` (indexed).
- Every Kit geometry has exactly four vertex attributes (four vertex buffers):
  - `position`, `normal`;
  - `color` vec4: rgb = albedo (sRGB hex converted to linear), a = walker limb pivot height (0 on rigid parts);
  - `aMat` vec4: x = surface id (`MAT`), y = packed flags, zw = pattern coordinates in world-sized units.

  The flags are [`packEntityFlags`](../../src/render/propsKit.ts#L102)`(tribe, swingSign)` = `(tribe ? 1 : 0) + 2 × (sign + 1)`:
  the tribe-tint bit (banners, roof trim, tunics) and the walker limb swing sign (−1, 0, 1).
  [`unpackEntityFlags`](../../src/render/propsKit.ts#L107) reverses it; the shader decodes the same way.
- [`MAT`](../../src/render/propsKit.ts#L33): surface ids `PLASTER 0, WOOD 1, STONE 2, SHINGLE 3, THATCH 4, GLASS 5, CLOTH 6, METAL 7, PLAIN 8,
  EMBER 9, PLANK 10, TILE 11, COBBLE 12, WATTLE 13, WOOL 14, SOIL 15`. Each selects a procedural pattern (stone courses, shingles,
  thatch, planks...) with bump and roughness in the shader.
- [`C`](../../src/render/propsKit.ts#L54): the sRGB colour palette.
- [`TRIBE_COLORS`](../../src/render/propsKit.ts#L782): blue `#2f6fe8` (tribe 0), red `#d8332c` (tribe 1).
- [`makeEntityMaterial`](../../src/render/propsKit.ts#L630)`(mode)`: `'instanced'` (houses, instanced props; tint from `instanceColor`),
  `'batched'` (BatchedMesh props; tint from `batchColor`), `'walker'` (walk cycle; tint from `aWalk.z`). A `MeshStandardNodeMaterial`
  (a `WalkerNodeMaterial` subclass for walkers), so lighting, shadows, fog and IBL apply. All three modes use the procedural pattern bump.
- Walker limb swing: `WalkerNodeMaterial` overrides `setupPosition` and rotates `positionLocal`, `normalLocal` and (when TRAA's
  velocity pass needs it) `positionPrevious` about the model's local X axis through `(0, pivot, 0)` by
  `sin(aWalk.x) × WALK_SWING × aWalk.y × swingSign`, **before** three applies the instance transform.
  [`WALK_SWING`](../../src/render/propsKit.ts#L113) = 0.75 rad. Rigid parts have sign 0, so the rotation is an exact identity there.
  [`walkerSwingLocal`](../../src/render/propsKit.ts#L120) is the CPU mirror used by tests.
- [`instanceOrigin()`](../../src/render/propsKit.ts#L621): a TSL node for the drawn instance's translation, read from column 3 of the
  object's `instanceMatrix` (same GPU buffer, one extra attribute location, no extra vertex buffer). `InstancedMesh` only.
  Vegetation uses it for per-plant sway phase.
- Shared builders: `gableRoof`, `windowAt`, `doorAt`, `barrel`, `woodpile`, `fence`, `crate`, `banner`, `flag`, `timberFrame`.

## Houses and walkers: `models.ts`

Every tier has a style per tribe: the player's village is thatched, timber-framed and plastered with slate-blue roofs and
blue banners; the rival's is stone with terracotta roofs and red banners.

| Symbol | Value | Meaning |
|---|---|---|
| [`TIER_SCALE`](../../src/render/models.ts#L25) | `[1.35, 1.5, 1.65, 1.55, 1.8]` | Design units to world tiles, per tier 1..5. |
| [`makeHouseGeometries`](../../src/render/models.ts#L442) | `(tribe) => BufferGeometry[5]` | Full-detail tiers. |
| [`makeHouseLodGeometries`](../../src/render/models.ts#L451) | `(tribe) => BufferGeometry[5]` | Simplified far silhouettes. |
| [`makeWalkerGeometry`](../../src/render/models.ts#L506) | `(variant, lo)` | Villager; 2 variants, each with a low-poly version. |
| [`houseYaw`](../../src/render/models.ts#L599) | `((id × 7) % 4) × 90°` | House rotation; props use the same frame. |
| [`houseBaseY`](../../src/render/models.ts#L604) | lowest rendered corner | So nothing floats on a tile that just stopped being flat. |
| [`HOUSE_LOD_DISTANCE`](../../src/render/models.ts#L614) | 40 | Houses switch to the far silhouette beyond this (and in reflections). |
| [`WALKER_LOD_DISTANCE`](../../src/render/models.ts#L610) | 18 | Low-poly villager beyond this. |
| [`WALKER_MAX_DISTANCE`](../../src/render/models.ts#L612) | 160 | Walkers not drawn beyond this. |

[`createEntityLayer`](../../src/render/models.ts#L616)`(scene, maxHouses, maxWalkers)` returns an [`EntityLayer`](../../src/render/models.ts#L573):
ten house layers (5 tiers × 2 tribes, 32-tile chunks), two walker layers (16-tile chunks, no shadows, dynamic, `color: false`,
per-instance `aWalk` vec4 = `[phase, amount, tribe, 0]`), plus the props layer. Houses refill only when houses or terrain change; walkers every frame. `setForceLod(true)` forces far house
geometry for the reflection pass. `setProps(on)` toggles settlement props.

## WebGPU vertex-buffer budget

WebGPU allows 8 vertex buffers per render pipeline ([`WEBGPU_MAX_VERTEX_BUFFERS`](../../src/render/propsKit.ts#L128)).
[`countVertexBuffers`](../../src/render/propsKit.ts#L137)`(mesh, velocity = true)` gives an upper bound: every geometry attribute
(interleaved attributes sharing a buffer count once), plus `instanceMatrix`, `instanceColor` if present, and the previous
`instanceMatrix` that the TRAA velocity pass adds. `BatchedMesh` adds none (matrices and colours come from textures).

| Mesh | Buffers |
|---|---|
| Instanced house or prop | 4 geometry + `instanceMatrix` + `instanceColor` + previous matrix = 7 |
| Walker | 4 geometry + `instanceMatrix` + `aWalk` + previous matrix = 7 (no `instanceColor`) |

`tests/renderMaterials.test.ts` checks that every house, walker, prop, animal, vegetation, river and effect mesh stays at
≤ 7, one below the limit, and also covers the flag packing, local-space swing and the bloom node lifecycle.

## Settlement props: `props.ts`

[`layoutSettlements`](../../src/render/props.ts#L130) is a pure, deterministic layout: each house gets tier-dependent slots in its rotated frame
(`SLOTS`), used only where the ground is flat at the house's level, dry, not a swamp, not another house tile, and not already
claimed (bigger houses claim first). The claim grid ([`CLAIM_RES`](../../src/render/props.ts#L60) = 4 cells per tile) also keeps vegetation off props
([`isClaimed`](../../src/render/props.ts#L241)).

| Tier | Slots (in order) |
|---|---|
| 1 tent | woodpile |
| 2 hut | 1 field, haystack, woodpile |
| 3 cottage | up to 2 fields, sheep pen, haystack, barrels |
| 4 manor | up to 2 fields, cow pen, landmark, haystack, well, cart, woodpile |
| 5 castle | up to 3 fields, sheep pen, watchtower, windmill, 2 banner poles, well, cart, haystack, barrels |

Chore villagers walk short paths per tier (`CHORES`); they are drawn by the entity layer with the walker meshes.

Rendering: static kinds are packed into three `BatchedMesh` buckets with per-instance colour:
`props-field` (fields, cap [`CAP_FIELDS`](../../src/render/props.ts#L501) 1536), `props-small` (haystack, woodpile, barrels, well, cart, pen, banner pole,
cap 2048) and `props-tall` (watchtower, windmill, cap 512). Animals (sheep, cow, cap 768) and windmill sails (cap 128) are
`ChunkedInstances` updated every frame, hidden beyond 120 units.

## What to change

| Goal | Where |
|---|---|
| House look | Tier builders in models.ts (per tribe), palette `C` and patterns in propsKit.ts. |
| House size on its tile | `TIER_SCALE`. |
| Tribe colours | `TRIBE_COLORS` (props and walkers). Banner cloth colours in worldView.ts are separate. |
| Prop variety per tier | `SLOTS` and `CHORES` in props.ts. |
| Distance LOD | `HOUSE_LOD_DISTANCE`, `WALKER_LOD_DISTANCE`, `WALKER_MAX_DISTANCE`. |
| Walk cycle amplitude | `WALK_SWING` in propsKit.ts. |

## Known limitations

- The walker vertex-buffer budget is full: 7 of the 7 the test allows (8 is the WebGPU limit). Any new per-vertex or per-instance
  data for walkers has to be packed into an existing attribute; `aWalk.w` is the only unused component. Instanced houses and
  animals are also at 7.
- `countVertexBuffers` is an upper bound computed in Node; the real WGSL pipeline can't be built under Vitest, so the budget
  test does not compile shaders.
