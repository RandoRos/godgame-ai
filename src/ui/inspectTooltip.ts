import type { EditBlockReason } from '../sim/actions';
import { SCULPT_COST } from '../sim/actions';
import type { WorldState } from '../sim/types';
import { inspectTile, walkerStrengthLabel, type TileInspect } from './inspectLogic';
import type { ScreenPos, Tile } from './picking';
import { acquireTheme, injectCss, releaseTheme } from './theme';

export interface InspectTooltip {
  /** Update the hovered tile and screen pointer position (null hides). */
  setHover(tile: Tile | null, screen?: ScreenPos | null): void;
  /** Set a sculpt block warning (enemy territory / out of mana) when Raise/Lower is active, or null in cursor mode. */
  setBlockReason(reason: EditBlockReason | null): void;
  /** Set an amber house-loss warning for the Raise/Lower edit under the cursor (#115), or null. A block reason wins. */
  setEditWarning(text: string | null): void;
  /** Refresh displayed values from `world`. Call once per frame so upgrade timers count down live. */
  update(world: WorldState, inspectEnabled: boolean): void;
  dispose(): void;
}

const CSS = `
.gg-insp{position:absolute;left:0;top:0;z-index:12;pointer-events:none;opacity:0;transform:translate3d(-9999px,-9999px,0);
  min-width:calc(188 * var(--u));max-width:calc(256 * var(--u));padding:calc(9 * var(--u)) calc(11 * var(--u));
  border-radius:calc(7 * var(--u));color:#eaf2f6;font-size:calc(12 * var(--u));line-height:1.35;
  background:linear-gradient(180deg,rgba(14,34,44,.94),rgba(7,18,26,.96));
  border:calc(1.5 * var(--u)) solid #c99a45;
  box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,0 calc(6 * var(--u)) calc(18 * var(--u)) rgba(0,0,0,.65),inset 0 1px 0 rgba(255,240,190,.2);
  transition:opacity .1s ease-out}
.gg-insp.on{opacity:1}
.gg-insp.gg-insp-warn{min-width:0;padding:calc(6 * var(--u)) calc(10 * var(--u));border-color:#d44b3c;
  background:linear-gradient(180deg,rgba(56,18,16,.95),rgba(28,8,8,.96));color:#ffd6cf;font-weight:600}
.gg-insp.gg-insp-caution{min-width:0;max-width:calc(300 * var(--u));padding:calc(6 * var(--u)) calc(10 * var(--u));border-color:#f0a63a;
  background:linear-gradient(180deg,rgba(58,36,8,.95),rgba(30,18,4,.96));color:#ffe2a8;font-weight:600;
  box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,0 0 calc(12 * var(--u)) rgba(255,166,40,.35),0 calc(6 * var(--u)) calc(18 * var(--u)) rgba(0,0,0,.65)}
.gg-insp-hd{display:flex;align-items:center;justify-content:space-between;gap:calc(8 * var(--u));margin-bottom:calc(5 * var(--u))}
.gg-insp-title{font-size:calc(13 * var(--u));font-weight:700;color:#fff6dc;display:flex;align-items:center;gap:calc(6 * var(--u))}
.gg-insp-dot{width:calc(8 * var(--u));height:calc(8 * var(--u));border-radius:50%;flex:none;box-shadow:0 0 0 1px rgba(0,0,0,.7)}
.gg-insp-dot.t0{background:#47a3ff}
.gg-insp-dot.t1{background:#f04a3e}
.gg-insp-lvl{font-size:calc(11 * var(--u));font-weight:700;color:#f3d488;font-variant-numeric:tabular-nums;
  padding:calc(1 * var(--u)) calc(6 * var(--u));border-radius:calc(8 * var(--u));background:rgba(201,154,69,.16);border:1px solid rgba(201,154,69,.45)}
.gg-insp-row{display:flex;justify-content:space-between;align-items:center;font-size:calc(11.5 * var(--u));color:#c8d8e2;margin-top:calc(3 * var(--u))}
.gg-insp-row b{color:#f5fbff;font-variant-numeric:tabular-nums}
.gg-insp-bar{height:calc(5 * var(--u));border-radius:calc(3 * var(--u));background:rgba(255,255,255,.1);overflow:hidden;margin-top:calc(5 * var(--u))}
.gg-insp-fill{height:100%;border-radius:inherit;background:linear-gradient(90deg,#c99a45,#ffe38f);transition:width .15s linear}
.gg-insp-fill.pop{background:linear-gradient(90deg,#2d7fd4,#6ec8ff)}
.gg-insp-fill.pop.t1{background:linear-gradient(90deg,#c4352b,#ff7466)}
.gg-insp-fill.fire{background:linear-gradient(90deg,#7a1a0c,#ff8a2a)}
.gg-insp-upg{margin-top:calc(6 * var(--u));font-size:calc(11.5 * var(--u));font-weight:600;color:#ffe6a1}
.gg-insp-upg.down{color:#ff8a7a}
.gg-insp-upg.max{color:#8be8b0}
.gg-insp-req{margin-top:calc(2 * var(--u));font-size:calc(11 * var(--u));color:#a6bcc8}
.gg-insp-eco{margin-top:calc(5 * var(--u));padding-top:calc(4 * var(--u));border-top:1px solid rgba(201,154,69,.25);font-size:calc(10.5 * var(--u));color:#98d4c8}
`;

