import type { SimEvent } from '../sim/types';
import { disasterTicks, powerAlert } from './alertsLogic';
import { acquireTheme, injectCss, releaseTheme } from './theme';

export interface AlertFeedOptions {
  /** Called when the player clicks an alert toast to jump the camera to the action. */
  onFocus(x: number, z: number): void;
}

export interface AlertFeed {
  /** Inspect newly drained sim events and enqueue any player-relevant alerts. */
  pushEvents(events: readonly SimEvent[], nowMs: number): void;
  /** Expire old toasts. Call once per frame with `now` in ms. */
  update(nowMs: number): void;
  dispose(): void;
}

type Tone = 'danger' | 'warn' | 'good';

interface ActiveToast {
  el: HTMLButtonElement;
  expiresAt: number;
}

const MAX_TOASTS = 3;
const LIFETIME_MS = 5200;
const DAMAGE_THROTTLE_MS = 8000;
/** Fire alerts (#77) are throttled like the damage alert, separately for each message. */
const FIRE_THROTTLE_MS = 8000;

const CSS = `
.gg-alerts{position:absolute;top:calc(16 * var(--u));left:50%;transform:translateX(-50%);display:flex;flex-direction:column;align-items:center;gap:calc(6 * var(--u));z-index:12;pointer-events:none}
.gg-alert{pointer-events:auto;display:flex;align-items:center;gap:calc(8 * var(--u));padding:calc(7 * var(--u)) calc(14 * var(--u));border-radius:calc(8 * var(--u));
  font:600 calc(12.5 * var(--u))/1.25 system-ui,-apple-system,sans-serif;color:#fff;cursor:pointer;border:calc(1.5 * var(--u)) solid #c99a45;
  background:linear-gradient(180deg,rgba(18,34,44,.92),rgba(8,16,22,.94));
  box-shadow:0 calc(4 * var(--u)) calc(14 * var(--u)) rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.15);
  animation:gg-alert-in .22s ease-out}
.gg-alert:hover{filter:brightness(1.12);border-color:#fff0b8}
.gg-alert.danger{border-color:#e8523f;background:linear-gradient(180deg,rgba(78,18,14,.94),rgba(34,7,6,.95));box-shadow:0 0 calc(14 * var(--u)) rgba(235,60,40,.45),0 calc(4 * var(--u)) calc(12 * var(--u)) rgba(0,0,0,.55)}
.gg-alert.warn{border-color:#e5a53a;background:linear-gradient(180deg,rgba(68,42,12,.92),rgba(30,18,6,.94))}
.gg-alert.good{border-color:#4ec28c;background:linear-gradient(180deg,rgba(16,58,42,.92),rgba(8,26,20,.94))}
.gg-alert-dot{width:calc(8 * var(--u));height:calc(8 * var(--u));border-radius:50%;flex:none}
.gg-alert.danger .gg-alert-dot{background:#ff5d4d;box-shadow:0 0 8px #ff5d4d}
.gg-alert.warn .gg-alert-dot{background:#ffca55;box-shadow:0 0 8px #ffca55}
.gg-alert.good .gg-alert-dot{background:#5be3a4;box-shadow:0 0 8px #5be3a4}
.gg-alert-hint{font-size:calc(10.5 * var(--u));opacity:.68;font-weight:500}
@keyframes gg-alert-in{from{opacity:0;transform:translateY(-8px) scale(.96)}to{opacity:1;transform:none}}
`;

/**
 * Top-center clickable alert toasts driven by `SimEvent`s (rival attacks, rival major powers via `powerAlert`, house
 * raids and fires).
 */
export function createAlertFeed(container: HTMLElement, opts: AlertFeedOptions): AlertFeed {
  acquireTheme();
  const style = injectCss(CSS);
  const root = document.createElement('div');
  root.className = 'gg-ui gg-alerts';
  root.setAttribute('role', 'status');
  root.setAttribute('aria-live', 'polite');
  container.append(root);

  const active: ActiveToast[] = [];
  let lastDamageAt = -Infinity;
  let lastBurningAt = -Infinity;
  let lastBurnedAt = -Infinity;
  let lastAttackBannerAt = -Infinity;

  function add(text: string, tone: Tone, x: number | null, z: number | null, nowMs: number): void {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `gg-alert ${tone}`;
    const dot = document.createElement('span');
    dot.className = 'gg-alert-dot';
    const msg = document.createElement('span');
    msg.textContent = text;
    el.append(dot, msg);
    if (x !== null && z !== null) {
      const hint = document.createElement('span');
      hint.className = 'gg-alert-hint';
      hint.textContent = 'View';
      el.append(hint);
      el.addEventListener('click', () => opts.onFocus(x, z));
    }
    root.append(el);
    active.push({ el, expiresAt: nowMs + LIFETIME_MS });
    while (active.length > MAX_TOASTS) {
      const old = active.shift()!;
      old.el.remove();
    }
  }

  return {
    pushEvents(events, nowMs): void {
      const disaster = disasterTicks(events);
      for (let i = 0; i < events.length; i++) {
        const e = events[i]!;
        if (e.kind === 'bannerPlaced' && e.tribe === 1) {
          if (nowMs - lastAttackBannerAt >= 4000) {
            lastAttackBannerAt = nowMs;
            add('Rival tribe planted a war banner!', 'danger', e.x + 0.5, e.z + 0.5, nowMs);
          }
        } else if (e.kind === 'stanceChanged' && e.tribe === 1 && e.stance === 'attack') {
          if (nowMs - lastAttackBannerAt >= 4000) {
            lastAttackBannerAt = nowMs;
            add('Rival tribe is attacking!', 'danger', null, null, nowMs);
          }
        } else if (e.kind === 'powerCast' || e.kind === 'tsunamiIncoming' || e.kind === 'tsunamiHit') {
          const a = powerAlert(e);
          if (a) add(a.text, a.tone, a.x, a.z, nowMs);
        } else if (e.kind === 'houseDamaged' && e.tribe === 0 && !disaster.has(e.tick)) {
          if (nowMs - lastDamageAt >= DAMAGE_THROTTLE_MS) {
            lastDamageAt = nowMs;
            add('Your house is under attack!', 'warn', e.x, e.z, nowMs);
          }
        } else if (e.kind === 'houseIgnited' && e.tribe === 0) {
          if (nowMs - lastBurningAt >= FIRE_THROTTLE_MS) {
            lastBurningAt = nowMs;
            add('Your house is burning!', 'danger', e.x, e.z, nowMs);
          }
        } else if (e.kind === 'houseBurnedDown' && e.tribe === 1) {
          if (nowMs - lastBurnedAt >= FIRE_THROTTLE_MS) {
            lastBurnedAt = nowMs;
            add('Rival house burned down', 'good', e.x, e.z, nowMs);
          }
        }
      }
    },
    update(nowMs): void {
      for (let i = active.length - 1; i >= 0; i--) {
        if (nowMs >= active[i]!.expiresAt) {
          active[i]!.el.remove();
          active.splice(i, 1);
        }
      }
    },
    dispose(): void {
      for (const t of active) t.el.remove();
      active.length = 0;
      root.remove();
      style.remove();
      releaseTheme();
    },
  };
}
