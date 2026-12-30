import type { TribeStance, WorldState } from '../sim/types';
import { PLAYER_TRIBE, type OrderTargetMode } from './inputLogic';
import { acquireTheme, createPanel, injectCss, releaseTheme } from './theme';

export interface CommandBarOptions {
  /** Called when the player switches back to Settle (clears active Gather/Attack banner too). */
  onSettle(): void;
  /** Called when Gather or Attack targeting mode is armed or disarmed. */
  onOrderArm?(mode: OrderTargetMode | null): void;
  /** Called when the player clicks Cancel (X) to abort targeting or clear an active Gather/Attack order. */
  onCancel(): void;
  /** Optional: true if a power is armed in the power bar (so Cancel can clear it too). */
  hasArmedPower?(): boolean;
}

export interface CommandBar {
  /** Sync active tribe stance and banner state from tribe 0. */
  update(world: WorldState): void;
  orderTarget(): OrderTargetMode | null;
  setOrderTarget(mode: OrderTargetMode | null): void;
  readonly element: HTMLElement;
  dispose(): void;
}

const CSS = `
.gg-cmd{position:absolute;left:calc(12 * var(--u));bottom:calc(14 * var(--u));--c:calc(12 * var(--u));z-index:5}
.gg-cmd>.gg-body{display:flex;align-items:flex-start;gap:calc(3 * var(--u));padding:calc(9 * var(--u)) calc(9 * var(--u)) calc(7 * var(--u))}
.gg-cmd-sep{align-self:stretch;width:calc(2 * var(--u));margin:calc(2 * var(--u)) calc(2 * var(--u)) calc(12 * var(--u));background:linear-gradient(180deg,transparent,#c99a45 20%,#fff0b8 50%,#c99a45 80%,transparent);opacity:.55;border-radius:2px}
.gg-cbtn{position:relative;width:calc(49 * var(--u));padding:0;border:0;background:none;color:inherit;font:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:center;outline:none}
.gg-cplate{position:relative;width:calc(42 * var(--u));height:calc(42 * var(--u));border-radius:calc(6 * var(--u));display:grid;place-items:center;
  background:radial-gradient(90% 70% at 50% 18%,rgba(255,255,255,.26),transparent 60%),linear-gradient(180deg,var(--c-hi),var(--c-lo));
  border:calc(2 * var(--u)) solid #8a6a30;
  box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,inset 0 calc(2 * var(--u)) 0 rgba(255,255,255,.2),inset 0 calc(-3 * var(--u)) calc(6 * var(--u)) rgba(0,0,0,.5),0 calc(2 * var(--u)) calc(5 * var(--u)) rgba(0,0,0,.45);
  transition:box-shadow .15s,border-color .15s,transform .1s,filter .15s}
.gg-cplate svg{width:calc(24 * var(--u));height:calc(24 * var(--u));filter:drop-shadow(0 calc(1.5 * var(--u)) calc(2 * var(--u)) rgba(0,0,0,.5))}
.gg-clabel{margin-top:calc(4 * var(--u));font-size:calc(10.5 * var(--u));font-weight:600;color:#e6edf2;text-shadow:0 1px 2px #000}
.gg-cbtn .gg-kbd{position:absolute;top:calc(-5 * var(--u));left:calc(1 * var(--u));z-index:2}
.gg-cbtn:hover .gg-cplate{border-color:#f3d488;box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,0 0 calc(10 * var(--u)) calc(2 * var(--u)) rgba(110,220,255,.45);transform:translateY(calc(-1 * var(--u)))}
.gg-cbtn[aria-pressed=true] .gg-cplate{border-color:#ffe9a0;box-shadow:0 0 0 calc(1 * var(--u)) #3a2606,0 0 0 calc(2.5 * var(--u)) rgba(255,214,110,.9),0 0 calc(14 * var(--u)) calc(3 * var(--u)) rgba(255,190,60,.7)}
.gg-cbtn[aria-pressed=true] .gg-clabel{color:#ffe7a6}
.gg-cbtn.gg-arming .gg-cplate{border-color:#7fe8ff;box-shadow:0 0 0 calc(1 * var(--u)) #082030,0 0 0 calc(2.5 * var(--u)) rgba(120,225,255,.95),0 0 calc(16 * var(--u)) calc(4 * var(--u)) rgba(70,190,255,.75);animation:gg-cmd-pulse 1s ease-in-out infinite alternate}
.gg-cbtn.gg-arming.gg-exp .gg-cplate{border-color:#8cffb8;box-shadow:0 0 0 calc(1 * var(--u)) #082a16,0 0 0 calc(2.5 * var(--u)) rgba(110,245,155,.95),0 0 calc(16 * var(--u)) calc(4 * var(--u)) rgba(65,215,120,.75)}
.gg-cbtn.gg-arming.gg-atk .gg-cplate{border-color:#ffb090;box-shadow:0 0 0 calc(1 * var(--u)) #380c06,0 0 0 calc(2.5 * var(--u)) rgba(255,120,80,.95),0 0 calc(16 * var(--u)) calc(4 * var(--u)) rgba(255,75,45,.75)}
.gg-cbtn.gg-idle .gg-cplate{filter:saturate(.25) brightness(.65)}
.gg-cbtn.gg-idle .gg-clabel{color:#9aa8b2}
@keyframes gg-cmd-pulse{from{transform:scale(1)}to{transform:scale(1.04)}}
`;

