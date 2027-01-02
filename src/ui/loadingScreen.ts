// Startup loading screen. A static copy of LOADING_CSS and LOADING_MARKUP is inlined in index.html so
// the screen paints before any JS module loads; createLoadingScreen() adopts that element (no rebuild,
// no flash) and drives the progress bar, stage gems and rotating tips. tests/loadingScreen.test.ts
// fails if the index.html copy drifts from the strings below.
//
// Self-contained on purpose: it must not depend on theme.ts being injected, and every animation runs
// on transform/opacity so it keeps moving while the main thread is busy building the world.

import { UNIT } from './theme';

// ---------- Pure model (unit-tested) ----------

export interface LoadStage {
  readonly id: string;
  readonly label: string;
  /** Relative share of the bar. Roughly the measured duration of the stage. */
  readonly weight: number;
}

/** Boot stages in order. Weights follow measured timings at 1600x900 (see docs/ui/loading-screen.md). */
export const LOAD_STAGES: readonly LoadStage[] = [
  { id: 'land', label: 'Shaping the land', weight: 1 },
  { id: 'paint', label: 'Painting the world', weight: 6 },
  { id: 'renderer', label: 'Waking the renderer', weight: 0.5 },
  { id: 'shaders', label: 'Compiling shaders', weight: 4 },
  { id: 'light', label: 'First light', weight: 2 },
];

/** Tip lines. `[[k]]` marks a key cap. */
export const LOAD_TIPS: readonly string[] = [
  'Press [[1]] to raise land and [[2]] to lower it. Followers only settle on flat ground.',
  'Divine powers: [[3]] Swamp, [[4]] Earthquake, [[5]] Tsunami. Each one costs mana.',
  'Orders: [[Q]] recall home, [[F]] expand village, [[E]] defend, [[R]] attack, [[X]] cancel.',
  'Press [[F2]] to open the visual settings and pick a quality preset.',
  'Press [[`]] to open the debug panel with speed, pause and step controls.',
  'Move the camera with [[W]][[A]][[S]][[D]], drag the right mouse button to turn it, scroll to zoom.',
];

export const TIP_PERIOD_MS = 4500;
export const REVEAL_MS = 400;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : Number.isFinite(v) ? v : 0);

/** Overall 0..1 progress with stages `0..index-1` done and stage `index` at `sub` (0..1). */
export function overallProgress(stages: readonly LoadStage[], index: number, sub: number): number {
  let total = 0;
  for (const s of stages) total += Math.max(0, s.weight);
  if (total <= 0 || index < 0) return 0;
  if (index >= stages.length) return 1;
  let done = 0;
  for (let i = 0; i < index; i++) done += Math.max(0, stages[i]!.weight);
  return clamp01((done + Math.max(0, stages[index]!.weight) * clamp01(sub)) / total);
}

