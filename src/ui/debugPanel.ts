import {
  HOUSE_LEVEL_NAMES, SLIDER_STEPS, SPEED_QUICK, SPEED_SNAPS,
  clampSpeed, formatGameTime, formatSpeed, parseSettings, sliderToSpeed, speedToSlider, stepSnap,
} from './debugPanelLogic';

export type Quality = 'low' | 'high';

export interface DebugPanelOptions {
  onSpeed(multiplier: number): void;
  onPause(paused: boolean): void;
  /** Run exactly one tick. Only fired while paused. */
  onStep(): void;
  /** If provided, a Low/High toggle is shown (starts at 'high', not persisted). */
  onQuality?(q: Quality): void;
  /** Used when nothing is stored yet. Default 1. */
  initialSpeed?: number;
}

export interface DebugStats {
  tick: number;
  fps: number;
  walkers: number;
  houses: number;
  /** Index 0 = level 1 (tent) .. index 4 = level 5 (castle). */
  housesByLevel: number[];
  mana: [number, number];
}

export interface DebugPanel {
  /** Refresh the stats. Cheap; call once per frame. */
  update(stats: DebugStats): void;
  /** Set speed programmatically. Updates the UI and storage; does not fire onSpeed. */
  setSpeed(m: number): void;
  dispose(): void;
}

const STORAGE_KEY = 'gg.debugPanel';

const CSS = `
.gg-dbg{position:absolute;top:12px;right:12px;width:248px;border-radius:14px;background:rgba(18,22,32,.78);backdrop-filter:blur(10px) saturate(1.3);-webkit-backdrop-filter:blur(10px) saturate(1.3);border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 28px rgba(0,0,0,.3),inset 0 1px 0 rgba(255,255,255,.08);font:500 12px/1.3 system-ui,-apple-system,sans-serif;color:#f2f5fa;user-select:none;text-shadow:0 1px 2px rgba(0,0,0,.5)}
.gg-dbg-head{display:flex;align-items:center;gap:8px;width:100%;padding:8px 12px;border:0;background:none;color:inherit;font:600 11px/1 system-ui,-apple-system,sans-serif;letter-spacing:.1em;text-transform:uppercase;cursor:pointer;text-align:left;text-shadow:inherit}
.gg-dbg-head:focus-visible{outline:2px solid #4da3ff;outline-offset:-2px;border-radius:14px}
.gg-dbg-head .gg-dbg-time{margin-left:auto;font-size:12px;letter-spacing:.02em;font-variant-numeric:tabular-nums;color:#dfe6f1}
.gg-dbg-chev{display:inline-block;transition:transform .15s;color:#c9d3e3}
.gg-dbg[data-open=false] .gg-dbg-chev{transform:rotate(-90deg)}
.gg-dbg[data-open=false] .gg-dbg-body{display:none}
.gg-dbg-kbd{font-size:10px;padding:1px 5px;border-radius:5px;border:1px solid rgba(255,255,255,.35);color:#dfe6f1;letter-spacing:0;text-transform:none}
.gg-dbg-body{padding:2px 12px 12px;display:flex;flex-direction:column;gap:10px}
.gg-dbg-row{display:flex;gap:6px;align-items:center}
.gg-dbg-btn{flex:1;padding:6px 8px;border-radius:9px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:#f2f5fa;font:inherit;cursor:pointer;transition:background .15s,border-color .15s;text-shadow:inherit}
.gg-dbg-btn:hover:not(:disabled){background:rgba(255,255,255,.15)}
.gg-dbg-btn:focus-visible{outline:2px solid #4da3ff;outline-offset:2px}
.gg-dbg-btn[aria-pressed=true]{background:rgba(77,163,255,.3);border-color:rgba(77,163,255,.85)}
.gg-dbg-btn:disabled{cursor:default;color:#9aa5b8;background:rgba(255,255,255,.03);border-style:dashed}
.gg-dbg-btn.gg-dbg-paused{background:rgba(255,190,77,.25);border-color:rgba(255,190,77,.8)}
.gg-dbg-label{display:flex;justify-content:space-between;margin-bottom:4px;color:#c9d3e3}
.gg-dbg-label b{color:#fff;font-variant-numeric:tabular-nums}
.gg-dbg-slider{width:100%;margin:0 0 6px;accent-color:#4da3ff;cursor:pointer}
.gg-dbg-quick .gg-dbg-btn{padding:4px 0;font-size:11px}
.gg-dbg-stats{display:grid;grid-template-columns:1fr auto;gap:2px 12px;font-variant-numeric:tabular-nums}
.gg-dbg-stats span:nth-child(odd){color:#c9d3e3}
.gg-dbg-stats span:nth-child(even){text-align:right}
.gg-dbg-stats .gg-dbg-sub{padding-left:10px}
.gg-dbg-sep{grid-column:1/-1;height:1px;margin:4px 0;background:rgba(255,255,255,.12)}
`;

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName ?? ''));
}

