// Shared visual language for all HUD panels: dark teal/navy glass inside a gilded, bevelled,
// chamfered frame with corner flourishes. Injected once and reference-counted so every widget
// can be created and disposed independently.

/**
 * Size unit. 1px at 900px viewport height, scales up to 1.7px (2560x1440 is 1.6px), down to 0.8px.
 * Every HUD dimension is `calc(N * var(--u))` so the whole UI keeps its proportions across resolutions.
 */
export const UNIT = 'clamp(0.8px, calc(100vh / 900), 1.7px)';

export const FONT = `"Avenir Next", "Segoe UI Variable Text", "Segoe UI", "Trebuchet MS", system-ui, -apple-system, sans-serif`;

export const COLORS = {
  gold: '#e6c06a',
  goldLight: '#fff0b8',
  goldDark: '#6e4a16',
  text: '#eef2f5',
  textDim: '#b9c6cf',
  blue: '#4aa8ff',
  blueDeep: '#1d5fb8',
  red: '#ff5a4e',
  redDeep: '#a8231c',
  danger: '#ff8a80',
} as const;

const THEME_CSS = `
.gg-ui{--u:${UNIT};font-family:${FONT};color:${COLORS.text};-webkit-font-smoothing:antialiased;user-select:none;-webkit-user-select:none}
.gg-ui *{box-sizing:border-box}
/* Panel: wrapper carries the drop shadow, .gg-frame draws gold bevel + glass with chamfered corners. */
.gg-panel{position:relative;--c:calc(10 * var(--u));border-radius:calc(6 * var(--u));box-shadow:0 calc(6 * var(--u)) calc(22 * var(--u)) rgba(0,0,0,.45),0 0 calc(2 * var(--u)) rgba(0,0,0,.6)}
.gg-frame,.gg-frame::before,.gg-frame::after{position:absolute;clip-path:polygon(var(--c) 0,calc(100% - var(--c)) 0,100% var(--c),100% calc(100% - var(--c)),calc(100% - var(--c)) 100%,var(--c) 100%,0 calc(100% - var(--c)),0 var(--c))}
.gg-frame{inset:0;pointer-events:none;background:linear-gradient(180deg,#fff3c4 0%,#e9c46e 14%,#a77a2c 42%,#5d3d10 58%,#c99a45 80%,#f1d68d 100%)}
/* Dark groove inside the gold, then a thin inner gilt line, then the glass. */
.gg-frame::before{content:"";inset:calc(2 * var(--u));--c:calc(9 * var(--u));background:linear-gradient(180deg,#2a1a06,#100a03)}
.gg-frame::after{content:"";inset:calc(3 * var(--u));--c:calc(8.5 * var(--u));
  background:
    radial-gradient(120% 70% at 50% -10%,rgba(120,220,230,.16),transparent 60%),
    linear-gradient(180deg,rgba(255,255,255,.06),transparent 30%),
    linear-gradient(180deg,rgba(16,48,60,.92) 0%,rgba(10,30,44,.94) 45%,rgba(6,16,30,.96) 100%);
  box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(240,205,120,.35)}
.gg-panel>.gg-body{position:relative;z-index:1}
.gg-orn{position:absolute;width:calc(30 * var(--u));height:calc(30 * var(--u));pointer-events:none;z-index:2;overflow:visible}
.gg-orn.tl{left:calc(-6 * var(--u));top:calc(-6 * var(--u))}
.gg-orn.tr{right:calc(-6 * var(--u));top:calc(-6 * var(--u));transform:scaleX(-1)}
.gg-orn.bl{left:calc(-6 * var(--u));bottom:calc(-6 * var(--u));transform:scaleY(-1)}
.gg-orn.br{right:calc(-6 * var(--u));bottom:calc(-6 * var(--u));transform:scale(-1,-1)}
.gg-tip{position:absolute;z-index:20;pointer-events:none;min-width:calc(150 * var(--u));max-width:calc(240 * var(--u));padding:calc(8 * var(--u)) calc(11 * var(--u));border-radius:calc(5 * var(--u));
  background:linear-gradient(180deg,rgba(14,40,52,.97),rgba(6,16,28,.98));border:calc(1 * var(--u)) solid #c99a45;box-shadow:0 calc(4 * var(--u)) calc(16 * var(--u)) rgba(0,0,0,.5),inset 0 0 0 calc(1 * var(--u)) rgba(0,0,0,.6);
  font-size:calc(12 * var(--u));line-height:1.35;color:${COLORS.text};opacity:0;transform:translateY(calc(4 * var(--u)));transition:opacity .12s,transform .12s}
.gg-tip.on{opacity:1;transform:none}
.gg-tip b{display:block;font-size:calc(13.5 * var(--u));color:${COLORS.goldLight};letter-spacing:.02em;margin-bottom:calc(2 * var(--u))}
.gg-tip .gg-tip-meta{display:flex;gap:calc(10 * var(--u));margin-top:calc(5 * var(--u));color:${COLORS.textDim};font-size:calc(11 * var(--u))}
.gg-tip .gg-tip-meta .poor{color:${COLORS.danger}}
.gg-tip .gg-tip-lock{color:#ffd27a;font-weight:600}
.gg-kbd{display:inline-flex;align-items:center;justify-content:center;min-width:calc(16 * var(--u));height:calc(16 * var(--u));padding:0 calc(4 * var(--u));border-radius:calc(3 * var(--u));
  font:700 calc(10 * var(--u))/1 ${FONT};color:#ffe9b0;background:linear-gradient(180deg,#24343c,#0c1418);border:calc(1 * var(--u)) solid #a8813a;box-shadow:0 calc(1 * var(--u)) 0 rgba(0,0,0,.6)}
`;

