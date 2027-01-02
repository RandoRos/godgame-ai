import type { PowerId, WorldState } from '../sim/types';
import { powerCooldownLeft, powerCooldownTicks } from '../sim/powers';
import { cooldownView } from './hudLogic';
import { PLAYER_TRIBE, canAfford, matchHotkey, toggleSelection, toggleTerrainMode, type TerrainMode } from './inputLogic';
import { manaRing } from './hudLogic';
import { ICONS, PLATES, iconSvg } from './icons';
import { acquireTheme, createPanel, injectCss, releaseTheme } from './theme';

export interface PowerDef {
  id: PowerId;
  label: string;
  cost: number;
  key: string;
  /** One-line tooltip text. */
  description?: string;
}

/** A future power shown greyed with a lock badge; never selectable. `icon` defaults to `id`. */
export interface LockedPowerDef {
  id: string;
  label: string;
  icon?: string;
  description?: string;
}

export interface TerrainToolOptions {
  /** Hotkey for Raise. No key means no badge and no shortcut. */
  raiseKey?: string;
  lowerKey?: string;
  /** Optional mana cost per raise/lower edit shown as a pill on each button. */
  cost?: number;
  /** Fired when the left-click terrain mode changes (including deselection back to null). */
  onMode?(mode: TerrainMode): void;
}

export interface PowerBarOptions {
  powers: PowerDef[];
  onSelect(id: PowerId | null): void;
  /** Show Raise/Lower terrain mode buttons first. Omit for the old powers-only bar. */
  terrain?: TerrainToolOptions;
  /** Greyed "coming soon" powers after the real ones. */
  locked?: LockedPowerDef[];
  /** Mana orb at the right end. Default true. */
  showMana?: boolean;
}

/** Optional projected mana/cooldown overrides (e.g. accounting for queued edits while paused, #135). */
export interface PowerBarProjection {
  mana?: number;
  cooldownLeft?(id: PowerId): number;
}

export interface PowerBar {
  /** Refresh affordability and the mana orb from tribe 0 mana (or projected mana while queued). Call once per frame. */
  update(world: WorldState, projected?: PowerBarProjection): void;
  selected(): PowerId | null;
  /** Programmatic selection (null deselects). Fires onSelect if it changes. */
  select(id: PowerId | null): void;
  /** Affordability as of the last update(). */
  affordable(id: PowerId): boolean;
  /** Left-click terrain tool used while no power is selected (null = neutral inspect cursor). */
  terrainMode(): TerrainMode;
  /** Switch terrain tool (null returns to neutral cursor); selecting a tool deselects any power. */
  setTerrainMode(mode: TerrainMode): void;
  /** True when the player has enough mana for terrain sculpting (always true if no cost configured). */
  affordableTerrain(): boolean;
  /** True when either a power or a Raise/Lower terrain tool is armed. */
  hasActiveTool(): boolean;
  /** Deselect any armed power and terrain tool, returning to the neutral cursor. */
  clearAll(): void;
  /** Root element (for layout tweaks or tests). */
  readonly element: HTMLElement;
  dispose(): void;
}

