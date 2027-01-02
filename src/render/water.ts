/**
 * Ocean entry point kept for existing imports. The implementation lives in ocean.ts
 * (mesh, shaders, reflection/refraction), oceanWaves.ts (Gerstner spectrum) and
 * oceanTextures.ts (normal, foam/caustic and distance-to-shore textures).
 */
export { createOcean, applyOceanSettings } from './ocean';
export type { Ocean, OceanOptions, OceanSettings, WaterUniforms } from './ocean';
export { makeWaterNormalTexture } from './oceanTextures';
