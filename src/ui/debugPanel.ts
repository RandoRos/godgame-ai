import { acquireTheme, createPanel, injectCss, releaseTheme } from './theme';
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
  /**
   * If provided, the Quality row becomes a "Visual settings" button that opens the settings panel
   * (pass `() => settings.toggle()`). Quality presets live in the settings panel now.
   */
  onOpenSettings?(): void;
  /** @deprecated Use the settings panel (`onOpenSettings`). Ignored when `onOpenSettings` is set. */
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
.gg-dbg{position:absolute;right:calc(14 * var(--u));bottom:calc(14 * var(--u));width:calc(214 * var(--u));--c:calc(8 * var(--u));z-index:4;font-size:calc(11.5 * var(--u));line-height:1.3;opacity:.92;transition:opacity .15s}
.gg-dbg:hover,.gg-dbg[data-open=true]{opacity:1}
.gg-dbg>.gg-body{display:flex;flex-direction:column-reverse;padding:calc(3 * var(--u)) calc(4 * var(--u))}
.gg-dbg-head{display:flex;align-items:center;gap:calc(7 * var(--u));width:100%;padding:calc(6 * var(--u)) calc(9 * var(--u));border:0;background:none;color:#e9d9ae;font:700 calc(10 * var(--u))/1 sans-serif;font-family:inherit;letter-spacing:.14em;text-transform:uppercase;cursor:pointer;text-align:left}
.gg-dbg-head:focus-visible{outline:calc(2 * var(--u)) solid #7fdcff;outline-offset:calc(-2 * var(--u));border-radius:calc(4 * var(--u))}
.gg-dbg-head .gg-dbg-time{margin-left:auto;font-size:calc(12 * var(--u));letter-spacing:.04em;font-variant-numeric:tabular-nums;color:#fff}
.gg-dbg-chev{display:inline-block;transition:transform .15s;color:#e6c06a;transform:rotate(180deg)}
.gg-dbg[data-open=false] .gg-dbg-chev{transform:none}
.gg-dbg[data-open=false] .gg-dbg-body{display:none}
.gg-dbg-kbd{font-size:calc(9.5 * var(--u));padding:calc(1 * var(--u)) calc(5 * var(--u));border-radius:calc(3 * var(--u));border:calc(1 * var(--u)) solid #a8813a;background:#0c1418;color:#ffe9b0;letter-spacing:0;text-transform:none}
.gg-dbg-body{padding:calc(6 * var(--u)) calc(9 * var(--u)) calc(4 * var(--u));display:flex;flex-direction:column;gap:calc(8 * var(--u));border-bottom:calc(1 * var(--u)) solid rgba(230,192,106,.3)}
.gg-dbg-row{display:flex;gap:calc(5 * var(--u));align-items:center}
.gg-dbg-btn{flex:1;padding:calc(5 * var(--u)) calc(6 * var(--u));border-radius:calc(4 * var(--u));border:calc(1 * var(--u)) solid #7a5f2c;background:linear-gradient(180deg,#1d3a46,#0b1820);color:#eef2f5;font:600 calc(11 * var(--u))/1.2 sans-serif;font-family:inherit;cursor:pointer;transition:border-color .15s,box-shadow .15s;box-shadow:inset 0 calc(1 * var(--u)) 0 rgba(255,255,255,.1)}
.gg-dbg-btn:hover:not(:disabled){border-color:#f3d488;box-shadow:0 0 calc(8 * var(--u)) rgba(110,220,255,.4),inset 0 calc(1 * var(--u)) 0 rgba(255,255,255,.15)}
.gg-dbg-btn:focus-visible{outline:calc(2 * var(--u)) solid #7fdcff;outline-offset:calc(1 * var(--u))}
.gg-dbg-btn[aria-pressed=true]{border-color:#ffe9a0;color:#ffe7a6;box-shadow:0 0 calc(8 * var(--u)) rgba(255,190,60,.55),inset 0 0 calc(6 * var(--u)) rgba(255,214,110,.3)}
.gg-dbg-link{box-sizing:border-box;margin-top:calc(8 * var(--u));text-decoration:none}
.gg-dbg-btn:disabled{cursor:default;color:#93a0a8;background:rgba(255,255,255,.03);border-style:dashed;border-color:#5a4a2c}
.gg-dbg-btn.gg-dbg-paused{border-color:#ffc24a;color:#ffd98a;box-shadow:0 0 calc(10 * var(--u)) rgba(255,180,60,.6)}
.gg-dbg-label{display:flex;justify-content:space-between;margin-bottom:calc(3 * var(--u));color:#b9c6cf}
.gg-dbg-label b{color:#fff;font-variant-numeric:tabular-nums}
.gg-dbg-slider{width:100%;margin:0 0 calc(5 * var(--u));accent-color:#e6c06a;cursor:pointer}
.gg-dbg-settings{width:100%;display:flex;align-items:center;justify-content:center;gap:calc(6 * var(--u))}
.gg-dbg-quick .gg-dbg-btn{padding:calc(3 * var(--u)) 0;font-size:calc(10.5 * var(--u))}
.gg-dbg-stats{display:grid;grid-template-columns:1fr auto;gap:calc(1 * var(--u)) calc(10 * var(--u));font-variant-numeric:tabular-nums}
.gg-dbg-stats .gg-dbg-k{color:#b9c6cf}
.gg-dbg-stats .gg-dbg-v{text-align:right;color:#fff}
.gg-dbg-stats .gg-dbg-sub{padding-left:calc(9 * var(--u))}
.gg-dbg-sep{grid-column:1/-1;height:calc(1 * var(--u));margin:calc(3 * var(--u)) 0;background:linear-gradient(90deg,transparent,rgba(230,192,106,.45),transparent)}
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
 * Bottom-right collapsible debug panel (collapsed by default). Keys: ` toggles the panel, Space pauses/resumes,
 * . steps one tick while paused. Keys are ignored while typing in an input, and Space is
 * also left alone when a button has keyboard focus (the button's own activation wins).
 * Open/closed and speed persist in localStorage. On creation, onSpeed fires once with the
 * restored speed so the caller starts in sync. The panel starts unpaused.
 */
export function createDebugPanel(container: HTMLElement, opts: DebugPanelOptions): DebugPanel {
  const settings = parseSettings(readStorage(), { open: false, speed: clampSpeed(opts.initialSpeed ?? 1) });
  let open = settings.open;
  let speed = settings.speed;
  let paused = false;
  let quality: Quality = 'high';
  const persist = (): void => writeStorage(JSON.stringify({ open, speed }));

  acquireTheme();
  const style = injectCss(CSS);
  const { root, body: shell } = createPanel('gg-dbg', false);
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

  // Quality: opens the visual settings panel (legacy Low/High toggle only without it).
  let qualityBtns: { q: Quality; b: HTMLButtonElement }[] = [];
  if (opts.onOpenSettings) {
    const openSettings = opts.onOpenSettings;
    const qBox = el('div');
    qBox.append(el('div', 'gg-dbg-label', 'Quality'));
    const b = button('', () => openSettings(), 'Open visual settings (F2)');
    b.className = 'gg-dbg-btn gg-dbg-settings';
    b.append('⚙ Visual settings ', el('span', 'gg-dbg-kbd', 'F2'));
    qBox.append(b);
    body.append(qBox);
  } else if (opts.onQuality) {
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
    const l = el('span', sub ? 'gg-dbg-k gg-dbg-sub' : 'gg-dbg-k', label);
    const v = el('span', 'gg-dbg-v', '0');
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

  // Developer docs (docs.html, built with the game) in a new tab.
  const docs = el('a', 'gg-dbg-btn gg-dbg-settings gg-dbg-link') as HTMLAnchorElement;
  docs.href = `${import.meta.env.BASE_URL}docs.html`;
  docs.target = '_blank';
  docs.rel = 'noopener';
  docs.title = 'Open the developer docs in a new tab';
  docs.textContent = '📖 Developer docs ↗';
  docs.addEventListener('pointerdown', (e) => e.preventDefault()); // keep focus on the canvas
  body.append(docs);

  shell.append(head, body);
  container.append(root);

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
      releaseTheme();
    },
  };
}
