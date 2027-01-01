// Interactive SVG module map. The file list, exports and import edges are parsed live from the bundled
// source text, so new files and exports appear automatically; only the one-line purposes are curated.
import { ext, h, s } from './dom';
import { BLOB_URL, SOURCES, githubUrl, linesOf } from './source';

/** One-line purpose and docs page per file. Files missing here still show up, marked "no description". */
const INFO: Record<string, [string, string?]> = {
  'src/main.ts': ['Wiring and the fixed-timestep loop: creates world, view and widgets; runs ticks, drains events, updates and renders.', 'docs/architecture/overview.md'],
  'src/sim/types.ts': ['Shared contract: WorldState, Terrain, PlayerAction, SimEvent, Fire, WorldEcology, GRID_SIZE, WATER_LEVEL, HOUSE_LEVELS.', 'docs/architecture/overview.md'],
  'src/sim/index.ts': ['Barrel re-export of the sim.'],
  'src/sim/world.ts': ['createWorld and tickWorld: the order of one tick, mana, win check, AI cadence.', 'docs/sim/world-and-tick.md'],
  'src/sim/pacing.ts': ['PACING: every gameplay timing and balance number.', 'docs/sim/pacing.md'],
  'src/sim/terrain.ts': ['Height grid, island generation, step rule, raiseTile/lowerTile, tileEditFootprint, mulberry32.', 'docs/sim/terrain.md'],
  'src/sim/people.ts': ['Walkers, settling, houses and tiers, growth, merging, combat, raids and burning (igniteHouse), evictions; orders, settler combat and village alarms, veterans, consolidation, stranded rescue, bridge building, flow-field pathfinding, reachability.', 'docs/sim/people-and-houses.md'],
  'src/sim/actions.ts': ['Action queue: queueAction, applyQueuedActions (start of each tick, atomic banner + stance orders); canEditTile (with propagation via editTouchesEnemyTerritory), isEnemyTerritory, SCULPT_COST.', 'docs/sim/actions.md'],
  'src/sim/fire.ts': ['House fires (#77): stage timeline, ruins clearing, optional spread to houses and forest; FIRE_STAGE_NAMES.', 'docs/sim/combat-stances-banners.md'],
  'src/sim/powers.ts': ['Swamp, Earthquake, Tsunami dispatch; POWER_COST, MAJOR_POWERS, QUAKE_CASUALTIES.', 'docs/sim/powers.md'],
  'src/sim/disasters.ts': ['applyDisasterCasualties: people killed by Earthquake and Tsunami, with a kill cap.', 'docs/sim/powers.md'],
  'src/sim/tsunami.ts': ['Tsunami (#44): predictTsunami (shared by cast, AI and brush preview), in-flight waves in world.tsunamis, hits in order.', 'docs/sim/powers.md'],
  'src/sim/repair.ts': ['Repair jobs in world.repairs: terrain-power damage to a tribe\'s land, for the rival AI to fix.', 'docs/sim/ai.md'],
  'src/sim/ai.ts': ['Rival AI: repair and flatten (territory and river guard), stance/banner, powers at the densest enemy spot, Tsunami at coastal enemy villages (tsunamiTarget).', 'docs/sim/ai.md'],
  'src/sim/aiState.ts': ['Per-world AI memory: provocation, wave timing and draft budget, Recall window, village alarms, Earthquake cooldown.', 'docs/sim/ai.md'],
  'src/sim/events.ts': ['SimEvent buffer: emitEvent, drainEvents.', 'docs/sim/events.md'],
  'src/sim/hydrology.ts': ['Springs, rivers, pools, soil moisture, fertility; water barriers and settler bridges.', 'docs/sim/hydrology.md'],
  'src/sim/ecology.ts': ['Forests, dirt roads, timber bonus, periodic ecology step, ecoVersion publishing.', 'docs/sim/ecology.md'],
  'src/sim/spatial.ts': ['Per-tile occupancy cache (SimIndex) and per-tribe people grids for fast neighbourhood queries.', 'docs/sim/spatial-index.md'],
  'src/render/index.ts': ['Barrel: createWorldView, settings.'],
  'src/render/worldView.ts': ['createWorldView: renderer, scene, layers; update(world, events) and render().', 'docs/render/world-view.md'],
  'src/render/backend.ts': ['detectGpuCapabilities: WebGPU vs WebGL2 fallback, texture limits.', 'docs/render/backend.md'],
  'src/render/settings.ts': ['RenderSettings contract, PRESETS, DEFAULT_SETTINGS.', 'docs/render/settings.md'],
  'src/render/terrainMesh.ts': ['Chunked Hermite-patch terrain mesh with LOD; groundY.', 'docs/render/terrain.md'],
  'src/render/terrainLook.ts': ['TSL terrain material: grass, dirt, sand, strata cliffs, grass lips, seabed.', 'docs/render/terrain.md'],
  'src/render/texturesTerrain.ts': ['Procedural terrain texture arrays (albedo + detail).', 'docs/render/terrain.md'],
  'src/render/heightField.ts': ['Smoothed height + coast-proximity texture for water shading.', 'docs/render/terrain.md'],
  'src/render/ocean.ts': ['TSL Gerstner ocean, foam, planar reflection.', 'docs/render/ocean.md'],
  'src/render/oceanWaves.ts': ['Deterministic 12-wave Gerstner spectrum.', 'docs/render/ocean.md'],
  'src/render/oceanTextures.ts': ['Water normal, foam/caustics and shore-distance textures.', 'docs/render/ocean.md'],
  'src/render/water.ts': ['Re-exports the ocean API.', 'docs/render/ocean.md'],
  'src/render/rivers.ts': ['River ribbons, waterfalls, mist, pools; places riverside props and sim bridges.', 'docs/render/rivers.md'],
  'src/render/freshwater.ts': ['TSL freshwater material for rivers, lakes and fall veils.', 'docs/render/rivers.md'],
  'src/render/freshwaterField.ts': ['Pure freshwater helpers: field, lake lift, surface grid, estuary mask, sandbars.', 'docs/render/rivers.md'],
  'src/render/freshwaterFixture.ts': ['Hand-built 64×64 river test map for the preview and tests.', 'docs/render/rivers.md'],
  'src/render/riverProps.ts': ['Springhead shrines, bridges, watermills, reeds, lilies, bank rocks as per-kind InstancedMeshes.', 'docs/render/rivers.md'],
  'src/render/envSky.ts': ['SkyMesh sky dome and PMREM image-based lighting.', 'docs/render/sky-light-shadows.md'],
  'src/render/envRebake.ts': ['Pure PMREM re-bake throttle: sun moves and debounced Look sky changes.', 'docs/render/sky-light-shadows.md'],
  'src/render/envLight.ts': ['Sun, hemisphere light, 3-cascade CSM shadows with a shadow-map cache.', 'docs/render/sky-light-shadows.md'],
  'src/render/shadowCache.ts': ['Pure cascade refresh policy: planCascadeUpdates, sunTurned.', 'docs/render/sky-light-shadows.md'],
  'src/render/envClouds.ts': ['Cloud layer and the shared cloud density function.', 'docs/render/sky-light-shadows.md'],
  'src/render/postPipeline.ts': ['TSL RenderPipeline: scene MRT, GTAO in indirect light, TRAA, contact/cloud shadows, bloom, grade, god rays.', 'docs/render/post-pipeline.md'],
  'src/render/sceneNormals.ts': ['View-normal MRT attachment for GTAO; facet-normal override for materials with faked normals.', 'docs/render/post-pipeline.md'],
  'src/render/models.ts': ['House tiers per tribe, villagers and castle soldiers, far LODs, entity layer, walker interpolation.', 'docs/render/models-and-props.md'],
  'src/render/props.ts': ['Settlement layout and per-kind instanced props, animals, sails.', 'docs/render/models-and-props.md'],
  'src/render/propsKit.ts': ['Kit part merger, surface ids, palette, entity TSL material.', 'docs/render/models-and-props.md'],
  'src/render/vegetation.ts': ['Deterministic tree/bush/rock/grass scatter with wind sway; per-chunk incremental re-scatter.', 'docs/render/vegetation.md'],
  'src/render/contactShadows.ts': ['Baked contact-shadow skirts: draped, instanced ground decals under houses, props, trees and walkers (#103).', 'docs/render/contact-shadows.md'],
  'src/render/instanceChunks.ts': ['ChunkedInstances: per-chunk InstancedMesh with LOD and culling.', 'docs/render/instance-chunks.md'],
  'src/render/effects.ts': ['Pooled particles and rings driven by sim events.', 'docs/render/effects.md'],
  'src/render/fireFx.ts': ['Fire VFX from world.fires: flipbook flames, smoke, sparks, ash, scorch, ground glow (#77).', 'docs/render/effects.md'],
  'src/render/fireFxLogic.ts': ['Pure fire VFX helpers: flipbook, stage targets, smoothing, LOD, particle pools.', 'docs/render/effects.md'],
  'src/render/fireLook.ts': ['Charred entity materials for burning shells and ruins (cut-outs, embers).', 'docs/render/models-and-props.md'],
  'src/render/perfHarness.ts': ['Perf probe for preview.html?perf=1 (window.__perf): CPU, draw counts, per-pass GPU timing on WebGPU.', 'docs/render/perf-harness.md'],
  'src/render/preview.ts': ['Render-only preview with a fake world.', 'docs/render/perf-harness.md'],
  'src/render/previewMain.ts': ['preview.html entry.', 'docs/render/perf-harness.md'],
  'src/ui/index.ts': ['Barrel re-export of the UI.'],
  'src/ui/camera.ts': ['Orbit camera controller: pan, rotate, zoom, focus.', 'docs/ui/camera.md'],
  'src/ui/cameraMath.ts': ['Pure camera math (damping, pan, zoom, ray to ground).', 'docs/ui/camera.md'],
  'src/ui/picking.ts': ['Screen to terrain vertex/tile raycast.', 'docs/ui/picking.md'],
  'src/ui/brush.ts': ['Pointer state machine → PlayerActions (drag repeat, powers, orders).', 'docs/ui/brush.md'],
  'src/ui/brushFeedback.ts': ['Glowing 3D cursor feedback (column, arrows, power rings).', 'docs/ui/brush.md'],
  'src/ui/highlight.ts': ['Tile outline (exported, unused by main.ts).', 'docs/ui/brush.md'],
  'src/ui/inputLogic.ts': ['Pure click/key decisions.', 'docs/ui/input-logic.md'],
  'src/ui/inspectLogic.ts': ['Pure hover inspection of houses, walkers and bridges.', 'docs/ui/inspect-tooltip.md'],
  'src/ui/inspectTooltip.ts': ['Hover card for the inspect cursor and sculpt-block warnings.', 'docs/ui/inspect-tooltip.md'],
  'src/ui/powerBar.ts': ['Bottom power bar: terrain tools, powers, mana orb.', 'docs/ui/power-bar.md'],
  'src/ui/commandBar.ts': ['Recall / Expand / Defend / Attack / Cancel commands.', 'docs/ui/command-bar.md'],
  'src/ui/hud.ts': ['Tribe population and mana panel.', 'docs/ui/hud.md'],
  'src/ui/hudLogic.ts': ['Pure HUD helpers: bar fractions, mana ring.', 'docs/ui/hud.md'],
  'src/ui/minimap.ts': ['Minimap with camera footprint, click to navigate.', 'docs/ui/minimap.md'],
  'src/ui/minimapLogic.ts': ['Pure minimap transforms and terrain colours.', 'docs/ui/minimap.md'],
  'src/ui/alerts.ts': ['Clickable alert toasts from sim events.', 'docs/ui/alerts.md'],
  'src/ui/alertsLogic.ts': ['Pure major-power alert rules (powerAlert, POWER_LABEL).', 'docs/ui/alerts.md'],
  'src/ui/tsunamiPreview.ts': ['Cached Tsunami brush preview from the sim predictor.', 'docs/ui/brush.md'],
  'src/ui/gameOver.ts': ['Victory / Defeat overlay.', 'docs/ui/game-over.md'],
  'src/ui/cursor.ts': ['Gold SVG cursors.', 'docs/ui/cursor.md'],
  'src/ui/theme.ts': ['Shared HUD look: gilded glass panels, CSS unit, colours.', 'docs/ui/theme-and-icons.md'],
  'src/ui/icons.ts': ['Hand-made SVG icons and plate colours.', 'docs/ui/theme-and-icons.md'],
  'src/ui/debugPanel.ts': ['Debug panel: speed, pause/step, stats.', 'docs/ui/debug-panel.md'],
  'src/ui/debugPanelLogic.ts': ['Speed slider math, advanceClock, game time format.', 'docs/ui/debug-panel.md'],
  'src/ui/settingsPanel.ts': ['Visual settings panel with presets and FPS.', 'docs/ui/settings-panel.md'],
  'src/ui/audio.ts': ['Web Audio engine: shared context, gesture unlock, looped buffers with gain fades.', 'docs/ui/audio.md'],
  'src/ui/audioLogic.ts': ['Audio settings, fire loudness, distance and zoom falloff, mix.', 'docs/ui/audio.md'],
  'src/ui/fireAudio.ts': ['Fire crackle loop driven by the fire layer and the camera.', 'docs/ui/audio.md'],
  'src/ui/settingsPanelLogic.ts': ['SETTING_SPECS, validation, persistence, preset matching.', 'docs/ui/settings-panel.md'],
  'src/ui/loadingScreen.ts': ['Boot loading screen: stages, weighted progress, tips, nextPaint.', 'docs/ui/loading-screen.md'],
  'src/ui/previewMain.ts': ['ui-preview.html entry: real sim + every widget.', 'docs/README.md'],
  'src/docs/main.ts': ['docs.html entry: this page.', 'docs/README.md'],
  'src/docs/data.ts': ['Every tunable on this page: imported values, units, source lines.', 'docs/README.md'],
  'src/docs/tunables.ts': ['The #tunables table.', 'docs/README.md'],
  'src/docs/calculator.ts': ['The #calculator section.', 'docs/README.md'],
  'src/docs/presets.ts': ['The #presets section.', 'docs/README.md'],
  'src/docs/modules.ts': ['The #modules map.', 'docs/README.md'],
  'src/docs/keys.ts': ['The #keys table, checked against the source.', 'docs/README.md'],
  'src/docs/source.ts': ['Bundled source text, line lookup and doc-comment parsing.', 'docs/README.md'],
  'src/docs/dom.ts': ['Tiny DOM and formatting helpers.', 'docs/README.md'],
};

