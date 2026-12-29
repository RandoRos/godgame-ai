import type { TribeStance, WorldState } from '../sim/types';
import { PLAYER_TRIBE } from './inputLogic';
import { acquireTheme, createPanel, injectCss, releaseTheme } from './theme';

export interface CommandBarOptions {
  onStance(stance: TribeStance): void;
  onBannerArm?(armed: boolean): void;
  onClearBanner(): void;
}

export interface CommandBar {
  /** Sync active stance and clear-banner button visibility from tribe 0 state. */
  update(world: WorldState): void;
  isBannerArmed(): boolean;
  setBannerArmed(armed: boolean): void;
  readonly element: HTMLElement;
  dispose(): void;
}

const CSS = `
.gg-cmd{position:absolute;left:calc(16 * var(--u));bottom:calc(14 * var(--u));--c:calc(12 * var(--u));z-index:5}
.gg-cmd>.gg-body{display:flex;align-items:flex-start;gap:calc(4 * var(--u));padding:calc(10 * var(--u)) calc(12 * var(--u)) calc(8 * var(--u))}
.gg-cmd-sep{align-self:stretch;width:calc(2 * var(--u));margin:calc(2 * var(--u)) calc(4 * var(--u)) calc(12 * var(--u));background:linear-gradient(180deg,transparent,#c99a45 20%,#fff0b8 50%,#c99a45 80%,transparent);opacity:.55;border-radius:2px}
.gg-cbtn{position:relative;width:calc(56 * var(--u));padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:center;outline:none}
.gg-cplate{position:relative;width:calc(44 * var(--u));height:calc(44 * var(--u));border-radius:calc(6 * var(--u));display:grid;place-items:center;
  background:radial-gradient(90% 70% at 50% 18%,rgba(255,255,255,.26),transparent 60%),linear-gradient(180deg,var(--c-hi),var(--c-lo));
  border:calc(2 * var(--u)) solid #8a6a30;
  box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,inset 0 calc(2 * var(--u)) 0 rgba(255,255,255,.2),inset 0 calc(-3 * var(--u)) calc(6 * var(--u)) rgba(0,0,0,.5),0 calc(2 * var(--u)) calc(5 * var(--u)) rgba(0,0,0,.45);
  transition:box-shadow .15s,border-color .15s,transform .1s}
.gg-cplate svg{width:calc(26 * var(--u));height:calc(26 * var(--u));filter:drop-shadow(0 calc(1.5 * var(--u)) calc(2 * var(--u)) rgba(0,0,0,.5))}
.gg-clabel{margin-top:calc(4 * var(--u));font-size:calc(11 * var(--u));font-weight:600;color:#e6edf2;text-shadow:0 1px 2px #000}
.gg-cbtn .gg-kbd{position:absolute;top:calc(-5 * var(--u));left:calc(2 * var(--u));z-index:2}
.gg-cbtn:hover .gg-cplate{border-color:#f3d488;box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,0 0 calc(10 * var(--u)) calc(2 * var(--u)) rgba(110,220,255,.45);transform:translateY(calc(-1 * var(--u)))}
.gg-cbtn[aria-pressed=true] .gg-cplate{border-color:#ffe9a0;box-shadow:0 0 0 calc(1 * var(--u)) #3a2606,0 0 0 calc(2.5 * var(--u)) rgba(255,214,110,.9),0 0 calc(14 * var(--u)) calc(3 * var(--u)) rgba(255,190,60,.7)}
.gg-cbtn[aria-pressed=true] .gg-clabel{color:#ffe7a6}
.gg-cclear{position:absolute;top:calc(-5 * var(--u));right:calc(1 * var(--u));width:calc(18 * var(--u));height:calc(18 * var(--u));border-radius:50%;border:calc(1.5 * var(--u)) solid #c99a45;
  background:#1f0b0a;color:#ffd0c8;font-size:calc(11 * var(--u));font-weight:700;line-height:1;display:none;place-items:center;cursor:pointer;z-index:3;padding:0}
.gg-cclear.on{display:grid}
.gg-cclear:hover{background:#5e1812;color:#fff;border-color:#ffe9a0}
`;

const SVG_SETTLE = `<svg viewBox="0 0 24 24" fill="none" stroke="#fff4d6" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M3 11.5 12 4l9 7.5"/><path d="M6 10.5V20h12v-9.5"/><path d="M10 20v-5h4v5"/>
</svg>`;
const SVG_GATHER = `<svg viewBox="0 0 24 24" fill="none" stroke="#e4f6ff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/><path d="m10 4 2 2 2-2M10 20l2-2 2 2M4 10l2 2-2 2M20 10l-2 2 2 2"/>
</svg>`;
const SVG_ATTACK = `<svg viewBox="0 0 24 24" fill="none" stroke="#ffe4dc" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M5 19 19 5M14 5h5v5M5 5l6 6M13 13l6 6M5 10V5h5"/>
</svg>`;
const SVG_BANNER = `<svg viewBox="0 0 24 24" fill="none" stroke="#e8f6ff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M6 3v18"/><path d="M6 4h11l-2.5 4.5L17 13H6" fill="rgba(70,160,255,.35)"/>
</svg>`;