/** Gold scroll-and-gem corner piece (top-left orientation; mirrored with CSS for the others). */
export const ORNAMENT_SVG = `<svg class="gg-orn" viewBox="0 0 40 40" aria-hidden="true">
<g fill="none" stroke-linecap="round" stroke-linejoin="round">
<path d="M4 34V12l8-8h22" stroke="#1a1004" stroke-width="5"/>
<path d="M4 34V12l8-8h22" stroke="#c99a45" stroke-width="3"/>
<path d="M4.6 33V12.3l7.7-7.7H33" stroke="#fff0b8" stroke-width="1"/>
<path d="M34 4c4 0 5.5 3 4 5.2-1.3 1.8-4 1-3.6-1" stroke="#1a1004" stroke-width="3.6"/>
<path d="M34 4c4 0 5.5 3 4 5.2-1.3 1.8-4 1-3.6-1" stroke="#e6c06a" stroke-width="2"/>
<path d="M4 34c0 4 3 5.5 5.2 4 1.8-1.3 1-4-1-3.6" stroke="#1a1004" stroke-width="3.6"/>
<path d="M4 34c0 4 3 5.5 5.2 4 1.8-1.3 1-4-1-3.6" stroke="#e6c06a" stroke-width="2"/>
<path d="M10 24V14l4-4h10" stroke="#1a1004" stroke-width="3"/>
<path d="M10 24V14l4-4h10" stroke="#b3843a" stroke-width="1.6"/>
</g>
<path d="M12 3.5l5 5-5 5-5-5z" fill="#1a1004"/>
<path d="M12 5l3.5 3.5L12 12 8.5 8.5z" fill="url(#gg-gem)" stroke="#f3d488" stroke-width=".8"/>
<circle cx="11" cy="7.6" r=".9" fill="#fff" opacity=".85"/>
</svg>`;

