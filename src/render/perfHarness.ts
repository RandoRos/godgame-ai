import * as THREE from 'three';
import { GPUTimer, InspectorBase } from 'three/webgpu';
import type { WebGPURenderer } from 'three/webgpu';

/**
 * Render perf harness (debug only, used by preview.html?perf=1).
 *
 * Measures CPU update/render timing, frame intervals, draw calls and triangles on both native
 * WebGPU and the WebGL2 fallback of `WebGPURenderer`.
 *
 * Per-pass GPU time: while a run collects frames on WebGPU with `timestamp-query`, the probe installs an
 * inspector that wraps every `renderer.render` call in its own r188 `GPUTimer`. Nested renders
 * (shadow maps and post passes run inside the output pass) are subtracted from their parent, and
 * each render is filed under a pass kind (see `classifyPass`). On WebGL2, or without timestamps,
 * every GPU field reads `'n/a'`.
 */

/** GPU milliseconds, or `'n/a'` when the backend can't time passes. */
export type GpuMs = number | 'n/a';

export const PASS_KINDS = ['shadows', 'reflection', 'scene', 'gtao', 'bloom', 'traa', 'output', 'other'] as const;
export type PassKind = (typeof PASS_KINDS)[number];

export interface PassStats { gpuMs: GpuMs; calls: number; triangles: number }

export interface PerfReport {
  frames: number;
  backend: 'webgpu' | 'webgl2';
  /** True when per-pass GPU timer queries were collected. */
  gpuTimer: boolean;
  gpuRenderer: string;
  size: string;
  cpuAvgMs: number;
  cpuP95Ms: number;
  cpuUpdateAvgMs: number;
  cpuRenderAvgMs: number;
  frameIntervalAvgMs: number;
  frameIntervalP95Ms: number;
  /** GPU time of the whole frame (sum of all timed passes), averaged over timed frames. */
  gpuAvgMs: GpuMs;
  gpuP95Ms: GpuMs;
  /** Frames whose GPU timers were read back (may be fewer than `frames`). */
  gpuFrames: number;
  calls: number;
  triangles: number;
  /** Per pass kind; `frame` is the whole frame. GPU ms and counts exclude nested passes. */
  passes: Record<string, PassStats>;
  /** True if the run hit its time limit before collecting `frames` frames. */
  timedOut?: boolean;
  /** Wall time of the whole run (warmup + collection), ms. */
  wallMs?: number;
}

/** Options for PerfProbe.run. */
export interface PerfRunOptions {
  /** Hard limit for the whole run (warmup + collection), ms. Default 15000. */
  maxMs?: number;
  /** Warmup ends after `warmup` frames or this many ms, whichever comes first. Default 2000. */
  warmupMs?: number;
  /** Collect per-pass GPU timers when the backend supports them. Default true. */
  gpu?: boolean;
}

/**
 * Files one `renderer.render` call under a pass kind, from the rendered scene's name and the
 * render target's texture name (names set by three's ShadowNode, GTAONode, BloomNode, TRAANode,
 * RenderPipeline and by ocean.ts for the reflection target).
 */
export function classifyPass(sceneName: string, targetName: string, isScene: boolean): PassKind {
  if (sceneName.startsWith('Shadow')) return 'shadows';
  if (targetName.includes('Reflection')) return 'reflection';
  if (sceneName === 'AO' || sceneName.startsWith('GTAO')) return 'gtao';
  if (sceneName.startsWith('Bloom')) return 'bloom';
  if (sceneName.startsWith('TRAA')) return 'traa';
  if (sceneName === 'Render Pipeline') return 'output';
  if (isScene) return 'scene';
  return 'other';
}

/**
 * One timed render call: GPU ms spanning it and its nested renders, draw counts (also inclusive), the
 * index of its enclosing render, and on WebGPU the absolute GPU start/end times in ms.
 */
