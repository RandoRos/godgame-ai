// Sound (#71, #77): audio settings sanitising and persistence, fire loudness by stage, distance and zoom, the mix,
// format picking, and the settings panel's Audio group.
import { describe, expect, it } from 'vitest';
import {
  AUDIO_STORAGE_KEY, DEFAULT_AUDIO, HALF_DISTANCE, ZOOM_FLOOR, ZOOM_NEAR, distanceGain, fireLoudness, fireMix,
  lookAtPoint, outputGain, parseStoredAudio, sanitizeAudioSettings, zoomGain,
} from '../src/ui/audioLogic';
import { pickPlayable } from '../src/ui/audio';

describe('audio settings', () => {
  it('defaults to 60% master volume with sound effects on, under its own storage key', () => {
    expect(DEFAULT_AUDIO).toEqual({ master: 0.6, sfx: true });
    expect(AUDIO_STORAGE_KEY).toBe('gg.audioSettings');
  });

  it('clamps the volume, keeps valid fields and drops garbage', () => {
    expect(sanitizeAudioSettings({ master: 3, sfx: false })).toEqual({ master: 1, sfx: false });
    expect(sanitizeAudioSettings({ master: -1 })).toEqual({ master: 0, sfx: true });
    expect(sanitizeAudioSettings({ master: Number.NaN, sfx: 'yes' })).toEqual(DEFAULT_AUDIO);
    expect(sanitizeAudioSettings([1, 2])).toEqual(DEFAULT_AUDIO);
    expect(sanitizeAudioSettings(null)).toEqual(DEFAULT_AUDIO);
  });

  it('parses stored JSON and falls back on null or broken text', () => {
    expect(parseStoredAudio('{"master":0.25,"sfx":false}')).toEqual({ master: 0.25, sfx: false });
    expect(parseStoredAudio('{oops')).toEqual(DEFAULT_AUDIO);
    expect(parseStoredAudio(null, { master: 0.1, sfx: true })).toEqual({ master: 0.1, sfx: true });
  });

  it('output gain is mix x master, silent when off or hidden', () => {
    expect(outputGain(0.5, { master: 0.6, sfx: true }, false)).toBeCloseTo(0.3);
    expect(outputGain(0.5, { master: 0.6, sfx: false }, false)).toBe(0);
    expect(outputGain(0.5, { master: 0.6, sfx: true }, true)).toBe(0);
    expect(outputGain(4, { master: 1, sfx: true }, false)).toBe(1);
  });
});

describe('fire loudness', () => {
  it('is low on ignition, full when engulfed, very low for a ruin', () => {
    const ign = fireLoudness({ ignite: 1, engulf: 0, ruin: 0 });
    const eng = fireLoudness({ ignite: 0, engulf: 1, ruin: 0 });
    const ruin = fireLoudness({ ignite: 0, engulf: 0, ruin: 1 });
    expect(eng).toBe(1);
    expect(ign).toBeLessThan(eng); expect(ign).toBeGreaterThan(ruin);
    expect(ruin).toBeLessThan(0.2); expect(ruin).toBeGreaterThan(0);
    expect(fireLoudness({ ignite: 0, engulf: 0, ruin: 0 })).toBe(0);
  });

  it('falls off with ground distance and with zoom', () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(HALF_DISTANCE)).toBeCloseTo(0.5);
    expect(distanceGain(HALF_DISTANCE * 3)).toBeLessThan(0.11);
    expect(zoomGain(5)).toBe(1);
    expect(zoomGain(ZOOM_NEAR * 2)).toBeCloseTo(0.5);
    expect(zoomGain(1e6)).toBe(ZOOM_FLOOR);
  });

  it('mixes fires in power and soft-clips at 1', () => {
    const one = fireMix([{ x: 0, z: 0, ignite: 0, engulf: 1, ruin: 0 }], { x: 0, z: 0 }, 10);
    const quiet = fireMix([{ x: 0, z: 0, ignite: 0.5, engulf: 0, ruin: 0 }], { x: 0, z: 0 }, 10);
    expect(quiet).toBeCloseTo(0.15);
    expect(one).toBeLessThanOrEqual(1);
    const many = fireMix(Array.from({ length: 30 }, () => ({ x: 0, z: 0, ignite: 0, engulf: 1, ruin: 0 })), { x: 0, z: 0 }, 10);
    expect(many).toBeLessThan(1);
    expect(many).toBeGreaterThan(one);
    expect(fireMix([], { x: 0, z: 0 }, 10)).toBe(0);
    const far = fireMix([{ x: 30, z: 0, ignite: 0, engulf: 1, ruin: 0 }], { x: 0, z: 0 }, 10);
    expect(far).toBeLessThan(0.05);
  });

  it('finds the look-at point on the ground plane', () => {
    const out = { x: 0, y: 0, z: 0 };
    const d = lookAtPoint({ x: 0, y: 10, z: 0 }, { x: 0, y: -Math.SQRT1_2, z: Math.SQRT1_2 }, 2, out);
    expect(out.y).toBeCloseTo(2); expect(out.z).toBeCloseTo(8); expect(d).toBeCloseTo(8 * Math.SQRT2);
    lookAtPoint({ x: 0, y: 10, z: 0 }, { x: 1, y: 0, z: 0 }, 2, out, 20);
    expect(out.x).toBeCloseTo(20);
  });
});

describe('format picking', () => {
  it('takes the first playable URL (Opus where supported, else AAC)', () => {
    const urls = ['a/crackle.ogg', 'a/crackle.m4a'];
    expect(pickPlayable(urls, (m) => (m.includes('opus') ? 'probably' : 'maybe'))).toBe('a/crackle.ogg');
    expect(pickPlayable(urls, (m) => (m.includes('mp4') ? 'maybe' : ''))).toBe('a/crackle.m4a');
    expect(pickPlayable(urls, () => '')).toBe('a/crackle.m4a');
    expect(pickPlayable([], () => 'maybe')).toBeUndefined();
  });
});
