// Tiny DOM helpers for the docs page. No framework, so the page stays portable.

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, string | number | boolean | EventListener | undefined>;

/** Create an element: h('a', { href, class: 'x', onclick: fn }, 'text', child). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Element, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function s<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  return el;
}

/** External link that opens in a new tab. */
export function ext(href: string, text: string, cls = ''): HTMLAnchorElement {
  return h('a', { href, target: '_blank', rel: 'noopener', class: cls || undefined }, text);
}

/** Pretty-print a value for tables. */
export function fmt(v: unknown): string {
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)));
  if (Array.isArray(v)) return `[${v.map(fmt).join(', ')}]`;
  if (v && typeof v === 'object') return `{ ${Object.entries(v).map(([k, x]) => `${k}: ${fmt(x)}`).join(', ')} }`;
  if (typeof v === 'string') return v;
  return String(v);
}

/** Seconds -> "1.5 s", "3 min", "9 min 15 s". */
export function fmtSeconds(sec: number): string {
  if (!Number.isFinite(sec)) return '∞';
  if (sec < 60) return `${Number(sec.toPrecision(3))} s`;
  const m = Math.floor(sec / 60);
  const r = Math.round(sec - m * 60);
  if (m >= 60) {
    const hrs = Math.floor(m / 60);
    return `${hrs} h ${m % 60} min`;
  }
  return r === 0 ? `${m} min` : r === 60 ? `${m + 1} min` : `${m} min ${r} s`;
}
