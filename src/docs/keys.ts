// Controls reference. Key bindings are literals in several UI files, not exported constants, so each row
// carries a pattern that must still match the source; rows that no longer match are flagged.
import { ext, h } from './dom';
import { SOURCES, githubUrl, lineOfMatch } from './source';

interface Binding { keys: string; action: string; path: string; check: RegExp; doc: string }

const B = (keys: string, action: string, path: string, check: RegExp, doc: string): Binding => ({ keys, action, path, check, doc });

/** Power bar entries parsed from main.ts: { id, label, cost: POWER_COST.x, key }. */
function powerBarBindings(): Binding[] {
  const src = SOURCES['src/main.ts'] ?? '';
  const out: Binding[] = [];
  const raise = /raiseKey:\s*'([^']+)'/.exec(src), lower = /lowerKey:\s*'([^']+)'/.exec(src);
  if (raise) out.push(B(raise[1]!, 'Toggle the Raise tool (left click raises a tile, 1 mana); again for the inspect cursor', 'src/main.ts', /raiseKey:/, 'docs/ui/power-bar.md'));
  if (lower) out.push(B(lower[1]!, 'Toggle the Lower tool', 'src/main.ts', /lowerKey:/, 'docs/ui/power-bar.md'));
  for (const m of src.matchAll(/\{\s*id:\s*'(\w+)',\s*label:\s*'([^']+)',\s*cost:\s*POWER_COST\.\w+,\s*key:\s*'([^']+)'\s*\}/g)) {
    out.push(B(m[3]!, `Select ${m[2]} (click again or Esc to deselect)`, 'src/main.ts', new RegExp(`id:\\s*'${m[1]}'`), 'docs/ui/power-bar.md'));
  }
  return out;
}

function bindings(): Binding[] {
  const cam = 'src/ui/camera.ts', cmd = 'src/ui/commandBar.ts', dbg = 'src/ui/debugPanel.ts';
  return [
    B('W A S D / arrows', 'Pan the camera', cam, /KeyW: 'u'/, 'docs/ui/camera.md'),
    B('Middle / right drag', 'Rotate the camera', cam, /e\.button === 1 \|\| e\.button === 2/, 'docs/ui/camera.md'),
    B('Mouse wheel', 'Zoom', cam, /zoomDist\(target\.dist, e\.deltaY/, 'docs/ui/camera.md'),
    B('Left click / drag', 'Apply the terrain tool (repeats while held); cast a selected power; place an armed order banner; nothing with the inspect cursor', 'src/ui/inputLogic.ts', /if \(e\.button !== 0\) return null/, 'docs/ui/input-logic.md'),
    B('Hover (no tool)', 'Inspect a house, walker or bridge', 'src/ui/inspectLogic.ts', /export function inspectTile/, 'docs/ui/inspect-tooltip.md'),
    B('Quick right-click', 'Disarm order, else deselect power / terrain tool', 'src/ui/brush.ts', /if \(dist < 5\) powers\?\.onRightCancel/, 'docs/ui/brush.md'),
    B('Shift or Ctrl + left', 'Opposite terrain tool', 'src/ui/inputLogic.ts', /e\.shiftKey \|\| e\.ctrlKey/, 'docs/ui/input-logic.md'),
    ...powerBarBindings(),
    B('Esc', 'Deselect power and terrain tool / disarm order', 'src/ui/inputLogic.ts', /e\.key === 'Escape'/, 'docs/ui/input-logic.md'),
    B('Q', 'Recall: clear the banner, settle, distant walkers march home for 45 s', cmd, /k === 'q'/, 'docs/sim/orders.md'),
    B('F', 'Arm Expand, then click new land to send pioneers to found a village', cmd, /k === 'f'/, 'docs/sim/orders.md'),
    B('E', 'Arm Defend, then click the map to rally and intercept', cmd, /k === 'e'/, 'docs/sim/orders.md'),
    B('R', 'Arm Attack, then click the map', cmd, /k === 'r'/, 'docs/sim/orders.md'),
    B('X', 'Cancel the selected tool, else the order (same as Recall)', cmd, /k === 'x'/, 'docs/ui/command-bar.md'),
    B('`', 'Toggle the debug panel', dbg, /e\.code === 'Backquote'/, 'docs/ui/debug-panel.md'),
    B('Space', 'Pause / resume', dbg, /e\.code === 'Space'/, 'docs/ui/debug-panel.md'),
    B('.', 'Step one tick while paused', dbg, /e\.key === '\.'/, 'docs/ui/debug-panel.md'),
    B('F2 / G', 'Toggle the visual settings panel', 'src/ui/settingsPanel.ts', /e\.key === 'F2'/, 'docs/ui/settings-panel.md'),
    B('q (preview.html only)', 'Toggle high / low preset', 'src/render/preview.ts', /e\.key === 'q'/, 'docs/render/perf-harness.md'),
  ];
}

export function renderKeys(root: HTMLElement): void {
  const tbody = h('tbody');
  for (const b of bindings()) {
    const line = lineOfMatch(b.path, b.check);
    tbody.append(h('tr', { class: line ? undefined : 'dz-missing' },
      h('td', {}, ...b.keys.split(' / ').flatMap((k, i) => [i ? ' / ' : '', h('kbd', { class: 'gg-kbd' }, k)])),
      h('td', {}, b.action),
      h('td', { class: 'dz-src' }, ext(githubUrl(b.path, line), `${b.path.replace(/^src\//, '')}${line ? `:${line}` : ' (pattern not found)'}`)),
    ));
  }
  root.append(
    h('p', { class: 'dz-sub' }, 'Key bindings are literals in the UI files. Each row is checked against the source; a red row means the code changed and this table needs an update.'),
    h('div', { class: 'dz-scroll' }, h('table', { class: 'dz-table' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Input'), h('th', {}, 'Action'), h('th', {}, 'Defined in'))), tbody)),
    h('p', { class: 'dz-sub' }, 'Keys are ignored while typing in an input and (except camera keys on release) when Ctrl, Meta or Alt is held.'),
  );
}
