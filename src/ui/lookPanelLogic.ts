// Pure logic for the dev-only Look panel (#83): colour specs, validation, storage persistence,
// JSON copy/paste parsing, debounced controller, and dev/URL gating. No DOM or three.js, runs in Vitest.
import { DEFAULT_LOOK, isValidHex, normalizeHex, type LookKey, type LookSettings } from '../render/look';

export const LOOK_STORAGE_KEY = 'gg.lookSettings';

export interface ColorSpec {
  kind: 'color';
  key: LookKey;
  label: string;
  hint?: string;
}

export const LOOK_SPECS: readonly ColorSpec[] = [
  {
    key: 'shadowTintColor',
    label: 'Shadow tint',
    kind: 'color',
    hint: 'Colour-grade tint for dark shadows (postPipeline uShadowTint; scales with the Shadow tint slider).',
  },
  {
    key: 'highlightTintColor',
    label: 'Highlight tint',
    kind: 'color',
    hint: 'Colour-grade tint for bright highlights (postPipeline uHighTint; scales with the Highlight tint slider).',
  },
  {
    key: 'godRayColor',
    label: 'God-ray colour',
    kind: 'color',
    hint: 'Tint of sun-projected god rays (postPipeline uRayColor; requires God rays enabled, off on Low/Medium).',
  },
  {
    key: 'seaWaterColor',
    label: 'Sea water colour',
    kind: 'color',
    hint: 'Ocean shallow-to-deep water body colour and adaptive absorption (ocean.ts).',
  },
  {
    key: 'riverWaterColor',
    label: 'River water colour',
    kind: 'color',
    hint: 'River and lake water body colour ramp (freshwater.ts).',
  },
];

const LOOK_KEYS: readonly LookKey[] = LOOK_SPECS.map((s) => s.key);
const LOOK_KEY_SET: ReadonlySet<string> = new Set(LOOK_KEYS);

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
  | { ok: true; values: LookSettings; appliedKeys: LookKey[]; ignoredKeys: string[] }
  | { ok: false; error: string };

/**
 * Parse pasted clipboard JSON into validated Look values merged over `base`.
 * Rejects non-JSON, non-objects, or payloads with zero recognised valid `#rrggbb` Look fields.
 * Reports unknown or invalid own keys in `ignoredKeys` so the UI can surface feedback.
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
  const obj = parsed as Record<string, unknown>;
  const clean = sanitizeLookPatch(obj);
  const appliedKeys = Object.keys(clean) as LookKey[];
  const ignoredKeys: string[] = [];
  for (const k of Object.keys(obj)) {
    if (!LOOK_KEY_SET.has(k) || !(k in clean)) ignoredKeys.push(k);
  }
  if (appliedKeys.length === 0) {
    return { ok: false, error: 'No valid Look colours found' };
  }
  return { ok: true, values: { ...base, ...clean }, appliedKeys, ignoredKeys };
}

/** Human-readable status summary for a successful paste, noting ignored/invalid keys if any. */
export function formatLookPasteStatus(appliedKeys: readonly LookKey[], ignoredKeys: readonly string[]): string {
  const n = appliedKeys.length;
  if (ignoredKeys.length === 0) return `Applied ${n} value${n === 1 ? '' : 's'}`;
  const preview = ignoredKeys.length <= 3
    ? ignoredKeys.join(', ')
    : `${ignoredKeys.slice(0, 3).join(', ')} +${ignoredKeys.length - 3}`;
  return `Applied ${n}, ignored ${ignoredKeys.length} (${preview})`;
}

export interface LookTimer {
  set(fn: () => void, ms: number): unknown;
  clear(id: unknown): void;
}

export interface LookControllerOptions {
  initial: LookSettings;
  defaults?: LookSettings;
  readStore(): string | null;
  writeStore(raw: string): void;
  onChange(patch: Partial<LookSettings>): void;
  onRender?(): void;
  saveDelayMs?: number;
  timer?: LookTimer;
}

export interface LookController {
  get(): LookSettings;
  defaults: LookSettings;
  isModified(): boolean;
  commit(patch: Partial<LookSettings>): Partial<LookSettings>;
  reset(): Partial<LookSettings>;
  pasteText(raw: string): { ok: true; message: string; diff: Partial<LookSettings> } | { ok: false; error: string };
  dispose(): void;
}

/**
 * Pure state/persistence/paste controller for the Look panel (no DOM dependencies so it runs in Vitest).
 * Restores stored values over `initial`, emits only changed fields to `onChange`, debounces writes to
 * `gg.lookSettings`, and flushes any pending write on `dispose()`.
 */
export function createLookController(opts: LookControllerOptions): LookController {
  const defaults = { ...(opts.defaults ?? opts.initial) };
  let cur = parseStoredLook(opts.readStore(), opts.initial);
  const delay = opts.saveDelayMs ?? 200;
  const timer: LookTimer = opts.timer ?? {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  };
  let saveHandle: unknown = null;

  const scheduleSave = (): void => {
    if (saveHandle !== null) timer.clear(saveHandle);
    saveHandle = timer.set(() => {
      saveHandle = null;
      opts.writeStore(serializeLook(cur));
    }, delay);
  };

  const commit = (patch: Partial<LookSettings>): Partial<LookSettings> => {
    const clean = sanitizeLookPatch(patch);
    const next = { ...cur, ...clean };
    const diff = diffLook(cur, next);
    if (Object.keys(diff).length === 0) return diff;
    cur = next;
    opts.onRender?.();
    scheduleSave();
    opts.onChange(diff);
    return diff;
  };

  const restored = diffLook(opts.initial, cur);
  if (Object.keys(restored).length > 0) opts.onChange(restored);

  return {
    get: () => ({ ...cur }),
    defaults,
    isModified: () => Object.keys(diffLook(defaults, cur)).length > 0,
    commit,
    reset: () => commit(defaults),
    pasteText(raw: string) {
      const parsed = parseLookJson(raw, cur);
      if (!parsed.ok) return { ok: false, error: parsed.error };
      const diff = commit(parsed.values);
      return { ok: true, message: formatLookPasteStatus(parsed.appliedKeys, parsed.ignoredKeys), diff };
    },
    dispose() {
      if (saveHandle !== null) {
        timer.clear(saveHandle);
        saveHandle = null;
        opts.writeStore(serializeLook(cur));
      }
    },
  };
}
