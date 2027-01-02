#!/usr/bin/env node
// Generates docs/roadmap-effort-map-{light,dark}.svg from the open issue backlog estimates.
// Usage: node scripts/roadmap-svg.mjs
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const CATEGORIES = {
  gfx:      { label: 'Graphics (#78)',    light: '#2563eb', dark: '#60a5fa' },
  gameplay: { label: 'Gameplay & Powers', light: '#7c3aed', dark: '#c084fc' },
  ux:       { label: 'Bugs & UX',         light: '#059669', dark: '#34d399' },
  map:      { label: 'Map & Hydrology',   light: '#0891b2', dark: '#22d3ee' },
  debt:     { label: 'Tech-Debt & Perf',  light: '#d97706', dark: '#fbbf24' },
  decision: { label: 'Design / Blocked',  light: '#e11d48', dark: '#fb7185' },
};

// minK / maxK = estimated token budget (thousands), including investigation, passes, verification & review.
// impact = 1..10 combined player & visual end-goal value.
const ISSUES = [
  // Decisions & Blockers
  { n: 143, short: 'Roofs',      cat: 'decision', tier: 'Fast', minK: 15,  maxK: 35,   impact: 8.5, highlight: true },
  { n: 142, short: 'CI scope',   cat: 'decision', tier: 'Fast', minK: 5,   maxK: 15,   impact: 5.5 },
  { n: 25,  short: 'Title',      cat: 'decision', tier: 'Fast', minK: 15,  maxK: 30,   impact: 2.5 },
  { n: 65,  short: 'Rival AI',   cat: 'decision', tier: 'Mid',  minK: 40,  maxK: 80,   impact: 6.2 },
  { n: 136, short: 'Castles',    cat: 'decision', tier: 'Mid',  minK: 50,  maxK: 100,  impact: 6.4 },

  // Bugs & UX
  { n: 135, short: 'Paused mana', cat: 'ux',      tier: 'Mid',  minK: 50,  maxK: 95,   impact: 8.0, highlight: true },
  { n: 85,  short: 'Look tints',  cat: 'ux',      tier: 'Mid',  minK: 75,  maxK: 140,  impact: 8.2, highlight: true },
  { n: 96,  short: 'Camera UX',   cat: 'ux',      tier: 'Mid',  minK: 85,  maxK: 160,  impact: 7.8, highlight: true },
  { n: 72,  short: 'Tutorial',    cat: 'ux',      tier: 'Mid',  minK: 180, maxK: 340,  impact: 6.2 },

  // Tech-Debt & Perf
  { n: 20,  short: 'Dead code',   cat: 'debt',    tier: 'Fast', minK: 25,  maxK: 50,   impact: 4.0 },
  { n: 15,  short: 'CSM guard',   cat: 'debt',    tier: 'Mid',  minK: 35,  maxK: 65,   impact: 3.8 },
  { n: 16,  short: 'Walker VBO',  cat: 'debt',    tier: 'Mid',  minK: 65,  maxK: 120,  impact: 5.8 },
  { n: 24,  short: 'JS chunk',    cat: 'debt',    tier: 'Mid',  minK: 60,  maxK: 120,  impact: 3.5 },
  { n: 8,   short: 'WebGL2 boot', cat: 'debt',    tier: 'Mid',  minK: 70,  maxK: 130,  impact: 4.2 },
  { n: 18,  short: 'Perf bench',  cat: 'debt',    tier: 'Mid',  minK: 85,  maxK: 150,  impact: 5.5 },
  { n: 9,   short: 'Load block',  cat: 'debt',    tier: 'Mid',  minK: 120, maxK: 220,  impact: 5.2 },
  { n: 10,  short: 'WorldState',  cat: 'debt',    tier: 'Mid',  minK: 130, maxK: 240,  impact: 6.0 },
  { n: 14,  short: 'Anim shadow', cat: 'debt',    tier: 'Top',  minK: 160, maxK: 280,  impact: 4.8 },

  // Graphics (#78)
  { n: 102, short: 'Lighting',    cat: 'gfx',     tier: 'Top',  minK: 300, maxK: 550,  impact: 9.6, highlight: true },
  { n: 89,  short: 'Grass scale', cat: 'gfx',     tier: 'Top',  minK: 220, maxK: 400,  impact: 8.7, highlight: true },
  { n: 90,  short: 'Terrain tex', cat: 'gfx',     tier: 'Top',  minK: 320, maxK: 580,  impact: 8.8, highlight: true },
  { n: 137, short: 'Wave wall',   cat: 'gfx',     tier: 'Top',  minK: 180, maxK: 320,  impact: 7.2 },
  { n: 138, short: 'Crest spray', cat: 'gfx',     tier: 'Top',  minK: 150, maxK: 260,  impact: 6.6 },
  { n: 22,  short: 'Surf & rocks',cat: 'gfx',     tier: 'Top',  minK: 450, maxK: 780,  impact: 8.9, highlight: true },
  { n: 139, short: 'Crops/units', cat: 'gfx',     tier: 'Top',  minK: 450, maxK: 750,  impact: 8.3 },
  { n: 91,  short: 'Footpaths',   cat: 'gfx',     tier: 'Top',  minK: 450, maxK: 820,  impact: 8.7 },
  { n: 106, short: 'Stairs',      cat: 'gfx',     tier: 'Top',  minK: 300, maxK: 550,  impact: 7.7 },
  { n: 127, short: 'Water W4',    cat: 'gfx',     tier: 'Top',  minK: 420, maxK: 720,  impact: 7.8 },
  { n: 131, short: 'Water W5',    cat: 'gfx',     tier: 'Top',  minK: 450, maxK: 800,  impact: 7.6 },
  { n: 46,  short: 'Day/Night',   cat: 'gfx',     tier: 'Top',  minK: 600, maxK: 1100, impact: 7.4 },

  // Map & Hydrology
  { n: 64,  short: 'Lake pits',   cat: 'map',     tier: 'Top',  minK: 180, maxK: 320,  impact: 7.9, highlight: true },
  { n: 5,   short: 'Great rivers',cat: 'map',     tier: 'Top',  minK: 360, maxK: 650,  impact: 7.7 },
  { n: 45,  short: 'Heavy Rain',  cat: 'map',     tier: 'Top',  minK: 550, maxK: 1000, impact: 7.6 },

  // Gameplay & Powers
  { n: 66,  short: 'Difficulty',  cat: 'gameplay',tier: 'Mid',  minK: 110, maxK: 190,  impact: 8.1, highlight: true },
  { n: 67,  short: 'Volcano',     cat: 'gameplay',tier: 'Top',  minK: 450, maxK: 820,  impact: 9.1, highlight: true },
  { n: 68,  short: 'Knight',      cat: 'gameplay',tier: 'Top',  minK: 450, maxK: 820,  impact: 9.0, highlight: true },
  { n: 69,  short: 'Armageddon',  cat: 'gameplay',tier: 'Mid',  minK: 300, maxK: 550,  impact: 8.0 },
  { n: 70,  short: 'Leader',      cat: 'gameplay',tier: 'Top',  minK: 420, maxK: 760,  impact: 8.1 },
  { n: 74,  short: 'Save/Replay', cat: 'gameplay',tier: 'Mid',  minK: 350, maxK: 650,  impact: 8.0 },
  { n: 71,  short: 'Audio',       cat: 'gameplay',tier: 'Mid',  minK: 500, maxK: 950,  impact: 8.6, highlight: true },
  { n: 49,  short: 'Walls/Towns', cat: 'gameplay',tier: 'Top',  minK: 900, maxK: 1600, impact: 9.5, highlight: true },
  { n: 50,  short: 'Landmarks',   cat: 'gameplay',tier: 'Top',  minK: 800, maxK: 1500, impact: 7.5 },
];

