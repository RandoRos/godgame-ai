import * as THREE from 'three';

/** Number of Gerstner components summed in the ocean shaders. */
export const WAVE_COUNT = 12;

export interface WaveSpectrum {
  /** Per wave: direction x, direction z, wavenumber k, angular frequency omega. */
  a: THREE.Vector4[];
  /** Per wave: vertical amplitude, horizontal (choppy) amplitude, wavelength, phase offset. */
  b: THREE.Vector4[];
  /** Largest crest height of the sum (for normalising crest/SSS terms). */
  peak: number;
}

/** Game-scale gravity: one unit is a tile (several metres), so waves travel a bit slower than 9.8 would give. */
const G = 9.8 * 0.32;

/**
 * Deterministic wind-sea spectrum: wavelengths spaced geometrically from `maxLen` down to `minLen`,
 * directions spread around the wind (wider for short waves), constant steepness k*A per component.
 * `height` scales amplitudes, `chop` scales horizontal (Gerstner) displacement. The total
 * horizontal steepness is clamped below 1 so the surface never loops over itself.
 */
export function makeSpectrum(out: WaveSpectrum | null, windAngle: number, height: number, chop: number,
  maxLen = 15, minLen = 0.7): WaveSpectrum {
  const s = out ?? {
    a: Array.from({ length: WAVE_COUNT }, () => new THREE.Vector4()),
    b: Array.from({ length: WAVE_COUNT }, () => new THREE.Vector4()),
    peak: 0,
  };
  // Fixed pseudo-random offsets (golden-ratio sequence) so the look is the same every run.
  const jitter = (i: number, k: number): number => ((i * 0.618034 + k * 0.414214) % 1) - 0.5;
  const steep = 0.034;
  const qTotal = Math.min(0.62 * chop * Math.max(height, 0.05), 0.9) / Math.max(height, 0.05);
  let peak = 0;
  for (let i = 0; i < WAVE_COUNT; i++) {
    const f = i / (WAVE_COUNT - 1);
    const len = maxLen * (minLen / maxLen) ** f;
    const k = (Math.PI * 2) / len;
    const omega = Math.sqrt(G * k);
    const spread = 0.35 + 0.9 * f;
    const ang = windAngle + jitter(i, 1) * 2 * spread + (i % 2 ? 0.25 : -0.25) * f;
    // Long swells a little steeper than the short chop so the big shapes read from the game camera.
    const kA = steep * (1.25 - 0.45 * f);
    const amp = (kA / k) * height;
    // Horizontal amplitude so that sum(k * H) = qTotal * height (Jacobian stays > 0).
    const horiz = (qTotal * height) / WAVE_COUNT / k;
    s.a[i].set(Math.cos(ang), Math.sin(ang), k, omega);
    s.b[i].set(amp, horiz, len, jitter(i, 3) * 12.566);
    peak += amp;
  }
  s.peak = Math.max(peak, 1e-3);
  return s;
}
