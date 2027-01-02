// Hand-made inline SVG icons, 64x64 viewBox. Fills use the shared gradients from theme.ts (#gg-*).
// Every shape gets a dark outline (stroke + paint-order) so it reads on any plate colour.

const O = 'stroke="#0b0f12" stroke-width="2.2" stroke-linejoin="round" paint-order="stroke"';

const svg = (body: string): string =>
  `<svg viewBox="0 0 64 64" class="gg-ico" aria-hidden="true" focusable="false">${body}</svg>`;

/** Small isometric terrain slab: grass top, earth side. */
const slab = (y: number): string => `
<path d="M10 ${y}l22-8 22 8-22 8z" fill="url(#gg-grass)" ${O}/>
<path d="M10 ${y}v6l22 8v-6zM54 ${y}v6l-22 8v-6z" fill="url(#gg-earth)" ${O}/>
<path d="M14 ${y + 0.5}l18 6.5 18-6.5" fill="none" stroke="#d7f7a0" stroke-width="1" opacity=".7"/>`;

export const ICONS: Record<string, string> = {
  raise: svg(`${slab(46)}
<path d="M32 5l18 19H39v18H25V24H14z" fill="url(#gg-green)" ${O}/>
<path d="M32 9.5L44.5 22H37v17" fill="none" stroke="#f0ffd8" stroke-width="1.6" stroke-linecap="round" opacity=".8"/>`),

  lower: svg(`${slab(46)}
<path d="M25 4h14v17h11L32 40 14 21h11z" fill="url(#gg-blue)" ${O}/>
<path d="M27 6.5v16.5h-7" fill="none" stroke="#eaf8ff" stroke-width="1.6" stroke-linecap="round" opacity=".85"/>`),

  swamp: svg(`
<ellipse cx="32" cy="46" rx="25" ry="10" fill="url(#gg-swamp)" ${O}/>
<ellipse cx="30" cy="45" rx="15" ry="5" fill="#5a8a2a" opacity=".85"/>
<path d="M18 46c3-10 2-20-2-28M26 44c0-9 2-18 6-26M40 45c-1-8 1-16 6-23M47 46c1-6 3-11 7-14" fill="none" stroke="#0b0f12" stroke-width="4.4" stroke-linecap="round"/>
<path d="M18 46c3-10 2-20-2-28M26 44c0-9 2-18 6-26M40 45c-1-8 1-16 6-23M47 46c1-6 3-11 7-14" fill="none" stroke="#a7e05a" stroke-width="2.2" stroke-linecap="round"/>
<ellipse cx="16" cy="17" rx="2.6" ry="6" fill="#8a5a2a" ${O}/>
<ellipse cx="32" cy="17" rx="2.6" ry="6" fill="#8a5a2a" ${O}/>
<circle cx="36" cy="40" r="3" fill="#c9f07e" ${O}/><circle cx="24" cy="38" r="2" fill="#c9f07e" ${O}/><circle cx="44" cy="36" r="1.6" fill="#e2ffa8"/>`),

  earthquake: svg(`
<path d="M6 30l16-6 4 30-20-4z" fill="url(#gg-rock)" ${O}/>
<path d="M6 30l16-6 6 3-14 6z" fill="#c89b6a" ${O}/>
<path d="M30 22l26-4 2 30-24 8z" fill="url(#gg-rock)" ${O}/>
<path d="M30 22l26-4 2 5-25 5z" fill="#c89b6a" ${O}/>
<path d="M27 25l5 7-4 6 5 6-3 8" fill="none" stroke="#0b0f12" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M27 25l5 7-4 6 5 6-3 8" fill="none" stroke="url(#gg-lava)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
<path d="M40 30l4 5-3 4M14 38l3 3" fill="none" stroke="#2a1a10" stroke-width="1.6" stroke-linecap="round"/>
<path d="M10 14l4 4M20 8l1 5M50 9l-3 4" stroke="#ffe9b0" stroke-width="2.2" stroke-linecap="round"/>`),

  tsunami: svg(`
<path d="M40 58l5-9h15v9z" fill="url(#gg-earth)" ${O}/>
<path d="M45 49l2-3h13v3z" fill="url(#gg-grass)" ${O}/>
<path d="M50 46v-5l3.5-3 3.5 3v5z" fill="#c8553d" ${O}/>
<path d="M4 58V42C4 24 17 9 35 8c12-1 21 6 22 15 1 6-4 11-10 10-5-1-7-5-5-9 2 2 6 1 6-3-1-5-7-8-14-7-11 2-18 13-16 27l2 17z" fill="url(#gg-water)" ${O}/>
<path d="M10 46c-1-15 9-28 24-31" fill="none" stroke="#e6fbff" stroke-width="2.2" stroke-linecap="round" opacity=".9"/>
<path d="M24 58c2-4 5-6 9-6s6 2 9 6" fill="#f4feff" ${O}/>
<circle cx="51" cy="28" r="2.4" fill="#f4feff" ${O}/><circle cx="57" cy="32" r="1.8" fill="#f4feff" ${O}/>
<circle cx="46" cy="33" r="1.5" fill="#f4feff"/><circle cx="55" cy="38" r="1.3" fill="#f4feff"/>`),

  volcano: svg(`
<path d="M30 14c-4-4-2-10 4-10 2-4 9-3 9 2 5 0 6 7 1 8z" fill="#8a8f96" ${O}/>
<path d="M4 56l18-30h20l18 30z" fill="url(#gg-rock)" ${O}/>
<path d="M22 26c3 2 6 2 9 0 3 2 7 2 11 0l-3 6c-2-1-4-1-6 1l-2 8-3-8c-3-1-5-1-8 0z" fill="url(#gg-lava)" ${O}/>
<path d="M29 40l-6 16M34 34l4 22" stroke="#ff8a2a" stroke-width="2.4" stroke-linecap="round"/>`),

  knight: svg(`
<path d="M20 8h4v48h-4z" fill="url(#gg-steel)" ${O}/>
<path d="M24 10h28l-6 9 6 9H24z" fill="#e8ecef" ${O}/>
<path d="M36 13v12M31 19h10" stroke="#5a6773" stroke-width="3" stroke-linecap="round"/>
<circle cx="22" cy="7" r="3.5" fill="url(#gg-gold)" ${O}/>
<path d="M14 56h16" stroke="#0b0f12" stroke-width="4" stroke-linecap="round"/>`),

  armageddon: svg(`
<path d="M14 30c-6 0-8-8-2-11 0-8 9-11 14-7 4-6 14-6 17 0 7-3 13 3 10 10 5 3 3 10-3 10H14z" fill="url(#gg-lava)" ${O}/>
<path d="M26 32h12l3 16H23z" fill="#e2582a" ${O}/>
<path d="M8 56c4-6 12-9 24-9s20 3 24 9z" fill="#ff7a3a" ${O}/>
<path d="M20 20c2-3 5-4 8-3M36 15c3-1 6 0 8 3" fill="none" stroke="#fff6c8" stroke-width="2" stroke-linecap="round"/>`),

  mana: svg(`
<path d="M32 6C24 20 16 28 16 39a16 16 0 0032 0C48 28 40 20 32 6z" fill="url(#gg-mana)" ${O}/>
<path d="M24 38c0-6 3-11 7-16" fill="none" stroke="#f1fdff" stroke-width="2.6" stroke-linecap="round" opacity=".9"/>`),

  lock: `<svg viewBox="0 0 24 24" class="gg-lock" aria-hidden="true" focusable="false">
<path d="M7 11V8a5 5 0 0110 0v3" fill="none" stroke="#0b0f12" stroke-width="4.4"/>
<path d="M7 11V8a5 5 0 0110 0v3" fill="none" stroke="#e6c06a" stroke-width="2.2"/>
<rect x="4.5" y="10.5" width="15" height="11" rx="2" fill="url(#gg-gold)" stroke="#0b0f12" stroke-width="1.4"/>
<path d="M12 14.5v3" stroke="#3a2608" stroke-width="2" stroke-linecap="round"/></svg>`,

  person: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
<circle cx="12" cy="7" r="4.2" fill="currentColor" stroke="#0b0f12" stroke-width="1.2"/>
<path d="M4 22c0-5.5 3.6-9 8-9s8 3.5 8 9z" fill="currentColor" stroke="#0b0f12" stroke-width="1.2"/></svg>`,

  drop: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
<path d="M12 2.5C9 8 6 11 6 15a6 6 0 0012 0c0-4-3-7-6-12.5z" fill="currentColor" stroke="#0b0f12" stroke-width="1.2"/>
<path d="M9.2 15c0-2 1-3.8 2.4-5.5" fill="none" stroke="#fff" stroke-width="1.3" stroke-linecap="round" opacity=".7"/></svg>`,

  house: `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
<path d="M3 11l9-7 9 7v1.5h-2V21H5v-8.5H3z" fill="currentColor" stroke="#0b0f12" stroke-width="1.2" stroke-linejoin="round"/>
<path d="M10 21v-5h4v5" fill="#0b0f12" opacity=".55"/></svg>`,
};

/** Plate (button background) colour per icon. Locked and unknown ids fall back to slate. */
export const PLATES: Record<string, string> = {
  raise: '#2f7a3a',
  lower: '#235c9c',
  swamp: '#3d6a22',
  earthquake: '#7a4a26',
  tsunami: '#1a6a86',
  volcano: '#7a3a1e',
  knight: '#4a5560',
  armageddon: '#8a2418',
};

export function iconSvg(id: string): string {
  return ICONS[id] ?? ICONS.mana!;
}
