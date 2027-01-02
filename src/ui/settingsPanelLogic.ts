// Pure logic for the visual settings panel: control specs, validation/clamping, persistence parsing,
// patch diffing, preset matching, slider throttling and the FPS sparkline. No DOM, runs in Vitest.
// Type-only import: the render module owns the RenderSettings contract and presets are passed in.
import type { QualityPreset, RenderSettings } from '../render/settings';

export type SettingKey = keyof RenderSettings;

export const SETTINGS_STORAGE_KEY = 'gg.renderSettings';

export const SETTING_GROUPS = ['Performance', 'Lighting', 'Effects', 'Water', 'World'] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];

export const PRESET_ORDER: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];
export const PRESET_LABEL: Record<QualityPreset, string> = { low: 'Low', medium: 'Medium', high: 'High', ultra: 'Ultra' };

type Unit = 'x' | '%' | 'deg' | 'num';

interface SpecBase {
  key: SettingKey;
  label: string;
  group: SettingGroup;
  /** Disabled (greyed) while this boolean setting is off. */
  dep?: SettingKey;
  hint?: string;
}
export interface ToggleSpec extends SpecBase { kind: 'toggle' }
export interface RangeSpec extends SpecBase {
  kind: 'range'; min: number; max: number; step: number; unit: Unit;
  /** Angles wrap into [min, max) instead of clamping. */
  wrap?: boolean;
}
export interface ChoiceSpec extends SpecBase { kind: 'choice'; options: readonly number[]; labels: readonly string[] }
export type SettingSpec = ToggleSpec | RangeSpec | ChoiceSpec;

const TAU = Math.PI * 2;

