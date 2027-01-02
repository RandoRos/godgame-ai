# Models, props and LOD (`models.ts`, `props.ts`, `propsKit.ts`)

All entity models are procedural: no model files. They are built from primitives with the `Kit` part merger and shaded
by one shared TSL entity material.

## Part kit and material: `propsKit.ts`

- [`Kit`](../../src/render/propsKit.ts#L232): add boxes, cylinders, prisms, logs and arbitrary geometries with a colour and a surface id;
  `build(scale, ao)` merges everything into one geometry and welds it with `mergeVertices` (indexed).
- Every Kit geometry has exactly four vertex attributes (four vertex buffers):
  - `position`, `normal`;
  - `color` vec4: rgb = albedo (sRGB hex converted to linear), a = walker limb pivot height on walkers; on static models the
    weathering height (#105): > 0 = height of the roof eave above a wall part, < 0 = −top of a chimney stack, 0 = none;
  - `aMat` vec4: x = surface id (`MAT`), y = packed flags, zw = pattern coordinates in world-sized units.

  The flags are [`packEntityFlags`](../../src/render/propsKit.ts#L174)`(tribe, swingSign)` = `(tribe ? 1 : 0) + 2 × (sign + 1)`:
  the tribe-tint bit (banners, roof trim, tunics) and the walker limb swing sign (−1, 0, 1).
  [`unpackEntityFlags`](../../src/render/propsKit.ts#L179) reverses it; the shader decodes the same way.
- [`MAT`](../../src/render/propsKit.ts#L36): surface ids `PLASTER 0, WOOD 1, STONE 2, SHINGLE 3, THATCH 4, GLASS 5, CLOTH 6, METAL 7, PLAIN 8,
  EMBER 9, PLANK 10, TILE 11, COBBLE 12, WATTLE 13, WOOL 14, SOIL 15`. Each selects a procedural pattern (stone courses, shingles,
  thatch, planks...) with bump and roughness in the shader.
- [`C`](../../src/render/propsKit.ts#L57): the sRGB colour palette.
- [`TRIBE_COLORS`](../../src/render/propsKit.ts#L971): blue `#2f6fe8` (tribe 0), red `#d8332c` (tribe 1).
- [`makeEntityMaterial`](../../src/render/propsKit.ts#L794)`(mode)`: `'instanced'` (houses, instanced props; tint from `instanceColor`),
  `'batched'` (tint from `batchColor`; no longer used since #32 replaced the `BatchedMesh` props), `'walker'` (walk cycle; tint from `aWalk.z`). A `MeshStandardNodeMaterial`
  (a `WalkerNodeMaterial` subclass for walkers), so lighting, shadows, fog and IBL apply. All three modes use the procedural pattern bump.
- Walker limb swing: `WalkerNodeMaterial` overrides `setupPosition` and rotates `positionLocal`, `normalLocal` and (when TRAA's
  velocity pass needs it) `positionPrevious` about the model's local X axis through `(0, pivot, 0)` by
  `sin(aWalk.x) × WALK_SWING × aWalk.y × swingSign`, **before** three applies the instance transform.
  [`WALK_SWING`](../../src/render/propsKit.ts#L185) = 0.75 rad. Rigid parts have sign 0, so the rotation is an exact identity there.
  [`walkerSwingLocal`](../../src/render/propsKit.ts#L192) is the CPU mirror used by tests.
- [`instanceOrigin()`](../../src/render/propsKit.ts#L785): a TSL node for the drawn instance's translation, read from column 3 of the
  object's `instanceMatrix` (same GPU buffer, one extra attribute location, no extra vertex buffer). `InstancedMesh` only.
  Vegetation uses it for per-plant sway phase.
- Surface detail and weathering (#105): see [Building surfaces](#building-surfaces-photo-detail-and-weathering-105) below.
- Shared builders: `gableRoof`, `windowAt`, `doorAt`, `barrel`, `woodpile`, `fence`, `crate`, `banner`, `flag`, `timberFrame`.

## Building surfaces: photo detail and weathering (#105)

Stone, thatch, plaster and timber (`MAT.STONE`, `THATCH`, `PLASTER`, `WOOD`, `PLANK`) sample photo-derived textures in
`makeEntityMaterial`; everything else keeps its procedural pattern.

- **Textures**: [`texturesBuildings.ts`](../../src/render/texturesBuildings.ts) holds two RGBA8 `DataArrayTexture`s with 4
  layers each (stone 0, thatch 1, plaster 2, timber 3; 512²): `albedo` (sRGB, a = baked height) and `detail` (linear: rg =
  tangent-space normal, b = roughness, a = cavity). 8 MB on the GPU (10.7 MB with mips), about 0.84 MB of WebP download.
  [`getBuildingTextures`](../../src/render/texturesBuildings.ts) creates neutral layers at once and fills them when the
  images arrive; a failed layer stays neutral (plain vertex colours) with a console warning. Nothing is fetched in Vitest.
  Source images and the prep script: [`public/textures/buildings/README.md`](../../public/textures/buildings/README.md).
- **Albedo** is normalised offline to mean sRGB 128, and the shader multiplies the vertex colour by `texel / mean`, so the
  palette `C` and tribe tints still set the colour and the photo adds only structure (chroma kept at 0.85 for stone and
  timber, 0.55 for plaster, 0 for thatch). Per-building UV offset and mirror come from a hash of `instanceOrigin()`, with
  low-frequency macro tone noise on top, so neighbours never repeat the same stains.
- **Normals**: `perturbTextureNormal` builds the tangent frame from screen-space derivatives of the pattern UV (Schüler's
  cotangent frame), so there is no tangent attribute and no extra vertex buffer. It chains on top of the procedural bump.
- **Weathering** (`weatherSurface`, static models only, tribe-tinted parts skipped):
  - damp and dirt in a ragged band 0.1–0.18 units above the model base on walls, plinths, posts and planks;
  - moss in the low (mortar) parts of stone near the ground and on up-facing stone (wall tops, merlons), a little on thatch;
  - grime and soft occlusion in the 0.2-unit band under roof eaves. [`bakeEaveHeights`](../../src/render/propsKit.ts) runs
    in `Kit.build` and stores, per wall part, the lowest roof surface above it in `color.a` (about 7 ms extra across all
    house geometries at startup);
  - soot on the top of chimney stacks (`Kit.add(..., { soot: true })` stores −top in `color.a`).
- **Roofs keep today's colours.** Shingle and tile stay procedural with their tribe-tinted vertex colours; thatch takes
  only luminance detail, micro-normal and roughness. The switch to natural roof albedo is `ROOF_TEXTURE_ALBEDO` at the top
  of `propsKit.ts`; its comment lists the steps for shingle and slate.

## Houses and walkers: `models.ts`

Every tier has a style per tribe: the player's village is thatched, timber-framed and plastered with slate-blue roofs and
blue banners; the rival's is stone with terracotta roofs and red banners.

| Symbol | Value | Meaning |
|---|---|---|
| [`TIER_SCALE`](../../src/render/models.ts#L28) | `[1.35, 1.5, 1.65, 1.55, 1.8]` | Design units to world tiles, per tier 1..5. |
| [`makeHouseGeometries`](../../src/render/models.ts#L445) | `(tribe) => BufferGeometry[5]` | Full-detail tiers. |
| [`makeHouseLodGeometries`](../../src/render/models.ts#L454) | `(tribe) => BufferGeometry[5]` | Simplified far silhouettes. |
| [`makeWalkerGeometry`](../../src/render/models.ts#L513) | `(variant, lo)` | Villager variants 0 (tunic) and 1 (dress), and variant 2, the [castle soldier](../sim/veterans-and-soldiers.md#castle-soldiers) (kettle helmet, breastplate, tribe-tinted buckler, spear; its arms are not tribe-tinted). Each has a low-poly version. |
| [`houseYaw`](../../src/render/models.ts#L741) | `((id × 7) % 4) × 90°` | House rotation; props use the same frame. |
| [`houseBaseY`](../../src/render/models.ts#L746) | lowest rendered corner | So nothing floats on a tile that just stopped being flat. |
| [`HOUSE_LOD_DISTANCE`](../../src/render/models.ts#L756) | 40 | Houses switch to the far silhouette beyond this (and in reflections). |
| [`WALKER_LOD_DISTANCE`](../../src/render/models.ts#L752) | 18 | Low-poly villager beyond this. |
| [`WALKER_MAX_DISTANCE`](../../src/render/models.ts#L754) | 160 | Walkers not drawn beyond this. |

[`createEntityLayer`](../../src/render/models.ts#L767)`(scene, maxHouses, maxWalkers)` returns an [`EntityLayer`](../../src/render/models.ts#L711):
ten house layers (5 tiers × 2 tribes, 32-tile chunks), three walker layers, one per variant (16-tile chunks, no shadows, dynamic,
`color: false`, per-instance `aWalk` vec4 = `[phase, amount, tribe, 0]`), plus the props layer. Houses refill only when houses or
terrain change; walkers every frame. Sim walkers use variant 2 when `w.soldier` is set, else `id & 1`; chore villagers use
`variant & 1`. Walker scale is `1 + min(0.24, strength × 0.025)`.

Walker motion ([`stepWalkerVisual`](../../src/render/models.ts#L653), since #42): the sim moves walkers one tile per step, and
the layer glides each one from its previous drawn position to the new tile at constant speed. It learns each walker's step
interval (`stepDur`, start 1.35 s, blended 65/35 with each observed interval between 0.04 and 3 s, clamped to 0.06..2 s) and
spends `0.96 × stepDur` on the segment, so walkers move continuously at any game speed and on roads. Jumps over 3.5 tiles snap.
Yaw turns toward the segment direction with rate 12/s; the limb phase advances 28 per world unit walked.

On a bridge tile the walker is lifted onto the deck: `y = max(ground, base + 0.05 + sin(frac × π) × 0.14)`, where
`base = max(ground + 0.02, waterSurface − 0.03)` (or `ground + 0.04` without a surface) and `frac` is the position along
the bridge axis. `setForceLod(true)` forces far house
geometry for the reflection pass. `setProps(on)` toggles settlement props.

**Contact skirts (#103).** `createEntityLayer(scene, maxHouses, maxWalkers, skirtMaterial?)` also owns two
[contact-shadow skirt](contact-shadows.md) layers. `skirts-houses` holds a rounded-rect decal per house (from each tier's
bounding box, `skirtFootprints[tribe][tier]`; the castle's is a ring), per burning shell or ruin, and per yard prop in
`PROP_SKIRTS`. It is rebuilt whenever houses, fires or props rebuild, or props are toggled. `skirts-walkers` is a small round
blob under each walker at its ground height (not its bob), refilled each frame and hidden beyond `WALKER_SKIRT_DISTANCE` (90).
The skirts are separate meshes, so the walker vertex-buffer budget is unchanged. `stats()` adds `skirtsStatic` and `skirtsWalkers`.

## Burning houses and ruins

Burning houses (#77) are no longer in `world.houses`; the entity layer draws `world.fires`
(`EntityWorld.fires`) in the same rebuild as the houses, in the house's position and yaw:

- stage 1 (ignition): the normal house layer, unchanged (flames come from the [fire layer](effects.md#fire-layer-firefxts));
- stage 2 (fully engulfed): layers `houses-burning-<tier>-<blue|red>`, casting shadows;
- stage 3 (smoldering ruin): layers `houses-ruin-<tier>-<blue|red>`, no shadow (the shadow pass would not see the cut-outs).

Both reuse each tier's own geometry (and far LOD) with a charred variant of the entity material,
[`makeCharredMaterial`](../../src/render/fireLook.ts#L22)`(stage)` in `fireLook.ts`, so every tier and tribe style burns
without extra models. Heights are relative to the tier's top (`group.userData.topY`, read per mesh with a
`uniform().onObjectUpdate`), and the pattern uses `positionGeometry` (raw model coordinates; `positionLocal` already holds the
instance transform). It is opaque with `alphaTest` cut-outs and double-sided, so cut walls show their charred inside:

- Engulfed: the roof burns away above about 60 % of the height except along rafter stripes; walls char from the top down with
  noise, glowing cracks flicker, and windows glow 2.6× brighter.
- Ruin: jagged wall stubs at 17-37 % of the height; on a coarse grid about one cell in six stands to 52-72 % (standing
  corners and chimneys); charcoal with ash speckles, embers along the broken tops and in low cracks.

Tribe tint is divided out of the charcoal and ash colours, so they stay neutral. `tierBounds` (top height and footprint
half-extent per tier) is exposed for the fire layer.

Preview: `preview.html?view=fire&tier=1..5&stage=1|2|3` (`red=1` for the rival style, `p=0..1` progress through the stage,
`cycle=1` loops the three stages, `fires=all` sets the framed village on fire for a perf check).

## WebGPU vertex-buffer budget

WebGPU allows 8 vertex buffers per render pipeline ([`WEBGPU_MAX_VERTEX_BUFFERS`](../../src/render/propsKit.ts#L200)).
[`countVertexBuffers`](../../src/render/propsKit.ts#L209)`(mesh, velocity = true)` gives an upper bound: every geometry attribute
(interleaved attributes sharing a buffer count once), plus `instanceMatrix`, `instanceColor` if present, and the previous
`instanceMatrix` that the TRAA velocity pass adds.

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

Rendering (since #32): one frustum-culled `InstancedMesh` per static kind (named `props-<kind>`, with per-instance colour and
the house material), grouped under `props-field` (fields), `props-small` (haystack, woodpile, barrels, well, cart, pen,
banner pole) and `props-tall` (watchtower, windmill). The group names keep the ocean's reflection cull list working.
They replaced three `BatchedMesh` buckets, which expanded into many draws on WebGPU. Caps per kind
([`CAP_KIND`](../../src/render/props.ts#L505)): green and gold fields 768 each, haystack, woodpile, barrels and cart 384, pen,
banner pole, watchtower and windmill 256, well 192. Empty kinds are hidden. Animals (sheep, cow, cap 768) and windmill
sails (cap 128) are `ChunkedInstances` updated every frame, hidden beyond 120 units.

## What to change

| Goal | Where |
|---|---|
| House look | Tier builders in models.ts (per tribe), palette `C` and patterns in propsKit.ts. |
| Building texture strength, tiling, weathering | `BUILDING_TILE` / `BUILDING_PARAMS` in texturesBuildings.ts, `weatherSurface` and the `texOn` branch in propsKit.ts, prep settings in `scripts/textures/prepare-buildings.mjs`. |
| Natural roof albedo | `ROOF_TEXTURE_ALBEDO` in propsKit.ts (see its comment). |
| House size on its tile | `TIER_SCALE`. |
| Tribe colours | `TRIBE_COLORS` (props and walkers). Banner cloth colours in worldView.ts are separate. |
| Prop variety per tier | `SLOTS` and `CHORES` in props.ts. |
| Distance LOD | `HOUSE_LOD_DISTANCE`, `WALKER_LOD_DISTANCE`, `WALKER_MAX_DISTANCE`. |
| Walk cycle amplitude | `WALK_SWING` in propsKit.ts. |
| Ground shadow under a house or prop | `HOUSE_SKIRT_STRENGTH`, `HOUSE_SKIRT_PAD`, `PROP_SKIRTS` in contactShadows.ts ([contact skirts](contact-shadows.md)). |

## Known limitations

- The walker vertex-buffer budget is full: 7 of the 7 the test allows (8 is the WebGPU limit). Any new per-vertex or per-instance
  data for walkers has to be packed into an existing attribute; `aWalk.w` is the only unused component. Instanced houses and
  animals are also at 7.
- `countVertexBuffers` is an upper bound computed in Node; the real WGSL pipeline can't be built under Vitest, so the budget
  test does not compile shaders.
