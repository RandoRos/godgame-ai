import * as THREE from 'three';

/**
 * Render perf harness (debug only, used by preview.html?perf=1).
 *
 * Instruments a WebGLRenderer from the outside, so it measures any version of the render code:
 * - CPU: wall time of the caller's update and render callbacks, plus the rAF interval.
 * - GPU: EXT_disjoint_timer_query_webgl2 around every `renderer.render` call and the shadow-map
 *   pass. Timer queries cannot nest, so a nested section (the shadow pass runs inside the main
 *   render) ends the outer query and restarts it afterwards; each label sums its segments.
 * - Draw calls and triangles per pass, from `renderer.info` deltas at the same boundaries.
 *
 * Passes are labelled by what is drawn: the world scene with the main camera ('main'), the world
 * scene with another camera ('reflection'), the shadow map ('shadow'), and full-screen post
 * passes classified by their shader uniforms ('ao', 'bloom', 'grade', 'output', 'smaa', ...).
 */

/** gpuMs: timer-query time; syncMs: gl.finish()-bracketed wall time (sync mode only). */
export interface PassStats { gpuMs: number; syncMs: number; calls: number; triangles: number }

export interface PerfReport {
  frames: number;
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
  /** Sum of per-pass sync times (sync mode). */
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
  pending: number;
  gpu: Map<string, number>;
  calls: Map<string, number>;
  tris: Map<string, number>;
  sync: Map<string, number>;
  disjoint: boolean;
}

/** Classifies a full-screen pass by its material uniforms. */
function postLabel(obj: THREE.Object3D): string {
  const mat = (obj as THREE.Mesh).material as THREE.ShaderMaterial | undefined;
  const u = mat?.uniforms ?? {};
  const has = (k: string): boolean => k in u;
  if (has('uCloudOn')) return 'ao+clouds composite';
  if (has('uRadius') && has('tDepth')) return 'ao';
  if (has('tAo') && has('uDir')) return 'ao';
  if (has('luminosityThreshold') || has('bloomStrength') || has('colorTexture') || has('blurTexture1')) return 'bloom';
  if (has('uSaturation') && has('toneMappingExposure')) return 'grade+output';
  if (has('uSaturation') && has('uRays')) return 'grade+rays';
  if (has('toneMappingExposure') || mat?.name === 'OutputShader') return 'output';
  if (has('tArea') || has('tColor') || has('tSearch') || (has('resolution') && has('tDiffuse') && Object.keys(u).length === 2)) return 'smaa';
  if (has('tDiffuse') && has('opacity')) return mat?.blending === THREE.AdditiveBlending ? 'bloom' : 'copy';
  return `post:${mat?.name || mat?.type || 'unknown'}`;
}

export interface PerfProbe {
  /** Wraps one frame: `update` and `render` are timed separately on the CPU. */
  frame(update: () => void, render: () => void): void;
  /** Collects `frames` frames after `warmup` frames and resolves with the report. */
  run(frames?: number, warmup?: number, opts?: { sync?: boolean }): Promise<PerfReport>;
  /**
   * Throughput benchmark: renders `n` frames back to back with no vsync, drains the GPU once and
   * returns wall ms per frame (median of `reps`). Each variant skips the listed pass labels, so a
   * pass's cost is `full - variant`. Use this where timer queries are unreliable (ANGLE/Metal).
   */
  bench(n?: number, variants?: Record<string, string[]>, reps?: number): Promise<Record<string, BenchResult>>;
  dispose(): void;
}

export interface BenchResult { msPerFrame: number; cpuSubmitMs: number }

