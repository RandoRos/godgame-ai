// Pure logic for the dev-only Look panel (#83, #84): colour and range specs, validation, storage
// persistence, JSON copy/paste parsing, debounced controller, and dev/URL gating. No DOM or three.js, runs in Vitest.
import {
  DEFAULT_LOOK, LOOK_RANGES, clampLookNumber, isLookNumberKey, isValidHex, normalizeHex,
  type LookColorKey, type LookKey, type LookNumberKey, type LookSettings,
} from '../render/look';

export const LOOK_STORAGE_KEY = 'gg.lookSettings';

/** Sub-headings of the Look section, in display order. */
export const LOOK_GROUPS = ['Grade', 'Water', 'Sun', 'Ambient', 'Sky', 'Fog', 'Terrain', 'Foliage'] as const;
export type LookGroup = (typeof LOOK_GROUPS)[number];

export interface ColorSpec {
  kind: 'color';
  key: LookColorKey;
  group: LookGroup;
  label: string;
  hint?: string;
}

export interface LookRangeSpec {
  kind: 'range';
  key: LookNumberKey;
  group: LookGroup;
  label: string;
  min: number;
  max: number;
  step: number;
  hint?: string;
}

export type LookSpec = ColorSpec | LookRangeSpec;

const range = (key: LookNumberKey, group: LookGroup, label: string, hint: string): LookRangeSpec => ({
  kind: 'range', key, group, label, hint, ...LOOK_RANGES[key],
});

