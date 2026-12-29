// Custom gold pointer cursors (inline SVG data URIs). No three.js.

export type CursorKind = 'pointer' | 'power' | 'lower';

const ARROW = 'M3 2L3 25L9 19.5L13.2 29L17.6 27L13.5 17.8L21.5 17.8Z';

function svg(kind: CursorKind): string {
  const gem = kind === 'power' ? '#7fe8ff' : kind === 'lower' ? '#ffb45a' : '#fff6d0';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="34" viewBox="0 0 34 34">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6cf"/><stop offset=".35" stop-color="#f1cc6c"/><stop offset=".75" stop-color="#b07a26"/><stop offset="1" stop-color="#7a4f12"/></linearGradient>
<radialGradient id="s" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff" stop-opacity=".95"/><stop offset=".4" stop-color="${gem}" stop-opacity=".6"/><stop offset="1" stop-color="${gem}" stop-opacity="0"/></radialGradient>
</defs>
<circle cx="4" cy="3" r="5.5" fill="url(#s)"/>
<path d="${ARROW}" fill="#1a1004" stroke="#1a1004" stroke-width="3.2" stroke-linejoin="round" transform="translate(1 1.2)" opacity=".45"/>
<path d="${ARROW}" fill="url(#g)" stroke="#2a1806" stroke-width="1.6" stroke-linejoin="round"/>
<path d="M5 6.5L5 20.5L8.6 17.2" fill="none" stroke="#fffbe8" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" opacity=".9"/>
<path d="M4 -1v8M0 3h8" stroke="#fff" stroke-width="1" stroke-linecap="round" opacity=".9" transform="translate(0 0)"/>
</svg>`;
}

/** CSS `cursor` value for a gold pointer. Hotspot is the arrow tip. */
export function godCursorCss(kind: CursorKind = 'pointer'): string {
  return `url("data:image/svg+xml,${encodeURIComponent(svg(kind))}") 3 2, auto`;
}

export interface GodCursor {
  set(kind: CursorKind): void;
  dispose(): void;
}

/** Apply the gold cursor to `el` (usually the canvas). dispose() restores the previous cursor. */
export function applyGodCursor(el: HTMLElement, kind: CursorKind = 'pointer'): GodCursor {
  const prev = el.style.cursor;
  let cur: CursorKind | null = null;
  const set = (k: CursorKind): void => {
    if (k === cur) return;
    cur = k;
    el.style.cursor = godCursorCss(k);
  };
  set(kind);
  return {
    set,
    dispose() { el.style.cursor = prev; },
  };
}
