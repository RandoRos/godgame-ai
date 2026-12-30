import { mrt, normalView, normalFlat, packNormalToRGB, vec4 } from 'three/tsl';

/**
 * View-space normals the scene pass writes for GTAO (postPipeline.ts), packed to 8-bit RGB.
 *
 * Materials whose shading normals are faked (grass tufts point their normals up so they shade like the
 * ground) give GTAO a normal that disagrees with their depth, which turns them black. Such materials set
 * `material.mrtNode = geometricNormalMRT()`: the material MRT is merged after the pass MRT, so it
 * replaces only the normal attachment, with the screen-space facet normal.
 */
export const SCENE_NORMAL = 'normal';

export const sceneNormalNode = () => packNormalToRGB(normalView);

export const geometricNormalMRT = () => mrt({ [SCENE_NORMAL]: packNormalToRGB(normalFlat) });

/**
 * For additive, depth-free overlays (brush cube, power rings, arrows, VFX rings). Their blending applies to
 * every MRT attachment, so by default they add their own normal and velocity onto the ground's, which GTAO
 * reads as a dark box under the overlay and TRAA as motion. Writing zero leaves both attachments unchanged
 * under additive blending (src × 0 + dst). Needs a node material: set `material.mrtNode = overlayMRT()`.
 */
export const overlayMRT = () => mrt({ [SCENE_NORMAL]: vec4(0), velocity: vec4(0) }); // keys are the pass attachment names;
