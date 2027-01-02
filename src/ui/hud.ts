import type { WorldState } from '../sim/types';
import { tribePopulation } from '../sim/people';
import { barFractions } from './hudLogic';
import { ICONS } from './icons';
import { acquireTheme, createPanel, injectCss, releaseTheme, svgEl } from './theme';

export interface Hud {
  /** Refresh bars from world state (optional projected mana overrides keep the HUD in sync with queued actions while paused). */
  update(world: WorldState, projectedMana?: readonly [number, number]): void;
  /** Root element (for layout tweaks or tests). */
  readonly element: HTMLElement;
  dispose(): void;
}

export interface HudOptions {
  /** Hanging tribe banners and the shield crest under the panel. Default true. */
  banners?: boolean;
}

const CSS = `
.gg-tribes{position:absolute;top:calc(30 * var(--u));right:calc(16 * var(--u));pointer-events:none;z-index:5;--c:calc(12 * var(--u))}
.gg-tribes>.gg-body{display:grid;grid-template-columns:auto 1fr calc(46 * var(--u)) 1fr auto;grid-auto-rows:calc(22 * var(--u));align-items:center;column-gap:calc(7 * var(--u));row-gap:calc(7 * var(--u));width:calc(330 * var(--u));padding:calc(13 * var(--u)) calc(14 * var(--u))}
.gg-tr-ico{width:calc(18 * var(--u));height:calc(18 * var(--u));display:block}
.gg-tr-ico svg{width:100%;height:100%;display:block}
.gg-tr-bar{position:relative;height:calc(16 * var(--u));border-radius:calc(8 * var(--u));background:linear-gradient(180deg,#03080c,#0e1c24);box-shadow:inset 0 calc(1 * var(--u)) calc(3 * var(--u)) rgba(0,0,0,.9),0 0 0 calc(1 * var(--u)) rgba(201,154,69,.55);overflow:hidden}
.gg-tr-fill{position:absolute;top:0;bottom:0;left:0;width:0;min-width:0;border-radius:inherit;transition:width .4s ease-out}
.gg-tr-bar.r .gg-tr-fill{left:auto;right:0}
.gg-tr-fill::after{content:"";position:absolute;left:4%;right:4%;top:12%;height:34%;border-radius:9px;background:linear-gradient(180deg,rgba(255,255,255,.65),rgba(255,255,255,.05))}
.gg-tr-fill.pop.b{background:linear-gradient(180deg,#7fd0ff,#2a86e8 55%,#14489a)}
.gg-tr-fill.pop.r{background:linear-gradient(180deg,#ff9a88,#e8392c 55%,#8a160f)}
.gg-tr-fill.mana.b{background:linear-gradient(180deg,#cfeeff,#5fb0e6 50%,#24608e)}
.gg-tr-fill.mana.r{background:linear-gradient(180deg,#ffe9a0,#d99a22 50%,#7a4a0c)}
.gg-tr-val{position:absolute;top:0;bottom:0;display:flex;align-items:center;font-size:calc(11.5 * var(--u));font-weight:700;font-variant-numeric:tabular-nums;color:#fff;text-shadow:0 0 calc(3 * var(--u)) #000,0 1px 1px #000;z-index:1}
.gg-tr-bar.b .gg-tr-val{left:calc(8 * var(--u))}
.gg-tr-bar.r .gg-tr-val{right:calc(8 * var(--u))}
.gg-tr-crest{position:absolute;left:50%;top:calc(-24 * var(--u));width:calc(54 * var(--u));height:calc(96 * var(--u));transform:translateX(-50%);z-index:3;filter:drop-shadow(0 calc(2 * var(--u)) calc(3 * var(--u)) rgba(0,0,0,.6))}
.gg-tr-hang{position:absolute;left:0;right:0;top:calc(100% - 4 * var(--u));display:flex;justify-content:center;align-items:flex-start;gap:calc(18 * var(--u));z-index:0}
.gg-tr-banner{position:relative;width:calc(46 * var(--u));height:calc(85 * var(--u));filter:drop-shadow(0 calc(3 * var(--u)) calc(4 * var(--u)) rgba(0,0,0,.55))}
.gg-tr-banner svg{width:100%;height:100%;display:block}
.gg-tr-banner .gg-tr-houses{position:absolute;left:0;right:0;top:calc(44 * var(--u));display:flex;flex-direction:row;justify-content:center;align-items:center;gap:calc(2 * var(--u));font-size:calc(13 * var(--u));font-weight:700;color:#fff;text-shadow:0 1px 2px #000;font-variant-numeric:tabular-nums}
.gg-tr-banner .gg-tr-houses svg{width:calc(13 * var(--u));height:calc(13 * var(--u));color:#fff3d0}
.gg-tr-shield{width:calc(58 * var(--u));height:calc(70 * var(--u));margin-top:calc(6 * var(--u));filter:drop-shadow(0 0 calc(10 * var(--u)) rgba(255,214,110,.55)) drop-shadow(0 calc(3 * var(--u)) calc(4 * var(--u)) rgba(0,0,0,.6))}
.gg-tr-shield svg{width:100%;height:100%;display:block}
`;

