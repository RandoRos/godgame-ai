// Searchable, filterable table of every tunable with value, unit, seconds-equivalent and source links.
import { TICKS_PER_SEC, type Tunable } from './data';
import { ext, fmt, fmtSeconds, h } from './dom';
import { BLOB_URL, githubUrl } from './source';

function secondsOf(t: Tunable): string {
  if (!t.ticks) return '';
  const v = t.value;
  if (typeof v === 'number') return fmtSeconds(v / TICKS_PER_SEC);
  if (Array.isArray(v)) return v.map((x) => (typeof x === 'number' && x > 0 ? fmtSeconds(x / TICKS_PER_SEC) : '–')).join(' · ');
  return '';
}

export function renderTunables(root: HTMLElement, rows: Tunable[]): void {
  const groups = [...new Set(rows.map((r) => r.group))];
  const active = new Set(groups);
  let query = '';
  let ticksOnly = false;

  const search = h('input', {
    type: 'search', placeholder: 'Search name, unit, file or description…', class: 'dz-search', 'aria-label': 'Search tunables',
  });
  const count = h('span', { class: 'dz-count' });
  const chips = h('div', { class: 'dz-chips', role: 'group', 'aria-label': 'Filter by group' });
  const chipEls = groups.map((g) => {
    const b = h('button', { type: 'button', class: 'dz-chip', 'aria-pressed': 'true' }, g);
    b.addEventListener('click', () => {
      if (active.has(g)) active.delete(g); else active.add(g);
      b.setAttribute('aria-pressed', String(active.has(g)));
      draw();
    });
    return b;
  });
  const all = h('button', { type: 'button', class: 'dz-chip dz-chip-all' }, 'All');
  all.addEventListener('click', () => {
    const on = active.size !== groups.length;
    for (const g of groups) if (on) active.add(g); else active.delete(g);
    chipEls.forEach((b) => b.setAttribute('aria-pressed', String(on)));
    draw();
  });
  const ticksBox = h('input', { type: 'checkbox', id: 'dz-ticks' });
  ticksBox.addEventListener('change', () => { ticksOnly = ticksBox.checked; draw(); });
  chips.append(all, ...chipEls);

  const tbody = h('tbody');
  const table = h('table', { class: 'dz-table' },
    h('thead', {}, h('tr', {},
      h('th', {}, 'Name'), h('th', {}, 'Value'), h('th', {}, 'Unit'), h('th', {}, 'At 1× speed'),
      h('th', {}, 'Group'), h('th', {}, 'Description'), h('th', {}, 'Source'))),
    tbody);

  search.addEventListener('input', () => { query = search.value.trim().toLowerCase(); draw(); });

  function draw(): void {
    tbody.replaceChildren();
    let n = 0;
    for (const t of rows) {
      if (!active.has(t.group)) continue;
      if (ticksOnly && !t.ticks) continue;
      const hay = `${t.name} ${t.unit} ${t.path} ${t.note} ${t.group} ${fmt(t.value)}`.toLowerCase();
      if (query && !query.split(/\s+/).every((w) => hay.includes(w))) continue;
      n++;
      const missing = t.value === null || t.line === 0;
      tbody.append(h('tr', { class: missing ? 'dz-missing' : undefined },
        h('td', {}, h('code', {}, t.name),
          t.origin === 'source' ? h('span', { class: 'dz-badge', title: 'Not exported: value parsed from the source text' }, 'parsed') : null),
        h('td', { class: 'dz-val' }, h('code', {}, t.value === null ? 'not found' : fmt(t.value))),
        h('td', {}, t.unit),
        h('td', { class: 'dz-sec' }, secondsOf(t)),
        h('td', {}, t.group),
        h('td', { class: 'dz-note' }, t.note),
        h('td', { class: 'dz-src' },
          ext(githubUrl(t.path, t.line), `${t.path.replace(/^src\//, '')}${t.line ? `:${t.line}` : ''}`),
          h('br'),
          ext(`${BLOB_URL}${t.doc}`, t.doc.replace(/^docs\//, ''), 'dz-doclink')),
      ));
    }
    count.textContent = `${n} of ${rows.length}`;
  }

  root.append(
    h('div', { class: 'dz-toolbar' }, search,
      h('label', { class: 'dz-check', for: 'dz-ticks' }, ticksBox, ' tick values only'), count),
    chips,
    h('div', { class: 'dz-scroll' }, table),
  );
  draw();
}
