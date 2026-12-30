# Instance chunks (`src/render/instanceChunks.ts`)

**Purpose.** three.js frustum-culls per object, so one map-wide `InstancedMesh` can't be culled. [`ChunkedInstances`](../../src/render/instanceChunks.ts#L71)
splits a kind into square chunks of `chunk` tiles, each its own `InstancedMesh` with a bounding sphere, and adds distance LOD and culling.

## Options ([`ChunkedInstancesOptions`](../../src/render/instanceChunks.ts#L17))

| Option | Meaning |
|---|---|
| `name` | Mesh name prefix. Used by `hide=` in the preview and by the ocean's reflection cull list. |
| `geometry`, `material` | Near geometry and material. |
| `lodGeometry`, `lodDistance` | Low-poly stand-in beyond this distance. Shares the instance buffers, so switching is free. |
| `maxDistance` | Chunks farther than this are hidden. |
| `chunk` | Tiles per chunk side (16 for vegetation and walkers, 32 for houses and animals). |
| `castShadow`, `receiveShadow`, `color`, `extras`, `dynamic` | Shadow flags, per-instance colour (`color: false` = no `instanceColor` buffer), extra per-instance float attributes (`{ name: itemSize }`), and whether the layer changes every frame. |

## Use

Per rebuild (or per frame for moving things): `begin()`, `push(matrixElements, color?, extras?, scale = 1)` per instance, `end()`.
Only the used prefix of each buffer is uploaded (`addUpdateRange`). Per frame, `updateView(cameraPos)` picks near/far/hidden
per chunk and returns true if shadow casters changed. `setForceLod(true)` forces the far geometry (reflection pass). `version` bumps when a non-dynamic layer changes, which the shadow cache uses.

Other methods: `setMapSize`, `setEnabled`, `setShadow`, `setDistances(lod, max)`, `stats()` (`[near, far, hidden]`),
`chunksPerSide`, and [`chunkIndexAt`](../../src/render/instanceChunks.ts#L142)`(x, z)` (row-major chunk index, clamped to the edge chunks).

## Partial rebuild

`begin(only)` with a list of chunk indices clears just those chunks; `push()` drops instances whose position falls in any
other chunk, and `end()` uploads only the listed chunks. The other chunks keep their instances and buffers. Vegetation uses
this to re-scatter one dirty chunk at a time ([vegetation](vegetation.md#incremental-re-scatter)).

## Who uses it

Vegetation (one per kind), houses (10 layers), walkers (3, one per variant), animals and windmill sails. Static settlement
props use one plain `InstancedMesh` per kind instead ([models and props](models-and-props.md#settlement-props-propsts)).

When a chunk grows, the replaced per-instance extra attributes (for example `aWalk`) are disposed explicitly, and `dispose()`
frees them too (since #32); the shared wrapper geometries are kept, because other chunks' vertex arrays still use their base buffers.

Tests: `tests/renderLod.test.ts`; partial rebuild in `tests/renderPerf.test.ts`.
