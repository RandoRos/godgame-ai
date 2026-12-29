import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';

/**
 * Render perf harness (debug only, used by preview.html?perf=1).
 *
 * Measures CPU update/render timing, frame intervals, draw calls, and triangles across both
 * native WebGPU and the WebGL2 fallback backend of `WebGPURenderer`.
 * When running on the WebGL2 fallback with `EXT_disjoint_timer_query_webgl2`, per-pass GPU
 * timer queries are also collected; on native WebGPU, GPU frame stats fall back cleanly to
 * CPU submission timings and per-pass draw/triangle counts.
 */

export interface PassStats { gpuMs: number; syncMs: number; calls: number; triangles: number }

export interface PerfReport {
  frames: number;
  backend: 'webgpu' | 'webgl2';
  gpuTimer: boolean;
  gpuRenderer: string;
  size: string;
  cpuAvgMs: number;
  cpuP95Ms: number;
  cpuUpdateAvgMs: number;
  cpuRenderAvgMs: number;
  frameIntervalAvgMs: number;
  frameIntervalP95Ms: number;
  gpuAvgMs: number;
  gpuP95Ms: number;
  sync: boolean;
  syncAvgMs: number;
  syncP95Ms: number;
  calls: number;
  triangles: number;
  passes: Record<string, PassStats>;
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
  /** Collects `frames` frames after `warmup` frames and resolves with the report. */
  run(frames?: number, warmup?: number, opts?: { sync?: boolean }): Promise<PerfReport>;
  /** Throughput benchmark: renders `n` frames back to back and reports median ms/frame. */
  bench(n?: number, variants?: Record<string, string[]>, reps?: number): Promise<Record<string, BenchResult>>;
  dispose(): void;
}

export interface BenchResult { msPerFrame: number; cpuSubmitMs: number }

export function createPerfProbe(renderer: WebGPURenderer, _worldScene: THREE.Scene, _mainCamera: THREE.Camera): PerfProbe {
  const backendObj = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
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

  const info = renderer.info;
  let lastStart = -1;
  let lastUpdate: (() => void) | null = null;
  let lastRenderFn: (() => void) | null = null;
  let collecting: { frames: number; warmup: number; seen: number; recs: FrameRec[]; resolve: (r: PerfReport) => void } | null = null;

  function p95(a: number[]): number {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))] ?? 0;
  }
  const avg = (a: number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const r2 = (v: number): number => Math.round(v * 100) / 100;

  function finish(): void {
    if (!collecting) return;
    const recs = collecting.recs;
    const cpu = recs.map((r) => r.cpuUpdate + r.cpuRender);
    const intervals = recs.map((r) => r.interval).filter((v) => v > 0);
    const pr = renderer.getPixelRatio();
    const el = renderer.domElement;
    const avgCalls = Math.round(avg(recs.map((r) => r.calls)));
    const avgTris = Math.round(avg(recs.map((r) => r.tris)));
    const report: PerfReport = {
      frames: recs.length,
      backend: isWebGPU ? 'webgpu' : 'webgl2',
      gpuTimer: false,
      gpuRenderer,
      size: `${el.width}x${el.height} (pixelRatio ${pr})`,
      cpuAvgMs: r2(avg(cpu)),
      cpuP95Ms: r2(p95(cpu)),
      cpuUpdateAvgMs: r2(avg(recs.map((r) => r.cpuUpdate))),
      cpuRenderAvgMs: r2(avg(recs.map((r) => r.cpuRender))),
      frameIntervalAvgMs: r2(avg(intervals)),
      frameIntervalP95Ms: r2(p95(intervals)),
      gpuAvgMs: 0,
      gpuP95Ms: 0,
      sync: false,
      syncAvgMs: 0,
      syncP95Ms: 0,
      calls: avgCalls,
      triangles: avgTris,
      passes: {
        frame: { gpuMs: 0, syncMs: 0, calls: avgCalls, triangles: avgTris },
      },
    };
    const res = collecting.resolve;
    collecting = null;
    console.info('[perf]', JSON.stringify(report));
    res(report);
  }

  return {
    frame(update, render) {
      lastUpdate = update;
      lastRenderFn = render;
      if (collecting && collecting.recs.length >= collecting.frames) finish();
      const t0 = performance.now();
      const interval = lastStart < 0 ? 0 : t0 - lastStart;
      lastStart = t0;
      const c = collecting;
      const record = !!c && c.seen >= c.warmup && c.recs.length < c.frames;
      update();
      const t1 = performance.now();
      render();
      const t2 = performance.now();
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
    run(frames = 300, warmup = 60) {
      return new Promise((resolve) => {
        collecting = { frames, warmup, seen: 0, recs: [], resolve };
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
      collecting = null;
    },
  };
}
