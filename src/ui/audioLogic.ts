// Pure logic for sound (#71, first used by house fires #77): audio settings (sanitising, persistence parsing), the
// fire loudness model (stage levels, distance from the camera's look-at point, zoom) and the gain smoothing. No DOM,
// no Web Audio; runs in Vitest. audio.ts plays the sound, fireAudio.ts feeds it.

export interface AudioSettings {
  /** Master volume 0..1. */
  master: number;
  /** Sound effects on/off. */
  sfx: boolean;
}

export const AUDIO_STORAGE_KEY = 'gg.audioSettings';
export const DEFAULT_AUDIO: Readonly<AudioSettings> = { master: 0.6, sfx: true };

/** Build valid AudioSettings from untrusted input; bad or missing fields come from `fallback`. */
export function sanitizeAudioSettings(raw: unknown, fallback: AudioSettings = DEFAULT_AUDIO): AudioSettings {
  const out: AudioSettings = { ...fallback };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const src = raw as Record<string, unknown>;
  if (typeof src.master === 'number' && Number.isFinite(src.master)) out.master = Math.min(1, Math.max(0, src.master));
  if (typeof src.sfx === 'boolean') out.sfx = src.sfx;
  return out;
}

/** Parse what is stored under AUDIO_STORAGE_KEY; garbage or null yields `fallback`. */
export function parseStoredAudio(text: string | null, fallback: AudioSettings = DEFAULT_AUDIO): AudioSettings {
  if (!text) return { ...fallback };
  try {
    return sanitizeAudioSettings(JSON.parse(text), fallback);
  } catch {
    return { ...fallback };
  }
}

/** Loudness of one fire by its smoothed stage levels (fireFx FireSoundSource): ignition low, engulfed full, ruin low. */
export const STAGE_LOUDNESS = { ignite: 0.3, engulf: 1, ruin: 0.12 } as const;

export function fireLoudness(s: { ignite: number; engulf: number; ruin: number }): number {
  return Math.max(0, s.ignite * STAGE_LOUDNESS.ignite + s.engulf * STAGE_LOUDNESS.engulf + s.ruin * STAGE_LOUDNESS.ruin);
}

/** Ground distance (world units) from the look-at point at which a fire is at half loudness. */
export const HALF_DISTANCE = 6;
/** Camera distance at which zoom attenuation starts, and the floor it never goes below. */
export const ZOOM_NEAR = 12, ZOOM_FLOOR = 0.15;

/** Distance falloff 1 / (1 + (d / HALF_DISTANCE)²): 1 at the look-at point, 0.5 at HALF_DISTANCE. */
export function distanceGain(d: number): number {
  const k = Math.max(0, d) / HALF_DISTANCE;
  return 1 / (1 + k * k);
}

/** Zoom falloff: full up to ZOOM_NEAR from the look-at point, then ∝ ZOOM_NEAR / dist, floored at ZOOM_FLOOR. */
export function zoomGain(camDist: number): number {
  if (!(camDist > ZOOM_NEAR)) return 1;
  return Math.max(ZOOM_FLOOR, ZOOM_NEAR / camDist);
}

/**
 * Where the camera looks: the point on the plane y = `groundY` along the view direction, or, when looking at or
 * above the horizon, a point `fallback` units ahead. Writes into `out`; returns the camera's distance to it.
 */
export function lookAtPoint(
  cam: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, groundY: number,
  out: { x: number; y: number; z: number }, fallback = 20,
): number {
  let t = fallback;
  if (dir.y < -1e-3) t = Math.min(200, (groundY - cam.y) / dir.y);
  if (!(t > 0)) t = fallback;
  out.x = cam.x + dir.x * t; out.y = cam.y + dir.y * t; out.z = cam.z + dir.z * t;
  return t;
}

/**
 * Summed fire loudness heard at a look-at point. Fires add in power (√Σ g²), so ten small fires are louder than one
 * but not ten times; the result is soft-clipped to ≤ 1 (tanh-like x / (1 + x) curve above 0.7).
 */
export function fireMix(
  fires: readonly { x: number; z: number; ignite: number; engulf: number; ruin: number }[],
  look: { x: number; z: number }, camDist: number,
): number {
  let p = 0;
  for (const f of fires) {
    const g = fireLoudness(f) * distanceGain(Math.hypot(f.x - look.x, f.z - look.z));
    p += g * g;
  }
  const s = Math.sqrt(p) * zoomGain(camDist);
  return s <= 0.7 ? s : 0.7 + (0.3 * (s - 0.7)) / (0.3 + (s - 0.7));
}

/** Output gain for a loop: mix × master, 0 when sound effects are off or the page is hidden. */
export function outputGain(mix: number, settings: AudioSettings, hidden: boolean): number {
  if (!settings.sfx || hidden) return 0;
  return Math.max(0, Math.min(1, mix)) * settings.master;
}
