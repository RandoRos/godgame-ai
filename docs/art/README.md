# Art references

Concept art and texture sheets for the look of the game. All of these are AI-generated references, not shipped assets. Visual work is tracked in [#78](https://github.com/RandoRos/godgame-ai/issues/78), and the rendering plan is in [graphics-spec.md](../render/graphics-spec.md).

## Target views

| File | What it shows |
|---|---|
| `reference-target-3.jpg` | Current main target: village close-up, lighting, terrain, water ([#78](https://github.com/RandoRos/godgame-ai/issues/78)). |
| `reference-endgoal-fortified.jpg` | End-goal fortified village: wooden palisades, watchtowers, gatehouses, fractured limestone cliffs, coastal rocks and slate-teal sea ([#78](https://github.com/RandoRos/godgame-ai/issues/78), [#49](https://github.com/RandoRos/godgame-ai/issues/49), [#102](https://github.com/RandoRos/godgame-ai/issues/102)). |
| `reference-endgoal-terraform.jpg` | End-goal terraforming feedback: luminous golden multi-tile brush grid lifting a cliffside terrace, smoking volcano in distance ([#78](https://github.com/RandoRos/godgame-ai/issues/78), [#67](https://github.com/RandoRos/godgame-ai/issues/67)). |
| `reference-endgoal-citadel-knight.jpg` | End-goal late-game citadel: hilltop stone castle & curtain wall, Knight hero with radiant beam leading armoured soldiers across a bridge, terrace stairs and erupting volcano ([#49](https://github.com/RandoRos/godgame-ai/issues/49), [#67](https://github.com/RandoRos/godgame-ai/issues/67), [#68](https://github.com/RandoRos/godgame-ai/issues/68), [#106](https://github.com/RandoRos/godgame-ai/issues/106)). |
| `reference-endgoal-burning-raid.jpg` | End-goal burning raid: cottages on fire with roof-hugging flames and wind-swept charcoal smoke inside palisades, melee combat and terrace stairs ([#77](https://github.com/RandoRos/godgame-ai/issues/77), [#78](https://github.com/RandoRos/godgame-ai/issues/78), [#104](https://github.com/RandoRos/godgame-ai/issues/104), [#105](https://github.com/RandoRos/godgame-ai/issues/105)). |
| `reference-endgoal-tsunami.jpg` | End-goal tsunami & ocean swell: curling emerald backlit wave wall, broad horizon sun glitter path, swirling translucent foreground floodwater over cobbles & debris, and layered sea spray ([#44](https://github.com/RandoRos/godgame-ai/issues/44), [#78](https://github.com/RandoRos/godgame-ai/issues/78), [#126](https://github.com/RandoRos/godgame-ai/issues/126), [#22](https://github.com/RandoRos/godgame-ai/issues/22)). |
| `reference-endgoal-flooded-coast.jpg` | End-goal water transparency, surf & tsunami aim: crystal-clear refractive turquoise water over submerged huts and rocks, staggered curved coastal surf arcs, frothy cliff waterfall with billowing plunge mist, wet-sand shorelines and directional Tsunami reticle ([#44](https://github.com/RandoRos/godgame-ai/issues/44), [#78](https://github.com/RandoRos/godgame-ai/issues/78), [#126](https://github.com/RandoRos/godgame-ai/issues/126), [#22](https://github.com/RandoRos/godgame-ai/issues/22), [#127](https://github.com/RandoRos/godgame-ai/issues/127)). |
| `reference-target-2.jpg` | Closer in-game view of an earlier target. |
| `reference-target.jpg` | First overall target. |
| `reference-water.jpg` | Sea, shallows and surf. |
| `reference-fire.jpg`, `reference-fire-sequence.jpg` | Burning houses ([#77](https://github.com/RandoRos/godgame-ai/issues/77)). |
| `reference-fire-vfx.jpg` | Fire VFX sheet: flame-tongue flipbook FR_01..08, ember and spark particles with ash flakes, volumetric smoke with warm underlight, and the composite layered fire (ember base, flames, smoke, sparks, ground light). Source of the flame tongues and smoke sprites in `public/vfx/fire/` ([#77](https://github.com/RandoRos/godgame-ai/issues/77)). |
| `reference-tsunami-wave.jpg` | Tsunami look target, close and low: a towering breaking wave with a curling translucent teal face, thick whitewater and spray plumes, smashing palisades, watchtowers and boats into floating wreckage, with surging foam-laced water running into the village, a golden targeting ring with a light beam at the impact point, and storm clouds over the sea ([#44](https://github.com/RandoRos/godgame-ai/issues/44)). The HUD is not a target. Matched so far (pass 4, widened to the sim's 14-tile band with the same proportions: a 14-tile full-height crest, about 8 tiles of tapered end each side that break as surf on the shore beside the band, and spray rates scaled to the width): tapered, bowed crest with a lumpy crest line, a near-navy foot and a see-through green-cyan upper third, lip foam in separate breaking sections, wave ends that dissolve into white water, a crest that holds a blue body inside the break at landfall under plumes leaning inland, a calm swell back at sea with no glint lattice, a curtain with a notched, uneven base, soft landfall plumes shaded away from the sun with a mist halo, fanned house splashes, sky-tinted mist, readable weathered wreckage and roof panels with some pieces snagged upright. Still missing: chop and secondary swells, a volumetric plume, boats; see [effects](../render/effects.md#tsunami-layer-tsunamifxts). The targeting ring belongs to pass 3. |
| `reference-tsunami-flood.jpg` | Tsunami look target from the game camera: the flood after landfall filling a coastal valley as translucent turquoise water over the ground, churned white foam streaks, an irregular edge that follows the terrain, spill-over cascades down the cliff terraces, half-submerged wrecked houses and floating debris, and a golden direction arc with an arrow at sea ([#44](https://github.com/RandoRos/godgame-ai/issues/44)). The HUD, labels and health bars are not targets. Matched so far (pass 5; the flood now covers the sim's 14-tile band): noisy terrain-following outline from the sim's flooded tiles (ragged on land too), saturated turquoise-to-teal land water with white water near the front and edges, 2-3 separate falls per terrace step with dark glassy water between them and broken white tongues at the foot (`preview.html?view=tsunami&terrace=1`), a noise-varied mud film (about 0.3 alpha) on the drained grass with soft-edged dark silt puddles that take the sky only by Fresnel, a faint broken tideline and wreckage stranded on it. Still missing: the flood's wedge or valley shape (the sim floods a straight band), wakes around obstacles, half-submerged ruins. The direction arc belongs to pass 3. |

## Detail sheets

| File | Topic | Callouts |
|---|---|---|
| `reference-terrain-detail.jpg` | Terrain splatting and cliff detail | Meadow grass with tonal variation; worn dirt footpaths between buildings; contact shadows and AO under buildings; overhanging grass lip with roots on cliff tops; stratified triplanar rock with scree and boulders at the cliff base. |
| `reference-riverbanks.jpg` | Riverbanks, water and waterfall | Recessed, depth-tinted riverbed with caustics; dark wet banks with rocks and reeds; foam rings at bridge piers; foam ribbons down the waterfall against dark wet rock; tight mist and surf at the waterfall base. |
| `reference-architecture.jpg` | Building materials | Layered thatch with ridge binding and a stone chimney; half-timbered wattle and daub on a stone plinth; dressed mossy stone with crenellations and wooden walkways; sharpened-log palisade with a gate, walkway and stakes. |

## Texture sheets

These sheets are the source for terrain surface textures. The panels are not seamless and include baked lighting, so they need cropping, making tileable and de-lighting before they can be used.

| File | Panels |
|---|---|
| `reference-grass-textures.jpg` | 01 lush meadow grass (base turf), 02 wild clover and herb meadow, 03 short terraced turf (high ground), 04 mossy forest grass (shade and undergrowth). |
| `reference-terrain-textures.jpg` | 01 stratified cliff rock (triplanar walls), 02 worn dirt footpath, 03 village cobblestone (plazas), 04 coastal sand and pebbles (shores and riverbeds). |

## Seamless material textures

Single seamless tiles in `textures/` for building weathering ([#105](https://github.com/RandoRos/godgame-ai/issues/105)) and tree canopies ([#104](https://github.com/RandoRos/godgame-ai/issues/104)). Each is a 2048×2048 flat-lit, orthographic albedo with no text or border. They still need the texture prep script (seam blend, grading, 512² WebP plus an offline detail map) before the game can use them.

| File | Material | Notes |
|---|---|---|
| `textures/tex-thatch.jpg` | Thatch roof straw, vertical strands in horizontal courses | The dark weathered patches repeat visibly when tiled; break it up with per-building offset and macro variation. |
| `textures/tex-stone-masonry.jpg` | Grey limestone ashlar with recessed mortar | Castles, towers, plinths and chimneys. |
| `textures/tex-plaster.jpg` | Cream lime plaster (wattle and daub infill) with hairline cracks and chips | Very bright (mean 239/255), so grade it down. The chipped spots repeat when tiled. |
| `textures/tex-timber.jpg` | Weathered oak planks, vertical grain | House framing, doors, fences and wooden stairs. |
| `textures/tex-roof-shingles.jpg` | Silver-grey split-wood shingles in staggered rows | Natural-roof option ([#102](https://github.com/RandoRos/godgame-ai/issues/102)). |
| `textures/tex-roof-slate.jpg` | Blue-grey slate in staggered rows | Natural-roof option ([#102](https://github.com/RandoRos/godgame-ai/issues/102)). |
| `textures/tex-leaves-broadleaf.jpg` | Top-down broadleaf canopy with leaf clusters | Crowns line up diagonally when tiled; vary offset and rotation per tree. |
| `textures/tex-leaves-conifer.jpg` | Top-down spruce and pine needle sprays | Conifer canopies. |
| `textures/tex-leaf-tufts.jpg` | 4×4 grid of leaf sprigs on pure black, one per 512² cell with at least 72 px margin | Canopy-edge cards: key the black to alpha as for the fire sprites. The 16 sprigs are nearly identical, so vary rotation, scale and tint per card. |
