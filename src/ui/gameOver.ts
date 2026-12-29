import { tribePopulation } from '../sim/people';
import type { TribeId, WorldState } from '../sim/types';
import { formatGameTime } from './debugPanelLogic';
import { acquireTheme, createPanel, injectCss, releaseTheme } from './theme';

export interface GameOverOptions {
  onRestart(): void;
}

export interface GameOverOverlay {
  update(world: WorldState): void;
  dispose(): void;
}

const CSS = `
.gg-over-bg{position:absolute;inset:0;display:none;place-items:center;background:rgba(4,10,16,.62);backdrop-filter:blur(4px);z-index:20}
.gg-over-bg.on{display:grid}
.gg-over{width:calc(360 * var(--u));--c:calc(16 * var(--u))}
.gg-over>.gg-body{padding:calc(24 * var(--u)) calc(26 * var(--u)) calc(20 * var(--u));display:flex;flex-direction:column;align-items:center;text-align:center;gap:calc(12 * var(--u))}
.gg-over-title{margin:0;font-size:calc(28 * var(--u));font-weight:800;letter-spacing:.12em;text-transform:uppercase;text-shadow:0 2px 10px rgba(0,0,0,.75)}
.gg-over-title.win{color:#ffe699}
.gg-over-title.loss{color:#ff7e72}
.gg-over-sub{margin:0;font-size:calc(13.5 * var(--u));color:#d3e0e8;line-height:1.4}
.gg-over-stats{width:100%;display:grid;grid-template-columns:1fr 1fr;gap:calc(8 * var(--u));padding:calc(10 * var(--u)) calc(12 * var(--u));border-radius:calc(8 * var(--u));background:rgba(4,12,18,.55);border:calc(1 * var(--u)) solid rgba(201,154,69,.35);font-size:calc(12.5 * var(--u));font-variant-numeric:tabular-nums}
.gg-over-stats div{display:flex;justify-content:space-between;color:#c2d2dc}
.gg-over-stats b{color:#fff}
.gg-over-actions{display:flex;gap:calc(10 * var(--u));margin-top:calc(4 * var(--u))}
.gg-over-btn{padding:calc(8 * var(--u)) calc(18 * var(--u));border-radius:calc(7 * var(--u));border:calc(1.5 * var(--u)) solid #c99a45;font:700 calc(13 * var(--u))/1.2 inherit;cursor:pointer;color:#fff;
  background:linear-gradient(180deg,#255d78,#0f2a3a);box-shadow:0 calc(2 * var(--u)) calc(6 * var(--u)) rgba(0,0,0,.45);transition:border-color .15s,filter .15s}
.gg-over-btn:hover{border-color:#fff0b8;filter:brightness(1.15)}
.gg-over-btn.ghost{background:rgba(12,24,34,.75);border-color:rgba(201,154,69,.5);color:#cbd8e0}
`;

/** Ornate Victory / Defeat modal shown when `world.winner !== null`. */
export function createGameOverOverlay(container: HTMLElement, opts: GameOverOptions): GameOverOverlay {
  acquireTheme();
  const style = injectCss(CSS);
  const bg = document.createElement('div');
  bg.className = 'gg-over-bg';
  bg.setAttribute('role', 'dialog');
  bg.setAttribute('aria-modal', 'true');
  const { root, body } = createPanel('gg-over');

  const title = document.createElement('h2');
  title.className = 'gg-over-title';
  const sub = document.createElement('p');
  sub.className = 'gg-over-sub';
  const stats = document.createElement('div');
  stats.className = 'gg-over-stats';

  const actions = document.createElement('div');
  actions.className = 'gg-over-actions';
  const restart = document.createElement('button');
  restart.type = 'button';
  restart.className = 'gg-over-btn';
  restart.textContent = 'Play Again';
  restart.addEventListener('click', () => opts.onRestart());
  const watch = document.createElement('button');
  watch.type = 'button';
  watch.className = 'gg-over-btn ghost';
  watch.textContent = 'Keep Watching';
  watch.addEventListener('click', () => { dismissed = true; bg.classList.remove('on'); });
  actions.append(restart, watch);

  body.append(title, sub, stats, actions);
  bg.append(root);
  container.append(bg);

  let shownFor: TribeId | null = null;
  let dismissed = false;

  return {
    update(world: WorldState): void {
      if (world.winner === null) {
        if (shownFor !== null) { shownFor = null; dismissed = false; bg.classList.remove('on'); }
        return;
      }
      if (dismissed || shownFor === world.winner) return;
      shownFor = world.winner;
      const win = world.winner === 0;
      title.textContent = win ? 'Victory' : 'Defeat';
      title.className = `gg-over-title ${win ? 'win' : 'loss'}`;
      sub.textContent = win
        ? 'Your followers have triumphed over the rival tribe.'
        : 'Your tribe has fallen. The rival deity claims the island.';
      let hb = 0, hr = 0;
      for (const h of world.houses) if (h.tribe === 0) hb++; else hr++;
      stats.innerHTML =
        `<div><span>Time</span><b>${formatGameTime(world.tick)}</b></div>` +
        `<div><span>Your pop</span><b>${tribePopulation(world, 0)}</b></div>` +
        `<div><span>Your houses</span><b>${hb}</b></div>` +
        `<div><span>Rival houses</span><b>${hr}</b></div>`;
      bg.classList.add('on');
    },
    dispose(): void {
      bg.remove();
      style.remove();
      releaseTheme();
    },
  };
}