const SVG_RECALL = `<svg viewBox="0 0 24 24" fill="none" stroke="#fff4d6" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M4 11.5 12 5l8 6.5"/><path d="M7 10.5V19h10v-8.5"/><path d="M12 16.5v-4.5m-2.5 2 2.5-2 2.5 2" stroke="#ffe599"/>
</svg>`;
const SVG_EXPAND = `<svg viewBox="0 0 24 24" fill="none" stroke="#dcffea" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M5 4v16"/><path d="M5 5h10l-2 3.5L15 12H5" fill="rgba(95,235,145,.35)"/>
<path d="M13 19.5v-4l3.5-2.8L20 15.5v4z" fill="rgba(95,235,145,.22)"/>
</svg>`;
const SVG_DEFEND = `<svg viewBox="0 0 24 24" fill="none" stroke="#e4f6ff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M12 3 5 6v6c0 4.6 3 7.8 7 9.5 4-1.7 7-4.9 7-9.5V6l-7-3Z" fill="rgba(90,195,255,.32)"/>
<path d="M12 7v9M8.5 11.5h7" stroke="#ffffff" stroke-width="1.6"/>
</svg>`;
const SVG_ATTACK = `<svg viewBox="0 0 24 24" fill="none" stroke="#ffe4dc" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
<path d="M5 19 19 5M14 5h5v5M5 5l6 6M13 13l6 6M5 10V5h5"/>
</svg>`;
const SVG_CANCEL = `<svg viewBox="0 0 24 24" fill="none" stroke="#ffd8d0" stroke-width="2.2" stroke-linecap="round" aria-hidden="true">
<path d="M6 6l12 12M18 6L6 18"/>
</svg>`;

