import type { PowerId, WorldState } from '../sim/types';
import { PLAYER_TRIBE, canAfford, matchHotkey, toggleSelection } from './inputLogic';

export interface PowerDef { id: PowerId; label: string; cost: number; key: string }

export interface PowerBarOptions {
  powers: PowerDef[];
  onSelect(id: PowerId | null): void;
}

export interface PowerBar {
  /** Refresh affordability from tribe 0 mana. Call once per frame. */
  update(world: WorldState): void;
  selected(): PowerId | null;
  /** Programmatic selection (null deselects). Fires onSelect if it changes. */
  select(id: PowerId | null): void;
  /** Affordability as of the last update(). */
  affordable(id: PowerId): boolean;
  dispose(): void;
}

const CSS = `
.gg-pbar{position:absolute;left:50%;bottom:18px;transform:translateX(-50%);display:flex;gap:8px;padding:8px;border-radius:16px;background:rgba(14,18,27,.8);backdrop-filter:blur(10px) saturate(1.3);-webkit-backdrop-filter:blur(10px) saturate(1.3);border:1px solid rgba(255,255,255,.14);box-shadow:0 8px 28px rgba(0,0,0,.3),inset 0 1px 0 rgba(255,255,255,.08);font:500 13px/1.2 system-ui,-apple-system,sans-serif;color:#fff;user-select:none;text-shadow:0 1px 2px rgba(0,0,0,.55)}
.gg-pbtn{position:relative;min-width:96px;padding:9px 14px 8px;border-radius:11px;border:1px solid rgba(255,255,255,.16);background:rgba(255,255,255,.08);color:inherit;font:inherit;cursor:pointer;display:flex;flex-direction:column;align-items:flex-start;gap:3px;transition:background .15s,border-color .15s,opacity .15s,transform .1s}
.gg-pbtn:hover{background:rgba(255,255,255,.15)}
.gg-pbtn:active{transform:translateY(1px)}
.gg-pbtn:focus-visible{outline:2px solid #4da3ff;outline-offset:2px}
.gg-pbtn[aria-pressed=true]{background:rgba(77,163,255,.34);border-color:rgba(120,186,255,.95);box-shadow:0 0 14px rgba(77,163,255,.35)}
/* Unaffordable: muted but still readable (no whole-button opacity, which washed text into the terrain). */
.gg-pbtn.gg-poor{background:rgba(255,255,255,.03);border-style:dashed;border-color:rgba(255,255,255,.22)}
.gg-pbtn.gg-poor .gg-plabel{color:#b4bdcc}
.gg-pbtn.gg-poor .gg-pcost{color:#ffa3a3}
.gg-pkey{position:absolute;top:6px;right:8px;font-size:10px;color:#dfe6f1;padding:1px 5px;border-radius:5px;border:1px solid rgba(255,255,255,.38)}
.gg-plabel{font-weight:600;letter-spacing:.02em}
.gg-pcost{font-size:11px;color:#c9d3e3;font-variant-numeric:tabular-nums}
`;

/**
 * Bottom-centre power bar. Hotkeys come from each power's `key`; Esc deselects.
 * Unaffordable powers are greyed but can still be armed; attachInput won't cast them until affordable.
 */
export function createPowerBar(container: HTMLElement, opts: PowerBarOptions): PowerBar {
  const style = document.createElement('style');
  style.textContent = CSS;
  const root = document.createElement('div');
  root.className = 'gg-pbar';
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'Powers');

  let current: PowerId | null = null;
  const afford = new Map<PowerId, boolean>();

  const buttons = opts.powers.map((p) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'gg-pbtn gg-poor'; // matches afford=false until the first update()
    b.setAttribute('aria-pressed', 'false');
    b.title = `${p.label} (${p.key}) — ${p.cost} mana`;
    const key = document.createElement('span');
    key.className = 'gg-pkey';
    key.textContent = p.key;
    const label = document.createElement('span');
    label.className = 'gg-plabel';
    label.textContent = p.label;
    const cost = document.createElement('span');
    cost.className = 'gg-pcost';
    cost.textContent = `${p.cost} mana`;
    b.append(key, label, cost);
    // Keep focus on the canvas so the camera keys keep working.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
    b.addEventListener('click', () => select(toggleSelection(current, p.id)));
    root.append(b);
    afford.set(p.id, false);
    return { def: p, el: b };
  });
  container.append(style, root);

  function select(id: PowerId | null): void {
    if (id === current) return;
    current = id;
    for (const { def, el } of buttons) el.setAttribute('aria-pressed', String(def.id === id));
    opts.onSelect(id);
  }

  const onKey = (e: KeyboardEvent): void => {
    const t = e.target as HTMLElement | null;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const r = matchHotkey(e, opts.powers);
    if (!r) return;
    if (r.kind === 'clear') {
      if (current === null) return;
      select(null);
    } else {
      select(toggleSelection(current, r.id));
    }
    e.preventDefault();
  };
  window.addEventListener('keydown', onKey);

  return {
    update(world: WorldState): void {
      const mana = world.mana[PLAYER_TRIBE];
      for (const { def, el } of buttons) {
        const ok = canAfford(mana, def.cost);
        if (afford.get(def.id) === ok) continue;
        afford.set(def.id, ok);
        el.classList.toggle('gg-poor', !ok);
      }
    },
    selected: () => current,
    select,
    affordable: (id) => afford.get(id) ?? false,
    dispose(): void {
      window.removeEventListener('keydown', onKey);
      root.remove();
      style.remove();
    },
  };
}
