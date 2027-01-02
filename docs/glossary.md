# Glossary

| Term | Meaning in this codebase |
|---|---|
| **Vertex / corner** | A grid point `(x, z)` with an integer height, `0..size` on each axis. `heights[z * (size + 1) + x]`. Sits at world `(x, height, z)`. |
| **Tile / cell** | The square between vertices `x..x+1`, `z..z+1`, indexed `0..size−1`. Centre `(x + 0.5, z + 0.5)`. Ecology arrays are per tile (`z * size + x`). |
| **Level** | One integer height step. Also a house tier (1..5); context decides. |
| **Step rule** | 8-neighbour vertices differ by at most one level; `raise`/`lower` propagate to keep it. |
| **Flat / buildable** | `isFlat(x, z)`: all four corners equal and above `WATER_LEVEL`. |
| **Water tile** | `isWaterTile`: all four corners at or below `WATER_LEVEL` (0). Shore tiles with one corner above water are land. |
| **Tick** | One fixed sim step, `TICK_MS` = 100 ms at 1× speed; 10 ticks = 1 s. All sim timings are in ticks. |
| **Tribe** | `0` = player (blue), `1` = rival (red, run by the AI). |
| **Walker** | A moving group of people with `strength` 1..8 (`maxStrength`). Settles, merges, fights, builds bridges. |
| **Raider / soldier / pioneer** | Sim-private walker flags: drafted into a partial attack wave; released by a castle (armoured model); sent to an Expand banner. |
| **House / tier** | A settlement with a level: 1 tent, 2 hut, 3 cottage, 4 manor, 5 castle. Level follows the free flat land around it. |
| **Population** | People in a house (`pop`, fractional while growing) plus walker strength (`tribePopulation`). |
| **Mana** | Per-tribe currency for powers and terrain edits (1 per edit), earned per housed person and walker strength each tick, capped at `maxMana`. |
| **Power** | Swamp, Earthquake or Tsunami, cast for mana through a `power` action. |
| **Stance** | Tribe-wide sim order: `settle`, `gather`, `attack`. The UI orders map onto them: Recall and Expand are `settle` without and with a banner, Defend is `gather`, Attack is `attack` ([orders](sim/orders.md)). |
| **Recall** | `settle` without a banner; for 45 s distant walkers march back to the tribe's home hub. |
| **Home hub** | A tribe's highest-level house (nearest on ties); the anchor for Recall and for Defend without a banner. |
| **Auto-engage** | Settlers move toward enemies within 3 tiles; melee and raids happen whatever the stance. |
| **Banner** | A tribe's target tile used by Expand, Defend and Attack. |
| **Yard** | The 5×5 area around a cottage-or-better house that new tents may not take. |
| **Veteran bonus** | Extra walker and garrison strength a house earns by standing: +1 per 2 min, up to its tier. |
| **Consolidation** | A cottage or manor absorbing a crowding friendly house in its 5×5 so it can grow. |
| **Enemy territory** | Tiles within 2 of an enemy house, or within 4 unless one of your houses is strictly closer; they can't be sculpted. |
| **Ford** | A shallow river tile (`flow < riverBlockFlow`) walkers can cross. |
| **Bridge** | A settler-built crossing over 1..3 deep river tiles, stored in `ecology.bridges`. |
| **Flow field** | Per-tribe BFS distance grid toward a marching goal, used to path around water. |
| **Action / action queue** | A `PlayerAction` pushed to `world.actions` and applied at the start of the next tick. |
| **Event** | A `SimEvent` appended to `world.events`, drained by `drainEvents`. |
| **mulberry32** | The small seeded PRNG used for all sim randomness. |
| **Spatial index** | `SimIndex`: per-tile house/swamp/yard counts cached outside `WorldState`. |
| **Hydrology / ecology** | Springs, rivers, moisture / forests and dirt roads in `world.ecology`. |
| **WebGPU** | Modern browser GPU API. three's `WebGPURenderer` uses it when available. |
| **WebGL2 fallback** | `WebGPURenderer` switches to its WebGL2 backend when WebGPU is unavailable. |
| **TSL** | Three Shading Language: JavaScript functions (`Fn`, `vec3`, `mix`, ...) that build shader node graphs, compiled to WGSL or GLSL. |
| **Node material** | `MeshStandardNodeMaterial` / `MeshBasicNodeMaterial`, whose `colorNode`, `normalNode` etc. are TSL graphs. |
| **IBL / PMREM** | Image-based lighting from a pre-filtered environment cube map of the sky. |
| **CSM** | Cascaded Shadow Maps: several shadow maps covering near-to-far slices of the view (3 here, `CSMShadowNode`). |
| **GTAO** | Ground-Truth Ambient Occlusion, a screen-space AO technique (`GTAONode`, half resolution here). |
| **TRAA** | Temporal Reprojection Anti-Aliasing: accumulates jittered frames using depth and velocity (`TRAANode`). |
| **Bloom** | Glow around bright pixels (`BloomNode`, quarter resolution). |
| **Contact shadows** | Short screen-space ray march toward the sun that darkens small gaps the shadow map misses. |
| **God rays** | Light shafts around the sun; here drawn analytically in the grade pass. |
| **AgX** | The tone mapping operator used (`AgXToneMapping`). |
| **MRT** | Multiple render targets: the scene pass writes colour, depth and velocity at once. |
| **LOD** | Level of detail: cheaper geometry far away (terrain strides, far house silhouettes, low-poly trees and villagers). |
| **Curtains** | Vertical skirt triangles along terrain chunk borders that hide cracks between LODs. |
| **InstancedMesh** | One draw call for many copies of the same geometry with per-instance matrices. |
| **ChunkedInstances** | This project's wrapper that splits instances into map chunks for culling and LOD. |
| **BatchedMesh** | three's multi-draw mesh: many different geometries with one material in one draw. Used for static props until #32 replaced it with per-kind `InstancedMesh`es. |
| **Gerstner waves** | Trochoidal waves that move vertices horizontally and vertically; 12 summed for the ocean. |
| **Planar reflection** | Rendering the scene from a mirrored camera into a texture for the water. |
| **Hermite patch** | Smooth cubic interpolation through a tile's corners and gradients, the base of the terrain surface. |
| **Strata** | Layered rock bands painted on cliff faces in `terrainLook.ts`. |
| **HUD unit (`--u`)** | CSS size unit from `UNIT` in `theme.ts`; all HUD sizes scale with it. |