/** Every RenderSettings field, in display order. Ranges follow the comments in src/render/settings.ts. */
export const SETTING_SPECS: readonly SettingSpec[] = [
  { key: 'renderScale', label: 'Render scale', group: 'Performance', kind: 'range', min: 0.5, max: 1, step: 0.05, unit: '%', hint: 'Internal resolution. Lower is faster.' },
  { key: 'antialias', label: 'Anti-aliasing (TRAA)', group: 'Performance', kind: 'toggle', hint: 'Temporal Reprojection Anti-Aliasing via motion vectors.' },
  { key: 'shadows', label: 'Shadows (CSM)', group: 'Performance', kind: 'toggle', hint: '3-cascade Cascaded Shadow Maps.' },
  { key: 'shadowMapSize', label: 'Shadow cascades', group: 'Performance', kind: 'choice', options: [1024, 2048, 4096], labels: ['1K', '2K', '4K'], dep: 'shadows', hint: 'Per-cascade resolution: 512px (1K), 1024px (2K), or 2048px (4K).' },

  { key: 'sunAzimuth', label: 'Sun direction', group: 'Lighting', kind: 'range', min: 0, max: TAU, step: Math.PI / 180, unit: 'deg', wrap: true },
  { key: 'sunElevation', label: 'Sun elevation', group: 'Lighting', kind: 'range', min: 0.05, max: 1.5, step: Math.PI / 360, unit: 'deg' },
  { key: 'exposure', label: 'Exposure', group: 'Lighting', kind: 'range', min: 0.5, max: 2, step: 0.01, unit: 'num' },
  { key: 'saturation', label: 'Saturation', group: 'Lighting', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'num' },
  { key: 'fogDensity', label: 'Fog', group: 'Lighting', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x' },
  { key: 'environmentIntensity', label: 'Sky light (environment)', group: 'Lighting', kind: 'range', min: 0, max: 1.5, step: 0.01, unit: 'num', hint: 'Image-based light from the sky on every material.' },
  { key: 'shadowTint', label: 'Shadow tint (cool)', group: 'Lighting', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x', hint: 'Blue tint in dark areas. 0 is neutral.' },
  { key: 'highlightTint', label: 'Highlight tint (warm)', group: 'Lighting', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x', hint: 'Warm tint in bright areas. 0 is neutral.' },
  { key: 'vignette', label: 'Vignette', group: 'Lighting', kind: 'range', min: 0, max: 0.6, step: 0.01, unit: 'num' },

  { key: 'ao', label: 'Ambient occlusion (GTAO)', group: 'Effects', kind: 'toggle', hint: 'Half-resolution Ground-Truth Ambient Occlusion.' },
  { key: 'aoIntensity', label: 'AO intensity', group: 'Effects', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'num', dep: 'ao' },
  { key: 'aoRadius', label: 'AO radius', group: 'Effects', kind: 'range', min: 0.5, max: 4, step: 0.05, unit: 'num', dep: 'ao', hint: 'How far occlusion reaches, in world units.' },
  { key: 'aoSamples', label: 'AO samples', group: 'Effects', kind: 'choice', options: [8, 12, 16], labels: ['8', '12', '16'], dep: 'ao', hint: 'More samples are smoother and cost more GPU time.' },
  { key: 'contactShadows', label: 'Contact shadows', group: 'Effects', kind: 'toggle', hint: 'Short screen-space sun raymarch grounding villagers, fences and grass.' },
  { key: 'contactSkirts', label: 'Ground shadows (baked)', group: 'Effects', kind: 'range', min: 0, max: 1.5, step: 0.01, unit: 'x', hint: 'Soft dark skirts under houses, props, trees and villagers. Works on every preset; 0 is off.' },
  { key: 'bloom', label: 'Bloom', group: 'Effects', kind: 'toggle' },
  { key: 'bloomStrength', label: 'Bloom strength', group: 'Effects', kind: 'range', min: 0, max: 1.5, step: 0.01, unit: 'num', dep: 'bloom' },
  { key: 'bloomThreshold', label: 'Bloom threshold', group: 'Effects', kind: 'range', min: 0, max: 3, step: 0.01, unit: 'num', dep: 'bloom', hint: 'Only pixels brighter than this glow.' },
  { key: 'bloomRadius', label: 'Bloom radius', group: 'Effects', kind: 'range', min: 0, max: 1, step: 0.01, unit: 'num', dep: 'bloom' },
  { key: 'godRays', label: 'God rays', group: 'Effects', kind: 'toggle' },
  { key: 'godRayStrength', label: 'God ray strength', group: 'Effects', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x', dep: 'godRays' },
  { key: 'clouds', label: 'Clouds', group: 'Effects', kind: 'toggle' },
  { key: 'cloudShadows', label: 'Cloud shadows', group: 'Effects', kind: 'toggle', dep: 'clouds' },
  { key: 'cloudShadowDarkness', label: 'Cloud shadow darkness', group: 'Effects', kind: 'range', min: 0, max: 1, step: 0.01, unit: '%', dep: 'cloudShadows' },

  { key: 'reflections', label: 'Reflections', group: 'Water', kind: 'toggle' },
  { key: 'reflectionScale', label: 'Reflection resolution', group: 'Water', kind: 'range', min: 0.25, max: 1, step: 0.05, unit: '%', dep: 'reflections' },
  { key: 'waterRefraction', label: 'Refraction & caustics', group: 'Water', kind: 'toggle', hint: 'Screen-space refraction, scene-depth tinting and underwater caustics on sea and rivers.' },
  { key: 'waveHeight', label: 'Wave height', group: 'Water', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x' },
  { key: 'waveChoppiness', label: 'Choppiness', group: 'Water', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x' },
  { key: 'waterClarity', label: 'Clarity', group: 'Water', kind: 'range', min: 0, max: 1, step: 0.01, unit: '%' },
  { key: 'foam', label: 'Foam', group: 'Water', kind: 'range', min: 0, max: 2, step: 0.01, unit: 'x' },

  { key: 'vegetationDensity', label: 'Vegetation density', group: 'World', kind: 'range', min: 0, max: 1.5, step: 0.05, unit: '%' },
  { key: 'grass', label: 'Grass tufts', group: 'World', kind: 'toggle' },
  { key: 'props', label: 'Props (fields, animals, fences)', group: 'World', kind: 'toggle' },
  { key: 'terrainPhotoTextures', label: 'Photo terrain textures', group: 'World', kind: 'toggle', hint: 'Grass and dirt from the art texture sheets instead of procedural ones. Switching recompiles the terrain shader (short hitch).' },
];

const SPEC_BY_KEY = new Map<SettingKey, SettingSpec>(SETTING_SPECS.map((s) => [s.key, s]));
export function specFor(key: SettingKey): SettingSpec | undefined {
  return SPEC_BY_KEY.get(key);
}

/** Validate one value. Returns the clamped/normalised value, or undefined if it can't be used. */
export function sanitizeValue<K extends SettingKey>(key: K, v: unknown): RenderSettings[K] | undefined {
  const spec = SPEC_BY_KEY.get(key);
  if (!spec) return undefined;
  if (spec.kind === 'toggle') return typeof v === 'boolean' ? (v as RenderSettings[K]) : undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  if (spec.kind === 'choice') {
    let best = spec.options[0]!;
    for (const o of spec.options) if (Math.abs(o - v) < Math.abs(best - v)) best = o;
    return best as RenderSettings[K];
  }
  if (spec.wrap) {
    const span = spec.max - spec.min;
    return (spec.min + ((((v - spec.min) % span) + span) % span)) as RenderSettings[K];
  }
  return Math.min(spec.max, Math.max(spec.min, v)) as RenderSettings[K];
}

/** Build a complete, valid RenderSettings from untrusted input. Bad or missing fields come from `fallback`. */
export function sanitizeSettings(raw: unknown, fallback: RenderSettings): RenderSettings {
  const out: RenderSettings = { ...fallback };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  for (const spec of SETTING_SPECS) {
    const v = sanitizeValue(spec.key, src[spec.key]);
    if (v !== undefined) (out as unknown as Record<string, unknown>)[spec.key] = v;
  }
  return out;
}

/** Validate a partial patch (e.g. from set()); unknown keys and invalid values are dropped. */
export function sanitizePatch(raw: Partial<RenderSettings>): Partial<RenderSettings> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const c = sanitizeValue(k as SettingKey, v);
    if (c !== undefined) out[k] = c;
  }
  return out as Partial<RenderSettings>;
}

/** Parse what's stored under SETTINGS_STORAGE_KEY. Garbage or null yields `fallback`. */
export function parseStoredSettings(text: string | null, fallback: RenderSettings): RenderSettings {
  if (!text) return { ...fallback };
  try {
    return sanitizeSettings(JSON.parse(text), fallback);
  } catch {
    return { ...fallback };
  }
}

/** Plain, pretty JSON of every setting in spec order (what "Copy settings" puts on the clipboard). */
export function serializeSettings(s: RenderSettings): string {
  const o: Record<string, unknown> = {};
  for (const spec of SETTING_SPECS) {
    const v = s[spec.key];
    o[spec.key] = typeof v === 'number' ? Math.round(v * 10000) / 10000 : v;
  }
  return JSON.stringify(o, null, 2);
}

const EPS = 1e-4;
function same(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= EPS;
  return a === b;
}

/** Fields of `to` that differ from `from`. */
export function diffSettings(from: RenderSettings, to: RenderSettings): Partial<RenderSettings> {
  const out: Record<string, unknown> = {};
  for (const spec of SETTING_SPECS) if (!same(from[spec.key], to[spec.key])) out[spec.key] = to[spec.key];
  return out as Partial<RenderSettings>;
}

/** The preset `s` equals, or null for "Custom". Checks in PRESET_ORDER, so identical presets resolve to the first. */
export function matchPreset(s: RenderSettings, presets: Record<QualityPreset, RenderSettings>): QualityPreset | null {
  for (const p of PRESET_ORDER) if (Object.keys(diffSettings(presets[p], s)).length === 0) return p;
  return null;
}

/** Label for the header badge: "High" or "Custom". */
export function presetLabel(s: RenderSettings, presets: Record<QualityPreset, RenderSettings>): string {
  const p = matchPreset(s, presets);
  return p ? PRESET_LABEL[p] : 'Custom';
}

export function isEnabled(spec: SettingSpec, s: RenderSettings): boolean {
  return !spec.dep || s[spec.dep] === true;
}

export function formatSettingValue(spec: SettingSpec, v: unknown): string {
  if (spec.kind === 'toggle') return v ? 'On' : 'Off';
  const n = Number(v);
  if (spec.kind === 'choice') {
    const i = spec.options.indexOf(n);
    return i >= 0 ? spec.labels[i]! : String(n);
  }
  switch (spec.unit) {
    case '%': return `${Math.round(n * 100)}%`;
    case 'deg': return `${Math.round((n * 180) / Math.PI)}°`;
    case 'x': return `${n.toFixed(2)}×`;
    default: return n.toFixed(2);
  }
}

export interface ThrottleTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export interface PatchThrottle {
  /** Merge a patch. Flushes now if `intervalMs` passed since the last flush, else schedules a trailing flush. */
  push(patch: Partial<RenderSettings>): void;
  /** Flush anything pending immediately. */
  flush(): void;
  dispose(): void;
}

/** Coalesce rapid slider patches into at most one `emit` per interval (leading + trailing edge). */
export function createPatchThrottle(
  intervalMs: number,
  emit: (patch: Partial<RenderSettings>) => void,
  timers: ThrottleTimers,
  now: () => number,
): PatchThrottle {
  let pending: Partial<RenderSettings> | null = null;
  let last = -Infinity;
  let handle: unknown = null;
  const flush = (): void => {
    if (handle !== null) { timers.clear(handle); handle = null; }
    if (!pending) return;
    const p = pending;
    pending = null;
    last = now();
    emit(p);
  };
  return {
    push(patch) {
      pending = { ...pending, ...patch };
      const wait = intervalMs - (now() - last);
      if (wait <= 0) flush();
      else if (handle === null) handle = timers.set(() => { handle = null; flush(); }, wait);
    },
    flush,
    dispose() {
      if (handle !== null) timers.clear(handle);
      handle = null;
      pending = null;
    },
  };
}

/** Append to a fixed-length sample ring (oldest dropped). Mutates and returns `buf`. */
export function pushSample(buf: number[], v: number, max: number): number[] {
  buf.push(Number.isFinite(v) ? Math.max(0, v) : 0);
  while (buf.length > max) buf.shift();
  return buf;
}

/**
 * SVG path for an FPS sparkline. Newest sample at the right edge; y is scaled to `ceil` (values above
 * it are pinned to the top). Returns '' for fewer than two samples.
 */
export function sparklinePath(samples: readonly number[], w: number, h: number, ceil: number, slots = samples.length): string {
  if (samples.length < 2) return '';
  const dx = w / Math.max(1, slots - 1);
  const x0 = w - dx * (samples.length - 1);
  return samples
    .map((v, i) => {
      const y = h - (Math.min(v, ceil) / ceil) * h;
      return `${i ? 'L' : 'M'}${(x0 + i * dx).toFixed(1)} ${y.toFixed(1)}`;
    })
    .join('');
}

/** Colour band for an FPS value. */
export function fpsTier(fps: number): 'good' | 'ok' | 'bad' {
  return fps >= 50 ? 'good' : fps >= 30 ? 'ok' : 'bad';
}