export interface PassSample {
  kind: PassKind; parent: number; gpuMs: number | null; calls: number; triangles: number;
  start?: number | null; end?: number | null;
}

/**
 * Per-kind totals of one frame, excluding nested renders. `gpu` is null when any timer in the frame failed.
 *
 * With GPU timestamps (WebGPU) time is attributed along the GPU timeline: each render owns the time
 * from the previous render's end (or its own start, if later) to its own end. Tile-based GPUs report
 * a pass's begin timestamp before the pass can actually run, so plain end - start would count the
 * wait for earlier passes. Without timestamps (WebGL2 duration queries) a render's time is its
 * inclusive duration minus its children's.
 */
export function exclusivePassTotals(samples: readonly PassSample[]): {
  gpu: Record<PassKind, number> | null; calls: Record<PassKind, number>; triangles: Record<PassKind, number>;
} {
  const zero = (): Record<PassKind, number> => Object.fromEntries(PASS_KINDS.map((k) => [k, 0])) as Record<PassKind, number>;
  const gpu = zero();
  const calls = zero();
  const triangles = zero();
  const childGpu = new Array<number>(samples.length).fill(0);
  const childCalls = new Array<number>(samples.length).fill(0);
  const childTris = new Array<number>(samples.length).fill(0);
  let ok = true;
  let timeline = samples.length > 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.gpuMs === null) ok = false;
    if (s.end == null || s.start == null) timeline = false;
    if (s.parent >= 0) {
      childGpu[s.parent] += s.gpuMs ?? 0;
      childCalls[s.parent] += s.calls;
      childTris[s.parent] += s.triangles;
    }
  }
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    calls[s.kind] += Math.max(0, s.calls - childCalls[i]);
    triangles[s.kind] += Math.max(0, s.triangles - childTris[i]);
    if (!timeline) gpu[s.kind] += Math.max(0, (s.gpuMs ?? 0) - childGpu[i]);
  }
  if (timeline) {
    const order = samples.map((_, i) => i).sort((a, b) => samples[a].end! - samples[b].end!);
    let prevEnd = -Infinity;
    for (const i of order) {
      const s = samples[i];
      gpu[s.kind] += Math.max(0, s.end! - Math.max(s.start!, prevEnd));
      prevEnd = Math.max(prevEnd, s.end!);
    }
  }
  return { gpu: ok ? gpu : null, calls, triangles };
}

/** Builds the report's `passes` map and frame GPU stats from per-frame exclusive GPU totals. */
export function summarizePasses(
  gpuFrames: readonly Record<PassKind, number>[],
  counts: { calls: Record<PassKind, number>; triangles: Record<PassKind, number> } | null,
  frame: { calls: number; triangles: number },
  timed: boolean,
): { passes: Record<string, PassStats>; gpuAvgMs: GpuMs; gpuP95Ms: GpuMs } {
  const have = timed && gpuFrames.length > 0;
  const totals = gpuFrames.map((f) => PASS_KINDS.reduce((a, k) => a + f[k], 0));
  const passes: Record<string, PassStats> = {
    frame: { gpuMs: have ? r2(avg(totals)) : 'n/a', calls: frame.calls, triangles: frame.triangles },
  };
  for (const k of PASS_KINDS) {
    const calls = counts ? Math.round(counts.calls[k]) : 0;
    const triangles = counts ? Math.round(counts.triangles[k]) : 0;
    const gpuMs: GpuMs = have ? r2(avg(gpuFrames.map((f) => f[k]))) : 'n/a';
    // Skip kinds that never rendered so the report lists only active passes.
    if (!calls && !(typeof gpuMs === 'number' && gpuMs > 0)) continue;
    passes[k] = { gpuMs, calls, triangles };
  }
  return { passes, gpuAvgMs: have ? r2(avg(totals)) : 'n/a', gpuP95Ms: have ? r2(p95(totals)) : 'n/a' };
}