const STANCES: ReadonlyArray<{ id: TribeStance; label: string; key: string; icon: string; hi: string; lo: string; desc: string }> = [
  { id: 'settle', label: 'Settle', key: 'Q', icon: SVG_SETTLE, hi: '#2f6d46', lo: '#12301e', desc: 'Followers settle flat land and grow your villages.' },
  { id: 'gather', label: 'Gather', key: 'E', icon: SVG_GATHER, hi: '#255f8a', lo: '#0e283e', desc: 'Followers rally to your banner and merge into stronger squads.' },
  { id: 'attack', label: 'Attack', key: 'R', icon: SVG_ATTACK, hi: '#943228', lo: '#3d100c', desc: 'Followers march on the rival tribe to fight and capture houses.' },
];

/**
 * Bottom-left Tribe Command panel: stance toggles (Settle / Gather / Attack) and Rally Banner tool.
 */
export function createCommandBar(container: HTMLElement, opts: CommandBarOptions): CommandBar {
  acquireTheme();
  const style = injectCss(CSS);
  const { root, body } = createPanel('gg-cmd');
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'Tribe commands');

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

  let currentStance: TribeStance = 'settle';
  let bannerArmed = false;
  let hasBanner = false;

  const mkBtn = (label: string, key: string, icon: string, hi: string, lo: string): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gg-cbtn';
    const plate = document.createElement('div');
    plate.className = 'gg-cplate';
    plate.style.setProperty('--c-hi', hi);
    plate.style.setProperty('--c-lo', lo);
    plate.innerHTML = icon;
    const k = document.createElement('span');
    k.className = 'gg-kbd';
    k.textContent = key;
    const l = document.createElement('span');
    l.className = 'gg-clabel';
    l.textContent = label;
    b.append(plate, k, l);
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('pointerleave', hideTip);
    b.addEventListener('blur', hideTip);
    return b;
  };

  const stanceBtns = STANCES.map((s) => {
    const b = mkBtn(s.label, s.key, s.icon, s.hi, s.lo);
    b.setAttribute('aria-pressed', String(s.id === currentStance));
    b.setAttribute('aria-label', `${s.label} stance (${s.key})`);
    b.addEventListener('click', () => opts.onStance(s.id));
    b.addEventListener('pointerenter', () => showTip(b, `<b>${s.label}</b>${s.desc}<div class="gg-tip-meta"><span>Key <span class="gg-kbd">${s.key}</span></span></div>`));
    body.append(b);
    return { id: s.id, el: b };
  });

  const sep = document.createElement('div');
  sep.className = 'gg-cmd-sep';
  body.append(sep);

  const bannerBtn = mkBtn('Banner', 'B', SVG_BANNER, '#2e5d9e', '#112545');
  bannerBtn.setAttribute('aria-pressed', 'false');
  bannerBtn.setAttribute('aria-label', 'Place rally banner (B)');
  bannerBtn.addEventListener('click', () => setBannerArmed(!bannerArmed));
  bannerBtn.addEventListener('pointerenter', () => showTip(
    bannerBtn,
    `<b>Rally Banner</b>Click any land tile to plant your tribe's banner. Guides settlers and rallies troops.<div class="gg-tip-meta"><span>Key <span class="gg-kbd">B</span></span></div>`,
  ));

  const clearBtn = document.createElement('button');
  clearBtn.type = 'button';
  clearBtn.className = 'gg-cclear';
  clearBtn.textContent = '×';
  clearBtn.title = 'Remove rally banner';
  clearBtn.setAttribute('aria-label', 'Remove rally banner');
  clearBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  clearBtn.addEventListener('click', (e) => { e.stopPropagation(); opts.onClearBanner(); });
  bannerBtn.append(clearBtn);
  body.append(bannerBtn);

  container.append(root);

  function setBannerArmed(armed: boolean): void {
    if (bannerArmed === armed) return;
    bannerArmed = armed;
    bannerBtn.setAttribute('aria-pressed', String(bannerArmed));
    opts.onBannerArm?.(bannerArmed);
  }

  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'q') { opts.onStance('settle'); e.preventDefault(); }
    else if (k === 'e') { opts.onStance('gather'); e.preventDefault(); }
    else if (k === 'r') { opts.onStance('attack'); e.preventDefault(); }
    else if (k === 'b') { setBannerArmed(!bannerArmed); e.preventDefault(); }
    else if (e.key === 'Escape' && bannerArmed) { setBannerArmed(false); e.preventDefault(); }
  };
  window.addEventListener('keydown', onKey);

  return {
    update(world: WorldState): void {
      const s = world.stances[PLAYER_TRIBE];
      if (s !== currentStance) {
        currentStance = s;
        for (const btn of stanceBtns) btn.el.setAttribute('aria-pressed', String(btn.id === currentStance));
      }
      const b = world.banners[PLAYER_TRIBE] !== null;
      if (b !== hasBanner) {
        hasBanner = b;
        clearBtn.classList.toggle('on', hasBanner);
      }
    },
    isBannerArmed: () => bannerArmed,
    setBannerArmed,
    element: root,
    dispose(): void {
      window.removeEventListener('keydown', onKey);
      root.remove();
      style.remove();
      releaseTheme();
    },
  };
}