const CSS = `
.gg-pbar{position:absolute;left:50%;bottom:calc(10 * var(--u));transform:translateX(-50%);--c:calc(14 * var(--u));z-index:5}
.gg-pbar>.gg-body{display:flex;align-items:flex-start;padding:calc(14 * var(--u)) calc(20 * var(--u)) calc(9 * var(--u))}
.gg-psep{align-self:stretch;width:calc(2 * var(--u));margin:calc(4 * var(--u)) calc(9 * var(--u)) calc(16 * var(--u));background:linear-gradient(180deg,transparent,#c99a45 20%,#fff0b8 50%,#c99a45 80%,transparent);opacity:.55;border-radius:2px}
.gg-pbtn{position:relative;width:calc(74 * var(--u));padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:center;outline:none}
.gg-pplate{position:relative;width:calc(58 * var(--u));height:calc(58 * var(--u));border-radius:calc(7 * var(--u));display:grid;place-items:center;
  background:radial-gradient(90% 70% at 50% 18%,rgba(255,255,255,.32),transparent 60%),linear-gradient(180deg,color-mix(in srgb,var(--plate) 100%,#fff 12%),color-mix(in srgb,var(--plate) 70%,#000));
  border:calc(2 * var(--u)) solid #8a6a30;
  box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,inset 0 calc(2 * var(--u)) 0 rgba(255,255,255,.22),inset 0 calc(-4 * var(--u)) calc(8 * var(--u)) rgba(0,0,0,.5),0 calc(3 * var(--u)) calc(6 * var(--u)) rgba(0,0,0,.45);
  transition:box-shadow .15s,border-color .15s,filter .15s,transform .1s}
.gg-pplate .gg-ico{width:calc(44 * var(--u));height:calc(44 * var(--u));filter:drop-shadow(0 calc(2 * var(--u)) calc(2 * var(--u)) rgba(0,0,0,.45))}
.gg-plabel{margin-top:calc(6 * var(--u));font-size:calc(12.5 * var(--u));font-weight:600;letter-spacing:.01em;white-space:nowrap;color:#eef2f5;text-shadow:0 1px 2px #000,0 0 calc(6 * var(--u)) rgba(0,0,0,.8)}
.gg-pbtn .gg-kbd{position:absolute;top:calc(-6 * var(--u));left:calc(2 * var(--u));z-index:2}
.gg-pcost{position:absolute;right:calc(1 * var(--u));top:calc(45 * var(--u));z-index:2;display:flex;align-items:center;gap:calc(1 * var(--u));height:calc(17 * var(--u));padding:0 calc(5 * var(--u)) 0 calc(3 * var(--u));border-radius:calc(9 * var(--u));
  font-size:calc(10.5 * var(--u));font-weight:700;line-height:1;font-variant-numeric:tabular-nums;color:#dff3ff;background:linear-gradient(180deg,#183846,#08141c);border:calc(1 * var(--u)) solid #a8813a;box-shadow:0 calc(1 * var(--u)) calc(2 * var(--u)) rgba(0,0,0,.6)}
.gg-pcost svg{width:calc(12 * var(--u));height:calc(12 * var(--u));color:#5cc8ff}
.gg-pbtn:hover .gg-pplate{border-color:#f3d488;box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,inset 0 calc(2 * var(--u)) 0 rgba(255,255,255,.3),inset 0 calc(-4 * var(--u)) calc(8 * var(--u)) rgba(0,0,0,.4),0 0 calc(12 * var(--u)) calc(2 * var(--u)) rgba(110,220,255,.55);transform:translateY(calc(-1 * var(--u)))}
.gg-pbtn:active .gg-pplate{transform:translateY(calc(1 * var(--u)))}
.gg-pbtn:focus-visible .gg-pplate{outline:calc(2 * var(--u)) solid #7fdcff;outline-offset:calc(3 * var(--u))}
.gg-pbtn[aria-pressed=true] .gg-pplate{border-color:#ffe9a0;box-shadow:0 0 0 calc(1 * var(--u)) #3a2606,0 0 0 calc(3 * var(--u)) rgba(255,214,110,.9),0 0 calc(18 * var(--u)) calc(5 * var(--u)) rgba(255,190,60,.75),inset 0 calc(2 * var(--u)) 0 rgba(255,255,255,.35),inset 0 0 calc(12 * var(--u)) rgba(255,220,120,.45)}
.gg-pbtn[aria-pressed=true] .gg-plabel{color:#ffe7a6}
/* Unaffordable: icon desaturated, cost in red; still armable (casting waits for mana). */
.gg-pbtn.gg-poor .gg-pplate{filter:saturate(.2) brightness(.72)}
/* Recharging: a dark sweep that shrinks clockwise, plus the seconds left. */
.gg-pcd{position:absolute;inset:0;z-index:1;display:none;place-items:center;border-radius:inherit;pointer-events:none;
background:conic-gradient(rgba(6,10,16,.78) calc(var(--cd,0) * 360deg),rgba(6,10,16,0) 0)}
.gg-pbtn.gg-cool .gg-pcd{display:grid}
.gg-pbtn.gg-cool .gg-pplate .gg-ico{filter:saturate(.35) brightness(.8)}
.gg-pcd-t{font-weight:800;font-size:calc(17 * var(--u));color:#fff;text-shadow:0 0 calc(3 * var(--u)) #000,0 calc(1 * var(--u)) calc(2 * var(--u)) #000;font-variant-numeric:tabular-nums}
.gg-pbtn.gg-poor .gg-pcost{color:#ff9a8f;border-color:#b0402f;background:linear-gradient(180deg,#3a1614,#160706)}
.gg-pbtn.gg-poor .gg-pcost svg{color:#ff9a8f}
.gg-pbtn.gg-poor .gg-plabel{color:#c9d2d9}
/* Locked (coming soon). */
.gg-pbtn.gg-locked{cursor:not-allowed}
.gg-pbtn.gg-locked .gg-pplate{filter:grayscale(1) brightness(.5) contrast(.9);border-color:#5a4a2c}
.gg-pbtn.gg-locked:hover .gg-pplate{transform:none;box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,inset 0 calc(-4 * var(--u)) calc(8 * var(--u)) rgba(0,0,0,.5)}
.gg-pbtn.gg-locked .gg-plabel{color:#aeb8c0}
.gg-plock{position:absolute;top:calc(36 * var(--u));right:calc(4 * var(--u));width:calc(22 * var(--u));height:calc(22 * var(--u));z-index:2;filter:drop-shadow(0 1px 2px #000)}
.gg-plock svg{width:100%;height:100%}
/* Mana orb. */
.gg-porb{position:relative;width:calc(82 * var(--u));display:flex;flex-direction:column;align-items:center;cursor:default}
.gg-porb-dial{position:relative;width:calc(58 * var(--u));height:calc(58 * var(--u))}
.gg-porb-dial>svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible}
.gg-porb-ring{transition:stroke-dashoffset .35s ease-out}
.gg-porb-drop{position:absolute;left:50%;top:44%;width:calc(34 * var(--u));height:calc(34 * var(--u));transform:translate(-50%,-50%)}
.gg-porb-drop .gg-ico{width:100%;height:100%;filter:drop-shadow(0 0 calc(6 * var(--u)) rgba(80,190,255,.8))}
.gg-porb-val{position:absolute;left:50%;bottom:calc(-3 * var(--u));transform:translateX(-50%);min-width:calc(34 * var(--u));padding:calc(2 * var(--u)) calc(6 * var(--u));border-radius:calc(9 * var(--u));text-align:center;font-size:calc(12 * var(--u));font-weight:700;font-variant-numeric:tabular-nums;color:#fff;background:linear-gradient(180deg,#1b4c66,#0a1c2a);border:calc(1 * var(--u)) solid #c99a45}
.gg-porb .gg-plabel{color:#8fd6ff}
.gg-porb.gg-full .gg-porb-dial{filter:drop-shadow(0 0 calc(8 * var(--u)) rgba(255,214,110,.75))}
`;

