import type { WorldState } from '../sim/types';
import { tribePopulation } from '../sim/people';

export interface Hud {
  update(world: WorldState): void;
  dispose(): void;
}

const CSS = `
.gg-hud{position:absolute;top:12px;left:12px;display:flex;gap:10px;font:500 13px/1.3 system-ui,-apple-system,sans-serif;color:#f2f5fa;pointer-events:none;user-select:none}
.gg-hud-tribe{min-width:132px;padding:10px 14px;border-radius:12px;background:rgba(18,22,32,.62);backdrop-filter:blur(8px);border:1px solid rgba(255,255,255,.12);box-shadow:0 4px 16px rgba(0,0,0,.25)}
.gg-hud-tribe h4{margin:0 0 6px;font-size:11px;letter-spacing:.1em;text-transform:uppercase;display:flex;align-items:center;gap:6px;opacity:.9}
.gg-hud-dot{width:8px;height:8px;border-radius:50%}
.gg-hud-row{display:flex;justify-content:space-between;gap:12px;font-variant-numeric:tabular-nums}
.gg-hud-row span:first-child{opacity:.65}
`;

const TRIBES = [
  { name: 'Your tribe', color: '#4da3ff' },
  { name: 'Rival tribe', color: '#ff5d5d' },
] as const;

export function createHud(container: HTMLElement): Hud {
  const style = document.createElement('style');
  style.textContent = CSS;
  const root = document.createElement('div');
  root.className = 'gg-hud';

  const cells = TRIBES.map((t) => {
    const box = document.createElement('div');
    box.className = 'gg-hud-tribe';
    const h = document.createElement('h4');
    const dot = document.createElement('i');
    dot.className = 'gg-hud-dot';
    dot.style.background = t.color;
    h.append(dot, t.name);
    const mk = (label: string): HTMLSpanElement => {
      const row = document.createElement('div');
      row.className = 'gg-hud-row';
      const l = document.createElement('span');
      l.textContent = label;
      const v = document.createElement('span');
      v.textContent = '0';
      row.append(l, v);
      box.append(row);
      return v;
    };
    box.append(h);
    const mana = mk('Mana');
    const pop = mk('Population');
    const houses = mk('Houses');
    root.append(box);
    return { mana, pop, houses };
  });
  container.append(style, root);

  const last: string[] = new Array<string>(cells.length * 3).fill('');
  const set = (i: number, el: HTMLElement, v: string): void => {
    if (last[i] !== v) { last[i] = v; el.textContent = v; }
  };

  return {
    update(world: WorldState): void {
      const pop = [0, 0];
      const houses = [0, 0];
      pop[0] = tribePopulation(world, 0);
      pop[1] = tribePopulation(world, 1);
      for (const h of world.houses) houses[h.tribe]++;
      cells.forEach((c, i) => {
        set(i * 3, c.mana, String(Math.floor(world.mana[i])));
        set(i * 3 + 1, c.pop, String(pop[i]));
        set(i * 3 + 2, c.houses, String(houses[i]));
      });
    },
    dispose(): void {
      root.remove();
      style.remove();
    },
  };
}