/** Gradients shared by every inline SVG (icons, crest, orb). objectBoundingBox units, so fills only. */
const DEFS = `<svg width="0" height="0" style="position:absolute;width:0;height:0" aria-hidden="true" focusable="false"><defs>
<linearGradient id="gg-gold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3c4"/><stop offset=".35" stop-color="#e6c06a"/><stop offset=".7" stop-color="#9a6c24"/><stop offset="1" stop-color="#e2b65e"/></linearGradient>
<radialGradient id="gg-gem" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#d9fbff"/><stop offset=".35" stop-color="#4fd6ee"/><stop offset="1" stop-color="#0b4f78"/></radialGradient>
<linearGradient id="gg-green" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d8ffb0"/><stop offset=".45" stop-color="#5fd24a"/><stop offset="1" stop-color="#1d7a2a"/></linearGradient>
<linearGradient id="gg-blue" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d4f1ff"/><stop offset=".45" stop-color="#4aaeff"/><stop offset="1" stop-color="#1450a8"/></linearGradient>
<linearGradient id="gg-red" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd2c4"/><stop offset=".45" stop-color="#ff6a4a"/><stop offset="1" stop-color="#9c1d12"/></linearGradient>
<linearGradient id="gg-earth" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c58c55"/><stop offset="1" stop-color="#5e3517"/></linearGradient>
<linearGradient id="gg-grass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a9e06a"/><stop offset="1" stop-color="#4c9a2c"/></linearGradient>
<linearGradient id="gg-lava" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff2a0"/><stop offset=".4" stop-color="#ffaa2a"/><stop offset="1" stop-color="#d1361a"/></linearGradient>
<linearGradient id="gg-rock" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9c7a62"/><stop offset="1" stop-color="#4a3326"/></linearGradient>
<linearGradient id="gg-steel" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#f4f7fa"/><stop offset=".5" stop-color="#a9b4bf"/><stop offset="1" stop-color="#56616c"/></linearGradient>
<linearGradient id="gg-water" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bff4ff"/><stop offset=".5" stop-color="#36b6ee"/><stop offset="1" stop-color="#0d5aa6"/></linearGradient>
<linearGradient id="gg-swamp" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7cae3c"/><stop offset="1" stop-color="#2f4d16"/></linearGradient>
<radialGradient id="gg-mana" cx=".4" cy=".35" r=".75"><stop offset="0" stop-color="#e8fbff"/><stop offset=".4" stop-color="#53c8ff"/><stop offset="1" stop-color="#0a4c9c"/></radialGradient>
<linearGradient id="gg-shield" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6d0"/><stop offset=".5" stop-color="#e3bc63"/><stop offset="1" stop-color="#8a5c1c"/></linearGradient>
</defs></svg>`;

let refs = 0;
let styleEl: HTMLStyleElement | null = null;
let defsEl: HTMLDivElement | null = null;

/** Inject the shared CSS and SVG gradients (once). Pair every call with `releaseTheme()`. */
export function acquireTheme(): void {
  refs++;
  if (refs > 1) return;
  styleEl = document.createElement('style');
  styleEl.dataset.gg = 'theme';
  styleEl.textContent = THEME_CSS;
  defsEl = document.createElement('div');
  defsEl.innerHTML = DEFS;
  document.head.append(styleEl);
  document.body.append(defsEl);
}

export function releaseTheme(): void {
  if (refs === 0) return;
  refs--;
  if (refs > 0) return;
  styleEl?.remove();
  defsEl?.remove();
  styleEl = null;
  defsEl = null;
}

/** Inject a widget's own stylesheet; returns the element so dispose() can remove it. */
export function injectCss(css: string): HTMLStyleElement {
  const s = document.createElement('style');
  s.textContent = css;
  document.head.append(s);
  return s;
}

/** Build an ornate panel: wrapper > frame + 4 ornaments + body. Content goes into `body`. */
export function createPanel(className: string, corners = true): { root: HTMLDivElement; body: HTMLDivElement } {
  const root = document.createElement('div');
  root.className = `gg-ui gg-panel ${className}`;
  const frame = document.createElement('div');
  frame.className = 'gg-frame';
  const body = document.createElement('div');
  body.className = 'gg-body';
  root.append(frame);
  if (corners) {
    for (const c of ['tl', 'tr', 'bl', 'br']) {
      const t = document.createElement('template');
      t.innerHTML = ORNAMENT_SVG;
      const svg = t.content.firstElementChild as SVGElement;
      svg.classList.add(c);
      root.append(svg);
    }
  }
  root.append(body);
  return { root, body };
}

/** Parse an SVG string into an element. */
export function svgEl(markup: string): SVGSVGElement {
  const t = document.createElement('template');
  t.innerHTML = markup.trim();
  return t.content.firstElementChild as SVGSVGElement;
}
