import indexHtml from '../index.html?raw';
import { describe, expect, it } from 'vitest';
import {
  LOAD_STAGES, LOAD_TIPS, LOADING_CSS, LOADING_MARKUP, createLoadTracker, describeBootError,
  overallProgress, tipHtml, tipIndex, type LoadStage,
} from '../src/ui/loadingScreen';

const STAGES: LoadStage[] = [
  { id: 'a', label: 'A', weight: 1 },
  { id: 'b', label: 'B', weight: 3 },
  { id: 'c', label: 'C', weight: 0 },
  { id: 'd', label: 'D', weight: 4 },
];

describe('overallProgress', () => {
  it('weights stages and interpolates inside the current one', () => {
    expect(overallProgress(STAGES, 0, 0)).toBe(0);
    expect(overallProgress(STAGES, 0, 1)).toBeCloseTo(1 / 8);
    expect(overallProgress(STAGES, 1, 0.5)).toBeCloseTo(2.5 / 8);
    expect(overallProgress(STAGES, 3, 0)).toBeCloseTo(4 / 8);
    expect(overallProgress(STAGES, 3, 1)).toBe(1);
    expect(overallProgress(STAGES, 4, 0)).toBe(1);
  });
  it('clamps bad input', () => {
    expect(overallProgress(STAGES, -1, 0.5)).toBe(0);
    expect(overallProgress(STAGES, 1, 7)).toBeCloseTo(4 / 8);
    expect(overallProgress(STAGES, 1, -2)).toBeCloseTo(1 / 8);
    expect(overallProgress(STAGES, 1, Number.NaN)).toBeCloseTo(1 / 8);
    expect(overallProgress([], 0, 0)).toBe(0);
  });
});

describe('createLoadTracker', () => {
  it('is monotonic, records timings and finishes at 1', () => {
    let t = 0;
    const tr = createLoadTracker(STAGES, () => t);
    expect(tr.progress()).toBe(0);
    expect(tr.index()).toBe(-1);
    tr.begin('a');
    t = 10;
    tr.sub(0.5);
    const p1 = tr.progress();
    tr.sub(0.2); // never backwards
    expect(tr.progress()).toBe(p1);
    tr.begin('b');
    t = 40;
    tr.begin('d'); // skipping c is allowed
    expect(tr.index()).toBe(3);
    t = 45;
    tr.finish();
    expect(tr.progress()).toBe(1);
    expect(tr.timings()).toEqual([{ id: 'a', ms: 10 }, { id: 'b', ms: 30 }, { id: 'd', ms: 5 }]);
  });
  it('rejects unknown and repeated stages', () => {
    const tr = createLoadTracker(STAGES, () => 0);
    expect(() => tr.begin('zz')).toThrow(/Unknown/);
    tr.begin('b');
    expect(() => tr.begin('a')).toThrow(/already/);
    expect(() => tr.begin('b')).toThrow(/already/);
  });
  it('progress across the real stage list only grows', () => {
    const tr = createLoadTracker(LOAD_STAGES, () => 0);
    let last = 0;
    for (const s of LOAD_STAGES) {
      tr.begin(s.id);
      for (const f of [0, 0.3, 1]) {
        tr.sub(f);
        expect(tr.progress()).toBeGreaterThanOrEqual(last);
        last = tr.progress();
      }
    }
    tr.finish();
    expect(tr.progress()).toBe(1);
  });
});

describe('tips', () => {
  it('cycles by period', () => {
    expect(tipIndex(0, 1000, 3)).toBe(0);
    expect(tipIndex(999, 1000, 3)).toBe(0);
    expect(tipIndex(1000, 1000, 3)).toBe(1);
    expect(tipIndex(3500, 1000, 3)).toBe(0);
    expect(tipIndex(5, 0, 3)).toBe(0);
    expect(tipIndex(5, 1000, 0)).toBe(-1);
  });
  it('renders key caps and escapes HTML', () => {
    expect(tipHtml('Press [[1]] <b>&')).toBe('Press <span class="ggl-kbd">1</span> &lt;b&gt;&amp;');
    expect(tipHtml('[[`]] and [[F2]]')).toBe('<span class="ggl-kbd">`</span> and <span class="ggl-kbd">F2</span>');
  });
  it('mention every control the brief lists', () => {
    const all = LOAD_TIPS.join(' ');
    for (const k of ['1', '2', '3', '4', '5', 'Q', 'E', 'R', 'X', 'F2', '`']) expect(all).toContain(`[[${k}]]`);
  });
});

describe('describeBootError', () => {
  it('adds the WebGPU/WebGL2 hint for renderer failures', () => {
    const e = describeBootError(new Error('No adapter'), 'renderer');
    expect(e.hint).toContain('WebGPU/WebGL2 not available');
    expect(e.message).toBe('No adapter');
    expect(describeBootError('WebGL2 context lost', 'land').hint).toContain('WebGPU/WebGL2');
  });
  it('uses a generic hint for other failures', () => {
    const e = describeBootError(new TypeError('x is undefined'), 'land');
    expect(e.hint).not.toContain('WebGPU');
    expect(e.message).toBe('x is undefined');
    expect(describeBootError(undefined, null).message).toBe('undefined');
    expect(describeBootError(new Error(''), null).message).toBe('Unknown error');
  });
});

// index.html carries a verbatim copy of the CSS and markup so the screen paints before JS loads.
// Regenerate with: GGL_WRITE=1 pnpm vitest run tests/loadingScreen.test.ts
describe('index.html inline loading screen', () => {
  const CSS_RE = /(<style id="ggl-css">)([\s\S]*?)(<\/style>)/;
  const MARK_RE = /(<!-- ggl:begin -->)([\s\S]*?)(<!-- ggl:end -->)/;
  const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env;
  it.runIf(Boolean(env?.GGL_WRITE))('regenerates the inline copy', async () => {
    const fsName = 'node:fs';
    const fs = (await import(/* @vite-ignore */ fsName)) as { writeFileSync(p: URL, d: string): void };
    const next = indexHtml
      .replace(CSS_RE, (_m: string, a: string, _b: string, c: string) => `${a}${LOADING_CSS}${c}`)
      .replace(MARK_RE, (_m: string, a: string, _b: string, c: string) => `${a}\n${LOADING_MARKUP}\n${c}`);
    fs.writeFileSync(new URL('../index.html', import.meta.url), next);
  });
  const html = indexHtml;
  it('inline CSS matches LOADING_CSS', () => {
    expect(html.match(CSS_RE)?.[2]?.trim()).toBe(LOADING_CSS.trim());
  });
  it('inline markup matches LOADING_MARKUP', () => {
    expect(html.match(MARK_RE)?.[2]?.trim()).toBe(LOADING_MARKUP.trim());
  });
  it('the overlay comes before the module script', () => {
    expect(html.indexOf('id="gg-loading"')).toBeGreaterThan(0);
    expect(html.indexOf('id="gg-loading"')).toBeLessThan(html.indexOf('<script type="module"'));
  });
});