const CREST = `<svg viewBox="0 0 54 96" class="gg-tr-crest" aria-hidden="true">
<path d="M27 4l9 11-9 11-9-11z" fill="#1a1004"/>
<path d="M27 6.5l7 8.5-7 8.5-7-8.5z" fill="url(#gg-gem)" stroke="#fff0b8" stroke-width="1"/>
<path d="M24.5 11.5l2.5-3 2 2.4" fill="none" stroke="#fff" stroke-width="1.1" opacity=".9"/>
<path d="M6 24c6 0 10 2 14 6l7 7 7-7c4-4 8-6 14-6l-6 16-6 30-9 18-9-18-6-30z" fill="#1a1004"/>
<path d="M9 26.5c5 .3 8 2 11.5 5.5L27 38.5l6.5-6.5c3.5-3.5 6.5-5.2 11.5-5.5l-5 13.5-5.8 29.5L27 84l-7.2-14.5L14 40z" fill="url(#gg-gold)"/>
<path d="M17 36l5 5 5 30 5-30 5-5-3 12-7 26-7-26z" fill="#2a1a06" opacity=".85"/>
<path d="M27 45v20M21 50c2 4 4 5 6 5s4-1 6-5" fill="none" stroke="#ffe9a0" stroke-width="2.2" stroke-linecap="round"/>
<path d="M12 29c3 1 6 3 8 6" fill="none" stroke="#fff6d0" stroke-width="1.2" opacity=".8"/>
</svg>`;

const banner = (fill: string, deep: string, emblem: string): string => `<svg viewBox="0 0 40 74" aria-hidden="true">
<rect x="1" y="0" width="38" height="6" rx="2" fill="url(#gg-gold)" stroke="#1a1004" stroke-width="1"/>
<path d="M4 6h32v60l-16-8-16 8z" fill="${deep}" stroke="#1a1004" stroke-width="1.6"/>
<path d="M6 6h28v56l-14-7-14 7z" fill="${fill}"/>
<path d="M6 6h28v56l-14-7-14 7z" fill="none" stroke="#e6c06a" stroke-width="1.4"/>
<path d="M8 8h6v50l-6 3z" fill="#fff" opacity=".14"/>
${emblem}
</svg>`;

const BLUE_EMBLEM = `<path d="M20 14l9 10h-5v9h-8v-9h-5z" fill="#e8f5ff" stroke="#0b2a50" stroke-width="1.2" stroke-linejoin="round"/>`;
const RED_EMBLEM = `<path d="M20 34V18M13 16v6c0 3 3 5 7 5s7-2 7-5v-6M20 14v4" fill="none" stroke="#0b0f12" stroke-width="4" stroke-linecap="round"/>
<path d="M20 34V18M13 16v6c0 3 3 5 7 5s7-2 7-5v-6M20 14v4" fill="none" stroke="#ffe2d8" stroke-width="2" stroke-linecap="round"/>`;

const SHIELD = `<svg viewBox="0 0 58 70" aria-hidden="true">
<path d="M29 2l25 8v20c0 18-11 30-25 38C15 60 4 48 4 30V10z" fill="#1a1004"/>
<path d="M29 4.5l22.5 7.2V30c0 16.5-10 27.5-22.5 35C16.5 57.5 6.5 46.5 6.5 30V11.7z" fill="url(#gg-shield)"/>
<path d="M29 10l17 5.4V30c0 13-7.6 22-17 28-9.4-6-17-15-17-28V15.4z" fill="url(#gg-gem)" stroke="#7a5418" stroke-width="1"/>
<path d="M29 10v48M13 28h32" stroke="#fff3c4" stroke-width="2.4" opacity=".9"/>
<path d="M29 10l17 5.4V30c0 2-.2 3.8-.5 5.6L29 22z" fill="#fff" opacity=".18"/>
<circle cx="29" cy="28" r="5" fill="url(#gg-gold)" stroke="#5a3c10" stroke-width="1"/>
</svg>`;

/**
 * Top-right tribe status: population and mana bars for the player (blue, left) and rival (red, right)
 * around a gilded crest, with hanging tribe banners showing house counts.
 */
