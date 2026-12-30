// Pure logic for the dev-only Look panel (#83): colour specs, validation, storage persistence,
// JSON copy/paste parsing, and dev/URL gating. No DOM or three.js, runs in Vitest.
import { DEFAULT_LOOK, isValidHex, normalizeHex, type LookKey, type LookSettings } from '../render/look';

export const LOOK_STORAGE_KEY = 'gg.lookSettings';

export interface ColorSpec {
  kind: 'color';
  key: LookKey;
  label: string;
  hint?: string;
}

export const LOOK_SPECS: readonly ColorSpec[] = [
  { key: 'shadowTintColor', label: 'Shadow tint', kind: 'color', hint: 'Colour-grade tint applied to dark shadows (postPipeline uShadowTint).' },
  { key: 'highlightTintColor', label: 'Highlight tint', kind: 'color', hint: 'Colour-grade tint applied to bright highlights (postPipeline uHighTint).' },
  { key: 'godRayColor', label: 'God-ray colour', kind: 'color', hint: 'Tint of sun-projected god rays (postPipeline uRayColor).' },
  { key: 'seaWaterColor', label: 'Sea water colour', kind: 'color', hint: 'Ocean shallow-to-deep water body colour (ocean.ts).' },
  { key: 'riverWaterColor', label: 'River water colour', kind: 'color', hint: 'River and lake water body colour (freshwater.ts).' },
];

const LOOK_KEYS: readonly LookKey[] = LOOK_SPECS.map((s) => s.key);

/**
 * True when the dev-only Look section should be shown: always in dev builds (`import.meta.env.DEV`),
 * or in production builds when the URL contains `?look` (unless explicitly disabled with `?look=0` or `?look=false`).
 */
export function isLookEnabled(isDev: boolean, search = ''): boolean {
  if (isDev) return true;
  if (!search) return false;
  const params = new URLSearchParams(search);
  if (!params.has('look')) return false;
  const v = (params.get('look') ?? '').trim().toLowerCase();
  return v !== '0' && v !== 'false';
}

/** Keep only recognised Look keys with valid `#rrggbb` hex values (normalised lowercase). */
export function sanitizeLookPatch(patch: Partial<Record<string, unknown>>): Partial<LookSettings> {
  const out: Partial<LookSettings> = {};
  for (const key of LOOK_KEYS) {
    const raw = patch[key];
    if (isValidHex(raw)) out[key] = normalizeHex(raw, DEFAULT_LOOK[key]);
  }
  return out;
}

/** Diff `next` against `prev`, returning only fields that changed. */
export function diffLook(prev: LookSettings, next: LookSettings): Partial<LookSettings> {
  const out: Partial<LookSettings> = {};
  for (const key of LOOK_KEYS) {
    if (prev[key] !== next[key]) out[key] = next[key];
  }
  return out;
}

/** Restore stored Look values over `fallback`; invalid JSON or fields fall back safely. */
export function parseStoredLook(raw: string | null, fallback: LookSettings = DEFAULT_LOOK): LookSettings {
  if (!raw) return { ...fallback };
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ...fallback };
    return { ...fallback, ...sanitizeLookPatch(obj as Record<string, unknown>) };
  } catch {
    return { ...fallback };
  }
}

export function serializeLook(look: LookSettings): string {
  return JSON.stringify(look, null, 2);
}

export type LookPasteResult =
  | { ok: true; values: LookSettings; appliedKeys: LookKey[] }
  | { ok: false; error: string };

/**
 * Parse pasted clipboard JSON into validated Look values merged over `base`.
 * Rejects non-JSON, non-objects, or payloads with zero recognised valid `#rrggbb` Look fields.
 */
export function parseLookJson(text: string, base: LookSettings = DEFAULT_LOOK): LookPasteResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: 'Clipboard is empty' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'Invalid JSON' };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Expected a JSON object' };
  }
  const clean = sanitizeLookPatch(parsed as Record<string, unknown>);
  const appliedKeys = Object.keys(clean) as LookKey[];
  if (appliedKeys.length === 0) {
    return { ok: false, error: 'No valid Look colours found' };
  }
  return { ok: true, values: { ...base, ...clean }, appliedKeys };
}