/** Tip shown after `elapsedMs`, cycling every `periodMs`. */
export function tipIndex(elapsedMs: number, periodMs: number, count: number): number {
  if (count <= 0) return -1;
  if (!(periodMs > 0) || !(elapsedMs > 0)) return 0;
  return Math.floor(elapsedMs / periodMs) % count;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Tip text to HTML: escapes everything, turns `[[k]]` into key caps. */
export function tipHtml(tip: string): string {
  return escapeHtml(tip).replace(/\[\[(.+?)\]\]/g, '<span class="ggl-kbd">$1</span>');
}

export interface StageTiming {
  readonly id: string;
  readonly ms: number;
}

export interface LoadTracker {
  /** Start stage `id`; ends the previous one. Stages may be skipped but never revisited. */
  begin(id: string): void;
  /** Progress inside the current stage, 0..1. Never moves backwards. */
  sub(fraction: number): void;
  /** Ends the last stage; progress becomes 1. */
  finish(): void;
  progress(): number;
  /** Index of the current stage, -1 before the first `begin`, `stages.length` after `finish`. */
  index(): number;
  timings(): StageTiming[];
}

export function createLoadTracker(stages: readonly LoadStage[], now: () => number = () => performance.now()): LoadTracker {
  let idx = -1;
  let frac = 0;
  let started = 0;
  const times: StageTiming[] = [];
  const close = (): void => {
    if (idx >= 0 && idx < stages.length) times.push({ id: stages[idx]!.id, ms: now() - started });
  };
  return {
    begin(id) {
      const next = stages.findIndex((s) => s.id === id);
      if (next < 0) throw new Error(`Unknown load stage "${id}"`);
      if (next <= idx) throw new Error(`Load stage "${id}" already started`);
      close();
      idx = next;
      frac = 0;
      started = now();
    },
    sub(f) {
      frac = Math.max(frac, clamp01(f));
    },
    finish() {
      close();
      idx = stages.length;
      frac = 0;
    },
    progress: () => (idx < 0 ? 0 : overallProgress(stages, idx, frac)),
    index: () => idx,
    timings: () => times.slice(),
  };
}

export interface BootErrorText {
  title: string;
  message: string;
  hint: string;
}

/** User-facing text for a failed boot. `stage` is the stage id that threw. */
export function describeBootError(err: unknown, stage: string | null): BootErrorText {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
  const message = raw.trim() || 'Unknown error';
  const gpu = stage === 'renderer' || stage === 'shaders' || /webgpu|webgl|adapter|gpu|context/i.test(message);
  return gpu
    ? {
      title: 'The renderer could not start',
      message,
      hint: 'WebGPU/WebGL2 not available. Use a current Chrome, Edge, Safari or Firefox with hardware acceleration turned on, then reload.',
    }
    : {
      title: 'The world could not be created',
      message,
      hint: 'Reload the page. If it keeps happening, the browser console has the full error.',
    };
}

// ---------- Markup and CSS (copied verbatim into index.html) ----------

const GEM = (i: number, label: string): string =>
  `<li class="ggl-gem" data-i="${i}"><i></i><span>${label}</span></li>`;

/** Hand-made emblem: gilded ring, sunburst, terraced island over a turquoise sea. */
const EMBLEM = `<svg class="ggl-emblem" viewBox="0 0 160 160" aria-hidden="true"><defs>
<linearGradient id="ggl-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".35" stop-color="#e6c06a"/><stop offset=".7" stop-color="#9a6c24"/><stop offset="1" stop-color="#e2b65e"/></linearGradient>
<radialGradient id="ggl-sky" cx=".5" cy=".38" r=".62"><stop offset="0" stop-color="#fff2c0"/><stop offset=".22" stop-color="#f4c56e"/><stop offset=".55" stop-color="#2d7f94"/><stop offset="1" stop-color="#0a2a40"/></radialGradient>
<linearGradient id="ggl-sea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5fe0e6"/><stop offset=".5" stop-color="#1a8fb2"/><stop offset="1" stop-color="#0a3d66"/></linearGradient>
<linearGradient id="ggl-grass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bfe878"/><stop offset="1" stop-color="#5a9e32"/></linearGradient>
<linearGradient id="ggl-cliff" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c9b79a"/><stop offset=".5" stop-color="#8f7a60"/><stop offset="1" stop-color="#5b4a3a"/></linearGradient>
<radialGradient id="ggl-gem" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#d9fbff"/><stop offset=".35" stop-color="#4fd6ee"/><stop offset="1" stop-color="#0b4f78"/></radialGradient>
<clipPath id="ggl-disc"><circle cx="80" cy="80" r="60"/></clipPath>
</defs>
<circle cx="80" cy="80" r="74" fill="#120c04"/>
<circle cx="80" cy="80" r="71" fill="url(#ggl-gold)"/>
<circle cx="80" cy="80" r="64.5" fill="#1a1004"/>
<g clip-path="url(#ggl-disc)">
<rect x="18" y="18" width="124" height="124" fill="url(#ggl-sky)"/>
<g transform="translate(80 86) scale(1.26) translate(-80 -84)">
<g class="ggl-sunrays" fill="#fff3c4" opacity=".28"><path d="M80 62L74 18h12zM80 62l40-26 4 8zM80 62l-40-26-4 8zM80 62l52 4-1 9zM80 62l-52 4 1 9z"/></g>
<circle cx="80" cy="62" r="11" fill="#fff6d6"/>
<rect x="18" y="96" width="124" height="50" fill="url(#ggl-sea)"/>
<path d="M18 100c14-3 26 3 40 0s28-4 44 0 26 2 40-1" fill="none" stroke="#c8fbff" stroke-width="1.6" opacity=".7"/>
<path d="M30 104h100l-6 8H36z" fill="#e8d9a8"/>
<path d="M36 104l6-10h76l6 10z" fill="url(#ggl-cliff)"/>
<path d="M42 94h76" stroke="#3c2c1e" stroke-width="1" opacity=".5"/>
<path d="M40 97h80M38 101h84" stroke="#4a3a2a" stroke-width=".8" opacity=".45"/>
<path d="M42 94l4-3h68l4 3z" fill="url(#ggl-grass)"/>
<path d="M50 91l5-10h50l5 10z" fill="url(#ggl-cliff)"/>
<path d="M52 86h56M51 89h58" stroke="#4a3a2a" stroke-width=".8" opacity=".45"/>
<path d="M55 81l3-3h44l3 3z" fill="url(#ggl-grass)"/>
<path d="M62 78l4-9h28l4 9z" fill="url(#ggl-cliff)"/>
<path d="M64 74h32" stroke="#4a3a2a" stroke-width=".8" opacity=".45"/>
<path d="M66 69l3-2.5h22l3 2.5z" fill="url(#ggl-grass)"/>
<path d="M69 66.5v-5l4-3.4 4 3.4v5z" fill="#e9dcc0" stroke="#2a1a0c" stroke-width=".8"/>
<path d="M67.6 62l5.4-5 5.4 5" fill="#2f6fd0" stroke="#10204a" stroke-width=".9" stroke-linejoin="round"/>
<path d="M86 66.5V59" stroke="#2a1a0c" stroke-width=".9"/><path d="M86 59h5l-1.3 1.8 1.3 1.8h-5z" fill="#3c8cff"/>
<path d="M80 66.6l2-6 2 6zM88.5 66.6l1.6-4.6 1.6 4.6z" fill="#2f6a2a"/><circle cx="64" cy="77.4" r="2" fill="#4c8a2e"/><circle cx="101" cy="89.6" r="2.3" fill="#4c8a2e"/><path d="M84 103.6h7l1-1.4h-8z" fill="#f4eeda" opacity=".8"/>
<path d="M58 80l1.6-5 1.6 5zM97 80l1.6-5 1.6 5zM46 92l1.8-6 1.8 6zM110 92l1.8-6 1.8 6z" fill="#2f6a2a"/>
</g>
</g>
<circle cx="80" cy="80" r="61" fill="none" stroke="#e6c06a" stroke-width="1.2"/>
<circle cx="80" cy="80" r="67.5" fill="none" stroke="#fff3c4" stroke-width=".8" opacity=".7"/>
<path d="M80 2l7 8-7 8-7-8z" fill="#1a1004"/><path d="M80 4.5l5 5.5-5 5.5-5-5.5z" fill="url(#ggl-gem)" stroke="#f3d488" stroke-width=".8"/>
<path d="M80 142l7 8-7 8-7-8z" fill="#1a1004"/><path d="M80 144.5l5 5.5-5 5.5-5-5.5z" fill="url(#ggl-gem)" stroke="#f3d488" stroke-width=".8"/>
<path d="M2 80l8-7 8 7-8 7z" fill="#1a1004"/><path d="M4.5 80l5.5-5 5.5 5-5.5 5z" fill="url(#ggl-gem)" stroke="#f3d488" stroke-width=".8"/>
<path d="M158 80l-8-7-8 7 8 7z" fill="#1a1004"/><path d="M155.5 80l-5.5-5-5.5 5 5.5 5z" fill="url(#ggl-gem)" stroke="#f3d488" stroke-width=".8"/>
</svg>`;

const RULE = `<svg class="ggl-rule" viewBox="0 0 120 10" aria-hidden="true"><path d="M0 5h104" stroke="#c99a45" stroke-width="1"/><path d="M110 1l4 4-4 4-4-4z" fill="#e6c06a"/><circle cx="100" cy="5" r="1.4" fill="#fff0b8"/></svg>`;

const CORNER = `<svg class="ggl-orn" viewBox="0 0 40 40" aria-hidden="true"><g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M4 34V12l8-8h22" stroke="#1a1004" stroke-width="5"/><path d="M4 34V12l8-8h22" stroke="#c99a45" stroke-width="3"/>
<path d="M4.6 33V12.3l7.7-7.7H33" stroke="#fff0b8" stroke-width="1"/>
<path d="M34 4c4 0 5.5 3 4 5.2-1.3 1.8-4 1-3.6-1" stroke="#1a1004" stroke-width="3.6"/><path d="M34 4c4 0 5.5 3 4 5.2-1.3 1.8-4 1-3.6-1" stroke="#e6c06a" stroke-width="2"/>
<path d="M4 34c0 4 3 5.5 5.2 4 1.8-1.3 1-4-1-3.6" stroke="#1a1004" stroke-width="3.6"/><path d="M4 34c0 4 3 5.5 5.2 4 1.8-1.3 1-4-1-3.6" stroke="#e6c06a" stroke-width="2"/>
</g><path d="M12 3.5l5 5-5 5-5-5z" fill="#1a1004"/><path d="M12 5l3.5 3.5L12 12 8.5 8.5z" fill="url(#ggl-gem)" stroke="#f3d488" stroke-width=".8"/></svg>`;

/** Static markup. Everything the scripts change has a `data-ggl` hook. */
export const LOADING_MARKUP = `<div id="gg-loading" class="ggl" role="progressbar" aria-label="Loading" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
<div class="ggl-rays" aria-hidden="true"></div>
<div class="ggl-center">
${EMBLEM}
<h1 class="ggl-title">Godgame</h1>
<div class="ggl-sub">${RULE}<span>Shape the land · Raise a people</span>${RULE}</div>
<div class="ggl-panel">
<div class="ggl-frame"></div>
${['tl', 'tr', 'bl', 'br'].map((c) => CORNER.replace('class="ggl-orn"', `class="ggl-orn ${c}"`)).join('')}
<div class="ggl-body">
<div class="ggl-row"><span class="ggl-stage" data-ggl="stage">Preparing</span><span class="ggl-pct" data-ggl="pct">0%</span></div>
<div class="ggl-bar"><div class="ggl-fill" data-ggl="fill"></div></div>
<ol class="ggl-gems">${LOAD_STAGES.map((s, i) => GEM(i, s.label)).join('')}</ol>
<div class="ggl-err" data-ggl="err" hidden></div>
</div>
</div>
</div>
<p class="ggl-tip"><b>Tip</b><span data-ggl="tip">${tipHtml(LOAD_TIPS[0]!)}</span></p>
</div>`;

const SERIF = `"Cinzel","Trajan Pro","Iowan Old Style","Palatino Linotype",Palatino,"Book Antiqua",Georgia,serif`;
const SANS = `"Avenir Next","Segoe UI Variable Text","Segoe UI","Trebuchet MS",system-ui,-apple-system,sans-serif`;

export const LOADING_CSS = `
.ggl{--u:${UNIT};position:fixed;inset:0;z-index:1000;display:flex;flex-direction:column;align-items:center;justify-content:center;overflow:hidden;
  font-family:${SANS};color:#eef2f5;-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none;cursor:progress;
  background:
    radial-gradient(60% 45% at 50% 30%,rgba(255,214,140,.22),transparent 70%),
    radial-gradient(70% 38% at 50% 108%,rgba(70,210,220,.30),transparent 72%),
    linear-gradient(180deg,transparent 62%,rgba(20,110,140,.22) 82%,rgba(8,60,90,.35) 100%),
    radial-gradient(120% 90% at 50% 40%,#123a4c 0%,#0a2232 45%,#050f1a 100%);
  transition:opacity ${REVEAL_MS}ms ease-out}
.ggl *{box-sizing:border-box}
.ggl::after{content:"";position:absolute;inset:0;pointer-events:none;background:radial-gradient(120% 100% at 50% 45%,transparent 55%,rgba(0,0,0,.55) 100%)}
.ggl-rays{position:absolute;left:50%;top:30%;width:calc(1800 * var(--u));height:calc(1800 * var(--u));margin:calc(-900 * var(--u)) 0 0 calc(-900 * var(--u));pointer-events:none;opacity:.5;
  background:repeating-conic-gradient(from 0deg,rgba(255,228,160,.07) 0deg 4deg,transparent 4deg 15deg);
  -webkit-mask:radial-gradient(closest-side,#000 10%,transparent 75%);mask:radial-gradient(closest-side,#000 10%,transparent 75%);
  animation:ggl-spin 90s linear infinite}
.ggl-center{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center}
.ggl-emblem{width:calc(184 * var(--u));height:calc(184 * var(--u));filter:drop-shadow(0 0 calc(24 * var(--u)) rgba(255,205,110,.35)) drop-shadow(0 calc(6 * var(--u)) calc(10 * var(--u)) rgba(0,0,0,.6));animation:ggl-float 6s ease-in-out infinite}
.ggl-title{margin:calc(14 * var(--u)) 0 0;font:700 calc(64 * var(--u))/1 ${SERIF};letter-spacing:.16em;text-transform:uppercase;padding-left:.16em;
  color:#e6c06a;background:linear-gradient(180deg,#fff6d2 0%,#f1d184 38%,#b98a36 62%,#f0d38c 100%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;
  filter:drop-shadow(0 calc(2 * var(--u)) 0 #2a1a06) drop-shadow(0 calc(4 * var(--u)) calc(10 * var(--u)) rgba(0,0,0,.7))}
.ggl-sub{display:flex;align-items:center;gap:calc(12 * var(--u));margin-top:calc(10 * var(--u));font:600 calc(13 * var(--u))/1 ${SERIF};letter-spacing:.32em;text-transform:uppercase;color:#d9c79a;text-shadow:0 1px 4px rgba(0,0,0,.8)}
.ggl-rule{width:calc(90 * var(--u));height:calc(8 * var(--u))}
.ggl-sub .ggl-rule:last-child{transform:scaleX(-1)}
.ggl-panel{position:relative;width:calc(640 * var(--u));max-width:92vw;margin-top:calc(40 * var(--u));--c:calc(12 * var(--u));border-radius:calc(6 * var(--u));box-shadow:0 calc(8 * var(--u)) calc(28 * var(--u)) rgba(0,0,0,.5)}
.ggl-frame,.ggl-frame::before,.ggl-frame::after{position:absolute;clip-path:polygon(var(--c) 0,calc(100% - var(--c)) 0,100% var(--c),100% calc(100% - var(--c)),calc(100% - var(--c)) 100%,var(--c) 100%,0 calc(100% - var(--c)),0 var(--c))}
.ggl-frame{inset:0;background:linear-gradient(180deg,#fff3c4 0%,#e9c46e 14%,#a77a2c 42%,#5d3d10 58%,#c99a45 80%,#f1d68d 100%)}
.ggl-frame::before{content:"";inset:calc(2 * var(--u));--c:calc(11 * var(--u));background:linear-gradient(180deg,#2a1a06,#100a03)}
.ggl-frame::after{content:"";inset:calc(3 * var(--u));--c:calc(10.5 * var(--u));
  background:radial-gradient(120% 70% at 50% -10%,rgba(120,220,230,.16),transparent 60%),linear-gradient(180deg,rgba(16,48,60,.94) 0%,rgba(10,30,44,.96) 45%,rgba(6,16,30,.97) 100%);
  box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(240,205,120,.35)}
.ggl-orn{position:absolute;width:calc(30 * var(--u));height:calc(30 * var(--u));pointer-events:none;z-index:2;overflow:visible}
.ggl-orn.tl{left:calc(-6 * var(--u));top:calc(-6 * var(--u))}
.ggl-orn.tr{right:calc(-6 * var(--u));top:calc(-6 * var(--u));transform:scaleX(-1)}
.ggl-orn.bl{left:calc(-6 * var(--u));bottom:calc(-6 * var(--u));transform:scaleY(-1)}
.ggl-orn.br{right:calc(-6 * var(--u));bottom:calc(-6 * var(--u));transform:scale(-1,-1)}
.ggl-body{position:relative;z-index:1;padding:calc(18 * var(--u)) calc(26 * var(--u)) calc(16 * var(--u))}
.ggl-row{display:flex;align-items:baseline;justify-content:space-between;margin-bottom:calc(9 * var(--u))}
.ggl-stage{font:600 calc(16 * var(--u))/1.2 ${SERIF};letter-spacing:.06em;color:#fff0b8;text-shadow:0 1px 3px rgba(0,0,0,.8)}
.ggl-stage::after{content:"…"}
.ggl-pct{font:700 calc(13 * var(--u))/1 ${SANS};color:#b9c6cf;font-variant-numeric:tabular-nums}
.ggl-bar{position:relative;height:calc(16 * var(--u));border-radius:calc(8 * var(--u));overflow:hidden;
  background:linear-gradient(180deg,#03080c,#0b1a22);border:calc(1.5 * var(--u)) solid #a8813a;box-shadow:inset 0 calc(2 * var(--u)) calc(4 * var(--u)) rgba(0,0,0,.8),0 0 0 calc(1 * var(--u)) #1a1004}
.ggl-fill{position:absolute;inset:0;transform-origin:0 50%;transform:scaleX(0);transition:transform .45s cubic-bezier(.2,.7,.3,1);border-radius:inherit;
  background:linear-gradient(180deg,#fff4c8 0%,#f2c860 30%,#d08a22 62%,#8a4e10 100%);box-shadow:inset 0 calc(-2 * var(--u)) calc(3 * var(--u)) rgba(80,40,0,.5)}
.ggl-bar::after{content:"";position:absolute;top:0;bottom:0;left:0;width:30%;pointer-events:none;
  background:linear-gradient(90deg,transparent,rgba(255,255,240,.45),transparent);animation:ggl-sheen 1.8s ease-in-out infinite}
.ggl-gems{display:flex;justify-content:space-between;gap:calc(6 * var(--u));list-style:none;margin:calc(13 * var(--u)) 0 0;padding:0}
.ggl-gem{display:flex;align-items:center;gap:calc(6 * var(--u));font:600 calc(11 * var(--u))/1 ${SANS};letter-spacing:.02em;white-space:nowrap;color:#6f8592;transition:color .3s}
.ggl-gem i{flex:none;width:calc(9 * var(--u));height:calc(9 * var(--u));transform:rotate(45deg);border:calc(1 * var(--u)) solid #6e5a30;background:#0d1a22;transition:background .3s,border-color .3s,box-shadow .3s}
.ggl-gem.done{color:#d9c79a}
.ggl-gem.done i{background:linear-gradient(135deg,#fff3c4,#c99a45);border-color:#fff0b8}
.ggl-gem.on{color:#fff}
.ggl-gem.on i{background:radial-gradient(circle at 35% 30%,#d9fbff,#4fd6ee 40%,#0b4f78);border-color:#fff0b8;box-shadow:0 0 calc(8 * var(--u)) #6fe4ff;animation:ggl-pulse 1.1s ease-in-out infinite}
.ggl-err{margin-top:calc(14 * var(--u));padding:calc(12 * var(--u)) calc(14 * var(--u));border-radius:calc(6 * var(--u));background:rgba(60,10,8,.55);border:calc(1 * var(--u)) solid rgba(255,138,128,.55);font-size:calc(13 * var(--u));line-height:1.45;color:#f3dcd8;user-select:text;-webkit-user-select:text;cursor:auto}
.ggl-err b{display:block;font:700 calc(15 * var(--u))/1.3 ${SERIF};color:#ff8a80;letter-spacing:.04em;margin-bottom:calc(4 * var(--u))}
.ggl-err code{display:block;margin:calc(6 * var(--u)) 0;padding:calc(6 * var(--u)) calc(8 * var(--u));border-radius:calc(4 * var(--u));background:rgba(0,0,0,.45);font:calc(12 * var(--u))/1.4 ui-monospace,Menlo,Consolas,monospace;color:#ffd6cf;white-space:pre-wrap;word-break:break-word}
.ggl-err button{margin-top:calc(8 * var(--u));padding:calc(7 * var(--u)) calc(16 * var(--u));border-radius:calc(6 * var(--u));border:calc(1.5 * var(--u)) solid #c99a45;font:700 calc(13 * var(--u))/1.2 ${SANS};color:#fff;cursor:pointer;background:linear-gradient(180deg,#255d78,#0f2a3a)}
.ggl-err button:hover,.ggl-err button:focus-visible{border-color:#fff0b8;filter:brightness(1.15);outline:none}
.ggl.failed .ggl-fill{background:linear-gradient(180deg,#ffc8c0,#c0392b 60%,#6a1a12)}
.ggl.failed .ggl-bar::after,.ggl.failed .ggl-gem i{animation:none}
.ggl.failed .ggl-stage::after{content:""}
.ggl.failed{cursor:auto}
.ggl-tip{position:absolute;left:50%;bottom:calc(46 * var(--u));transform:translateX(-50%);z-index:1;margin:0;width:max-content;max-width:90vw;display:flex;align-items:center;gap:calc(12 * var(--u));
  font-size:calc(14 * var(--u));line-height:1.4;color:#c9d6de;text-shadow:0 1px 3px rgba(0,0,0,.85)}
.ggl-tip b{font:700 calc(11 * var(--u))/1 ${SERIF};letter-spacing:.22em;text-transform:uppercase;color:#e6c06a;padding:calc(4 * var(--u)) calc(8 * var(--u));border:calc(1 * var(--u)) solid rgba(201,154,69,.6);border-radius:calc(3 * var(--u))}
.ggl-tip span[data-ggl]{transition:opacity .35s}
.ggl-tip span.fade{opacity:0}
.ggl-kbd{display:inline-flex;align-items:center;justify-content:center;min-width:calc(20 * var(--u));height:calc(20 * var(--u));padding:0 calc(5 * var(--u));margin:0 calc(2 * var(--u));border-radius:calc(4 * var(--u));vertical-align:calc(1 * var(--u));
  font:700 calc(11 * var(--u))/1 ${SANS};color:#ffe9b0;background:linear-gradient(180deg,#24343c,#0c1418);border:calc(1 * var(--u)) solid #a8813a;box-shadow:0 calc(1 * var(--u)) 0 rgba(0,0,0,.6);text-shadow:none}
.ggl.out{opacity:0;pointer-events:none}
@keyframes ggl-spin{to{transform:rotate(360deg)}}
@keyframes ggl-float{0%,100%{transform:translateY(0)}50%{transform:translateY(calc(-6 * var(--u)))}}
@keyframes ggl-sheen{0%{transform:translateX(-110%)}100%{transform:translateX(360%)}}
@keyframes ggl-pulse{0%,100%{transform:rotate(45deg) scale(1)}50%{transform:rotate(45deg) scale(1.3)}}
@media (prefers-reduced-motion:reduce){.ggl,.ggl *,.ggl *::after{animation:none!important;transition:none!important}}
@media (max-height:620px){.ggl-emblem{width:calc(110 * var(--u));height:calc(110 * var(--u))}.ggl-title{font-size:calc(48 * var(--u))}.ggl-panel{margin-top:calc(24 * var(--u))}}
`;

// ---------- DOM controller ----------

export interface LoadingScreen {
  /** Start a stage by id (see LOAD_STAGES). Updates label, gems and bar. */
  stage(id: string): void;
  /** Progress within the current stage, 0..1. */
  progress(fraction: number): void;
  /** Show the error state with a readable message. The screen stays up. */
  fail(err: unknown): void;
  /** Fill the bar, fade out over REVEAL_MS (instant with reduced motion), then remove from the DOM. */
  reveal(): Promise<void>;
  /** Per-stage durations measured so far. */
  timings(): StageTiming[];
  /** Remove immediately (HMR). Safe to call twice. */
  dispose(): void;
}

export interface LoadingScreenOptions {
  stages?: readonly LoadStage[];
  tips?: readonly string[];
  /** Where to mount when no inline copy exists. Default document.body. */
  parent?: HTMLElement;
}

/** Resolves after the browser has had a chance to paint (rAF, then a macrotask). */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const go = (): void => {
      if (done) return;
      done = true;
      setTimeout(resolve, 0);
    };
    requestAnimationFrame(go);
    // rAF does not fire in hidden tabs; don't stall the boot there.
    setTimeout(go, 100);
  });
}