export function createHud(container: HTMLElement, opts: HudOptions = {}): Hud {
  acquireTheme();
  const style = injectCss(CSS);
  const { root, body } = createPanel('gg-tribes');
  root.setAttribute('role', 'status');
  root.setAttribute('aria-label', 'Tribes');

  const icon = (svg: string, color: string, title: string): HTMLSpanElement => {
    const s = document.createElement('span');
    s.className = 'gg-tr-ico';
    s.style.color = color;
    s.title = title;
    s.innerHTML = svg;
    return s;
  };
  const bar = (side: 'b' | 'r', kind: 'pop' | 'mana', label: string) => {
    const b = document.createElement('div');
    b.className = `gg-tr-bar ${side} ${kind}`;
    b.setAttribute('aria-label', label);
    const f = document.createElement('div');
    f.className = `gg-tr-fill ${kind} ${side}`;
    f.style.width = '0%';
    const v = document.createElement('span');
    v.className = 'gg-tr-val';
    v.textContent = '0';
    b.append(f, v);
    return { fill: f, val: v };
  };
  const gap = (): void => { body.append(document.createElement('span')); };

  const popB = bar('b', 'pop', 'Your population');
  const popR = bar('r', 'pop', 'Rival population');
  const manaB = bar('b', 'mana', 'Your mana');
  const manaR = bar('r', 'mana', 'Rival mana');
  body.append(icon(ICONS.person!, '#5cb8ff', 'Population'), barEl(popB));
  gap();
  body.append(barEl(popR), icon(ICONS.person!, '#ff6a5c', 'Population'));
  body.append(icon(ICONS.drop!, '#bfe4ff', 'Mana'), barEl(manaB));
  gap();
  body.append(barEl(manaR), icon(ICONS.drop!, '#ffd060', 'Mana'));
  root.append(svgEl(CREST));

  let housesB: HTMLSpanElement | null = null;
  let housesR: HTMLSpanElement | null = null;
  if (opts.banners ?? true) {
    const hang = document.createElement('div');
    hang.className = 'gg-tr-hang';
    const mk = (fill: string, deep: string, emblem: string, who: string): [HTMLDivElement, HTMLSpanElement] => {
      const b = document.createElement('div');
      b.className = 'gg-tr-banner';
      b.innerHTML = banner(fill, deep, emblem);
      const h = document.createElement('div');
      h.className = 'gg-tr-houses';
      h.setAttribute('aria-label', `${who} houses`);
      h.innerHTML = ICONS.house!;
      const n = document.createElement('span');
      n.textContent = '0';
      h.append(n);
      b.append(h);
      return [b, n];
    };
    const [bb, nb] = mk('#2a7ee0', '#0d3470', BLUE_EMBLEM, 'Your');
    const [rb, nr] = mk('#d23a2c', '#5e100a', RED_EMBLEM, 'Rival');
    const shield = document.createElement('div');
    shield.className = 'gg-tr-shield';
    shield.innerHTML = SHIELD;
    hang.append(bb, shield, rb);
    root.prepend(hang);
    housesB = nb;
    housesR = nr;
  }
  container.append(root);

  const shown = new Map<HTMLElement, string>();
  const set = (el: HTMLElement, v: string): void => {
    if (shown.get(el) !== v) { shown.set(el, v); el.textContent = v; }
  };
  const setFill = (el: HTMLElement, f: number): void => {
    const w = `${(f * 100).toFixed(1)}%`;
    if (shown.get(el) !== w) { shown.set(el, w); el.style.width = w; }
  };

  return {
    update(world: WorldState, projectedMana?: readonly [number, number]): void {
      const pb = tribePopulation(world, 0);
      const pr = tribePopulation(world, 1);
      const mb = Math.floor(projectedMana?.[0] ?? world.mana[0]);
      const mr = Math.floor(projectedMana?.[1] ?? world.mana[1]);
      let hb = 0;
      let hr = 0;
      for (const h of world.houses) { if (h.tribe === 0) hb++; else hr++; }
      const [fpb, fpr] = barFractions(pb, pr);
      const [fmb, fmr] = barFractions(mb, mr);
      set(popB.val, String(pb)); setFill(popB.fill, fpb);
      set(popR.val, String(pr)); setFill(popR.fill, fpr);
      set(manaB.val, String(mb)); setFill(manaB.fill, fmb);
      set(manaR.val, String(mr)); setFill(manaR.fill, fmr);
      if (housesB) set(housesB, String(hb));
      if (housesR) set(housesR, String(hr));
    },
    element: root,
    dispose(): void {
      root.remove();
      style.remove();
      releaseTheme();
    },
  };

  function barEl(b: { fill: HTMLElement }): HTMLElement {
    return b.fill.parentElement!;
  }
}
