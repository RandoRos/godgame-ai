// docs.html: interactive live reference for godgame-ai. Imports real constants from src/ (sim, render
// settings, three.js-free UI helpers) so the tables can't go stale. Does not import three.js or start the game.
import './docs.css';
import { acquireTheme, createPanel } from '../ui/theme';
import { ICONS } from '../ui/icons';
import { TICKS_PER_SECOND } from '../ui/debugPanelLogic';
import { allTunables, MAX_STEPS_PER_FRAME, TICK_MS, TICK_MS_PARSED } from './data';
import { ext, h } from './dom';
import { renderTunables } from './tunables';
import { renderCalculator } from './calculator';
import { renderPresets } from './presets';
import { renderModules } from './modules';
import { renderKeys } from './keys';
import { BLOB_URL, REPO_URL } from './source';

interface Section { id: string; title: string; icon: string; intro: string; render(el: HTMLElement): void }

const SECTIONS: Section[] = [
  { id: 'tunables', title: 'Tunables', icon: 'mana', intro: 'Every gameplay, UI and render constant with its current value, unit, time at 1× speed and source line.', render: (el) => renderTunables(el, allTunables()) },
  { id: 'calculator', title: 'Pacing calculator', icon: 'house', intro: 'How long things take in real time for a game speed, frame rate and village. Uses the real PACING values and the advanceClock catch-up cap.', render: renderCalculator },
  { id: 'presets', title: 'Render presets', icon: 'raise', intro: 'RenderSettings across the four quality presets, imported from src/render/settings.ts, with the settings panel ranges.', render: renderPresets },
  { id: 'modules', title: 'Module map', icon: 'earthquake', intro: 'Every source file, its exports and its import edges, parsed live. Architecture rules from AGENTS.md are checked below the map.', render: renderModules },
  { id: 'keys', title: 'Controls', icon: 'tsunami', intro: 'Mouse and keyboard bindings, each verified against the source.', render: renderKeys },
];

function start(app: HTMLElement): void {
  acquireTheme();
  document.body.classList.add('dz-body');

  const header = createPanel('dz-header');
  const tickWarn = TICK_MS_PARSED === null
    ? h('span', { class: 'dz-warn' }, ' (TICK_MS not found in main.ts; using 1000 / TICKS_PER_SECOND)')
    : TICK_MS * TICKS_PER_SECOND !== 1000
      ? h('span', { class: 'dz-warn' }, ` (mismatch: TICKS_PER_SECOND is ${TICKS_PER_SECOND})`)
      : '';
  header.body.append(
    h('div', { class: 'dz-title' },
      h('h1', {}, 'godgame-ai · live reference'),
      h('p', {}, 'Values on this page are imported from the code at build time. ',
        h('b', {}, `1 tick = ${TICK_MS} ms`), tickWarn, `, so 10 ticks = 1 s at 1×; up to ${MAX_STEPS_PER_FRAME} ticks run per frame. `,
        ext(`${BLOB_URL}docs/README.md`, 'Markdown docs'), ' · ', ext(`${BLOB_URL}docs/tuning.md`, 'Tuning cookbook'), ' · ',
        ext(REPO_URL, 'Repository'), ' · ', h('a', { href: '/' }, 'Play'))),
  );
  const nav = h('nav', { class: 'dz-nav', 'aria-label': 'Sections' });
  const main = h('main', { class: 'dz-main' });
  const panels = new Map<string, HTMLElement>();
  const tabs = new Map<string, HTMLAnchorElement>();
  for (const sec of SECTIONS) {
    const a = h('a', { href: `#${sec.id}`, class: 'dz-tab' });
    a.innerHTML = ICONS[sec.icon] ?? '';
    a.append(h('span', {}, sec.title));
    nav.append(a);
    tabs.set(sec.id, a);
    const p = createPanel(`dz-section dz-sec-${sec.id}`);
    p.root.id = `sec-${sec.id}`;
    p.body.append(h('h2', {}, sec.title), h('p', { class: 'dz-intro' }, sec.intro));
    main.append(p.root);
    panels.set(sec.id, p.body);
    p.root.hidden = true;
  }
  const rendered = new Set<string>();
  function show(): void {
    const id = (location.hash.slice(1).split(':')[0] || 'tunables');
    const cur = panels.has(id) ? id : 'tunables';
    for (const sec of SECTIONS) {
      const on = sec.id === cur;
      panels.get(sec.id)!.parentElement!.hidden = !on;
      tabs.get(sec.id)!.setAttribute('aria-current', on ? 'page' : 'false');
      if (on && !rendered.has(sec.id)) {
        rendered.add(sec.id);
        sec.render(panels.get(sec.id)!);
      }
    }
  }
  addEventListener('hashchange', show);
  app.append(header.root, nav, main,
    h('footer', { class: 'dz-foot' }, 'Built from ', h('code', {}, 'src/docs/'), '. Source links point at the ', h('code', {}, 'main'),
      ' branch on GitHub; line numbers are computed from the code this page was built from.'));
  show();
}

start(document.getElementById('app')!);