/** SVG for the mana dial. Ring circumference uses r=26 in a 60x60 box. */
const RING_R = 26;
const RING_C = 2 * Math.PI * RING_R;
const ORB_SVG = `<svg viewBox="0 0 60 60" aria-hidden="true">
<circle cx="30" cy="30" r="29" fill="#06121c" stroke="#0a0703" stroke-width="1.5"/>
<circle cx="30" cy="30" r="24" fill="url(#gg-gem)" opacity=".22"/>
<circle cx="30" cy="30" r="${RING_R}" fill="none" stroke="#1d2d36" stroke-width="5"/>
<circle class="gg-porb-ring" cx="30" cy="30" r="${RING_R}" fill="none" stroke="url(#gg-gold)" stroke-width="5" stroke-linecap="round"
 stroke-dasharray="${RING_C.toFixed(2)}" stroke-dashoffset="${RING_C.toFixed(2)}" transform="rotate(-90 30 30)"/>
<circle cx="30" cy="30" r="29" fill="none" stroke="#c99a45" stroke-width="1.2"/>
</svg>`;

const DEFAULT_DESC: Partial<Record<string, string>> = {
  raise: 'Lift the land under the cursor. Hold to keep raising.',
  lower: 'Sink the land under the cursor. Hold to keep lowering.',
  swamp: 'Turn nearby flat land into a swamp that drowns enemy walkers.',
  earthquake: 'Shake the ground, tearing flat land apart.',
  tsunami: 'Call a great wave from the nearest open sea. Aim at a coast: it sweeps about 8 tiles inland over low land, drowning people and destroying houses. High ground stops it.',
  volcano: 'Raise a mountain of fire.',
  knight: 'Turn a follower into a champion.',
  armageddon: 'The final battle.',
};

