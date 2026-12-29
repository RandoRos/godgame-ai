// Render preset comparison: every RenderSettings field across low/medium/high/ultra, imported live from
// src/render/settings.ts, with the settings-panel spec (label, group, range) and the user's stored settings.
import { DEFAULT_SETTINGS, PRESETS, type QualityPreset, type RenderSettings } from '../render/settings';
import { PRESET_LABEL, PRESET_ORDER, SETTINGS_STORAGE_KEY, SETTING_SPECS, formatSettingValue, parseStoredSettings, specFor } from '../ui/settingsPanelLogic';
import { ext, fmt, h } from './dom';
import { findDecl, githubUrl } from './source';

type Key = keyof RenderSettings;

export function renderPresets(root: HTMLElement): void {
  let stored: RenderSettings | null = null;
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) stored = parseStoredSettings(raw, DEFAULT_SETTINGS);
  } catch { stored = null; }

  const keys = Object.keys(DEFAULT_SETTINGS) as Key[];
  const ordered = [...SETTING_SPECS.map((s) => s.key).filter((k) => keys.includes(k)), ...keys.filter((k) => !specFor(k))];
  let mode: 'rows' | 'high' = 'rows';
  let onlyDiff = false;

  const modeSel = h('select', { 'aria-label': 'Highlight mode' },
    h('option', { value: 'rows' }, 'Highlight rows where presets differ'),
    h('option', { value: 'high' }, 'Highlight cells that differ from High (default)'));
  modeSel.addEventListener('change', () => { mode = modeSel.value as 'rows' | 'high'; draw(); });
  const diffBox = h('input', { type: 'checkbox', id: 'dz-onlydiff' });
  diffBox.addEventListener('change', () => { onlyDiff = diffBox.checked; draw(); });

  const tbody = h('tbody');
  const cols: { name: string; s: RenderSettings }[] = PRESET_ORDER.map((p: QualityPreset) => ({ name: PRESET_LABEL[p], s: PRESETS[p] }));
  if (stored) cols.push({ name: 'Your stored', s: stored });

  const show = (k: Key, v: unknown): string => {
    const spec = specFor(k);
    if (!spec) return fmt(v);
    const f = formatSettingValue(spec, v);
    if (spec.kind === 'choice') return `${f} (${fmt(v)})`;
    if (spec.kind === 'range' && spec.unit === 'deg') return `${f} (${Number(v).toFixed(2)} rad)`;
    return f;
  };

  function draw(): void {
    tbody.replaceChildren();
    let group = '';
    for (const k of ordered) {
      const vals = PRESET_ORDER.map((p) => PRESETS[p][k]);
      const varies = vals.some((v) => v !== vals[0]);
      if (onlyDiff && !varies) continue;
      const spec = specFor(k);
      const g = spec?.group ?? 'Other';
      if (g !== group) {
        group = g;
        tbody.append(h('tr', { class: 'dz-group' }, h('th', { colspan: cols.length + 3 }, g)));
      }
      const range = spec?.kind === 'range' ? `${spec.min}..${spec.max}` : spec?.kind === 'choice' ? spec.labels.join(' / ') : spec?.kind === 'toggle' ? 'on / off' : '';
      tbody.append(h('tr', { class: mode === 'rows' && varies ? 'dz-varies' : undefined },
        h('td', {}, ext(githubUrl('src/render/settings.ts', findDecl('src/render/settings.ts', k)), k, 'dz-code'),
          spec ? h('div', { class: 'dz-sub' }, spec.label) : null),
        h('td', { class: 'dz-sub' }, range),
        ...cols.map((c) => {
          const v = c.s[k];
          const diff = mode === 'high' ? v !== PRESETS.high[k] : false;
          return h('td', { class: `dz-val${diff ? ' dz-diff' : ''}${typeof v === 'boolean' ? (v ? ' dz-on' : ' dz-off') : ''}` }, show(k, v));
        }),
        h('td', { class: 'dz-note' }, spec?.hint ?? ''),
      ));
    }
  }

  root.append(
    h('div', { class: 'dz-toolbar' }, modeSel, h('label', { class: 'dz-check', for: 'dz-onlydiff' }, diffBox, ' only fields that differ'),
      h('span', { class: 'dz-count' }, stored
        ? `"Your stored" = localStorage['${SETTINGS_STORAGE_KEY}'] on this origin`
        : `No stored settings in localStorage['${SETTINGS_STORAGE_KEY}'] on this origin`)),
    h('div', { class: 'dz-scroll' }, h('table', { class: 'dz-table dz-presets' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Field'), h('th', {}, 'Range'), ...cols.map((c) => h('th', {}, c.name)), h('th', {}, 'Hint'))),
      tbody)),
  );
  draw();
}