function renderInspectHtml(data: Exclude<TileInspect, null>): string {
  if (data.kind === 'bridge') {
    const dir = data.axis === 1 ? 'East–West' : 'North–South';
    return `<div class="gg-insp-hd"><span class="gg-insp-title">Wooden Bridge</span><span class="gg-insp-lvl">${dir}</span></div><div class="gg-insp-req">Built by settlers · Walkers can cross</div>`;
  }
  const tribeName = data.tribe === 0 ? 'Your' : 'Rival';
  if (data.kind === 'fire') {
    const pct = Math.round(data.progress * 100);
    const owner = data.fire.level > 0 ? `${tribeName} ` : '';
    return [
      `<div class="gg-insp-hd"><span class="gg-insp-title"><span class="gg-insp-dot t${data.tribe}"></span>${owner}${data.name}</span><span class="gg-insp-lvl">${data.stageName} ${data.stage}/3</span></div>`,
      `<div class="gg-insp-upg down">${data.timeLabel}</div>`,
      `<div class="gg-insp-bar"><div class="gg-insp-fill fire" style="width:${pct}%"></div></div>`,
      data.stage === 3 && data.fire.level > 0 ? '<div class="gg-insp-req">Nothing can be built here until it clears</div>' : '',
    ].join('');
  }
  if (data.kind === 'walker') {
    const role = data.soldier ? (data.raider ? 'Soldier (Raider)' : 'Soldier') : data.raider ? 'Raider' : 'Follower';
    return `<div class="gg-insp-hd"><span class="gg-insp-title"><span class="gg-insp-dot t${data.tribe}"></span>${tribeName} ${role}</span><span class="gg-insp-lvl">${walkerStrengthLabel(data)}</span></div>`;
  }
  const { info } = data;
  const popPct = info.capacity > 0 ? Math.min(100, Math.round((info.population / info.capacity) * 100)) : 0;
  const upgPct = Math.round(info.progress * 100);
  const upgClass = info.downgrading ? ' down' : info.level >= info.maxLevel ? ' max' : '';
  const upgBar = info.remainingTicks !== null
    ? `<div class="gg-insp-bar"><div class="gg-insp-fill" style="width:${upgPct}%"></div></div>`
    : '';
  const req = data.requirementLabel ? `<div class="gg-insp-req">${data.requirementLabel}</div>` : '';
  const train = data.trainingLabel ? `<div class="gg-insp-req">${data.trainingLabel}</div>` : '';
  const eco = data.bonusLabel ? `<div class="gg-insp-eco">${data.bonusLabel}</div>` : '';
  return [
    `<div class="gg-insp-hd"><span class="gg-insp-title"><span class="gg-insp-dot t${data.tribe}"></span>${tribeName} ${data.name}</span><span class="gg-insp-lvl">Lv ${info.level}/${info.maxLevel}</span></div>`,
    `<div class="gg-insp-row"><span>Occupants</span><b>${info.population} / ${info.capacity}</b></div>`,
    `<div class="gg-insp-bar"><div class="gg-insp-fill pop t${data.tribe}" style="width:${popPct}%"></div></div>`,
    `<div class="gg-insp-upg${upgClass}">${data.upgradeLabel}</div>`,
    upgBar,
    req,
    train,
    eco,
  ].join('');
}