/**
 * Bottom-left RTS Tribe Command panel:
 * - Recall (Q): call distant settlers/troops back to your home settlement and clear any active banner.
 * - Expand (F): click map to place an Expand Banner and send pioneers to found a new village there.
 * - Defend (E): click map to drop a Defend Banner, muster/merge defenders, and intercept nearby attackers.
 * - Attack (R): click map to drop an Attack Banner and launch a mass assault on an enemy settlement.
 * - Cancel (X / Esc): cancel armed targeting or abort active Expand/Defend/Attack order.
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
  let hasBanner = false;
  let armed: OrderTargetMode | null = null;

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

  const settleBtn = mkBtn('Recall', 'Q', SVG_RECALL, '#5c6e34', '#242e12');
  settleBtn.setAttribute('aria-label', 'Recall home (Q)');
  settleBtn.addEventListener('click', () => { setOrderTarget(null); opts.onSettle(); });
  settleBtn.addEventListener('pointerenter', () => showTip(settleBtn,
    `<b>Recall Home</b>Calls distant settlers and troops back to your home settlement and clears any active banner.<div class="gg-tip-meta"><span>Key <span class="gg-kbd">Q</span></span></div>`));

  const expandBtn = mkBtn('Expand', 'F', SVG_EXPAND, '#25734a', '#0d2f1d');
  expandBtn.classList.add('gg-exp');
  expandBtn.setAttribute('aria-label', 'Expand order: click new land to found a village (F)');
  expandBtn.addEventListener('click', () => setOrderTarget(armed === 'settle' ? null : 'settle'));
  expandBtn.addEventListener('pointerenter', () => showTip(expandBtn,
    `<b>Expand Village</b>Select, then click new land to send pioneers out to settle and build a new village there.<div class="gg-tip-meta"><span>Key <span class="gg-kbd">F</span></span><span>Click map to expand</span></div>`));

  const gatherBtn = mkBtn('Defend', 'E', SVG_DEFEND, '#255f8a', '#0e283e');
  gatherBtn.setAttribute('aria-label', 'Defend order: click land to rally and defend (E)');
  gatherBtn.addEventListener('click', () => setOrderTarget(armed === 'gather' ? null : 'gather'));
  gatherBtn.addEventListener('pointerenter', () => showTip(gatherBtn,
    `<b>Defend &amp; Rally</b>Select, then click land to rally defenders, merge stronger squads, and automatically counter-attack approaching enemies.<div class="gg-tip-meta"><span>Key <span class="gg-kbd">E</span></span><span>Click map to defend</span></div>`));

  const attackBtn = mkBtn('Attack', 'R', SVG_ATTACK, '#943228', '#3d100c');
  attackBtn.classList.add('gg-atk');
  attackBtn.setAttribute('aria-label', 'Attack order: click target on map (R)');
  attackBtn.addEventListener('click', () => setOrderTarget(armed === 'attack' ? null : 'attack'));
  attackBtn.addEventListener('pointerenter', () => showTip(attackBtn,
    `<b>Mass Attack</b>Select, then click the map to muster your army and launch a full assault on an enemy settlement.<div class="gg-tip-meta"><span>Key <span class="gg-kbd">R</span></span><span>Click map to attack</span></div>`));

  const sep = document.createElement('div');
  sep.className = 'gg-cmd-sep';

  const cancelBtn = mkBtn('Cancel', 'X', SVG_CANCEL, '#5c2824', '#260d0b');
  cancelBtn.setAttribute('aria-label', 'Cancel active order or selection (X / Esc)');
  cancelBtn.addEventListener('click', () => {
    if (armed !== null || opts.hasArmedPower?.()) {
      setOrderTarget(null);
      opts.onCancel();
    } else if (currentStance !== 'settle' || hasBanner) {
      opts.onCancel();
    }
  });
  cancelBtn.addEventListener('pointerenter', () => showTip(cancelBtn,
    `<b>Cancel</b>Cancel targeting or call off your active Expand/Defend/Attack order.<div class="gg-tip-meta"><span>Keys <span class="gg-kbd">X</span> / <span class="gg-kbd">Esc</span></span></div>`));

  body.append(settleBtn, expandBtn, gatherBtn, attackBtn, sep, cancelBtn);
  container.append(root);

  function render(): void {
    settleBtn.setAttribute('aria-pressed', String(currentStance === 'settle' && !hasBanner && armed === null));
    expandBtn.setAttribute('aria-pressed', String(currentStance === 'settle' && hasBanner));
    gatherBtn.setAttribute('aria-pressed', String(currentStance === 'gather'));
    attackBtn.setAttribute('aria-pressed', String(currentStance === 'attack'));
    expandBtn.classList.toggle('gg-arming', armed === 'settle');
    gatherBtn.classList.toggle('gg-arming', armed === 'gather');
    attackBtn.classList.toggle('gg-arming', armed === 'attack');
    const canCancel = armed !== null || currentStance !== 'settle' || hasBanner || (opts.hasArmedPower?.() ?? false);
    cancelBtn.classList.toggle('gg-idle', !canCancel);
  }

  function setOrderTarget(mode: OrderTargetMode | null): void {
    if (armed === mode) return;
    armed = mode;
    render();
    opts.onOrderArm?.(armed);
  }

  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'q') { setOrderTarget(null); opts.onSettle(); e.preventDefault(); }
    else if (k === 'f') { setOrderTarget(armed === 'settle' ? null : 'settle'); e.preventDefault(); }
    else if (k === 'e') { setOrderTarget(armed === 'gather' ? null : 'gather'); e.preventDefault(); }
    else if (k === 'r') { setOrderTarget(armed === 'attack' ? null : 'attack'); e.preventDefault(); }
    else if (k === 'x') { setOrderTarget(null); opts.onCancel(); e.preventDefault(); }
    else if (e.key === 'Escape' && armed !== null) { setOrderTarget(null); e.preventDefault(); }
  };
  window.addEventListener('keydown', onKey);
  render();

  return {
    update(world: WorldState): void {
      const s = world.stances[PLAYER_TRIBE];
      const b = world.banners[PLAYER_TRIBE] !== null;
      const pArmed = opts.hasArmedPower?.() ?? false;
      const canCancel = armed !== null || s !== 'settle' || b || pArmed;
      if (s !== currentStance || b !== hasBanner || cancelBtn.classList.contains('gg-idle') === canCancel) {
        currentStance = s;
        hasBanner = b;
        render();
      }
    },
    orderTarget: () => armed,
    setOrderTarget,
    element: root,
    dispose(): void {
      window.removeEventListener('keydown', onKey);
      root.remove();
      style.remove();
      releaseTheme();
    },
  };
}