interface Mod {
  path: string;
  name: string;
  folder: 'entry' | 'sim' | 'render' | 'ui' | 'docs';
  exports: { name: string; kind: string; line: number }[];
  imports: string[];
  /** Imports that are not `import type` (they pull code at runtime). */
  runtimeImports: string[];
  importedBy: string[];
  three: boolean;
  x: number; y: number;
}

function resolveImport(from: string, spec: string): string | null {
  const parts = from.split('/').slice(0, -1);
  for (const seg of spec.split('/')) {
    if (seg === '.' || seg === '') continue;
    if (seg === '..') parts.pop(); else parts.push(seg);
  }
  const base = parts.join('/').replace(/\.ts$/, '');
  for (const c of [`${base}.ts`, `${base}/index.ts`]) if (SOURCES[c] !== undefined) return c;
  return null;
}

function parse(): Mod[] {
  const mods: Mod[] = [];
  for (const path of Object.keys(SOURCES).sort()) {
    const text = SOURCES[path]!;
    const folder = path === 'src/main.ts' ? 'entry' : (path.split('/')[1] as Mod['folder']);
    const exports: Mod['exports'] = [];
    linesOf(path).forEach((l, i) => {
      const m = /^export\s+(?:declare\s+)?(?:async\s+)?(function|const|let|interface|type|class|enum)\s+([A-Za-z_$][\w$]*)/.exec(l);
      if (m) exports.push({ kind: m[1]!, name: m[2]!, line: i + 1 });
      const r = /^export\s+(?:type\s+)?\{([^}]+)\}\s+from/.exec(l);
      if (r) for (const n of r[1]!.split(',')) exports.push({ kind: 're-export', name: n.trim().split(/\s+as\s+/).pop()!, line: i + 1 });
      if (/^export\s+\*\s+from\s+'([^']+)'/.test(l)) exports.push({ kind: 're-export *', name: /'([^']+)'/.exec(l)![1]!, line: i + 1 });
    });
    const imports = new Set<string>();
    const runtime = new Set<string>();
    for (const m of text.matchAll(/(?:import|export)\s+(type\s+)?(?:[^'";]*?\s+from\s+)?'(\.[^']+)'/g)) {
      const r = resolveImport(path, m[2]!);
      if (!r || r === path) continue;
      imports.add(r);
      if (!m[1]) runtime.add(r);
    }
    mods.push({
      path, name: path.split('/').pop()!.replace(/\.ts$/, ''), folder, exports, imports: [...imports], runtimeImports: [...runtime], importedBy: [],
      three: /from\s+'three(?:\/[^']*)?'/.test(text), x: 0, y: 0,
    });
  }
  const byPath = new Map(mods.map((m) => [m.path, m]));
  for (const m of mods) for (const i of m.imports) byPath.get(i)?.importedBy.push(m.path);
  return mods;
}

