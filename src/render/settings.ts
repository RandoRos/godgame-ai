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
  /** Short screen-space contact shadow raymarch along the sun (grounds villagers, fences, grass). */
  contactShadows: boolean;
  bloom: boolean;
  bloomStrength: number; // 0..1.5
  godRays: boolean;
  clouds: boolean;
  cloudShadows: boolean;
  /** Temporal Reprojection Anti-Aliasing (TRAA). */
  antialias: boolean;
  /** Planar reflections on the sea. */
  reflections: boolean;
  reflectionScale: number; // 0.25..1, fraction of render size
  waveHeight: number; // 0..2, 1 = default
  waveChoppiness: number; // 0..2
  waterClarity: number; // 0..1, how far you see into shallows
  foam: number; // 0..2
  vegetationDensity: number; // 0..1.5
  grass: boolean; // grass tufts
  props: boolean; // fields, animals, fences
  fogDensity: number; // 0..2, 1 = default
  exposure: number; // 0.5..2
  saturation: number; // 0..2
  sunAzimuth: number; // radians
  sunElevation: number; // radians, 0.05..1.5
}

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

const BASE: RenderSettings = {
  renderScale: 1, shadows: true, shadowMapSize: 4096, ao: true, aoIntensity: 1, contactShadows: true,
  bloom: true, bloomStrength: 0.35, godRays: true, clouds: true, cloudShadows: true,
  antialias: true, reflections: true, reflectionScale: 0.5, waveHeight: 1,
  waveChoppiness: 1, waterClarity: 0.7, foam: 1, vegetationDensity: 1, grass: true,
  props: true, fogDensity: 1, exposure: 1.1, saturation: 1.1, sunAzimuth: 2.0, sunElevation: 0.73,
};

export const PRESETS: Record<QualityPreset, RenderSettings> = {
  low: { ...BASE, renderScale: 0.75, shadowMapSize: 1024, ao: false, contactShadows: false, bloom: false, godRays: false,
    cloudShadows: false, reflections: false, reflectionScale: 0.25, vegetationDensity: 0.5, grass: false },
  medium: { ...BASE, renderScale: 1, shadowMapSize: 2048, ao: true, contactShadows: true, godRays: false,
    reflectionScale: 0.35, vegetationDensity: 0.8 },
  high: { ...BASE },
  ultra: { ...BASE, shadowMapSize: 4096, reflectionScale: 1, vegetationDensity: 1.3, aoIntensity: 1.2 },
};

export const DEFAULT_SETTINGS: RenderSettings = PRESETS.high;