/**
 * Floating dark-glass hover inspector for neutral cursor mode (buildings + walkers) and
 * compact sculpt-block feedback when hovering enemy territory or out of mana.
 */
export function createInspectTooltip(container: HTMLElement): InspectTooltip {
  acquireTheme();
  const style = injectCss(CSS);
  const el = document.createElement('div');
  el.className = 'gg-ui gg-insp';
  el.setAttribute('role', 'status');
  container.append(el);

  let tile: Tile | null = null;
  let screen: ScreenPos | null = null;
  let blockReason: EditBlockReason | null = null;
  let editWarning: string | null = null;
  let lastHtml = '';
  /** Which compact style the element shows: a red block warning, an amber house warning, or neither (inspector). */
  let lastWarn: 'block' | 'caution' | false = false;
  const showCompact = (kind: 'block' | 'caution', text: string): void => {
    if (text !== lastHtml || lastWarn !== kind) {
      el.classList.toggle('gg-insp-warn', kind === 'block');
      el.classList.toggle('gg-insp-caution', kind === 'caution');
      el.textContent = text;
      lastHtml = text;
      lastWarn = kind;
    }
    el.classList.add('on');
    position();
  };

  const hide = (): void => {
    el.classList.remove('on');
  };

  const position = (): void => {
    if (!screen) return;
    const rect = container.getBoundingClientRect();
    const w = el.offsetWidth || 200;
    const h = el.offsetHeight || 80;
    const ox = 18;
    const oy = 18;
    let x = screen.clientX - rect.left + ox;
    let y = screen.clientY - rect.top + oy;
    if (x + w > rect.width - 10) x = screen.clientX - rect.left - w - ox;
    if (y + h > rect.height - 10) y = screen.clientY - rect.top - h - oy;
    x = Math.max(8, Math.min(rect.width - w - 8, x));
    y = Math.max(8, Math.min(rect.height - h - 8, y));
    el.style.transform = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0)`;
  };

  return {
    setHover(t, s) {
      tile = t;
      screen = s ?? null;
      if (!t || !s) hide();
    },
    setBlockReason(r) {
      blockReason = r;
    },
    setEditWarning(text) {
      editWarning = text;
    },
    update(world, inspectEnabled) {
      if (!tile || !screen) {
        hide();
        return;
      }
      if (!inspectEnabled) {
        if (blockReason === 'territory' || blockReason === 'mana') {
          showCompact('block', blockReason === 'territory'
            ? 'Enemy territory — cannot sculpt'
            : `Not enough mana (needs ${SCULPT_COST})`);
        } else if (editWarning) {
          showCompact('caution', editWarning);
        } else {
          hide();
        }
        return;
      }
      const info = inspectTile(world, tile.x, tile.z);
      if (!info) {
        hide();
        return;
      }
      const html = renderInspectHtml(info);
      if (html !== lastHtml || lastWarn) {
        el.classList.remove('gg-insp-warn', 'gg-insp-caution');
        el.innerHTML = html;
        lastHtml = html;
        lastWarn = false;
      }
      el.classList.add('on');
      position();
    },
    dispose() {
      el.remove();
      style.remove();
      releaseTheme();
    },
  };
}