/**
 * Bottom-centre power bar. Hotkeys come from each power's `key` (and the terrain keys); Esc deselects.
 * Unaffordable powers are greyed but can still be armed; attachInput won't cast them until affordable.
 * Pass this as the `powers` argument of attachInput so its terrain mode drives left-click.
 */
export function createPowerBar(container: HTMLElement, opts: PowerBarOptions): PowerBar {
  acquireTheme();
  const style = injectCss(CSS);
  const { root, body } = createPanel('gg-pbar');
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'Powers');

  let current: PowerId | null = null;
  let mode: TerrainMode = null;
  let lastMana = -1;
  const terrainCost = opts.terrain?.cost ?? 0;
  let terrainAffordable = terrainCost <= 0;
  const afford = new Map<PowerId, boolean>();
  /** Cooldown ticks left per power as of the last update() (0 = ready). */
  const coolLeft = new Map<PowerId, number>();

  const tip = document.createElement('div');
  tip.className = 'gg-tip';
  tip.setAttribute('role', 'tooltip');
  root.append(tip);

  const showTip = (anchor: HTMLElement, html: string): void => {
    tip.innerHTML = html;
    tip.classList.add('on');
    const r = anchor.getBoundingClientRect();
    const pr = root.getBoundingClientRect();
    const w = tip.offsetWidth;
    const left = Math.max(0, Math.min(pr.width - w, r.left - pr.left + r.width / 2 - w / 2));
    tip.style.left = `${left}px`;
    tip.style.bottom = `${pr.height + 6}px`;
  };
  const hideTip = (): void => tip.classList.remove('on');

  const plate = (icon: string, plateId: string): HTMLDivElement => {
    const p = document.createElement('div');
    p.className = 'gg-pplate';
    p.style.setProperty('--plate', PLATES[plateId] ?? '#4a5560');
    p.innerHTML = iconSvg(icon);
    return p;
  };
  const makeButton = (label: string, icon: string, key?: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gg-pbtn';
    b.append(plate(icon, icon));
    if (key) {
      const k = document.createElement('span');
      k.className = 'gg-kbd';
      k.textContent = key.toUpperCase();
      b.append(k);
    }
    const l = document.createElement('span');
    l.className = 'gg-plabel';
    l.textContent = label;
    b.append(l);
    // Keep focus on the canvas so the camera keys keep working.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('pointerleave', hideTip);
    b.addEventListener('blur', hideTip);
    return b;
  };
  const sep = (): void => {
    const s = document.createElement('div');
    s.className = 'gg-psep';
    body.append(s);
  };
  const kbdTip = (key?: string): string => (key ? `<span>Key <span class="gg-kbd">${key.toUpperCase()}</span></span>` : '');

  // Terrain tools (unselected by default; clicking again or pressing Esc returns to the neutral cursor).
  const terrainBtns: { m: 'raise' | 'lower'; el: HTMLButtonElement }[] = [];
  if (opts.terrain) {
    const t = opts.terrain;
    for (const [m, label, key] of [['raise', 'Raise', t.raiseKey], ['lower', 'Lower', t.lowerKey]] as const) {
      const b = makeButton(label, m, key);
      if (terrainCost > 0) {
        b.classList.add('gg-poor');
        const cost = document.createElement('span');
        cost.className = 'gg-pcost';
        cost.innerHTML = `${ICONS.drop}<span>${terrainCost}</span>`;
        b.append(cost);
      }
      b.setAttribute('aria-pressed', 'false');
      b.setAttribute('aria-label', `${label} terrain${key ? ` (${key})` : ''}${terrainCost > 0 ? `, ${terrainCost} mana` : ''}`);
      b.addEventListener('click', () => setTerrainMode(toggleTerrainMode(current === null ? mode : null, m)));
      b.addEventListener('pointerenter', () => {
        const costMeta = terrainCost > 0
          ? `<span class="${terrainAffordable ? '' : 'poor'}">${terrainCost} mana${terrainAffordable ? '' : ' · not enough'}</span>`
          : '';
        showTip(b,
          `<b>${label} terrain</b>${DEFAULT_DESC[m]}<div class="gg-tip-meta">${kbdTip(key)}${costMeta}<span>Shift/Ctrl: ${m === 'raise' ? 'lower' : 'raise'}</span></div>`);
      });
      body.append(b);
      terrainBtns.push({ m, el: b });
    }
    if (opts.powers.length || opts.locked?.length) sep();
  }

  // Castable powers.
  const buttons = opts.powers.map((p) => {
    const b = makeButton(p.label, p.id, p.key);
    b.classList.add('gg-poor'); // matches afford=false until the first update()
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', `${p.label} (${p.key}), ${p.cost} mana`);
    const cost = document.createElement('span');
    cost.className = 'gg-pcost';
    cost.innerHTML = `${ICONS.drop}<span>${p.cost}</span>`;
    b.append(cost);
    const cd = document.createElement('span');
    cd.className = 'gg-pcd';
    const cdText = document.createElement('span');
    cdText.className = 'gg-pcd-t';
    cd.append(cdText);
    (b.querySelector('.gg-pplate') ?? b).append(cd);
    b.addEventListener('click', () => select(toggleSelection(current, p.id)));
    b.addEventListener('pointerenter', () => {
      const ok = afford.get(p.id) ?? false;
      const left = coolLeft.get(p.id) ?? 0;
      const cdMeta = left > 0 ? `<span class="poor">Recharging · ${cooldownView(left, powerCooldownTicks(p.id)).label}</span>` : '';
      showTip(b, `<b>${p.label}</b>${p.description ?? DEFAULT_DESC[p.id] ?? ''}<div class="gg-tip-meta">${kbdTip(p.key)}<span class="${ok ? '' : 'poor'}">${p.cost} mana${ok ? '' : ' · not enough'}</span>${cdMeta}</div>`);
    });
    body.append(b);
    afford.set(p.id, false);
    return { def: p, el: b, cd, cdText };
  });

  // Locked future powers.
  if (opts.locked?.length) {
    if (opts.powers.length) sep();
    for (const l of opts.locked) {
      const icon = l.icon ?? l.id;
      const b = makeButton(l.label, icon);
      b.classList.add('gg-locked');
      b.setAttribute('aria-disabled', 'true');
      b.setAttribute('aria-label', `${l.label}, coming soon`);
      const lock = document.createElement('span');
      lock.className = 'gg-plock';
      lock.innerHTML = ICONS.lock!;
      b.append(lock);
      b.addEventListener('pointerenter', () => showTip(b,
        `<b>${l.label}</b>${l.description ?? DEFAULT_DESC[icon] ?? ''}<div class="gg-tip-meta"><span class="gg-tip-lock">Coming soon</span></div>`));
      body.append(b);
    }
  }

  // Mana orb.
  let orb: { root: HTMLDivElement; ring: SVGCircleElement; val: HTMLSpanElement } | null = null;
  const costs = opts.powers.map((p) => p.cost);
  if (opts.showMana ?? true) {
    sep();
    const o = document.createElement('div');
    o.className = 'gg-porb';
    o.setAttribute('role', 'status');
    const dial = document.createElement('div');
    dial.className = 'gg-porb-dial';
    dial.innerHTML = `${ORB_SVG}<div class="gg-porb-drop">${ICONS.mana}</div>`;
    const val = document.createElement('span');
    val.className = 'gg-porb-val';
    val.textContent = '0';
    dial.append(val);
    const l = document.createElement('span');
    l.className = 'gg-plabel';
    l.textContent = 'Mana';
    o.append(dial, l);
    o.addEventListener('pointerenter', () => {
      const r = manaRing(Math.max(0, lastMana), costs);
      const next = r.nextCost === null ? 'Every power is affordable.'
        : `Next power at ${r.nextCost} (${opts.powers.filter((p) => p.cost === r.nextCost).map((p) => p.label).join(', ')}).`;
      showTip(o, `<b>Mana ${Math.floor(Math.max(0, lastMana))}</b>Grows with your population. ${next}`);
    });
    o.addEventListener('pointerleave', hideTip);
    body.append(o);
    orb = { root: o, ring: dial.querySelector('.gg-porb-ring') as SVGCircleElement, val };
  }

  container.append(root);

  function render(): void {
    for (const { def, el } of buttons) el.setAttribute('aria-pressed', String(def.id === current));
    for (const { m, el } of terrainBtns) el.setAttribute('aria-pressed', String(current === null && m === mode));
  }
  function select(id: PowerId | null): void {
    if (id === current) return;
    current = id;
    if (id !== null && mode !== null) {
      mode = null;
      opts.terrain?.onMode?.(null);
    }
    render();
    opts.onSelect(id);
  }
  function setTerrainMode(m: TerrainMode): void {
    const changed = m !== mode;
    mode = m;
    if (current !== null) select(null);
    else render();
    if (changed) opts.terrain?.onMode?.(m);
  }
  function clearAll(): void {
    const hadMode = mode !== null;
    const hadPower = current !== null;
    mode = null;
    if (hadPower) {
      current = null;
      render();
      opts.onSelect(null);
    } else if (hadMode) {
      render();
    }
    if (hadMode) opts.terrain?.onMode?.(null);
  }
  render();

  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (opts.terrain && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const k = e.key.toLowerCase();
      const m: 'raise' | 'lower' | null = k === opts.terrain.raiseKey?.toLowerCase() ? 'raise'
        : k === opts.terrain.lowerKey?.toLowerCase() ? 'lower' : null;
      if (m) { setTerrainMode(toggleTerrainMode(current === null ? mode : null, m)); e.preventDefault(); return; }
    }
    const r = matchHotkey(e, opts.powers);
    if (!r) return;
    if (r.kind === 'clear') {
      if (current === null && mode === null) return;
      clearAll();
    } else {
      select(toggleSelection(current, r.id));
    }
    e.preventDefault();
  };
  window.addEventListener('keydown', onKey);

  return {
    update(world: WorldState, projected?: PowerBarProjection): void {
      const mana = projected?.mana ?? world.mana[PLAYER_TRIBE];
      if (terrainCost > 0) {
        const ok = canAfford(mana, terrainCost);
        if (ok !== terrainAffordable) {
          terrainAffordable = ok;
          for (const { el } of terrainBtns) el.classList.toggle('gg-poor', !ok);
        }
      }
      for (const { def, el, cd, cdText } of buttons) {
        const left = projected?.cooldownLeft ? projected.cooldownLeft(def.id) : powerCooldownLeft(world, PLAYER_TRIBE, def.id);
        if (left !== (coolLeft.get(def.id) ?? 0)) {
          coolLeft.set(def.id, left);
          el.classList.toggle('gg-cool', left > 0);
          if (left > 0) {
            const v = cooldownView(left, powerCooldownTicks(def.id));
            cd.style.setProperty('--cd', v.fraction.toFixed(4));
            if (cdText.textContent !== v.label) cdText.textContent = v.label;
          }
        }
        const ok = canAfford(mana, def.cost);
        if (afford.get(def.id) === ok) continue;
        afford.set(def.id, ok);
        el.classList.toggle('gg-poor', !ok);
      }
      const shown = Math.floor(mana);
      if (orb && shown !== lastMana) {
        lastMana = shown;
        const r = manaRing(mana, costs);
        orb.val.textContent = String(shown);
        orb.ring.style.strokeDashoffset = String(RING_C * (1 - r.fraction));
        orb.ring.style.opacity = r.fraction > 0.01 ? '1' : '0'; // round caps would leave a dot at 0
        orb.root.classList.toggle('gg-full', r.nextCost === null && costs.length > 0);
      }
    },
    selected: () => current,
    select,
    // Casting needs mana and a finished cooldown; brush feedback greys the ring and input won't cast otherwise.
    affordable: (id) => (afford.get(id) ?? false) && (coolLeft.get(id) ?? 0) === 0,
    terrainMode: () => mode,
    setTerrainMode,
    affordableTerrain: () => terrainAffordable,
    hasActiveTool: () => current !== null || mode !== null,
    clearAll,
    element: root,
    dispose(): void {
      window.removeEventListener('keydown', onKey);
      root.remove();
      style.remove();
      releaseTheme();
    },
  };
}
