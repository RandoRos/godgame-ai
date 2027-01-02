/**
 * Render settings contract (owned by the orchestrator).
 * Render implements `WorldView.applySettings`; the UI settings panel edits these values.
 * Every field must be safe to change at runtime. Cheap fields apply immediately;
 * expensive ones (shadow map size, reflection resolution) may rebuild targets.
 */
export interface RenderSettings {
  /** Internal resolution as a fraction of the device pixel ratio (capped at 2). 0.5..1. */
  renderScale: number;
  shadows: boolean;
  /** Global shadow quality preset mapped to 3-cascade CSM per-cascade resolution (512 / 1024 / 2048). */
  shadowMapSize: 1024 | 2048 | 4096;
  /** Half-resolution Ground-Truth Ambient Occlusion (GTAO). */
  ao: boolean;
  aoIntensity: number; // 0..2
  /** GTAO world-space radius. 0.5..4. */
  aoRadius: number;
  /** GTAO samples per pixel (8 / 12 / 16). More is smoother and slower. */
  aoSamples: 8 | 12 | 16;
  /** Short screen-space contact shadow raymarch along the sun (grounds villagers, fences, grass). */
  contactShadows: boolean;
  /**
   * Strength of the baked contact-shadow skirts under houses, props, trees and walkers (contactShadows.ts). 0..1.5,
   * 0 = off. Lower on presets with GTAO and screen-space contact shadows, which already darken the same seams.
   */
  contactSkirts: number;
  bloom: boolean;
  bloomStrength: number; // 0..1.5
  /** HDR luminance above which pixels bloom. 0..3. */
  bloomThreshold: number;
  /** Bloom spread. 0..1. */
  bloomRadius: number;
  godRays: boolean;
  godRayStrength: number; // 0..2, 1 = default
  clouds: boolean;
  cloudShadows: boolean;
  /** How much a cloud darkens the ground under it. 0..1. */
  cloudShadowDarkness: number;
  /** Temporal Reprojection Anti-Aliasing (TRAA). */
  antialias: boolean;
  /** Planar reflections on the sea. */
  reflections: boolean;
  reflectionScale: number; // 0.25..1, fraction of render size
  /** Screen-space refraction, scene-depth absorption and underwater caustics on sea and freshwater. */
  waterRefraction: boolean;
  waveHeight: number; // 0..2, 1 = default
  waveChoppiness: number; // 0..2
  waterClarity: number; // 0..1, how far you see into shallows
  foam: number; // 0..2
  vegetationDensity: number; // 0..1.5
  grass: boolean; // grass tufts
  props: boolean; // fields, animals, fences
  /**
   * Image textures (from the art texture sheets) for the grass and dirt terrain layers instead of the procedural
   * ones. Live: swaps layer data and recompiles the terrain shader once (short hitch).
   */
  terrainPhotoTextures: boolean;
  fogDensity: number; // 0..2, 1 = default
  exposure: number; // 0.5..2
  saturation: number; // 0..2
  /** Image-based sky light on every PBR material (`scene.environmentIntensity`). 0..1.5. */
  environmentIntensity: number;
  /** Cool tint in the darks: 0 = neutral, 1 = default, 2 = double. */
  shadowTint: number;
  /** Warm tint in the highlights: 0 = neutral, 1 = default, 2 = double. */
  highlightTint: number;
  vignette: number; // 0..0.6
  sunAzimuth: number; // radians
  sunElevation: number; // radians, 0.05..1.5
}

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

const BASE: RenderSettings = {
  renderScale: 1, shadows: true, shadowMapSize: 4096, ao: true, aoIntensity: 1, aoRadius: 2, aoSamples: 12,
  contactShadows: true, contactSkirts: 0.7, bloom: true, bloomStrength: 0.35, bloomThreshold: 1.1, bloomRadius: 0.55,
  godRays: true, godRayStrength: 1, clouds: true, cloudShadows: true, cloudShadowDarkness: 0.45,
  antialias: true, reflections: true, reflectionScale: 0.5, waterRefraction: true, waveHeight: 1,
  waveChoppiness: 1, waterClarity: 0.7, foam: 1, vegetationDensity: 1, grass: true,
  props: true, terrainPhotoTextures: true, fogDensity: 1, exposure: 1.0, saturation: 1.1,
  environmentIntensity: 0.55, shadowTint: 1, highlightTint: 1, vignette: 0.22, sunAzimuth: 2.0, sunElevation: 0.66,
};

export const PRESETS: Record<QualityPreset, RenderSettings> = {
  low: { ...BASE, renderScale: 0.75, shadowMapSize: 1024, ao: false, contactShadows: false, contactSkirts: 0.9, bloom: false, godRays: false,
    cloudShadows: false, reflections: false, reflectionScale: 0.25, waterRefraction: false, vegetationDensity: 0.5, grass: false },
  medium: { ...BASE, renderScale: 1, shadowMapSize: 2048, ao: true, contactShadows: true, contactSkirts: 0.8, godRays: false,
    reflectionScale: 0.35, vegetationDensity: 0.8 },
  high: { ...BASE },
  ultra: { ...BASE, shadowMapSize: 4096, reflectionScale: 1, vegetationDensity: 1.3, aoIntensity: 1.2 },
};

export const DEFAULT_SETTINGS: RenderSettings = PRESETS.high;