export const LOOK_SPECS: readonly LookSpec[] = [
  {
    key: 'shadowTintColor',
    group: 'Grade',
    label: 'Shadow tint',
    kind: 'color',
    hint: 'Colour-grade tint for dark shadows (postPipeline uShadowTint; scales with the Shadow tint slider).',
  },
  {
    key: 'highlightTintColor',
    group: 'Grade',
    label: 'Highlight tint',
    kind: 'color',
    hint: 'Colour-grade tint for bright highlights (postPipeline uHighTint; scales with the Highlight tint slider).',
  },
  {
    key: 'godRayColor',
    group: 'Grade',
    label: 'God-ray colour',
    kind: 'color',
    hint: 'Tint of sun-projected god rays (postPipeline uRayColor; requires God rays enabled, off on Low/Medium).',
  },
  {
    key: 'seaWaterColor',
    group: 'Water',
    label: 'Sea water colour',
    kind: 'color',
    hint: 'Ocean shallow-to-deep water body colour and adaptive absorption (ocean.ts).',
  },
  {
    key: 'riverWaterColor',
    group: 'Water',
    label: 'River water colour',
    kind: 'color',
    hint: 'River and lake water body colour ramp (freshwater.ts).',
  },
  range('sunIntensity', 'Sun', 'Sun intensity', 'Peak directional sun intensity (envLight.ts); fades out towards the horizon.'),
  { key: 'sunColorLow', group: 'Sun', label: 'Sun colour, low', kind: 'color', hint: 'Sun colour near the horizon (sine of elevation below ~0.05).' },
  { key: 'sunColorMid', group: 'Sun', label: 'Sun colour, mid', kind: 'color', hint: 'Sun colour at mid elevation (~20-27 degrees).' },
  { key: 'sunColorHigh', group: 'Sun', label: 'Sun colour, high', kind: 'color', hint: 'Sun colour near noon (sine of elevation above ~0.9).' },
  range('shadowSoftness', 'Sun', 'Shadow softness', 'PCF shadow filter radius on High; Medium and Low use 0.75x and 0.5x.'),
  { key: 'hemiSkyColor', group: 'Ambient', label: 'Hemisphere sky', kind: 'color', hint: 'Hemisphere bounce colour from above (envLight.ts).' },
  { key: 'hemiGroundColor', group: 'Ambient', label: 'Hemisphere ground', kind: 'color', hint: 'Hemisphere bounce colour from below (envLight.ts).' },
  range('hemiBase', 'Ambient', 'Hemisphere base', 'Hemisphere intensity at sunset; adds Hemisphere range as the sun climbs.'),
  range('hemiRange', 'Ambient', 'Hemisphere range', 'Extra hemisphere intensity at high sun (base + range x elevation).'),
  range('skyGain', 'Sky', 'Sky gain', 'Physical sky brightness (envSky.ts); also changes image-based light after a short re-bake.'),
  { key: 'skyHorizonDay', group: 'Sky', label: 'Horizon, day', kind: 'color', hint: 'Horizon haze colour at day: sky dome base, fog, water reflections, clouds, IBL.' },
  { key: 'skyHorizonDusk', group: 'Sky', label: 'Horizon, dusk', kind: 'color', hint: 'Horizon haze colour at a low sun.' },
  { key: 'skyZenithDay', group: 'Sky', label: 'Zenith, day', kind: 'color', hint: 'Zenith colour at day (water reflections and clouds).' },
  { key: 'skyZenithDusk', group: 'Sky', label: 'Zenith, dusk', kind: 'color', hint: 'Zenith colour at a low sun.' },
  { key: 'fogTint', group: 'Fog', label: 'Fog tint', kind: 'color', hint: 'Brightness-neutral hue tint on the fog, which follows the horizon colour. White = no tint.' },
  { key: 'terrainGrassBase', group: 'Terrain', label: 'Grass base', kind: 'color', hint: 'Base grass tint on flat meadow terrain (terrainLook.ts).' },
  { key: 'terrainGrassMeadow', group: 'Terrain', label: 'Grass meadow', kind: 'color', hint: 'Warm sunlit meadow patch tint (terrainLook.ts).' },
  { key: 'terrainGrassMoist', group: 'Terrain', label: 'Grass moist', kind: 'color', hint: 'Lush emerald grass tint in moist river valleys (terrainLook.ts).' },
  { key: 'terrainGrassDry', group: 'Terrain', label: 'Grass dry', kind: 'color', hint: 'Warm sun-dried grass tint on arid slopes and highlands (terrainLook.ts).' },
  { key: 'terrainGrassHigh', group: 'Terrain', label: 'Grass high ground', kind: 'color', hint: 'High-altitude grass tint above elevation 6 (terrainLook.ts).' },
  { key: 'terrainCliffDark', group: 'Terrain', label: 'Cliff strata, dark', kind: 'color', hint: 'Dark earth & shadow cliff strata bands (terrainLook.ts).' },
  { key: 'terrainCliffWarm', group: 'Terrain', label: 'Cliff strata, warm', kind: 'color', hint: 'Warm ochre & pale sandstone cliff strata bands (terrainLook.ts).' },
  { key: 'terrainRockPeak', group: 'Terrain', label: 'Rock peak', kind: 'color', hint: 'High-elevation rocky peak colour (terrainLook.ts).' },
  { key: 'terrainPebble', group: 'Terrain', label: 'Riverbed pebbles', kind: 'color', hint: 'Underwater river & lake pebble tint (terrainLook.ts).' },
  { key: 'terrainSilt', group: 'Terrain', label: 'Riverbed silt', kind: 'color', hint: 'Underwater river & lake silt tint (terrainLook.ts).' },
  { key: 'foliageBroadleafTint', group: 'Foliage', label: 'Broadleaf canopy', kind: 'color', hint: 'Live tint multiplier for oak & birch leaves and leaf-tuft cards (foliage.ts). White = baseline.' },
  { key: 'foliageBushTint', group: 'Foliage', label: 'Bush canopy', kind: 'color', hint: 'Live tint multiplier for bush foliage (foliage.ts). White = baseline.' },
  { key: 'foliageConiferTint', group: 'Foliage', label: 'Conifer canopy', kind: 'color', hint: 'Live tint multiplier for pine & spruce needles (foliage.ts). White = baseline.' },
  { key: 'foliageTrunkTint', group: 'Foliage', label: 'Tree trunks', kind: 'color', hint: 'Live tint multiplier for tree trunks & branches (foliage.ts). White = baseline.' },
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

type LookPatch = Partial<Record<LookKey, string | number>>;

/**
 * Keep only recognised Look keys with valid values: colours as `#rrggbb` (normalised lowercase),
 * numbers as finite numbers clamped to `LOOK_RANGES`. Wrong-typed values are dropped.
 */
export function sanitizeLookPatch(patch: Partial<Record<string, unknown>>): Partial<LookSettings> {
  const out: LookPatch = {};
  for (const key of LOOK_KEYS) {
    const raw = patch[key];
    if (isLookNumberKey(key)) {
      const n = clampLookNumber(key, raw);
      if (n !== null) out[key] = n;
    } else if (isValidHex(raw)) {
      out[key] = normalizeHex(raw, DEFAULT_LOOK[key] as string);
    }
  }
  return out as Partial<LookSettings>;
}

/** Diff `next` against `prev`, returning only fields that changed. */
export function diffLook(prev: LookSettings, next: LookSettings): Partial<LookSettings> {
  const out: LookPatch = {};
  for (const key of LOOK_KEYS) {
    if (prev[key] !== next[key]) out[key] = next[key];
  }
  return out as Partial<LookSettings>;
}

/** Slider readout: as many decimals as the step has. */
export function formatLookNumber(spec: LookRangeSpec, v: number): string {
  const dec = (String(spec.step).split('.')[1] ?? '').length;
  return v.toFixed(dec);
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
 * Rejects non-JSON, non-objects, or payloads with zero recognised valid Look fields.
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
    return { ok: false, error: 'No valid Look values found' };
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