export function createPerfProbe(renderer: THREE.WebGLRenderer, worldScene: THREE.Scene, mainCamera: THREE.Camera): PerfProbe {
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const ext = gl.getExtension('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const gpuRenderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  const info = renderer.info;
  info.autoReset = false;

  let cur: FrameRec | null = null;
  const inflight: { q: WebGLQuery; label: string; rec: FrameRec }[] = [];
  const stack: string[] = [];
  let active: { q: WebGLQuery | null; label: string } | null = null;
  let markCalls = 0, markTris = 0;
  // Sync mode: gl.finish() at every pass boundary and wall-clock the gap. Serialises CPU and GPU, so
  // totals run higher than real frames, but per-pass costs are trustworthy where timer queries are not.
  let sync = false;
  let markT = 0;

  // gl.finish() returns immediately on ANGLE/Metal, so sync mode drains the GPU with a 1x1 clear +
  // readPixels on a private framebuffer, then restores three's framebuffer bindings.
  let syncFbo: WebGLFramebuffer | null = null;
  const px = new Uint8Array(4);
  const clearCol = new Float32Array([0, 0, 0, 0]);
  function drain(): void {
    if (!syncFbo) {
      syncFbo = gl.createFramebuffer();
      const rb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, 1, 1);
      const prevD = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), prevR = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.FRAMEBUFFER, syncFbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevD);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevR);
    }
    const prevD = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), prevR = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.FRAMEBUFFER, syncFbo);
    gl.clearBufferfv(gl.COLOR, 0, clearCol);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, prevD);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevR);
  }

  function attribute(label: string): void {
    if (!cur) return;
    if (sync) {
      drain();
      const now = performance.now();
      cur.sync.set(label, (cur.sync.get(label) ?? 0) + now - markT);
      markT = now;
    }
    const c = info.render.calls - markCalls, t = info.render.triangles - markTris;
    cur.calls.set(label, (cur.calls.get(label) ?? 0) + c);
    cur.tris.set(label, (cur.tris.get(label) ?? 0) + t);
    markCalls = info.render.calls;
    markTris = info.render.triangles;
  }
  function stopQuery(): void {
    if (!active) return;
    if (active.q && cur) {
      gl.endQuery(ext!.TIME_ELAPSED_EXT);
      inflight.push({ q: active.q, label: active.label, rec: cur });
      cur.pending++;
    }
    active = null;
  }
  function startQuery(label: string): void {
    let q: WebGLQuery | null = null;
    if (ext && cur) {
      q = gl.createQuery();
      if (q) gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    }
    active = { q, label };
  }
  function begin(label: string): void {
    if (stack.length) attribute(stack[stack.length - 1]);
    else {
      markCalls = info.render.calls;
      markTris = info.render.triangles;
      if (sync && cur) { drain(); markT = performance.now(); }
    }
    stopQuery();
    stack.push(label);
    startQuery(label);
  }
  function end(): void {
    const label = stack.pop();
    if (label === undefined) return;
    attribute(label);
    stopQuery();
    if (stack.length) startQuery(stack[stack.length - 1]);
  }

  /** Pass labels to skip (ablation benchmarks). */
  const skip = new Set<string>();
  let lastUpdate: (() => void) | null = null;
  let lastRenderFn: (() => void) | null = null;
  const origRender = renderer.render.bind(renderer);
  renderer.render = (scene: THREE.Object3D, camera: THREE.Camera): void => {
    const label = scene === worldScene ? (camera === mainCamera ? 'main' : 'reflection') : (scene as THREE.Scene).isScene ? 'other' : postLabel(scene);
    if (skip.has(label)) return;
    begin(label);
    try { origRender(scene, camera); } finally { end(); }
  };
  const sm = renderer.shadowMap as unknown as { render: (...a: unknown[]) => void };
  const origShadow = sm.render;
  sm.render = (...a: unknown[]): void => {
    if (skip.has('shadow')) return;
    begin('shadow');
    try { origShadow.apply(renderer.shadowMap, a); } finally { end(); }
  };

  function poll(): void {
    if (!ext) return;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    for (let i = 0; i < inflight.length; ) {
      const f = inflight[i];
      if (!gl.getQueryParameter(f.q, gl.QUERY_RESULT_AVAILABLE)) { i++; continue; }
      const ns = gl.getQueryParameter(f.q, gl.QUERY_RESULT) as number;
      gl.deleteQuery(f.q);
      f.rec.gpu.set(f.label, (f.rec.gpu.get(f.label) ?? 0) + ns / 1e6);
      f.rec.pending--;
      if (disjoint) f.rec.disjoint = true;
      inflight.splice(i, 1);
    }
  }

  let lastStart = -1;
  let collecting: { frames: number; warmup: number; seen: number; recs: FrameRec[]; resolve: (r: PerfReport) => void } | null = null;

  function p95(a: number[]): number {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.95))];
  }
  const avg = (a: number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const r2 = (v: number): number => Math.round(v * 100) / 100;

  function finish(): void {
    if (!collecting) return;
    const recs = collecting.recs;
    if (recs.some((r) => r.pending > 0)) return;
    const good = recs.filter((r) => !r.disjoint);
    const cpu = recs.map((r) => r.cpuUpdate + r.cpuRender);
    const intervals = recs.map((r) => r.interval).filter((v) => v > 0);
    const gpuTot = good.map((r) => [...r.gpu.values()].reduce((x, y) => x + y, 0));
    const syncTot = recs.map((r) => [...r.sync.values()].reduce((x, y) => x + y, 0));
    const labels = new Set<string>();
    for (const r of recs) for (const k of r.calls.keys()) labels.add(k);
    const passes: Record<string, PassStats> = {};
    for (const l of labels) {
      passes[l] = {
        gpuMs: r2(avg(good.map((r) => r.gpu.get(l) ?? 0))),
        syncMs: r2(avg(recs.map((r) => r.sync.get(l) ?? 0))),
        calls: Math.round(avg(recs.map((r) => r.calls.get(l) ?? 0))),
        triangles: Math.round(avg(recs.map((r) => r.tris.get(l) ?? 0))),
      };
    }
    const pr = renderer.getPixelRatio();
    const el = renderer.domElement;
    const report: PerfReport = {
      frames: recs.length,
      gpuTimer: !!ext && good.length > 0,
      gpuRenderer,
      size: `${el.width}x${el.height} (pixelRatio ${pr})`,
      cpuAvgMs: r2(avg(cpu)),
      cpuP95Ms: r2(p95(cpu)),
      cpuUpdateAvgMs: r2(avg(recs.map((r) => r.cpuUpdate))),
      cpuRenderAvgMs: r2(avg(recs.map((r) => r.cpuRender))),
      frameIntervalAvgMs: r2(avg(intervals)),
      frameIntervalP95Ms: r2(p95(intervals)),
      gpuAvgMs: r2(avg(gpuTot)),
      gpuP95Ms: r2(p95(gpuTot)),
      sync,
      syncAvgMs: r2(avg(syncTot)),
      syncP95Ms: r2(p95(syncTot)),
      calls: Math.round(avg(recs.map((r) => [...r.calls.values()].reduce((x, y) => x + y, 0)))),
      triangles: Math.round(avg(recs.map((r) => [...r.tris.values()].reduce((x, y) => x + y, 0)))),
      passes,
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
      poll();
      if (collecting && collecting.recs.length >= collecting.frames) finish();
      const t0 = performance.now();
      const rec: FrameRec = { cpuUpdate: 0, cpuRender: 0, interval: lastStart < 0 ? 0 : t0 - lastStart, pending: 0, gpu: new Map(), calls: new Map(), tris: new Map(), sync: new Map(), disjoint: false };
      lastStart = t0;
      const c = collecting;
      const record = !!c && c.seen >= c.warmup && c.recs.length < c.frames;
      cur = record ? rec : null;
      info.reset();
      update();
      const t1 = performance.now();
      render();
      const t2 = performance.now();
      rec.cpuUpdate = t1 - t0;
      rec.cpuRender = t2 - t1;
      cur = null;
      if (c) {
        c.seen++;
        if (record) c.recs.push(rec);
      }
    },
    run(frames = 300, warmup = 60, opts = {}) {
      sync = !!opts.sync;
      return new Promise((resolve) => {
        collecting = { frames, warmup, seen: 0, recs: [], resolve };
      });
    },
    async bench(n = 60, variants = { full: [] }, reps = 3) {
      const out: Record<string, BenchResult> = {};
      const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()));
      while (!lastUpdate) await nextFrame();
      for (const [name, sk] of Object.entries(variants)) {
        const totals: number[] = [], cpus: number[] = [];
        for (let rep = 0; rep < reps; rep++) {
          skip.clear();
          for (const k of sk) skip.add(k);
          // Two untimed frames so caches (e.g. shadow maps) settle with this variant.
          for (let i = 0; i < 2; i++) { lastUpdate!(); lastRenderFn!(); }
          drain();
          const t0 = performance.now();
          for (let i = 0; i < n; i++) { lastUpdate!(); lastRenderFn!(); }
          const t1 = performance.now();
          drain();
          const t2 = performance.now();
          totals.push((t2 - t0) / n);
          cpus.push((t1 - t0) / n);
          skip.clear();
          await nextFrame();
        }
        totals.sort((a, b) => a - b);
        cpus.sort((a, b) => a - b);
        out[name] = { msPerFrame: r2(totals[reps >> 1]), cpuSubmitMs: r2(cpus[reps >> 1]) };
      }
      console.info('[perf bench]', JSON.stringify(out));
      return out;
    },
    dispose() {
      renderer.render = origRender;
      sm.render = origShadow;
      info.autoReset = true;
    },
  };
}