/** Architecture rules from AGENTS.md, checked against the parsed import graph. */
function ruleChecks(mods: Mod[]): { rule: string; ok: boolean; detail: string }[] {
  const bad = (pred: (m: Mod) => string[]) => mods.flatMap((m) => pred(m).map((x) => `${m.path} → ${x}`));
  const simOut = bad((m) => (m.folder === 'sim' ? m.imports.filter((i) => !i.startsWith('src/sim/')) : []));
  const simThree = mods.filter((m) => m.folder === 'sim' && m.three).map((m) => m.path);
  const renderUi = bad((m) => (m.folder === 'render' ? m.imports.filter((i) => i.startsWith('src/ui/')) : []));
  // Everything the docs page pulls in at runtime, transitively, must be three.js-free.
  const byPath = new Map(mods.map((m) => [m.path, m]));
  const seen = new Set<string>();
  const stack = mods.filter((m) => m.folder === 'docs').map((m) => m.path);
  while (stack.length) {
    const p = stack.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    stack.push(...(byPath.get(p)?.runtimeImports ?? []));
  }
  const docsThree = [...seen].filter((p) => byPath.get(p)?.three);
  return [
    { rule: 'src/sim imports nothing outside src/sim', ok: simOut.length === 0, detail: simOut.join(', ') },
    { rule: 'src/sim never imports three', ok: simThree.length === 0, detail: simThree.join(', ') },
    { rule: 'src/render does not import src/ui', ok: renderUi.length === 0, detail: renderUi.join(', ') },
    { rule: `docs page runtime import graph (${seen.size} modules) is three.js-free`, ok: docsThree.length === 0, detail: docsThree.join(', ') },
  ];
}