const THEMES = {
  light: {
    bg: '#ffffff',
    panel: '#f6f8fa',
    border: '#d0d7de',
    grid: '#d8dee4',
    divider: '#afb8c1',
    text: '#1f2328',
    muted: '#59636e',
    dotStroke: '#ffffff',
    qDoFirst: '#1a7f37',
    qBigBets: '#0969da',
    qDefer: '#9a6700',
    qChores: '#59636e',
    qFillOpacity: '0.07',
  },
  dark: {
    bg: '#0d1117',
    panel: '#161b22',
    border: '#30363d',
    grid: '#21262d',
    divider: '#484f58',
    text: '#e6edf3',
    muted: '#8b949e',
    dotStroke: '#0d1117',
    qDoFirst: '#3fb950',
    qBigBets: '#58a6ff',
    qDefer: '#d29922',
    qChores: '#8b949e',
    qFillOpacity: '0.09',
  },
};

function midK(it) { return (it.minK + it.maxK) / 2; }
function fmtK(k) { return k >= 1000 ? `${(k / 1000).toFixed(1)}M` : `${Math.round(k)}k`; }
function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function boxesOverlap(a, b) {
  return !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);
}

function buildSvg(mode) {
  const t = THEMES[mode];
  const W = 1040;
  const H = 600;
  const pad = { top: 72, right: 32, bottom: 76, left: 60 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const minLog = Math.log10(8);
  const maxLog = Math.log10(1900);
  const xScale = (k) => pad.left + ((Math.log10(Math.max(8, k)) - minLog) / (maxLog - minLog)) * plotW;
  const yScale = (imp) => pad.top + ((10.1 - imp) / (10.1 - 2.0)) * plotH;

  const xTicks = [15, 50, 150, 400, 800, 1500];
  const yTicks = [2, 4, 6, 8, 10];
  const splitX = xScale(260);
  const splitY = yScale(7.0);

  // Place dots with slight deterministic spread + gentle repulsion so dense clusters stay readable
  const nodes = ISSUES.map((it) => {
    const jx = (((it.n * 37) % 11) - 5) * 1.6;
    const jy = (((it.n * 53) % 9) - 4) * 1.4;
    const r = it.tier === 'Top' ? 7.5 : it.tier === 'Mid' ? 6 : 5;
    const cx = Math.min(pad.left + plotW - 18, Math.max(pad.left + 16, xScale(midK(it)) + jx));
    const cy = Math.min(pad.top + plotH - 16, Math.max(pad.top + 26, yScale(it.impact) + jy));
    return { it, cx, cy, r };
  });

  // Gentle 28-step relaxation to prevent dot-on-dot overlap while staying accurate to coordinates
  for (let step = 0; step < 28; step++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j];
        const dx = b.cx - a.cx;
        const dy = b.cy - a.cy;
        const dist = Math.hypot(dx, dy) || 0.01;
        const minDist = a.r + b.r + 8;
        if (dist < minDist) {
          const push = (minDist - dist) * 0.52;
          const ux = dx / dist, uy = dy / dist;
          a.cx -= ux * push; a.cy -= uy * push;
          b.cx += ux * push; b.cy += uy * push;
          a.cx = Math.min(pad.left + plotW - 18, Math.max(pad.left + 16, a.cx));
          a.cy = Math.min(pad.top + plotH - 16, Math.max(pad.top + 26, a.cy));
          b.cx = Math.min(pad.left + plotW - 18, Math.max(pad.left + 16, b.cx));
          b.cy = Math.min(pad.top + plotH - 16, Math.max(pad.top + 26, b.cy));
        }
      }
    }
  }

  // Collision-free label placement (highlighted issues placed first with short title)
  const placedBoxes = [
    // Reserve quadrant header strips so labels never collide with them
    { x: pad.left, y: pad.top, w: 280, h: 24 },
    { x: pad.left + plotW - 280, y: pad.top, w: 280, h: 24 },
    { x: pad.left, y: pad.top + plotH - 22, w: 220, h: 22 },
    { x: pad.left + plotW - 260, y: pad.top + plotH - 22, w: 260, h: 22 },
  ];
  // Also reserve every dot's circle box
  for (const n of nodes) {
    placedBoxes.push({ x: n.cx - n.r - 1, y: n.cy - n.r - 1, w: (n.r + 1) * 2, h: (n.r + 1) * 2 });
  }

  const orderedForLabels = [...nodes].sort((a, b) => {
    if (!!a.it.highlight !== !!b.it.highlight) return a.it.highlight ? -1 : 1;
    return b.it.impact - a.it.impact;
  });

  const labels = [];
  for (const n of orderedForLabels) {
    const text = n.it.highlight ? `#${n.it.n} ${n.it.short}` : `#${n.it.n}`;
    const estW = text.length * 6.4 + 4;
    const estH = 13;
    const candidates = [
      { dx: n.r + 5, dy: 4, anchor: 'start' },
      { dx: -(n.r + 5), dy: 4, anchor: 'end' },
      { dx: 0, dy: -(n.r + 5), anchor: 'middle' },
      { dx: 0, dy: n.r + 13, anchor: 'middle' },
      { dx: n.r + 5, dy: -(n.r + 3), anchor: 'start' },
      { dx: -(n.r + 5), dy: -(n.r + 3), anchor: 'end' },
      { dx: n.r + 5, dy: n.r + 11, anchor: 'start' },
      { dx: -(n.r + 5), dy: n.r + 11, anchor: 'end' },
      { dx: n.r + 14, dy: -10, anchor: 'start', leader: true },
      { dx: -(n.r + 14), dy: -10, anchor: 'end', leader: true },
      { dx: n.r + 14, dy: 18, anchor: 'start', leader: true },
      { dx: -(n.r + 14), dy: 18, anchor: 'end', leader: true },
      { dx: 0, dy: -(n.r + 18), anchor: 'middle', leader: true },
      { dx: 0, dy: n.r + 26, anchor: 'middle', leader: true },
      { dx: n.r + 24, dy: -22, anchor: 'start', leader: true },
      { dx: -(n.r + 24), dy: -22, anchor: 'end', leader: true },
      { dx: n.r + 24, dy: 28, anchor: 'start', leader: true },
      { dx: -(n.r + 24), dy: 28, anchor: 'end', leader: true },
      { dx: n.r + 34, dy: 4, anchor: 'start', leader: true },
      { dx: -(n.r + 34), dy: 4, anchor: 'end', leader: true },
      { dx: 0, dy: n.r + 42, anchor: 'middle', leader: true },
      { dx: -18, dy: n.r + 42, anchor: 'end', leader: true },
      { dx: 18, dy: n.r + 42, anchor: 'start', leader: true },
      { dx: 0, dy: n.r + 58, anchor: 'middle', leader: true },
      { dx: -26, dy: n.r + 58, anchor: 'end', leader: true },
      { dx: 26, dy: n.r + 58, anchor: 'start', leader: true },
      { dx: 0, dy: -(n.r + 32), anchor: 'middle', leader: true },
      { dx: -24, dy: -(n.r + 32), anchor: 'end', leader: true },
      { dx: 24, dy: -(n.r + 32), anchor: 'start', leader: true },
      { dx: -(n.r + 48), dy: 12, anchor: 'end', leader: true },
      { dx: n.r + 48, dy: 12, anchor: 'start', leader: true },
    ];

    let chosen = null;
    for (const c of candidates) {
      const tx = n.cx + c.dx;
      const ty = n.cy + c.dy;
      const bx = c.anchor === 'start' ? tx : c.anchor === 'end' ? tx - estW : tx - estW / 2;
      const by = ty - estH + 2;
      const box = { x: bx - 1, y: by - 1, w: estW + 2, h: estH + 2 };
      const inBounds = box.x >= pad.left + 2 && box.x + box.w <= pad.left + plotW - 2
        && box.y >= pad.top + 2 && box.y + box.h <= pad.top + plotH - 2;
      if (!inBounds) continue;
      if (!placedBoxes.some((pb) => boxesOverlap(box, pb))) {
        chosen = { ...c, tx, ty, box };
        break;
      }
    }

    // Fallback to compact `#N` if long highlight label didn't fit
    if (!chosen && n.it.highlight) {
      const shortTxt = `#${n.it.n}`;
      const sw = shortTxt.length * 6.5 + 4;
      for (const c of candidates) {
        const tx = n.cx + c.dx;
        const ty = n.cy + c.dy;
        const bx = c.anchor === 'start' ? tx : c.anchor === 'end' ? tx - sw : tx - sw / 2;
        const by = ty - estH + 2;
        const box = { x: bx - 1, y: by - 1, w: sw + 2, h: estH + 2 };
        const inBounds = box.x >= pad.left + 2 && box.x + box.w <= pad.left + plotW - 2
          && box.y >= pad.top + 2 && box.y + box.h <= pad.top + plotH - 2;
        if (inBounds && !placedBoxes.some((pb) => boxesOverlap(box, pb))) {
          chosen = { ...c, tx, ty, box, textOverride: shortTxt };
          break;
        }
      }
    }

    if (chosen) {
      placedBoxes.push(chosen.box);
      labels.push({
        n,
        text: chosen.textOverride ?? text,
        tx: chosen.tx,
        ty: chosen.ty,
        anchor: chosen.anchor,
        leader: !!chosen.leader,
        bold: !!n.it.highlight,
      });
    }
  }

  const lines = [];
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="godgame-ai open issues effort and token cost versus impact map">`);
  lines.push(`  <defs>`);
  lines.push(`    <style>`);
  lines.push(`      text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; }`);
  lines.push(`      .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; }`);
  lines.push(`    </style>`);
  lines.push(`  </defs>`);

  // Outer card background
  lines.push(`  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="${t.bg}" stroke="${t.border}" />`);

  // Title & Legend header
  lines.push(`  <text x="${pad.left}" y="26" fill="${t.text}" font-size="15" font-weight="700">Open Backlog: Estimated Token Cost vs. Player &amp; Visual Impact (42 Issues + 2 Epics)</text>`);
  lines.push(`  <text x="${pad.left}" y="44" fill="${t.muted}" font-size="11.5">Log-scale token budget (context + multi-pass WebGPU checks + review). Circle size = AGENTS.md model tier (largest = Top + max effort).</text>`);

  // Category legend strip
  let lx = pad.left;
  const ly = 59;
  for (const [, meta] of Object.entries(CATEGORIES)) {
    const col = meta[mode];
    lines.push(`  <circle cx="${lx + 4}" cy="${ly - 3.5}" r="4" fill="${col}" />`);
    lines.push(`  <text x="${lx + 12}" y="${ly}" fill="${t.muted}" font-size="11">${esc(meta.label)}</text>`);
    lx += meta.label.length * 6.2 + 26;
  }

  // Quadrant background fills
  lines.push(`  <rect x="${pad.left}" y="${pad.top}" width="${splitX - pad.left}" height="${splitY - pad.top}" fill="${t.qDoFirst}" fill-opacity="${t.qFillOpacity}" />`);
  lines.push(`  <rect x="${splitX}" y="${pad.top}" width="${pad.left + plotW - splitX}" height="${splitY - pad.top}" fill="${t.qBigBets}" fill-opacity="${t.qFillOpacity}" />`);
  lines.push(`  <rect x="${pad.left}" y="${splitY}" width="${splitX - pad.left}" height="${pad.top + plotH - splitY}" fill="${t.qChores}" fill-opacity="0.04" />`);
  lines.push(`  <rect x="${splitX}" y="${splitY}" width="${pad.left + plotW - splitX}" height="${pad.top + plotH - splitY}" fill="${t.qDefer}" fill-opacity="${t.qFillOpacity}" />`);

  // Grid lines & tick labels
  for (const tk of xTicks) {
    const x = xScale(tk).toFixed(1);
    lines.push(`  <line x1="${x}" y1="${pad.top}" x2="${x}" y2="${pad.top + plotH}" stroke="${t.grid}" stroke-dasharray="3,3" stroke-width="1" />`);
    lines.push(`  <text x="${x}" y="${pad.top + plotH + 18}" text-anchor="middle" fill="${t.muted}" font-size="11.5" class="mono">${fmtK(tk)}</text>`);
  }
  for (const tk of yTicks) {
    const y = yScale(tk).toFixed(1);
    lines.push(`  <line x1="${pad.left}" y1="${y}" x2="${pad.left + plotW}" y2="${y}" stroke="${t.grid}" stroke-dasharray="3,3" stroke-width="1" />`);
    lines.push(`  <text x="${pad.left - 10}" y="${(yScale(tk) + 4).toFixed(1)}" text-anchor="end" fill="${t.muted}" font-size="11.5" class="mono">${tk}</text>`);
  }

  // Quadrant dividers & plot border
  lines.push(`  <line x1="${splitX.toFixed(1)}" y1="${pad.top}" x2="${splitX.toFixed(1)}" y2="${pad.top + plotH}" stroke="${t.divider}" stroke-width="1.25" />`);
  lines.push(`  <line x1="${pad.left}" y1="${splitY.toFixed(1)}" x2="${pad.left + plotW}" y2="${splitY.toFixed(1)}" stroke="${t.divider}" stroke-width="1.25" />`);
  lines.push(`  <rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="none" stroke="${t.border}" stroke-width="1" />`);

  // Quadrant labels
  lines.push(`  <text x="${pad.left + 10}" y="${pad.top + 17}" fill="${t.qDoFirst}" font-size="11.5" font-weight="700">DO FIRST · High Impact, Lower Cost</text>`);
  lines.push(`  <text x="${pad.left + plotW - 10}" y="${pad.top + 17}" text-anchor="end" fill="${t.qBigBets}" font-size="11.5" font-weight="700">BIG BETS · High Impact, High Tokens</text>`);
  lines.push(`  <text x="${pad.left + 10}" y="${pad.top + plotH - 8}" fill="${t.qChores}" font-size="11.5" font-weight="600">CHEAP CHORES · Quick Fillers</text>`);
  lines.push(`  <text x="${pad.left + plotW - 10}" y="${pad.top + plotH - 8}" text-anchor="end" fill="${t.qDefer}" font-size="11.5" font-weight="600">DEFER · Heavy Cost, Lower Urgency</text>`);

  // Axis titles
  lines.push(`  <text x="${(pad.left + plotW / 2).toFixed(1)}" y="${H - 34}" text-anchor="middle" fill="${t.text}" font-size="12" font-weight="600">Estimated Token Cost per PR (Log Scale: XS → XL)</text>`);
  lines.push(`  <text x="18" y="${(pad.top + plotH / 2).toFixed(1)}" text-anchor="middle" transform="rotate(-90 18 ${(pad.top + plotH / 2).toFixed(1)})" fill="${t.text}" font-size="12" font-weight="600">Player &amp; Visual Impact (1–10)</text>`);

  // Leader lines first
  for (const lb of labels) {
    if (!lb.leader) continue;
    lines.push(`  <line x1="${lb.n.cx.toFixed(1)}" y1="${lb.n.cy.toFixed(1)}" x2="${lb.tx.toFixed(1)}" y2="${(lb.ty - 3).toFixed(1)}" stroke="${t.divider}" stroke-width="0.8" />`);
  }

  // Dots
  for (const n of nodes) {
    const col = CATEGORIES[n.it.cat][mode];
    lines.push(`  <circle cx="${n.cx.toFixed(1)}" cy="${n.cy.toFixed(1)}" r="${n.r}" fill="${col}" stroke="${t.dotStroke}" stroke-width="1.5" />`);
  }

  // Labels
  for (const lb of labels) {
    lines.push(`  <text x="${lb.tx.toFixed(1)}" y="${lb.ty.toFixed(1)}" text-anchor="${lb.anchor}" fill="${lb.bold ? t.text : t.muted}" font-size="11" font-weight="${lb.bold ? '600' : '500'}">${esc(lb.text)}</text>`);
  }

  // Footer note & tier size legend
  lines.push(`  <text x="${pad.left}" y="${H - 12}" fill="${t.muted}" font-size="11">Umbrella Epics not plotted: #78 Visual Upgrade (~4–6M across sub-issues) · #75 Individual Settler Sim (3M+ multi-PR)</text>`);
  const tx0 = W - 265;
  lines.push(`  <circle cx="${tx0}" cy="${H - 15.5}" r="7.5" fill="${t.muted}" fill-opacity="0.45" /><text x="${tx0 + 11}" y="${H - 12}" fill="${t.muted}" font-size="11">Top</text>`);
  lines.push(`  <circle cx="${tx0 + 48}" cy="${H - 15.5}" r="6" fill="${t.muted}" fill-opacity="0.45" /><text x="${tx0 + 58}" y="${H - 12}" fill="${t.muted}" font-size="11">Mid</text>`);
  lines.push(`  <circle cx="${tx0 + 96}" cy="${H - 15.5}" r="5" fill="${t.muted}" fill-opacity="0.45" /><text x="${tx0 + 105}" y="${H - 12}" fill="${t.muted}" font-size="11">Fast / Decision</text>`);

  lines.push(`</svg>`);
  if (mode === 'light') {
    console.log(`Placed ${labels.length}/${nodes.length} labels`);
  }
  return lines.join('\n') + '\n';
}

writeFileSync(resolve(ROOT, 'docs/roadmap-effort-map-light.svg'), buildSvg('light'));
writeFileSync(resolve(ROOT, 'docs/roadmap-effort-map-dark.svg'), buildSvg('dark'));
console.log('Wrote docs/roadmap-effort-map-light.svg and docs/roadmap-effort-map-dark.svg');
