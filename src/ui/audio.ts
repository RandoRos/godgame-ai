// Small Web Audio engine (#71; first user: house fires #77). One shared AudioContext, created and resumed on the
// first user gesture (browsers block autoplay), looped buffers with smoothly ramped gains, suspended while the tab is
// hidden. No dependencies. Usage:
//   const audio = createAudio();
//   audio.load('fire', ['vfx/fire/crackle.ogg', 'vfx/fire/crackle.m4a']);
//   audio.setGain('fire', 0.4);   // starts the loop on demand, ramps; 0 fades it out (stops it after the fade)
//   audio.setSettings({ master: 0.6, sfx: true });

import { DEFAULT_AUDIO, outputGain, type AudioSettings } from './audioLogic';

export interface AudioEngine {
  /** Fetch and decode a loop; the first URL whose type the browser can play wins (canPlayType), others are fallbacks. */
  load(id: string, urls: readonly string[]): Promise<boolean>;
  /** Target gain 0..1 for a loop (before master volume). Starts the loop when > 0, fades it out at 0. */
  setGain(id: string, gain: number): void;
  setSettings(s: AudioSettings): void;
  /** 'none' before the first gesture, then the AudioContext state. */
  state(): AudioContextState | 'none';
  /** The shared AudioContext, once a gesture created it. */
  context(): AudioContext | null;
  dispose(): void;
}

/** Gain ramp time constant (s) for setTargetAtTime; ~3 τ to settle. */
const RAMP_TAU = 0.25;
/** A loop at zero gain is stopped after this long, so silent loops cost nothing. */
const STOP_AFTER_S = 2;

const MIME: Record<string, string> = { ogg: 'audio/ogg; codecs=opus', m4a: 'audio/mp4; codecs="mp4a.40.2"', mp3: 'audio/mpeg', wav: 'audio/wav' };

/** Pick the first URL the browser reports it can play (by extension); falls back to the last one. */
export function pickPlayable(urls: readonly string[], canPlay: (mime: string) => string): string | undefined {
  for (const u of urls) {
    const ext = u.split('?')[0]!.split('.').pop()!.toLowerCase();
    const m = MIME[ext];
    if (m && canPlay(m) !== '') return u;
  }
  return urls[urls.length - 1];
}

interface Loop { buffer: AudioBuffer | null; bytes: ArrayBuffer | null; src: AudioBufferSourceNode | null; gain: GainNode | null; target: number; silentSince: number }

export function createAudio(): AudioEngine {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let settings: AudioSettings = { ...DEFAULT_AUDIO };
  let hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  let disposed = false;
  const loops = new Map<string, Loop>();

  const masterGain = (): number => outputGain(1, settings, false);

  function unlock(): void {
    if (disposed) return;
    if (!ctx) {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = masterGain();
      master.connect(ctx.destination);
      for (const [, l] of loops) void decode(l);
    }
    if (ctx.state === 'suspended' && !hidden) void ctx.resume();
  }
  const gestures = ['pointerdown', 'keydown', 'touchstart'] as const;
  const onGesture = (): void => unlock();
  const onVisibility = (): void => {
    hidden = document.visibilityState === 'hidden';
    if (!ctx) return;
    if (hidden) void ctx.suspend();
    else void ctx.resume();
  };
  if (typeof window !== 'undefined') {
    for (const g of gestures) window.addEventListener(g, onGesture, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVisibility);
  }

  async function decode(l: Loop): Promise<void> {
    if (!ctx || l.buffer || !l.bytes) return;
    const bytes = l.bytes;
    l.bytes = null;
    try {
      l.buffer = await ctx.decodeAudioData(bytes);
      apply(l);
    } catch (e) {
      console.warn('[audio] decode failed', e);
    }
  }

  function apply(l: Loop): void {
    if (!ctx || !master || !l.buffer || disposed) return;
    const now = ctx.currentTime;
    if (l.target > 0 && !l.src) {
      l.gain = ctx.createGain();
      l.gain.gain.value = 0;
      l.gain.connect(master);
      l.src = ctx.createBufferSource();
      l.src.buffer = l.buffer;
      l.src.loop = true;
      l.src.connect(l.gain);
      // Random start offset so a restarted loop does not always open on the same crackle.
      l.src.start(now, Math.random() * l.buffer.duration);
    }
    if (!l.src || !l.gain) return;
    l.gain.gain.setTargetAtTime(l.target, now, RAMP_TAU);
    if (l.target > 0) l.silentSince = -1;
    else if (l.silentSince < 0) l.silentSince = now;
    else if (now - l.silentSince > STOP_AFTER_S) {
      l.src.stop();
      l.src.disconnect();
      l.gain.disconnect();
      l.src = null;
      l.gain = null;
    }
  }

  return {
    async load(id, urls) {
      const probe = typeof document !== 'undefined' ? document.createElement('audio') : null;
      const url = pickPlayable(urls, (m) => probe?.canPlayType(m) ?? '');
      if (!url) return false;
      const l: Loop = loops.get(id) ?? { buffer: null, bytes: null, src: null, gain: null, target: 0, silentSince: -1 };
      loops.set(id, l);
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        l.bytes = await res.arrayBuffer();
        await decode(l);
        return true;
      } catch (e) {
        console.warn(`[audio] could not load ${url}`, e);
        return false;
      }
    },
    setGain(id, gain) {
      const l = loops.get(id);
      if (!l) return;
      const g = Math.max(0, Math.min(1, Number.isFinite(gain) ? gain : 0));
      if (Math.abs(g - l.target) < 0.004 && (g > 0 || !l.src)) return;
      l.target = g;
      apply(l);
    },
    setSettings(s) {
      settings = { ...s };
      if (ctx && master) master.gain.setTargetAtTime(masterGain(), ctx.currentTime, RAMP_TAU * 0.4);
    },
    state: () => (ctx ? ctx.state : 'none'),
    context: () => ctx,
    dispose() {
      disposed = true;
      if (typeof window !== 'undefined') {
        for (const g of gestures) window.removeEventListener(g, onGesture, { capture: true });
        document.removeEventListener('visibilitychange', onVisibility);
      }
      for (const l of loops.values()) { l.src?.stop(); l.src?.disconnect(); l.gain?.disconnect(); }
      loops.clear();
      void ctx?.close();
      ctx = null;
    },
  };
}