function readStorage(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}
function writeStorage(v: string): void {
  try { localStorage.setItem(STORAGE_KEY, v); } catch { /* storage unavailable: settings just won't persist */ }
}

/**
 * Top-right collapsible debug panel. Keys: ` toggles the panel, Space pauses/resumes,
 * . steps one tick while paused. Keys are ignored while typing in an input, and Space is
 * also left alone when a button has keyboard focus (the button's own activation wins).
 * Open/closed and speed persist in localStorage. On creation, onSpeed fires once with the
 * restored speed so the caller starts in sync. The panel starts unpaused.
 */
export function createDebugPanel(container: HTMLElement, opts: DebugPanelOptions): DebugPanel {
  const settings = parseSettings(readStorage(), { open: true, speed: clampSpeed(opts.initialSpeed ?? 1) });
  let open = settings.open;
  let speed = settings.speed;
  let paused = false;
  let quality: Quality = 'high';
  const persist = (): void => writeStorage(JSON.stringify({ open, speed }));

  const style = document.createElement('style');
  style.textContent = CSS;
  const root = document.createElement('div');
  root.className = 'gg-dbg';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Debug panel');

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const button = (text: string, onClick: () => void, title?: string): HTMLButtonElement => {
    const b = el('button', 'gg-dbg-btn', text);
    b.type = 'button';
    if (title) b.title = title;
    // Keep focus on the canvas so the camera keys keep working.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('click', onClick);
    return b;
  };

  // Header (always visible, click to collapse).
  const head = el('button', 'gg-dbg-head');
  head.type = 'button';
  head.addEventListener('pointerdown', (e) => e.preventDefault());
  const chev = el('span', 'gg-dbg-chev', '▾');
  const headTime = el('span', 'gg-dbg-time', '00:00');
  head.append(chev, 'Debug', el('span', 'gg-dbg-kbd', '`'), headTime);
  head.addEventListener('click', () => setOpen(!open));

  const body = el('div', 'gg-dbg-body');
  body.id = 'gg-dbg-body';
  head.setAttribute('aria-controls', body.id);

  // Pause / step.
  const pauseBtn = button('', () => setPaused(!paused), 'Pause / resume (Space)');
  const stepBtn = button('Step ›', () => step(), 'One tick while paused (.)');
  const ctrlRow = el('div', 'gg-dbg-row');
  ctrlRow.append(pauseBtn, stepBtn);

  // Speed.
  const speedBox = el('div');
  const speedLabel = el('div', 'gg-dbg-label');
  const speedVal = el('b');
  speedLabel.append(el('span', undefined, 'Speed'), speedVal);
  const slider = el('input', 'gg-dbg-slider');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(SLIDER_STEPS);
  slider.step = '1';
  slider.setAttribute('aria-label', 'Simulation speed');
  const ticks = el('datalist');
  ticks.id = 'gg-dbg-speed-ticks';
  for (const s of SPEED_SNAPS) {
    const o = el('option');
    o.value = String(speedToSlider(s));
    ticks.append(o);
  }
  slider.setAttribute('list', ticks.id);
  slider.addEventListener('input', () => {
    const m = sliderToSpeed(Number(slider.value));
    // Pin the thumb to the snap point while dragging near it.
    slider.value = String(speedToSlider(m));
    changeSpeed(m);
  });
  // Arrow keys jump between snap points; stop them reaching the camera.
  slider.addEventListener('keydown', (e) => {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1
      : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    e.stopPropagation();
    changeSpeed(stepSnap(speed, dir));
  });
  // Mouse users: hand focus back so WASD/arrows drive the camera again.
  slider.addEventListener('pointerup', () => slider.blur());
  const quick = el('div', 'gg-dbg-row gg-dbg-quick');
  const quickBtns = SPEED_QUICK.map((s) => {
    const b = button(formatSpeed(s), () => changeSpeed(s));
    quick.append(b);
    return { s, b };
  });
  speedBox.append(speedLabel, slider, ticks, quick);
  body.append(ctrlRow, speedBox);

  // Quality.
  let qualityBtns: { q: Quality; b: HTMLButtonElement }[] = [];
  if (opts.onQuality) {
    const qBox = el('div');
    qBox.append(el('div', 'gg-dbg-label', 'Quality'));
    const row = el('div', 'gg-dbg-row');
    qualityBtns = (['low', 'high'] as const).map((q) => {
      const b = button(q === 'low' ? 'Low' : 'High', () => setQuality(q));
      row.append(b);
      return { q, b };
    });
    qBox.append(row);
    body.append(qBox);
  }

  // Stats.
  const stats = el('div', 'gg-dbg-stats');
  const stat = (label: string, sub = false): HTMLSpanElement => {
    const l = el('span', sub ? 'gg-dbg-sub' : undefined, label);
    const v = el('span', undefined, '0');
    stats.append(l, v);
    return v;
  };
  const sep = (): void => { stats.append(el('div', 'gg-dbg-sep')); };
  const vTime = stat('Game time');
  const vTick = stat('Tick');
  const vFps = stat('FPS');
  sep();
  const vWalkers = stat('Walkers');
  const vHouses = stat('Houses');
  const vLevels = HOUSE_LEVEL_NAMES.map((n, i) => stat(`L${i + 1} ${n}`, true));
  sep();
  const vMana = [stat('Mana · blue'), stat('Mana · red')];
  body.append(stats);

  root.append(head, body);
  container.append(style, root);

  // Only touch the DOM when a value actually changes.
  const shown = new Map<HTMLElement, string>();
  const set = (e: HTMLElement, v: string): void => {
    if (shown.get(e) !== v) { shown.set(e, v); e.textContent = v; }
  };

  function renderOpen(): void {
    root.dataset.open = String(open);
    head.setAttribute('aria-expanded', String(open));
    head.title = open ? 'Collapse (`)' : 'Expand (`)';
  }
  function renderSpeed(): void {
    set(speedVal, formatSpeed(speed));
    slider.value = String(speedToSlider(speed));
    slider.setAttribute('aria-valuetext', formatSpeed(speed));
    for (const { s, b } of quickBtns) b.setAttribute('aria-pressed', String(s === speed));
  }
  function renderPause(): void {
    set(pauseBtn, paused ? '▶ Resume' : '❚❚ Pause');
    pauseBtn.classList.toggle('gg-dbg-paused', paused);
    pauseBtn.setAttribute('aria-pressed', String(paused));
    stepBtn.disabled = !paused;
  }
  function renderQuality(): void {
    for (const { q, b } of qualityBtns) b.setAttribute('aria-pressed', String(q === quality));
  }

  function setOpen(v: boolean): void {
    open = v;
    renderOpen();
    persist();
  }
  function applySpeed(m: number): boolean {
    const c = clampSpeed(m);
    const changed = c !== speed;
    speed = c;
    renderSpeed();
    if (changed) persist();
    return changed;
  }
  function changeSpeed(m: number): void {
    if (applySpeed(m)) opts.onSpeed(speed);
  }
  function setPaused(v: boolean): void {
    if (v === paused) return;
    paused = v;
    renderPause();
    opts.onPause(paused);
  }
  function step(): void {
    if (paused) opts.onStep();
  }
  function setQuality(q: Quality): void {
    if (q === quality) return;
    quality = q;
    renderQuality();
    opts.onQuality?.(q);
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
    if (e.code === 'Backquote' || e.key === '`') {
      if (!e.repeat) setOpen(!open);
    } else if (e.code === 'Space') {
      if ((e.target as HTMLElement | null)?.tagName === 'BUTTON') return;
      if (!e.repeat) setPaused(!paused);
    } else if (e.key === '.' || e.code === 'Period') {
      step(); // holding the key repeats steps
    } else {
      return;
    }
    e.preventDefault();
  };
  window.addEventListener('keydown', onKey);

  renderOpen();
  renderSpeed();
  renderPause();
  renderQuality();
  opts.onSpeed(speed);

  return {
    update(s: DebugStats): void {
      const time = formatGameTime(s.tick);
      set(headTime, time);
      if (!open) return;
      set(vTime, time);
      set(vTick, String(s.tick));
      set(vFps, String(Math.round(s.fps)));
      set(vWalkers, String(s.walkers));
      set(vHouses, String(s.houses));
      vLevels.forEach((v, i) => set(v, String(s.housesByLevel[i] ?? 0)));
      vMana.forEach((v, i) => set(v, String(Math.floor(s.mana[i] ?? 0))));
    },
    setSpeed(m: number): void {
      applySpeed(m);
    },
    dispose(): void {
      window.removeEventListener('keydown', onKey);
      root.remove();
      style.remove();
    },
  };
}