const prefersReducedMotion = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Adopts `#gg-loading` from index.html if present, otherwise builds it (HMR re-runs, other pages).
 * Any other stale copy is removed, so there is never more than one overlay.
 */
export function createLoadingScreen(opts: LoadingScreenOptions = {}): LoadingScreen {
  const stages = opts.stages ?? LOAD_STAGES;
  const tips = opts.tips ?? LOAD_TIPS;
  let style = document.getElementById('ggl-css') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'ggl-css';
    style.textContent = LOADING_CSS;
    document.head.append(style);
  }
  const found = document.querySelectorAll<HTMLElement>('#gg-loading');
  let root = found[0] ?? null;
  for (let i = 1; i < found.length; i++) found[i]!.remove();
  if (!root || root.classList.contains('out')) {
    root?.remove();
    const t = document.createElement('template');
    t.innerHTML = LOADING_MARKUP;
    root = t.content.firstElementChild as HTMLElement;
    (opts.parent ?? document.body).append(root);
  }
  const el = root;
  const q = (k: string): HTMLElement => el.querySelector<HTMLElement>(`[data-ggl="${k}"]`)!;
  const stageEl = q('stage');
  const pctEl = q('pct');
  const fillEl = q('fill');
  const errEl = q('err');
  const tipEl = q('tip');
  const gems = Array.from(el.querySelectorAll<HTMLElement>('.ggl-gem'));
  const tracker = createLoadTracker(stages);
  let current: string | null = null;
  let failed = false;
  let removed = false;
  let shown = -1;

  const paint = (): void => {
    const p = tracker.progress();
    const pct = Math.round(p * 100);
    if (pct !== shown) {
      shown = pct;
      fillEl.style.transform = `scaleX(${p.toFixed(4)})`;
      pctEl.textContent = `${pct}%`;
      el.setAttribute('aria-valuenow', String(pct));
    }
    const idx = tracker.index();
    gems.forEach((g, i) => {
      g.classList.toggle('done', i < idx);
      g.classList.toggle('on', i === idx);
    });
  };

  // Tips: crossfade every TIP_PERIOD_MS. Plain timers; cheap and paused automatically in hidden tabs.
  let tip = 0;
  let fadeTimer = 0;
  const reduced = prefersReducedMotion();
  const tipTimer = tips.length > 1 ? window.setInterval(() => {
    tip = (tip + 1) % tips.length;
    if (reduced) {
      tipEl.innerHTML = tipHtml(tips[tip]!);
      return;
    }
    tipEl.classList.add('fade');
    fadeTimer = window.setTimeout(() => {
      tipEl.innerHTML = tipHtml(tips[tip]!);
      tipEl.classList.remove('fade');
    }, 350);
  }, TIP_PERIOD_MS) : 0;
  if (tips.length > 0) tipEl.innerHTML = tipHtml(tips[0]!);

  const remove = (): void => {
    if (removed) return;
    removed = true;
    clearInterval(tipTimer);
    clearTimeout(fadeTimer);
    el.remove();
    // Not needed after reveal, whether it came from index.html or was injected here.
    style?.remove();
    style = null;
  };

  paint();

  return {
    stage(id) {
      if (failed || removed) return;
      tracker.begin(id);
      current = id;
      const s = stages.find((x) => x.id === id);
      stageEl.textContent = s ? s.label : id;
      paint();
    },
    progress(f) {
      if (failed || removed) return;
      tracker.sub(f);
      paint();
    },
    fail(err) {
      if (removed) return;
      failed = true;
      clearInterval(tipTimer);
      clearTimeout(fadeTimer);
      tipEl.classList.remove('fade');
      const t = describeBootError(err, current);
      el.classList.add('failed');
      el.setAttribute('role', 'alert');
      el.removeAttribute('aria-valuenow');
      stageEl.textContent = 'Startup failed';
      errEl.hidden = false;
      errEl.replaceChildren();
      const b = document.createElement('b');
      b.textContent = t.title;
      const code = document.createElement('code');
      code.textContent = t.message;
      const hint = document.createElement('div');
      hint.textContent = t.hint;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Reload';
      btn.addEventListener('click', () => location.reload());
      errEl.append(b, code, hint, btn);
      btn.focus();
    },
    async reveal() {
      if (failed || removed) return;
      tracker.finish();
      paint();
      if (prefersReducedMotion()) {
        remove();
        return;
      }
      el.classList.add('out');
      await new Promise<void>((resolve) => {
        const end = (): void => {
          clearTimeout(timer);
          el.removeEventListener('transitionend', onEnd);
          resolve();
        };
        const onEnd = (e: TransitionEvent): void => {
          if (e.target === el && e.propertyName === 'opacity') end();
        };
        const timer = setTimeout(end, REVEAL_MS + 100);
        el.addEventListener('transitionend', onEnd);
      });
      remove();
    },
    timings: () => tracker.timings(),
    dispose: remove,
  };
}