function p95(a: readonly number[]): number {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0;
}
const avg = (a: readonly number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const r2 = (v: number): number => Math.round(v * 100) / 100;

interface PendingSample extends PassSample { timer: GPUTimer; done: Promise<unknown> | null; calls0: number; tris0: number }

/** Wraps each render call of the frames it is armed for in a GPUTimer (see file comment). */
class PassTimerInspector extends InspectorBase {
  samples: PendingSample[] | null = null;
  private readonly stack: number[] = [];
  private readonly target: WebGPURenderer;
  constructor(target: WebGPURenderer) {
    super();
    this.target = target;
  }

  override beginRender(_uid: string, scene: THREE.Scene, _camera: THREE.Camera, renderTarget: THREE.RenderTarget | null): void {
    const samples = this.samples;
    if (!samples) return;
    const info = this.target.info.render;
    const s: PendingSample = {
      kind: classifyPass(scene.name ?? '', renderTarget?.texture?.name ?? '', (scene as THREE.Scene).isScene === true),
      parent: this.stack.length ? this.stack[this.stack.length - 1] : -1,
      gpuMs: null, calls: 0, triangles: 0, calls0: info.drawCalls, tris0: info.triangles,
      timer: new GPUTimer(this.target), done: null,
    };
    s.timer.begin();
    this.stack.push(samples.length);
    samples.push(s);
  }

  override finishRender(_uid: string): void {
    const samples = this.samples;
    if (!samples || !this.stack.length) return;
    const s = samples[this.stack.pop()!];
    const info = this.target.info.render;
    s.calls = info.drawCalls - s.calls0;
    s.triangles = info.triangles - s.tris0;
    s.done = s.timer.end().then((r) => {
      s.gpuMs = r ? r.delta : null;
      s.start = r?.start ?? null;
      s.end = r?.end ?? null;
    });
  }

  /** Arms the next frame; returns the frame's samples to read once `take()` is called. */
  arm(): void { this.samples = []; this.stack.length = 0; }
  take(): PendingSample[] { const s = this.samples ?? []; this.samples = null; this.stack.length = 0; return s; }
}

interface FrameRec {
  cpuUpdate: number;
  cpuRender: number;
  interval: number;
  calls: number;
  tris: number;
}

export interface PerfProbe {
  /** Wraps one frame: `update` and `render` are timed separately on the CPU. */
  frame(update: () => void, render: () => void): void;
  /**
   * Collects `frames` frames (default 120) after `warmup` frames (default 20) and resolves with the
   * report. Always resolves within `opts.maxMs` (default 15 s), with however many frames it got,
   * so slow scenes (1-8 fps) still print a `[perf]` report.
   */
  run(frames?: number, warmup?: number, opts?: PerfRunOptions): Promise<PerfReport>;
  /** Throughput benchmark: renders `n` frames back to back and reports median ms/frame. */
  bench(n?: number, variants?: Record<string, string[]>, reps?: number): Promise<Record<string, BenchResult>>;
  dispose(): void;
}

export interface BenchResult { msPerFrame: number; cpuSubmitMs: number }

export function createPerfProbe(renderer: WebGPURenderer, _worldScene: THREE.Scene, _mainCamera: THREE.Camera): PerfProbe {
  const backendObj = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    hasTimestamp?: boolean;
    gl?: WebGL2RenderingContext;
  } | null;
  const isWebGPU = Boolean(backendObj?.isWebGPUBackend);
  const gl = !isWebGPU ? backendObj?.gl ?? null : null;
  const dbg = gl?.getExtension('WEBGL_debug_renderer_info') ?? null;
  const gpuRenderer = isWebGPU
    ? 'WebGPU'
    : dbg && gl
      ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
      : 'WebGL2';
  // WebGPU only: ANGLE/Metal's EXT_disjoint_timer_query_webgl2 reports ~30 ms for every pass (it times
  // wall clock including waits), so WebGL2 GPU numbers would mislead; they read 'n/a' instead.
  const canTime = isWebGPU && backendObj?.hasTimestamp === true;

  const info = renderer.info;
  let lastStart = -1;
  let lastUpdate: (() => void) | null = null;
  let lastRenderFn: (() => void) | null = null;
  let collecting: {
    frames: number; warmup: number; seen: number; recs: FrameRec[]; resolve: (r: PerfReport) => void;
    t0: number; maxMs: number; warmupMs: number; warm: boolean; timer: ReturnType<typeof setTimeout> | null;
    timed: boolean; pending: Promise<void>[]; gpuFrames: Record<PassKind, number>[];
    counts: { calls: Record<PassKind, number>; triangles: Record<PassKind, number> } | null; countFrames: number;
  } | null = null;

  // Installed only while a timed run collects frames; the renderer's own inspector is restored after.
  let passTimer: PassTimerInspector | null = null;
  let savedInspector: InspectorBase | null = null;
  function installTimer(): void {
    if (passTimer) return;
    savedInspector = renderer.inspector;
    passTimer = new PassTimerInspector(renderer);
    renderer.inspector = passTimer;
  }
  function removeTimer(): void {
    if (!passTimer) return;
    renderer.inspector = savedInspector ?? new InspectorBase();
    passTimer = null;
    savedInspector = null;
  }

  function finish(timedOut = false): void {
    if (!collecting) return;
    const c = collecting;
    collecting = null;
    if (c.timer !== null) clearTimeout(c.timer);
    removeTimer();
    const recs = c.recs;
    const cpu = recs.map((r) => r.cpuUpdate + r.cpuRender);
    const intervals = recs.map((r) => r.interval).filter((v) => v > 0);
    const pr = renderer.getPixelRatio();
    const el = renderer.domElement;
    const avgCalls = Math.round(avg(recs.map((r) => r.calls)));
    const avgTris = Math.round(avg(recs.map((r) => r.tris)));
    const wallMs = Math.round(performance.now() - c.t0);
    const build = (): void => {
      const n = Math.max(1, c.countFrames);
      const counts = c.counts
        ? {
          calls: Object.fromEntries(PASS_KINDS.map((k) => [k, c.counts!.calls[k] / n])) as Record<PassKind, number>,
          triangles: Object.fromEntries(PASS_KINDS.map((k) => [k, c.counts!.triangles[k] / n])) as Record<PassKind, number>,
        }
        : null;
      const sum = summarizePasses(c.gpuFrames, counts, { calls: avgCalls, triangles: avgTris }, c.timed);
      const report: PerfReport = {
        frames: recs.length,
        backend: isWebGPU ? 'webgpu' : 'webgl2',
        gpuTimer: c.timed && c.gpuFrames.length > 0,
        gpuRenderer,
        size: `${el.width}x${el.height} (pixelRatio ${pr})`,
        cpuAvgMs: r2(avg(cpu)),
        cpuP95Ms: r2(p95(cpu)),
        cpuUpdateAvgMs: r2(avg(recs.map((r) => r.cpuUpdate))),
        cpuRenderAvgMs: r2(avg(recs.map((r) => r.cpuRender))),
        frameIntervalAvgMs: r2(avg(intervals)),
        frameIntervalP95Ms: r2(p95(intervals)),
        gpuAvgMs: sum.gpuAvgMs,
        gpuP95Ms: sum.gpuP95Ms,
        gpuFrames: c.gpuFrames.length,
        calls: avgCalls,
        triangles: avgTris,
        passes: sum.passes,
        timedOut,
        wallMs,
      };
      console.info('[perf]', JSON.stringify(report));
      c.resolve(report);
    };
    if (!c.pending.length) { build(); return; }
    // Timer results arrive a few frames late; wait for them, but never longer than 1 s.
    const cap = new Promise<void>((r) => setTimeout(r, 1000));
    void Promise.race([Promise.all(c.pending), cap]).then(build, build);
  }

  function collectTimers(c: NonNullable<typeof collecting>, samples: PendingSample[]): void {
    if (!samples.length) return;
    const waits: Promise<unknown>[] = [];
    for (const s of samples) if (s.done) waits.push(s.done);
    c.pending.push(Promise.all(waits).then(() => {
      const t = exclusivePassTotals(samples);
      if (t.gpu) c.gpuFrames.push(t.gpu);
      c.countFrames++;
      if (!c.counts) c.counts = { calls: t.calls, triangles: t.triangles };
      else for (const k of PASS_KINDS) { c.counts.calls[k] += t.calls[k]; c.counts.triangles[k] += t.triangles[k]; }
    }, () => {}));
  }

  return {
    frame(update, render) {
      lastUpdate = update;
      lastRenderFn = render;
      if (collecting && collecting.recs.length >= collecting.frames) finish();
      const t0 = performance.now();
      if (collecting && t0 - collecting.t0 > collecting.maxMs) finish(true);
      const interval = lastStart < 0 ? 0 : t0 - lastStart;
      lastStart = t0;
      const c = collecting;
      if (c && !c.warm && (c.seen >= c.warmup || t0 - c.t0 > c.warmupMs)) c.warm = true;
      const record = !!c && c.warm && c.recs.length < c.frames;
      update();
      const timeThis = record && c.timed && passTimer !== null;
      if (timeThis) passTimer!.arm();
      const t1 = performance.now();
      render();
      const t2 = performance.now();
      if (timeThis) collectTimers(c, passTimer!.take());
      if (c) {
        c.seen++;
        if (record) {
          c.recs.push({
            cpuUpdate: t1 - t0,
            cpuRender: t2 - t1,
            interval,
            calls: info.render.drawCalls,
            tris: info.render.triangles,
          });
        }
      }
    },
    run(frames = 120, warmup = 20, opts = {}) {
      if (collecting) finish(true);
      const maxMs = opts.maxMs ?? 15000;
      const timed = canTime && opts.gpu !== false;
      if (timed) installTimer();
      return new Promise((resolve) => {
        const c = {
          frames, warmup, seen: 0, recs: [] as FrameRec[], resolve, t0: performance.now(), maxMs,
          warmupMs: opts.warmupMs ?? 2000, warm: false, timer: null as ReturnType<typeof setTimeout> | null,
          timed, pending: [] as Promise<void>[], gpuFrames: [] as Record<PassKind, number>[],
          counts: null as { calls: Record<PassKind, number>; triangles: Record<PassKind, number> } | null, countFrames: 0,
        };
        // Safety net if frames stop arriving (hidden tab, GPU stall): report what we have.
        c.timer = setTimeout(() => { if (collecting === c) finish(true); }, maxMs + 2000);
        collecting = c;
      });
    },
    async bench(n = 60, variants = { full: [] }, reps = 3) {
      const out: Record<string, BenchResult> = {};
      const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
      while (!lastUpdate) await nextFrame();
      for (const name of Object.keys(variants)) {
        const totals: number[] = [];
        for (let rep = 0; rep < reps; rep++) {
          for (let i = 0; i < 2; i++) { lastUpdate!(); lastRenderFn!(); }
          const t0 = performance.now();
          for (let i = 0; i < n; i++) { lastUpdate!(); lastRenderFn!(); }
          const t1 = performance.now();
          totals.push((t1 - t0) / n);
          await nextFrame();
        }
        totals.sort((a, b) => a - b);
        const med = r2(totals[reps >> 1] ?? 0);
        out[name] = { msPerFrame: med, cpuSubmitMs: med };
      }
      console.info('[perf bench]', JSON.stringify(out));
      return out;
    },
    dispose() {
      if (collecting?.timer) clearTimeout(collecting.timer);
      collecting = null;
      removeTimer();
    },
  };
}
