import { mrt, normalView, normalFlat, packNormalToRGB } from 'three/tsl';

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