const NODE_W = 132, NODE_H = 22, GAP_Y = 6, COL_W = 146;
const LAYOUT: { folder: Mod['folder']; title: string; cols: number }[] = [
  { folder: 'entry', title: 'entry', cols: 1 },
  { folder: 'sim', title: 'src/sim', cols: 1 },
  { folder: 'render', title: 'src/render', cols: 2 },
  { folder: 'ui', title: 'src/ui', cols: 2 },
  { folder: 'docs', title: 'src/docs', cols: 1 },
];

export function renderModules(root: HTMLElement): void {
  const mods = parse();
  const byPath = new Map(mods.map((m) => [m.path, m]));
  let x0 = 10;
  let maxY = 0;
  const groupBoxes: { title: string; x: number; w: number; h: number }[] = [];
  for (const g of LAYOUT) {
    const list = mods.filter((m) => m.folder === g.folder);
    const rows = Math.ceil(list.length / g.cols);
    list.forEach((m, i) => {
      m.x = x0 + 8 + Math.floor(i / rows) * COL_W;
      m.y = 40 + (i % rows) * (NODE_H + GAP_Y);
    });
    const h_ = 40 + rows * (NODE_H + GAP_Y);
    maxY = Math.max(maxY, h_);
    groupBoxes.push({ title: g.title, x: x0, w: g.cols * COL_W + 2, h: h_ });
    x0 += g.cols * COL_W + 18;
  }
  const W = x0, H = maxY + 14;
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'dz-map', role: 'img', 'aria-label': 'Module map' });
  for (const b of groupBoxes) {
    svg.append(s('rect', { x: b.x, y: 8, width: b.w, height: b.h, rx: 8, class: 'dz-mgroup' }));
    const t = s('text', { x: b.x + 10, y: 26, class: 'dz-mgtitle' });
    t.textContent = b.title;
    svg.append(t);
  }
  const edges = s('g', { class: 'dz-edges' });
  svg.append(edges);
  const nodeEls = new Map<string, SVGGElement>();
  for (const m of mods) {
    const g = s('g', { class: `dz-node dz-f-${m.folder}${m.three ? ' dz-three' : ''}`, tabindex: 0, role: 'button', 'aria-label': m.path });
    g.append(s('rect', { x: m.x, y: m.y, width: NODE_W, height: NODE_H, rx: 5 }));
    const t = s('text', { x: m.x + 8, y: m.y + 15 });
    t.textContent = m.name;
    g.append(t);
    if (m.three) {
      const dot = s('circle', { cx: m.x + NODE_W - 9, cy: m.y + NODE_H / 2, r: 3.2, class: 'dz-threedot' });
      g.append(dot);
    }
    g.addEventListener('click', () => select(m.path));
    g.addEventListener('keydown', (e) => { if ((e as KeyboardEvent).key === 'Enter' || (e as KeyboardEvent).key === ' ') { e.preventDefault(); select(m.path); } });
    svg.append(g);
    nodeEls.set(m.path, g);
  }

  const detail = h('div', { class: 'dz-mdetail' });
  const filter = h('input', { type: 'search', class: 'dz-search', placeholder: 'Find a module or exported symbol (e.g. groundY, PACING)…', 'aria-label': 'Find module or export' });
  const filterOut = h('span', { class: 'dz-count' });
  filter.addEventListener('input', () => {
    const q = filter.value.trim().toLowerCase();
    let n = 0;
    for (const m of mods) {
      const hit = !!q && (m.name.toLowerCase().includes(q) || m.exports.some((e) => e.name.toLowerCase().includes(q)));
      nodeEls.get(m.path)!.classList.toggle('dz-match', hit);
      if (hit) n++;
    }
    filterOut.textContent = q ? `${n} module(s) match` : '';
  });

  const curve = (a: Mod, b: Mod): string => {
    const ax = a.x + NODE_W / 2, ay = a.y + NODE_H / 2, bx = b.x + NODE_W / 2, by = b.y + NODE_H / 2;
    const mx = (ax + bx) / 2;
    return `M${ax},${ay} C${mx},${ay - 30} ${mx},${by - 30} ${bx},${by}`;
  };

  function select(path: string): void {
    const m = byPath.get(path);
    if (!m) return;
    if (location.hash !== `#modules:${path}`) history.replaceState(null, '', `#modules:${path}`);
    for (const [p, el] of nodeEls) {
      el.classList.toggle('dz-sel', p === path);
      el.classList.toggle('dz-out', m.imports.includes(p));
      el.classList.toggle('dz-in', m.importedBy.includes(p));
    }
    edges.replaceChildren();
    for (const i of m.imports) { const t = byPath.get(i); if (t) edges.append(s('path', { d: curve(m, t), class: 'dz-edge-out' })); }
    for (const i of m.importedBy) { const t = byPath.get(i); if (t) edges.append(s('path', { d: curve(t, m), class: 'dz-edge-in' })); }
    const [purpose, doc] = INFO[path] ?? ['(no description yet; add one to INFO in src/docs/modules.ts)'];
    const link = (p: string) => h('a', { href: `#modules:${p}`, onclick: ((e: Event) => { e.preventDefault(); select(p); }) as EventListener }, p.replace(/^src\//, ''));
    const list = (items: string[]) => items.length ? h('ul', { class: 'dz-mlist' }, ...items.map((p) => h('li', {}, link(p)))) : h('p', { class: 'dz-sub' }, 'none');
    detail.replaceChildren(
      h('h3', {}, path),
      h('p', {}, purpose),
      h('p', { class: 'dz-links' },
        ext(githubUrl(path), 'Source on GitHub'),
        doc ? ' · ' : '', doc ? ext(`${BLOB_URL}${doc}`, `Docs: ${doc.replace(/^docs\//, '')}`) : '',
        m.three ? h('span', { class: 'dz-badge dz-badge-three' }, 'imports three.js') : h('span', { class: 'dz-badge' }, 'no three.js'),
        ` ${linesOf(path).length} lines`),
      h('h4', {}, `Exports (${m.exports.length})`),
      m.exports.length
        ? h('ul', { class: 'dz-exports' }, ...m.exports.map((e) => h('li', {}, ext(githubUrl(path, e.line), e.name, 'dz-code'), h('span', { class: 'dz-sub' }, ` ${e.kind} · L${e.line}`))))
        : h('p', { class: 'dz-sub' }, 'none'),
      h('div', { class: 'dz-mcols' },
        h('div', {}, h('h4', {}, h('span', { class: 'dz-key-out' }), `Imports (${m.imports.length})`), list(m.imports)),
        h('div', {}, h('h4', {}, h('span', { class: 'dz-key-in' }), `Imported by (${m.importedBy.length})`), list(m.importedBy))),
    );
  }

  const checks = ruleChecks(mods);
  root.append(
    h('div', { class: 'dz-toolbar' }, filter, filterOut),
    h('p', { class: 'dz-sub' }, 'Click a module to see its purpose, exports and import edges (gold = imports, blue = imported by). A red dot marks modules that import three.js. Parsed live from the source.'),
    h('div', { class: 'dz-mapwrap' }, svg),
    h('ul', { class: 'dz-rules' }, ...checks.map((c) => h('li', { class: c.ok ? 'ok' : 'bad' }, c.ok ? '✓ ' : '✗ ', c.rule, c.ok ? '' : `: ${c.detail}`))),
    detail,
  );
  const fromHash = decodeURIComponent(location.hash).match(/^#modules:(.+)$/);
  select(fromHash && byPath.has(fromHash[1]!) ? fromHash[1]! : 'src/main.ts');
}
