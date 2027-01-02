#!/usr/bin/env node
// Generates:
//   - docs/roadmap-effort-map-light.svg  (GitHub README light mode)
//   - docs/roadmap-effort-map-dark.svg   (GitHub README dark mode)
//   - docs/roadmap.html                  (self-contained interactive explorer)
// Usage: node scripts/roadmap-svg.mjs
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ISSUES = 'https://github.com/RandoRos/godgame-ai/issues/';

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
  { n: 143, short: 'Roofs',       title: 'Design: roof colours, natural materials or tribe-tinted', cat: 'decision', tier: 'Fast', size: 'XS', minK: 15,  maxK: 35,   impact: 8.5, highlight: true,
    labels: ['art','render','design'],
    costWhy: 'Textures already prepared in docs/art/textures/. Once you pick Natural vs Hybrid vs Tribe-tinted, flipping albedo/tint is tiny.',
    deps: 'Unblocks #102 palette balance and locks village look.',
    rec: 'Decide first (takes 1 minute). Natural roofs + clear tribe banners/trim match end-goal concepts best.' },
  { n: 142, short: 'CI scope',    title: 'Add CI workflow (blocked: token needs workflow scope)', cat: 'decision', tier: 'Fast', size: 'XS', minK: 5,   maxK: 15,   impact: 5.5,
    labels: ['dev-tools','build'],
    costWhy: 'Commit db74b25 is already written locally; blocked only by GitHub PAT missing workflow scope.',
    deps: 'None — requires owner push or PAT scope update.',
    rec: 'Push manually from local ci worktree whenever convenient.' },
  { n: 25,  short: 'Title',       title: "Loading screen uses placeholder title 'Godgame'", cat: 'decision', tier: 'Fast', size: 'XS', minK: 15,  maxK: 30,   impact: 2.5,
    labels: ['ui','design'],
    costWhy: 'Simple HTML/SVG copy swap once final game name is chosen.',
    deps: 'Blocked on naming decision.',
    rec: 'Defer until you settle on a title.' },
  { n: 65,  short: 'Rival AI',    title: 'Design: rival too aggressive for passive players', cat: 'decision', tier: 'Mid',  size: 'S',  minK: 40,  maxK: 80,   impact: 6.2,
    labels: ['sim','design'],
    costWhy: 'Headless multi-seed benchmark + pacing table tuning.',
    deps: 'Subsumed cleanly by #66 Difficulty presets.',
    rec: 'Resolve together with #66 + #136 instead of oscillating a single tuning.' },
  { n: 136, short: 'Castles',     title: 'Design: rival reaches castles less often since #114', cat: 'decision', tier: 'Mid',  size: 'S',  minK: 50,  maxK: 100,  impact: 6.4,
    labels: ['sim','design'],
    costWhy: 'Headless 36-seed sim tuning in pacing/settling; no browser loop required.',
    deps: 'Pairs directly with #66 (Easy/Normal/Hard) & #65.',
    rec: 'Bundle into #66 so Hard/Normal rivals reach castles reliably while Easy stays chill.' },

  // Bugs & UX
  { n: 135, short: 'Paused mana', title: 'Held brush while paused queues more edits than mana allows', cat: 'ux', tier: 'Mid', size: 'S', minK: 50,  maxK: 95,   impact: 8.0, highlight: true,
    labels: ['bug','sim','ui'],
    costWhy: 'Focused fix tracking queued mana spend in ui/sim + Vitest unit tests. Mid tier, 1 pass.',
    deps: 'None.',
    rec: 'Great immediate warm-up PR: real player bug, cheap tokens, clean fix.' },
  { n: 85,  short: 'Look tints',  title: 'Make terrain and foliage tints tunable in the Look panel', cat: 'ux', tier: 'Mid', size: 'S', minK: 75,  maxK: 140,  impact: 8.2, highlight: true,
    labels: ['enhancement','render','ui','dev-tools'],
    costWhy: 'Exposes existing uniforms in Look panel UI + 1 WebGPU check. Mid tier.',
    deps: 'Force-multiplier for #102, #89, #90 (avoids code-edit-reload loops!).',
    rec: 'Do right before #102/#89 — pays back its token cost in faster art passes.' },
  { n: 96,  short: 'Camera UX',   title: 'Camera: keyboard rotation, trackpad gestures and tilt', cat: 'ux', tier: 'Mid', size: 'S', minK: 85,  maxK: 160,  impact: 7.8, highlight: true,
    labels: ['enhancement','ui'],
    costWhy: 'Self-contained in src/ui/camera.ts + unit tests + quick browser gesture check.',
    deps: 'None.',
    rec: 'High daily quality-of-life win on Mac trackpad for low Mid-tier cost.' },
  { n: 72,  short: 'Tutorial',    title: 'Tutorial for the first minutes', cat: 'ux', tier: 'Mid', size: 'M', minK: 180, maxK: 340,  impact: 6.2,
    labels: ['enhancement','ui','design'],
    costWhy: 'Guided step state machine, HUD callouts, dismissible overlay, tests.',
    deps: 'Best done after core powers (#67/#68) and UI settle.',
    rec: 'Defer until core powers and controls are stable.' },

  // Tech-Debt & Perf
  { n: 20,  short: 'Dead code',   title: 'Dead code: unused highlight.ts and unsampled snow layer', cat: 'debt', tier: 'Fast', size: 'XS', minK: 25,  maxK: 50,   impact: 4.0,
    labels: ['tech-debt'],
    costWhy: 'Straight deletion + doc anchor check + test run.',
    deps: 'None.',
    rec: 'Trivial cleanup; bundle with any small chore or Fast runner.' },
  { n: 15,  short: 'CSM guard',   title: 'Shadow cache depends on CSMShadowNode internals', cat: 'debt', tier: 'Mid', size: 'XS', minK: 35,  maxK: 65,   impact: 3.8,
    labels: ['render','tech-debt'],
    costWhy: 'Small defensive test + three.js version guard.',
    deps: 'None.',
    rec: 'Low urgency; do before upgrading three.js.' },
  { n: 16,  short: 'Walker VBO',  title: 'Walker vertex buffer budget is full (7 of 8)', cat: 'debt', tier: 'Mid', size: 'S', minK: 65,  maxK: 120,  impact: 5.8,
    labels: ['render','tech-debt'],
    costWhy: 'Pack attributes in propsKit.ts + renderMaterials.test.ts.',
    deps: 'Important prep if #139 (villager models) or #68 (Knight) adds per-walker attributes.',
    rec: 'Tackle right alongside or just before #139.' },
  { n: 24,  short: 'JS chunk',    title: 'Main JS chunk is 1.1 MB (build warning)', cat: 'debt', tier: 'Mid', size: 'S', minK: 60,  maxK: 120,  impact: 3.5,
    labels: ['build'],
    costWhy: 'Vite manualChunks + lazy imports; pure build/bundle check.',
    deps: 'None.',
    rec: 'Low urgency until approaching release.' },
  { n: 8,   short: 'WebGL2 boot', title: "WebGL2 cold start: 'First light' takes ~6 s", cat: 'debt', tier: 'Mid', size: 'S', minK: 70,  maxK: 130,  impact: 4.2,
    labels: ['render','performance'],
    costWhy: 'Warm up postPipeline.ts shaders during boot + WebGL2 verification.',
    deps: 'None (WebGL2 fallback only; primary is WebGPU).',
    rec: 'Defer; primary backend is WebGPU.' },
  { n: 18,  short: 'Perf bench',  title: 'Perf harness: GPU timers, sync option, bench variants', cat: 'debt', tier: 'Mid', size: 'S', minK: 85,  maxK: 150,  impact: 5.5,
    labels: ['render','dev-tools'],
    costWhy: 'Fixes perfHarness.ts options + WebGPU timestamp-query plumbing.',
    deps: 'Helpful for tight 60 FPS perf budgets on later #78 PRs.',
    rec: 'Nice mid-term dev-tools upgrade.' },
  { n: 9,   short: 'Load block',  title: 'createWorldView blocks main thread ~800 ms during loading', cat: 'debt', tier: 'Mid', size: 'M', minK: 120, maxK: 220,  impact: 5.2,
    labels: ['render','ui','performance'],
    costWhy: 'Async yield points in worldView.ts texture bakes & vegetation scatter.',
    deps: 'None.',
    rec: 'Polish item for later.' },
  { n: 10,  short: 'WorldState',  title: 'AI memory and terrain features not part of WorldState', cat: 'debt', tier: 'Mid', size: 'M', minK: 130, maxK: 240,  impact: 6.0,
    labels: ['sim','tech-debt'],
    costWhy: 'Move WeakMap state into serializable WorldState (touches src/sim/types.ts + determinism tests).',
    deps: 'Hard prerequisite for #74 Save/Load & Replays.',
    rec: 'Do right before #74.' },
  { n: 14,  short: 'Anim shadow', title: 'Cached shadows freeze animated casters', cat: 'debt', tier: 'Top', size: 'M', minK: 160, maxK: 280,  impact: 4.8,
    labels: ['render'],
    costWhy: 'Shadow cache / CSM invalidation tuning without blowing the 60 FPS GPU budget.',
    deps: 'None.',
    rec: 'Subtle polish; defer until major visual passes land.' },

  // Graphics (#78)
  { n: 102, short: 'Lighting',    title: 'Lighting contrast, coastal aerial haze & earthy world palette', cat: 'gfx', tier: 'Top', size: 'M–L', minK: 300, maxK: 550,  impact: 9.6, highlight: true,
    labels: ['enhancement','art','render'],
    costWhy: 'Top tier + max effort, 2–3 visual passes across village/river/red shots, endgoal perf check, Top review.',
    deps: 'Pair with #143 (roof decision) & #85 (Look panel). Sets global lighting before #89/#90/#22!',
    rec: 'TOP GRAPHICS PRIORITY. Transforms the entire world realism in one PR and prevents re-tuning later.' },
  { n: 89,  short: 'Grass scale', title: 'Photo terrain: fix wide-view grass colour and blade scale', cat: 'gfx', tier: 'Top', size: 'M', minK: 220, maxK: 400,  impact: 8.7, highlight: true,
    labels: ['enhancement','art','render'],
    costWhy: 'Top tier + shader UV/mip/albedo tuning + 2 visual passes on wide & close views.',
    deps: 'Do right after #102; directly unblocks #90.',
    rec: 'Do right after #102 — eliminates the flat olive grass look at default zoom.' },
  { n: 90,  short: 'Terrain tex', title: 'Photo terrain: convert clover, turf, moss, sand & rock panels', cat: 'gfx', tier: 'Top', size: 'M–L', minK: 320, maxK: 580,  impact: 8.8, highlight: true,
    labels: ['enhancement','art','render'],
    costWhy: 'Texture prep script + 5 terrain panel integrations + shader blending + multi-pass WebGPU check.',
    deps: 'Depends on #89 (explicitly noted in issue).',
    rec: 'Huge leap in cliff/beach/ground realism immediately following #89.' },
  { n: 137, short: 'Wave wall',   title: 'Tsunami: wave end turns into tall white wall at landfall', cat: 'gfx', tier: 'Top', size: 'M', minK: 180, maxK: 320,  impact: 7.2,
    labels: ['art','render'],
    costWhy: 'Focused shader/geometry edge-taper fix in tsunamiFx.ts + Top-tier visual verification.',
    deps: 'Bundle with #138 in 1 PR to save ~40% verification tokens!',
    rec: 'Bundle #137 + #138 into one clean Tsunami polish PR.' },
  { n: 138, short: 'Crest spray', title: 'Tsunami: crest spray reads as evenly spaced puffs', cat: 'gfx', tier: 'Top', size: 'S–M', minK: 150, maxK: 260,  impact: 6.6,
    labels: ['art','render'],
    costWhy: 'Spindrift particle spacing/jitter & noise modulation in tsunamiFx.ts.',
    deps: 'Bundle with #137 (shares exact same file and test shots).',
    rec: 'Never run solo — bundle with #137.' },
  { n: 22,  short: 'Surf & rocks',title: 'Coast: surf is a thin line, no rocks in the surf (W3)', cat: 'gfx', tier: 'Top', size: 'L', minK: 450, maxK: 780,  impact: 8.9, highlight: true,
    labels: ['enhancement','art','render'],
    costWhy: 'Multi-band surf foam shader + coastal rock scatter + wet shoreline + 2–3 passes + endgoal perf budget.',
    deps: 'Water Realism W3; unblocks #127 (W4) and #131 (W5).',
    rec: 'Biggest remaining water/coast gap vs fortified & tsunami end-goal art.' },
  { n: 139, short: 'Crops/units', title: 'Model detail pass: organic farm crops & villager silhouettes', cat: 'gfx', tier: 'Top', size: 'L', minK: 450, maxK: 750,  impact: 8.3,
    labels: ['enhancement','art','render'],
    costWhy: 'Procedural geometry + material upgrades for crops & walkers + close-up/wide visual passes + instancing perf.',
    deps: 'Watch #16 (walker vertex buffer limit 7/8).',
    rec: 'Removes the last toy-like props inside villages.' },
  { n: 91,  short: 'Footpaths',   title: 'Footpaths between houses and cobblestone yards', cat: 'gfx', tier: 'Top', size: 'L', minK: 450, maxK: 820,  impact: 8.7,
    labels: ['enhancement','art','render'],
    costWhy: 'Path graph / splat mask between houses + worn dirt & cobble blending in terrainLook + multi-pass check.',
    deps: 'Pairs with #90; unblocks #106 (terrace stairs).',
    rec: 'Transforms scattered houses into a cohesive medieval village.' },
  { n: 106, short: 'Stairs',      title: 'Terrace stairs where footpaths cross cliff steps', cat: 'gfx', tier: 'Top', size: 'M–L', minK: 300, maxK: 550,  impact: 7.7,
    labels: ['enhancement','art','render'],
    costWhy: 'Detect path-cliff crossings + instanced stone/timber stair meshes + alignment tests.',
    deps: 'Depends on #91.',
    rec: 'Great visual finisher right after #91.' },
  { n: 127, short: 'Water W4',    title: 'Water realism (W4): volumetric plunge mist & god-hand ripples', cat: 'gfx', tier: 'Top', size: 'L', minK: 420, maxK: 720,  impact: 7.8,
    labels: ['enhancement','art','render'],
    costWhy: 'Billowing waterfall plunge mist + reactive ripple ring shader + perf check under 60 FPS.',
    deps: 'Builds on #22 (W3); unblocks #131 (W5).',
    rec: 'Do after #22; makes waterfalls & terraforming feel alive.' },
  { n: 131, short: 'Water W5',    title: 'Water realism (W5): Tsunami shared refraction & W3/W4 integration', cat: 'gfx', tier: 'Top', size: 'L', minK: 450, maxK: 800,  impact: 7.6,
    labels: ['enhancement','art','render'],
    costWhy: 'Shared depth/refraction + contact foam + coastal integration on Tsunami wave.',
    deps: 'Depends on #22, #127, and #137/#138.',
    rec: 'Final water realism pass once W3 & W4 land.' },
  { n: 46,  short: 'Day/Night',   title: 'Add visual Day & Night cycle', cat: 'gfx', tier: 'Top', size: 'L–XL', minK: 600, maxK: 1100, impact: 7.4,
    labels: ['enhancement','art','render'],
    costWhy: 'Full sky/sun/moon arc, night lighting, emissive windows/torches, water reflection & fog curves.',
    deps: 'Wait until #102 locks daylight look.',
    rec: 'High spectacle, high cost — save for later graphics phase.' },

  // Map & Hydrology
  { n: 64,  short: 'Lake pits',   title: 'Lakes on generated map are still square pits', cat: 'map', tier: 'Top', size: 'M', minK: 180, maxK: 320,  impact: 7.9, highlight: true,
    labels: ['bug','art','sim'],
    costWhy: 'Mapgen basin carving in src/sim/terrain.ts + headless seed sweeps + 1 WebGPU map visual check.',
    deps: 'None.',
    rec: 'High-impact map fix at moderate cost — makes real gameplay maps look natural.' },
  { n: 5,   short: 'Great rivers',title: 'Great rivers still read as narrow streams; valleys 1 level deep', cat: 'map', tier: 'Top', size: 'L', minK: 360, maxK: 650,  impact: 7.7,
    labels: ['enhancement','art','sim'],
    costWhy: 'Deeper river valleys without starving flat buildable land (~25% loss today) requires careful sim + mapgen balancing.',
    deps: 'Pairs well with #64.',
    rec: 'Do after #64 and lighting/terrain foundation.' },
  { n: 45,  short: 'Heavy Rain',  title: 'Replace Swamp with Heavy Rain feeding/overflowing rivers', cat: 'map', tier: 'Top', size: 'L–XL', minK: 550, maxK: 1000, impact: 7.6,
    labels: ['enhancement','sim','render','ui','design'],
    costWhy: 'Cross-layer: hydrology surge sim + storm cloud/rain VFX + HUD power swap + design sign-off.',
    deps: 'Needs design alignment.',
    rec: 'Cool hydrology showcase, but heavy — do after Volcano & Knight.' },

  // Gameplay & Powers
  { n: 66,  short: 'Difficulty',  title: 'Difficulty presets: Easy / Normal / Hard', cat: 'gameplay', tier: 'Mid', size: 'S–M', minK: 110, maxK: 190,  impact: 8.1, highlight: true,
    labels: ['enhancement','sim','ui','design'],
    costWhy: 'DIFFICULTY overrides in pacing.ts, start/settings selector, headless multi-seed balance runs.',
    deps: 'Closes out both #65 and #136 cleanly.',
    rec: 'High ROI gameplay PR — solves rival balance tension permanently.' },
  { n: 67,  short: 'Volcano',     title: 'Unlock the Volcano power', cat: 'gameplay', tier: 'Top', size: 'L', minK: 450, maxK: 820,  impact: 9.1, highlight: true,
    labels: ['enhancement','sim','render','ui'],
    costWhy: 'Sim cone raising + rock scatter + lava/ash/fire VFX + power bar unlock + headless & browser verification.',
    deps: 'Touches src/sim/types.ts (PowerId). Already has locked slot on HUD!',
    rec: 'Best first major gameplay power — iconic Populous spectacle and already featured in end-goal art.' },
  { n: 68,  short: 'Knight',      title: 'Unlock the Knight power', cat: 'gameplay', tier: 'Top', size: 'L', minK: 450, maxK: 820,  impact: 9.0, highlight: true,
    labels: ['enhancement','sim','render','ui'],
    costWhy: 'Champion AI/combat/house-burning sim + glowing Knight model/aura VFX + HUD unlock + tests.',
    deps: 'Touches PowerId; pairs naturally with #70 Leader (can work standalone first).',
    rec: 'Iconic offensive power & centerpiece of citadel-knight end-goal target.' },
  { n: 69,  short: 'Armageddon',  title: 'Unlock the Armageddon power', cat: 'gameplay', tier: 'Mid', size: 'M–L', minK: 300, maxK: 550,  impact: 8.0,
    labels: ['enhancement','sim','render','ui','design'],
    costWhy: 'Sim empty-all-houses endgame battle + UI trigger + simpler VFX than Volcano/Knight.',
    deps: 'Needs short design confirmation on win/draw edge cases.',
    rec: 'Completes the classic Populous power bar at lower token cost than Volcano/Knight.' },
  { n: 70,  short: 'Leader',      title: 'Leader and papal magnet rally point', cat: 'gameplay', tier: 'Top', size: 'L', minK: 420, maxK: 760,  impact: 8.1,
    labels: ['enhancement','sim','render','ui','design'],
    costWhy: 'Core sim leader state + rally beacon + AI/UI integration + design pass.',
    deps: 'Enhances #68 Knight.',
    rec: 'Strong gameplay depth once core combat & difficulty are dialed in.' },
  { n: 74,  short: 'Save/Replay', title: 'Save and load games, and replays', cat: 'gameplay', tier: 'Mid', size: 'L', minK: 350, maxK: 650,  impact: 8.0,
    labels: ['enhancement','sim','ui'],
    costWhy: 'WorldState JSON serialization, action-log replay player, UI modal, determinism tests.',
    deps: 'Requires #10 first (WeakMap state moved into WorldState).',
    rec: 'Big practical feature once #10 is done.' },
  { n: 71,  short: 'Audio',       title: 'Sound effects and music', cat: 'gameplay', tier: 'Mid', size: 'L–XL', minK: 500, maxK: 950,  impact: 8.6, highlight: true,
    labels: ['enhancement','design'],
    costWhy: 'New src/audio/ module hooked to SimEvent stream + Web Audio synthesis or asset pipeline + volume/mute UI.',
    deps: 'Needs quick design decision (procedural Web Audio vs audio files).',
    rec: 'Massive feel upgrade — audio makes terrain clicks, fires, and tsunamis 2× more satisfying.' },
  { n: 49,  short: 'Walls/Towns', title: 'Town leveling and fortifications (palisades to stone walls)', cat: 'gameplay', tier: 'Top', size: 'XL', minK: 900, maxK: 1600, impact: 9.5, highlight: true,
    labels: ['enhancement','art','sim','render','design'],
    costWhy: 'Huge cross-layer feature: perimeter detection, gates/towers, siege/breach combat, terraced wall meshes, 60 FPS instancing.',
    deps: 'Needs dedicated design spec + benefits from #91/#102 landing first.',
    rec: 'Signature feature of fortified end-goal target — split into 2–3 sub-PRs when ready.' },
  { n: 50,  short: 'Landmarks',   title: 'Unique terrain landmarks & special resources', cat: 'gameplay', tier: 'Top', size: 'XL', minK: 800, maxK: 1500, impact: 7.5,
    labels: ['enhancement','art','sim','render','design'],
    costWhy: 'Mapgen landmarks, strategic bonus mechanics, custom 3D landmark art, AI awareness.',
    deps: 'Design-heavy; pairs with #5 / #64.',
    rec: 'Late-stage expansion feature.' },
];

const ROADMAP = [
  {
    phase: 'Phase 0 — Immediate Unblockers & Cheap Wins (Do First)',
    est: '~140k – 270k tokens total',
    badge: 'Start Here',
    desc: 'Zero-waste setup: lock roof design, fix the paused-brush bug, and add live Look-panel tint sliders so every graphics PR after this takes fewer passes.',
    items: [143, 135, 85, 142],
  },
  {
    phase: 'Phase 1 — High-ROI Visual & Gameplay Foundation',
    est: '~860k – 1.55M tokens total',
    badge: 'Highest Visual ROI',
    desc: 'Establish global lighting/haze (#102) and fix wide-view grass (#89) FIRST so later textures and coast do not get re-tuned. Mix in cheap, high-value UX/map/difficulty wins (#64, #96, #66 resolving #65/#136).',
    items: [102, 89, 64, 96, 66, 20],
  },
  {
    phase: 'Phase 2 — World Detail, Coast & First Iconic Power',
    est: '~2.3M – 4.1M tokens total',
    badge: 'Core Transformation',
    desc: 'Bring the world close to the end-goal shots: remaining terrain photo panels (#90), surf & coastal rocks (#22), footpaths (#91), crops/villagers (#139), bundled Tsunami polish (#137+#138), and Volcano (#67).',
    items: [90, 22, 137, 138, 91, 139, 67, 16, 18],
  },
  {
    phase: 'Phase 3 — Remaining Powers, Water Finish, Audio & Saves',
    est: '~3.3M – 5.9M tokens total',
    badge: 'Feature Complete',
    desc: 'Finish Water Realism W4/W5 (#127, #131), terrace stairs (#106), Knight & Armageddon (#68, #69, #70), Sound (#71), and Save/Replays (#10 → #74).',
    items: [106, 127, 131, 68, 69, 70, 71, 10, 74, 5],
  },
  {
    phase: 'Phase 4 — Big Bets & Endgame Polish (Split Into Multi-PR Epics)',
    est: '~3.2M+ tokens (plus Epics #78 & #75)',
    badge: 'Major Expansions',
    desc: 'Fortifications & palisades (#49), Day/Night (#46), Heavy Rain (#45), Landmarks (#50), Tutorial (#72), and remaining minor perf/build polish. Umbrella Epic #75 (individual settler economy) is a separate multi-week track.',
    items: [49, 46, 45, 50, 72, 14, 9, 8, 24, 15, 25],
  },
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

  const nodes = ISSUES.map((it) => {
    const jx = (((it.n * 37) % 11) - 5) * 1.6;
    const jy = (((it.n * 53) % 9) - 4) * 1.4;
    const r = it.tier === 'Top' ? 7.5 : it.tier === 'Mid' ? 6 : 5;
    const cx = Math.min(pad.left + plotW - 18, Math.max(pad.left + 16, xScale(midK(it)) + jx));
    const cy = Math.min(pad.top + plotH - 16, Math.max(pad.top + 26, yScale(it.impact) + jy));
    return { it, cx, cy, r };
  });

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

  const placedBoxes = [
    { x: pad.left, y: pad.top, w: 280, h: 24 },
    { x: pad.left + plotW - 280, y: pad.top, w: 280, h: 24 },
    { x: pad.left, y: pad.top + plotH - 22, w: 220, h: 22 },
    { x: pad.left + plotW - 260, y: pad.top + plotH - 22, w: 260, h: 22 },
  ];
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
  lines.push(`  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="10" fill="${t.bg}" stroke="${t.border}" />`);
  lines.push(`  <text x="${pad.left}" y="26" fill="${t.text}" font-size="15" font-weight="700">Open Backlog: Estimated Token Cost vs. Player &amp; Visual Impact (42 Issues + 2 Epics)</text>`);
  lines.push(`  <text x="${pad.left}" y="44" fill="${t.muted}" font-size="11.5">Log-scale token budget (context + multi-pass WebGPU checks + review). Circle size = AGENTS.md model tier (largest = Top + max effort).</text>`);

  let lx = pad.left;
  const ly = 59;
  for (const [, meta] of Object.entries(CATEGORIES)) {
    const col = meta[mode];
    lines.push(`  <circle cx="${lx + 4}" cy="${ly - 3.5}" r="4" fill="${col}" />`);
    lines.push(`  <text x="${lx + 12}" y="${ly}" fill="${t.muted}" font-size="11">${esc(meta.label)}</text>`);
    lx += meta.label.length * 6.2 + 26;
  }

  lines.push(`  <rect x="${pad.left}" y="${pad.top}" width="${splitX - pad.left}" height="${splitY - pad.top}" fill="${t.qDoFirst}" fill-opacity="${t.qFillOpacity}" />`);
  lines.push(`  <rect x="${splitX}" y="${pad.top}" width="${pad.left + plotW - splitX}" height="${splitY - pad.top}" fill="${t.qBigBets}" fill-opacity="${t.qFillOpacity}" />`);
  lines.push(`  <rect x="${pad.left}" y="${splitY}" width="${splitX - pad.left}" height="${pad.top + plotH - splitY}" fill="${t.qChores}" fill-opacity="0.04" />`);
  lines.push(`  <rect x="${splitX}" y="${splitY}" width="${pad.left + plotW - splitX}" height="${pad.top + plotH - splitY}" fill="${t.qDefer}" fill-opacity="${t.qFillOpacity}" />`);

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

  lines.push(`  <line x1="${splitX.toFixed(1)}" y1="${pad.top}" x2="${splitX.toFixed(1)}" y2="${pad.top + plotH}" stroke="${t.divider}" stroke-width="1.25" />`);
  lines.push(`  <line x1="${pad.left}" y1="${splitY.toFixed(1)}" x2="${pad.left + plotW}" y2="${splitY.toFixed(1)}" stroke="${t.divider}" stroke-width="1.25" />`);
  lines.push(`  <rect x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}" fill="none" stroke="${t.border}" stroke-width="1" />`);

  lines.push(`  <text x="${pad.left + 10}" y="${pad.top + 17}" fill="${t.qDoFirst}" font-size="11.5" font-weight="700">DO FIRST · High Impact, Lower Cost</text>`);
  lines.push(`  <text x="${pad.left + plotW - 10}" y="${pad.top + 17}" text-anchor="end" fill="${t.qBigBets}" font-size="11.5" font-weight="700">BIG BETS · High Impact, High Tokens</text>`);
  lines.push(`  <text x="${pad.left + 10}" y="${pad.top + plotH - 8}" fill="${t.qChores}" font-size="11.5" font-weight="600">CHEAP CHORES · Quick Fillers</text>`);
  lines.push(`  <text x="${pad.left + plotW - 10}" y="${pad.top + plotH - 8}" text-anchor="end" fill="${t.qDefer}" font-size="11.5" font-weight="600">DEFER · Heavy Cost, Lower Urgency</text>`);

  lines.push(`  <text x="${(pad.left + plotW / 2).toFixed(1)}" y="${H - 34}" text-anchor="middle" fill="${t.text}" font-size="12" font-weight="600">Estimated Token Cost per PR (Log Scale: XS → XL)</text>`);
  lines.push(`  <text x="18" y="${(pad.top + plotH / 2).toFixed(1)}" text-anchor="middle" transform="rotate(-90 18 ${(pad.top + plotH / 2).toFixed(1)})" fill="${t.text}" font-size="12" font-weight="600">Player &amp; Visual Impact (1–10)</text>`);

  for (const lb of labels) {
    if (!lb.leader) continue;
    lines.push(`  <line x1="${lb.n.cx.toFixed(1)}" y1="${lb.n.cy.toFixed(1)}" x2="${lb.tx.toFixed(1)}" y2="${(lb.ty - 3).toFixed(1)}" stroke="${t.divider}" stroke-width="0.8" />`);
  }
  for (const n of nodes) {
    const col = CATEGORIES[n.it.cat][mode];
    lines.push(`  <circle cx="${n.cx.toFixed(1)}" cy="${n.cy.toFixed(1)}" r="${n.r}" fill="${col}" stroke="${t.dotStroke}" stroke-width="1.5" />`);
  }
  for (const lb of labels) {
    lines.push(`  <text x="${lb.tx.toFixed(1)}" y="${lb.ty.toFixed(1)}" text-anchor="${lb.anchor}" fill="${lb.bold ? t.text : t.muted}" font-size="11" font-weight="${lb.bold ? '600' : '500'}">${esc(lb.text)}</text>`);
  }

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

function buildInteractiveHtml() {
  const dataJson = JSON.stringify({ REPO_ISSUES, CATEGORIES, ISSUES, ROADMAP });
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>godgame-ai — Issue Effort, Token Cost &amp; Priority Map</title>
  <style>
    :root {
      --bg: #ffffff;
      --card: #f6f8fa;
      --surface: #ffffff;
      --border: #d0d7de;
      --grid: #d8dee4;
      --divider: #afb8c1;
      --fg: #1f2328;
      --muted: #59636e;
      --primary: #0969da;
      --primary-fg: #ffffff;
      --secondary: #ddf4ff;
      --secondary-fg: #0969da;
      --link: #0969da;
      --success: #1a7f37;
      --warning: #9a6700;
      --c-gfx: #2563eb;
      --c-gameplay: #7c3aed;
      --c-ux: #059669;
      --c-map: #0891b2;
      --c-debt: #d97706;
      --c-decision: #e11d48;
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg: #0d1117;
        --card: #161b22;
        --surface: #0d1117;
        --border: #30363d;
        --grid: #21262d;
        --divider: #484f58;
        --fg: #e6edf3;
        --muted: #8b949e;
        --primary: #58a6ff;
        --primary-fg: #0d1117;
        --secondary: #1f2d3d;
        --secondary-fg: #58a6ff;
        --link: #58a6ff;
        --success: #3fb950;
        --warning: #d29922;
        --c-gfx: #60a5fa;
        --c-gameplay: #c084fc;
        --c-ux: #34d399;
        --c-map: #22d3ee;
        --c-debt: #fbbf24;
        --c-decision: #fb7185;
      }
    }
    :root[data-theme="dark"] {
      --bg: #0d1117;
      --card: #161b22;
      --surface: #0d1117;
      --border: #30363d;
      --grid: #21262d;
      --divider: #484f58;
      --fg: #e6edf3;
      --muted: #8b949e;
      --primary: #58a6ff;
      --primary-fg: #0d1117;
      --secondary: #1f2d3d;
      --secondary-fg: #58a6ff;
      --link: #58a6ff;
      --success: #3fb950;
      --warning: #d29922;
      --c-gfx: #60a5fa;
      --c-gameplay: #c084fc;
      --c-ux: #34d399;
      --c-map: #22d3ee;
      --c-debt: #fbbf24;
      --c-decision: #fb7185;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--fg);
      font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
    .wrap { max-width: 1280px; margin: 0 auto; padding: 20px 16px 32px; display: flex; flex-direction: column; gap: 14px; }
    header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 12px; padding-bottom: 12px; border-bottom: 1px solid var(--border); }
    .eyebrow { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); font-weight: 600; }
    h1 { margin: 2px 0 4px; font-size: 20px; line-height: 1.2; }
    h2 { margin: 0 0 2px; font-size: 14px; }
    h3 { margin: 0; font-size: 14px; }
    p { margin: 0; }
    .sub { font-size: 12px; color: var(--muted); max-width: 720px; }
    .tabs { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    button, select { font: inherit; color: var(--fg); background: var(--card); border: 1px solid var(--border); border-radius: 6px; cursor: pointer; }
    .tab-btn { font-size: 12px; font-weight: 500; padding: 6px 12px; }
    .tab-btn[data-active="true"] { background: var(--primary); color: var(--primary-fg); border-color: var(--primary); }
    .theme-btn { font-size: 12px; padding: 6px 10px; color: var(--muted); }
    .kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
    @media (max-width: 720px) { .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 8px; padding: 12px 14px; }
    .kpi-label { font-size: 12px; color: var(--muted); }
    .kpi-val { font-size: 19px; font-weight: 700; margin: 2px 0; }
    .kpi-note { font-size: 11.5px; color: var(--muted); }
    .filters { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; }
    .pill-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
    .pill { font-size: 12px; padding: 4px 10px; border-radius: 999px; background: var(--surface); display: inline-flex; align-items: center; gap: 6px; }
    .pill[data-active="true"] { background: var(--secondary); color: var(--secondary-fg); border-color: var(--primary); font-weight: 600; }
    .dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; flex-shrink: 0; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; color: var(--muted); }
    select { font-size: 12px; padding: 4px 8px; background: var(--surface); }
    .main-grid { display: grid; grid-template-columns: minmax(0, 8fr) minmax(0, 4fr); gap: 14px; align-items: start; }
    @media (max-width: 980px) { .main-grid { grid-template-columns: 1fr; } }
    .svg-wrap { width: 100%; overflow-x: auto; margin-top: 8px; }
    svg { width: 100%; min-width: 600px; height: auto; display: block; user-select: none; }
    .dot-node { cursor: pointer; }
    .dot-node:hover { opacity: 1 !important; }
    .legend { display: flex; flex-wrap: wrap; gap: 10px; font-size: 11.5px; color: var(--muted); margin-top: 4px; }
    .foot-note { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--border); font-size: 11.5px; color: var(--muted); }
    .hidden { display: none !important; }
    .bar-list { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
    .bar-row { width: 100%; text-align: left; padding: 8px 10px; border-radius: 6px; background: var(--surface); border: 1px solid var(--border); }
    .bar-row[data-selected="true"] { border-color: var(--primary); background: var(--secondary); }
    .bar-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; font-size: 12px; }
    .bar-title { display: flex; align-items: center; gap: 6px; min-width: 0; }
    .bar-title span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .bar-meta { display: flex; align-items: center; gap: 8px; flex-shrink: 0; font-size: 11.5px; }
    .bar-track { margin-top: 6px; height: 8px; border-radius: 999px; background: var(--card); position: relative; overflow: hidden; }
    .bar-fill-bg { position: absolute; top: 0; left: 0; height: 100%; opacity: .28; border-radius: 999px; }
    .bar-fill { position: absolute; top: 0; height: 100%; border-radius: 999px; }
    .phase-list { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; }
    .phase-card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
    .phase-head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; }
    .badge { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px; background: var(--primary); color: var(--primary-fg); }
    .phase-chips { display: flex; flex-wrap: wrap; gap: 6px; }
    .chip { font-size: 12px; padding: 4px 8px; border-radius: 6px; background: var(--card); display: inline-flex; align-items: center; gap: 6px; }
    .chip[data-selected="true"] { border-color: var(--primary); background: var(--secondary); font-weight: 600; }
    .chip[data-dim="true"] { opacity: .35; }
    .aside { display: flex; flex-direction: column; gap: 12px; }
    .detail-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .num-pill { font-size: 12px; font-weight: 700; padding: 2px 8px; border-radius: 4px; background: var(--secondary); color: var(--secondary-fg); }
    .size-pill { font-size: 11.5px; padding: 2px 7px; border-radius: 4px; border: 1px solid var(--border); color: var(--muted); }
    a { color: var(--link); text-decoration: none; font-size: 12px; }
    a:hover { text-decoration: underline; }
    .label-row { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
    .tag { font-size: 11px; padding: 1px 6px; border-radius: 4px; background: var(--surface); border: 1px solid var(--border); color: var(--muted); }
    .stat-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin: 10px 0; }
    .stat-box { background: var(--surface); border: 1px solid var(--border); border-radius: 6px; padding: 7px 8px; }
    .stat-box .k { font-size: 11px; color: var(--muted); }
    .stat-box .v { font-size: 12.5px; font-weight: 700; margin-top: 2px; }
    .detail-sec { font-size: 12px; margin-top: 8px; }
    .detail-sec b { display: block; margin-bottom: 2px; }
    .detail-sec p { color: var(--muted); line-height: 1.5; }
    .detail-rec { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); font-size: 12px; }
    .detail-rec p { color: var(--fg); margin-top: 2px; line-height: 1.5; }
    .drivers ul { margin: 8px 0 0; padding-left: 18px; font-size: 12px; color: var(--muted); display: flex; flex-direction: column; gap: 6px; }
    .drivers strong { color: var(--fg); }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <div class="eyebrow">godgame-ai Backlog Analysis · 44 Open Issues (42 Actionable + 2 Epics)</div>
        <h1>Effort, Token Cost &amp; Recommended Priority Map</h1>
        <p class="sub">
          Token estimates factor in <strong>AGENTS.md</strong> model tiers (Epic #78 graphics require Top tier + max effort + multi-pass WebGPU screenshots + Top review, ~2.5–3.5× Mid-tier code tasks).
          Generated from <code>scripts/roadmap-svg.mjs</code>.
        </p>
      </div>
      <div class="tabs" role="tablist">
        <button class="tab-btn" data-tab="scatter" data-active="true">Effort vs Impact Graph</button>
        <button class="tab-btn" data-tab="bars" data-active="false">Token Cost Bars</button>
        <button class="tab-btn" data-tab="roadmap" data-active="false">Recommended Order</button>
        <button class="theme-btn" id="theme-toggle" title="Toggle light/dark theme">Theme: Auto</button>
      </div>
    </header>

    <section class="kpis">
      <div class="card">
        <div class="kpi-label">Quick Wins &amp; Unblockers</div>
        <div class="kpi-val mono" id="kpi-quick">0</div>
        <div class="kpi-note">&le; 150k tokens · Mid / Fast</div>
      </div>
      <div class="card">
        <div class="kpi-label">Epic #78 Graphics</div>
        <div class="kpi-val mono" id="kpi-gfx">0</div>
        <div class="kpi-note">Top tier + multi-pass WebGPU</div>
      </div>
      <div class="card">
        <div class="kpi-label">Gameplay &amp; Map</div>
        <div class="kpi-val mono" id="kpi-game">0</div>
        <div class="kpi-note">Powers, AI, Hydrology, Walls</div>
      </div>
      <div class="card">
        <div class="kpi-label">Filtered Midpoint Total</div>
        <div class="kpi-val mono" id="kpi-tokens">0</div>
        <div class="kpi-note">Est. tokens for current filter</div>
      </div>
    </section>

    <section class="card filters">
      <div class="pill-row" id="category-filters"></div>
      <div class="controls">
        <label>Tier:
          <select id="tier-filter">
            <option value="all">All Tiers</option>
            <option value="Top">Top (Opus / Neon High)</option>
            <option value="Mid">Mid (Sonnet / Carbon)</option>
            <option value="Fast">Fast / Decision</option>
          </select>
        </label>
        <label id="sort-wrap" class="hidden">Sort:
          <select id="sort-select">
            <option value="tokens-asc">Token Cost (Low → High)</option>
            <option value="tokens-desc">Token Cost (High → Low)</option>
            <option value="roi-desc">ROI (Impact / Cost)</option>
            <option value="impact-desc">Impact (High → Low)</option>
            <option value="num-asc">Issue #</option>
          </select>
        </label>
      </div>
    </section>

    <div class="main-grid">
      <main class="card">
        <div id="view-scatter">
          <h2>Token Cost vs. Impact Matrix (Click any issue to inspect)</h2>
          <p class="sub">Top-left = highest payoff per token. X-axis uses log scale so 20k bug fixes and 1.2M features both stay readable.</p>
          <div class="legend" id="scatter-legend"></div>
          <div class="svg-wrap">
            <svg id="scatter-svg" viewBox="0 0 820 500" role="img" aria-label="Effort and token cost versus impact scatter chart"></svg>
          </div>
          <div class="foot-note">
            <span>Circle size = Model Tier (Largest = Top + multi-pass visual loop)</span>
            <span>Umbrella Epics (#78 Visual Upgrade, #75 Settler Sim) listed in Recommended Order</span>
          </div>
        </div>

        <div id="view-bars" class="hidden">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <div>
              <h2>Estimated Token Range per Issue</h2>
              <p class="sub">Bar spans realistic low–high token budget (context + passes + review). Click any row to inspect.</p>
            </div>
            <span class="mono" style="font-size:12px;color:var(--muted)" id="bars-count"></span>
          </div>
          <div id="bars-list" class="bar-list"></div>
        </div>

        <div id="view-roadmap" class="hidden">
          <h2>Recommended Execution Order (Highest ROI First)</h2>
          <p class="sub">Ordered to avoid wasted rework: settle design locks &amp; lighting baseline first, bundle overlapping shader work, and unblock live tuning tools before heavy art passes.</p>
          <div id="roadmap-phases" class="phase-list"></div>
        </div>
      </main>

      <aside class="aside">
        <div class="card" id="detail-panel">
          <div class="detail-head">
            <div style="display:flex;align-items:center;gap:6px;">
              <span id="d-num" class="num-pill mono">#102</span>
              <span id="d-size" class="size-pill">M–L</span>
            </div>
            <a id="d-link" href="#" target="_blank" rel="noopener noreferrer">Open on GitHub ↗</a>
          </div>
          <h3 id="d-title" style="margin-top:8px;line-height:1.3;"></h3>
          <div id="d-labels" class="label-row"></div>
          <div class="stat-grid">
            <div class="stat-box"><div class="k">Est. Tokens</div><div id="d-tokens" class="v mono"></div></div>
            <div class="stat-box"><div class="k">Impact</div><div id="d-impact" class="v mono"></div></div>
            <div class="stat-box"><div class="k">Model Tier</div><div id="d-tier" class="v"></div></div>
          </div>
          <div class="detail-sec"><b>Why this cost</b><p id="d-cost-why"></p></div>
          <div class="detail-sec"><b>Dependencies &amp; unlocks</b><p id="d-deps"></p></div>
          <div class="detail-rec"><b>Recommendation</b><p id="d-rec"></p></div>
        </div>

        <div class="card drivers">
          <h3>What Drives Token Cost Here</h3>
          <ul>
            <li><strong>Top-tier mandate (#78):</strong> Shaders/art run on Top tier + max effort + Top review (~2.5–3.5× Mid cost).</li>
            <li><strong>Multi-pass screenshots:</strong> Base capture + 2–3 visual passes + endgoal perf checks add both turns and image tokens.</li>
            <li><strong>Bundling saves ~35–40%:</strong> Combining overlapping fixes (<span class="mono">#137+#138</span> or <span class="mono">#66+#65+#136</span>) amortizes build, test, and browser passes.</li>
            <li><strong>Umbrella Epics:</strong> <span class="mono">#78</span> (Visual Upgrade, ~4–6M across sub-issues) and <span class="mono">#75</span> (Settler Economy Sim, ~3M+ multi-PR).</li>
          </ul>
        </div>
      </aside>
    </div>
  </div>

  <script>
    const DATA = ${dataJson};
    const { REPO_ISSUES, CATEGORIES, ISSUES, ROADMAP } = DATA;
    const CAT_VAR = {
      gfx: '--c-gfx', gameplay: '--c-gameplay', ux: '--c-ux',
      map: '--c-map', debt: '--c-debt', decision: '--c-decision'
    };

    let activeTab = 'scatter';
    let activeCat = 'all';
    let activeTier = 'all';
    let activeSort = 'tokens-asc';
    let selectedNum = 102;
    let themeMode = 'auto';

    function midK(it) { return (it.minK + it.maxK) / 2; }
    function fmtK(k) { return k >= 1000 ? (k / 1000).toFixed(1) + 'M' : Math.round(k) + 'k'; }
    function fmtRange(it) { return fmtK(it.minK) + '–' + fmtK(it.maxK); }
    function roiScore(it) { return it.impact / Math.log10(midK(it) + 10); }
    function filteredIssues() {
      return ISSUES.filter(it => (activeCat === 'all' || it.cat === activeCat) && (activeTier === 'all' || it.tier === activeTier));
    }

    function updateKPIs() {
      document.getElementById('kpi-quick').textContent = ISSUES.filter(i => midK(i) <= 150).length + ' issues';
      document.getElementById('kpi-gfx').textContent = ISSUES.filter(i => i.cat === 'gfx').length + ' issues';
      document.getElementById('kpi-game').textContent = ISSUES.filter(i => i.cat === 'gameplay' || i.cat === 'map').length + ' issues';
      const totalMid = filteredIssues().reduce((s, i) => s + midK(i), 0);
      document.getElementById('kpi-tokens').textContent = '~' + fmtK(totalMid);
    }

    function buildFilters() {
      const wrap = document.getElementById('category-filters');
      const allBtn = document.createElement('button');
      allBtn.className = 'pill';
      allBtn.dataset.cat = 'all';
      allBtn.dataset.active = 'true';
      allBtn.textContent = 'All (' + ISSUES.length + ')';
      wrap.appendChild(allBtn);

      Object.entries(CATEGORIES).forEach(([key, meta]) => {
        const count = ISSUES.filter(i => i.cat === key).length;
        const btn = document.createElement('button');
        btn.className = 'pill';
        btn.dataset.cat = key;
        btn.dataset.active = 'false';
        btn.innerHTML = '<span class="dot" style="background:var(' + CAT_VAR[key] + ')"></span>' + meta.label + ' (' + count + ')';
        wrap.appendChild(btn);
      });

      wrap.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-cat]');
        if (!btn) return;
        activeCat = btn.dataset.cat;
        wrap.querySelectorAll('button[data-cat]').forEach(b => b.dataset.active = b === btn ? 'true' : 'false');
        renderAll();
      });

      const leg = document.getElementById('scatter-legend');
      Object.entries(CATEGORIES).forEach(([k, m]) => {
        const s = document.createElement('span');
        s.style.cssText = 'display:inline-flex;align-items:center;gap:5px;';
        s.innerHTML = '<span class="dot" style="background:var(' + CAT_VAR[k] + ')"></span>' + m.label;
        leg.appendChild(s);
      });
    }

    function renderDetail(n) {
      selectedNum = n;
      const it = ISSUES.find(i => i.n === n) || ISSUES[0];
      document.getElementById('d-num').textContent = '#' + it.n;
      document.getElementById('d-size').textContent = it.size + ' · ' + CATEGORIES[it.cat].label;
      document.getElementById('d-link').href = REPO_ISSUES + it.n;
      document.getElementById('d-title').textContent = it.title;
      document.getElementById('d-tokens').textContent = fmtRange(it);
      document.getElementById('d-impact').textContent = it.impact.toFixed(1) + ' / 10';
      document.getElementById('d-tier').textContent = it.tier === 'Top' ? 'Top (Max)' : it.tier;
      document.getElementById('d-cost-why').textContent = it.costWhy;
      document.getElementById('d-deps').textContent = it.deps;
      document.getElementById('d-rec').textContent = it.rec;

      const lab = document.getElementById('d-labels');
      lab.innerHTML = '';
      it.labels.forEach(l => {
        const s = document.createElement('span');
        s.className = 'tag';
        s.textContent = l;
        lab.appendChild(s);
      });
    }

    function renderScatter() {
      const svg = document.getElementById('scatter-svg');
      const W = 820, H = 500;
      const pad = { top: 28, right: 26, bottom: 52, left: 56 };
      const plotW = W - pad.left - pad.right;
      const plotH = H - pad.top - pad.bottom;

      const minLog = Math.log10(8);
      const maxLog = Math.log10(1900);
      const xScale = k => pad.left + ((Math.log10(Math.max(8, k)) - minLog) / (maxLog - minLog)) * plotW;
      const yScale = imp => pad.top + ((10.1 - imp) / (10.1 - 2.0)) * plotH;

      const xTicks = [15, 50, 150, 400, 800, 1500];
      const yTicks = [2, 4, 6, 8, 10];
      const splitX = xScale(260);
      const splitY = yScale(7.0);

      let out = '';
      out += '<rect x="' + pad.left + '" y="' + pad.top + '" width="' + (splitX - pad.left) + '" height="' + (splitY - pad.top) + '" fill="var(--success)" fill-opacity="0.07" />';
      out += '<rect x="' + splitX + '" y="' + pad.top + '" width="' + (pad.left + plotW - splitX) + '" height="' + (splitY - pad.top) + '" fill="var(--primary)" fill-opacity="0.07" />';
      out += '<rect x="' + pad.left + '" y="' + splitY + '" width="' + (splitX - pad.left) + '" height="' + (pad.top + plotH - splitY) + '" fill="var(--muted)" fill-opacity="0.04" />';
      out += '<rect x="' + splitX + '" y="' + splitY + '" width="' + (pad.left + plotW - splitX) + '" height="' + (pad.top + plotH - splitY) + '" fill="var(--warning)" fill-opacity="0.07" />';

      xTicks.forEach(t => {
        const x = xScale(t);
        out += '<line x1="' + x + '" y1="' + pad.top + '" x2="' + x + '" y2="' + (pad.top + plotH) + '" stroke="var(--grid)" stroke-dasharray="3,3" />';
        out += '<text x="' + x + '" y="' + (pad.top + plotH + 18) + '" text-anchor="middle" fill="var(--muted)" font-size="12">' + fmtK(t) + '</text>';
      });
      yTicks.forEach(t => {
        const y = yScale(t);
        out += '<line x1="' + pad.left + '" y1="' + y + '" x2="' + (pad.left + plotW) + '" y2="' + y + '" stroke="var(--grid)" stroke-dasharray="3,3" />';
        out += '<text x="' + (pad.left - 10) + '" y="' + (y + 4) + '" text-anchor="end" fill="var(--muted)" font-size="12">' + t + '</text>';
      });

      out += '<line x1="' + splitX + '" y1="' + pad.top + '" x2="' + splitX + '" y2="' + (pad.top + plotH) + '" stroke="var(--divider)" stroke-width="1.4" />';
      out += '<line x1="' + pad.left + '" y1="' + splitY + '" x2="' + (pad.left + plotW) + '" y2="' + splitY + '" stroke="var(--divider)" stroke-width="1.4" />';
      out += '<rect x="' + pad.left + '" y="' + pad.top + '" width="' + plotW + '" height="' + plotH + '" fill="none" stroke="var(--border)" />';

      out += '<text x="' + (pad.left + 8) + '" y="' + (pad.top + 17) + '" fill="var(--success)" font-size="12" font-weight="700">DO FIRST · High Impact, Lower Cost</text>';
      out += '<text x="' + (pad.left + plotW - 8) + '" y="' + (pad.top + 17) + '" text-anchor="end" fill="var(--primary)" font-size="12" font-weight="700">BIG BETS · High Impact, High Tokens</text>';
      out += '<text x="' + (pad.left + 8) + '" y="' + (pad.top + plotH - 8) + '" fill="var(--muted)" font-size="12">CHEAP CHORES · Quick Fillers</text>';
      out += '<text x="' + (pad.left + plotW - 8) + '" y="' + (pad.top + plotH - 8) + '" text-anchor="end" fill="var(--warning)" font-size="12">DEFER · Heavy Cost, Lower Urgency</text>';

      out += '<text x="' + (pad.left + plotW / 2) + '" y="' + (H - 10) + '" text-anchor="middle" fill="var(--fg)" font-size="12" font-weight="600">Estimated Token Cost per PR (Log Scale: XS → XL)</text>';
      out += '<text x="16" y="' + (pad.top + plotH / 2) + '" text-anchor="middle" transform="rotate(-90 16 ' + (pad.top + plotH / 2) + ')" fill="var(--fg)" font-size="12" font-weight="600">Player &amp; Visual Impact (1–10)</text>';

      const list = filteredIssues();
      const nodes = list.map(it => {
        const jx = (((it.n * 37) % 11) - 5) * 1.4;
        const jy = (((it.n * 53) % 9) - 4) * 1.2;
        const r = it.tier === 'Top' ? 8 : it.tier === 'Mid' ? 6.5 : 5.5;
        return {
          it, r,
          cx: Math.min(pad.left + plotW - 14, Math.max(pad.left + 14, xScale(midK(it)) + jx)),
          cy: Math.min(pad.top + plotH - 14, Math.max(pad.top + 24, yScale(it.impact) + jy)),
        };
      });

      for (let s = 0; s < 18; s++) {
        for (let i = 0; i < nodes.length; i++) {
          for (let j = i + 1; j < nodes.length; j++) {
            const a = nodes[i], b = nodes[j];
            const dx = b.cx - a.cx, dy = b.cy - a.cy;
            const d = Math.hypot(dx, dy) || 0.01;
            const m = a.r + b.r + 5;
            if (d < m) {
              const p = (m - d) * 0.5;
              a.cx -= (dx / d) * p; a.cy -= (dy / d) * p;
              b.cx += (dx / d) * p; b.cy += (dy / d) * p;
            }
          }
        }
      }

      const boxes = [
        { x: pad.left, y: pad.top, w: 260, h: 24 },
        { x: pad.left + plotW - 260, y: pad.top, w: 260, h: 24 },
        { x: pad.left, y: pad.top + plotH - 22, w: 220, h: 22 },
        { x: pad.left + plotW - 240, y: pad.top + plotH - 22, w: 240, h: 22 },
      ];
      nodes.forEach(({ cx, cy, r }) => boxes.push({ x: cx - r - 1, y: cy - r - 1, w: (r + 1) * 2, h: (r + 1) * 2 }));
      const overlaps = (a, b) => !(a.x + a.w < b.x || b.x + b.w < a.x || a.y + a.h < b.y || b.y + b.h < a.y);

      const labelOrder = [...nodes].sort((a, b) => {
        if (a.it.n === selectedNum) return -1;
        if (b.it.n === selectedNum) return 1;
        if (!!a.it.highlight !== !!b.it.highlight) return a.it.highlight ? -1 : 1;
        return b.it.impact - a.it.impact;
      });
      const placedLabels = new Map();
      labelOrder.forEach(({ it, cx, cy, r }) => {
        if (!(it.highlight || it.n === selectedNum || list.length <= 20)) return;
        const txt = '#' + it.n;
        const w = txt.length * 6.8 + 4, h = 13;
        const cands = [
          { dx: r + 5, dy: 4, a: 'start' }, { dx: -(r + 5), dy: 4, a: 'end' },
          { dx: 0, dy: -(r + 5), a: 'middle' }, { dx: 0, dy: r + 13, a: 'middle' },
          { dx: r + 5, dy: -(r + 3), a: 'start' }, { dx: -(r + 5), dy: -(r + 3), a: 'end' },
          { dx: r + 5, dy: r + 11, a: 'start' }, { dx: -(r + 5), dy: r + 11, a: 'end' },
          { dx: r + 14, dy: -10, a: 'start' }, { dx: -(r + 14), dy: -10, a: 'end' },
          { dx: 0, dy: -(r + 18), a: 'middle' }, { dx: 0, dy: r + 24, a: 'middle' },
        ];
        for (const c of cands) {
          const tx = cx + c.dx, ty = cy + c.dy;
          const bx = c.a === 'start' ? tx : c.a === 'end' ? tx - w : tx - w / 2;
          const box = { x: bx - 1, y: ty - h + 1, w: w + 2, h: h + 2 };
          if (box.x < pad.left + 2 || box.x + box.w > pad.left + plotW - 2 || box.y < pad.top + 2 || box.y + box.h > pad.top + plotH - 2) continue;
          if (!boxes.some(pb => overlaps(box, pb))) {
            boxes.push(box);
            placedLabels.set(it.n, { tx, ty, a: c.a });
            break;
          }
        }
      });

      nodes.forEach(({ it, cx, cy, r }) => {
        const col = 'var(' + CAT_VAR[it.cat] + ')';
        const isSel = it.n === selectedNum;
        out += '<g class="dot-node" data-num="' + it.n + '" opacity="' + (isSel ? 1 : 0.88) + '">';
        if (isSel) out += '<circle cx="' + cx + '" cy="' + cy + '" r="' + (r + 5) + '" fill="none" stroke="var(--fg)" stroke-width="2" />';
        out += '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + col + '" stroke="var(--surface)" stroke-width="1.5" />';
        const lb = placedLabels.get(it.n);
        if (lb) {
          out += '<text x="' + lb.tx + '" y="' + lb.ty + '" text-anchor="' + lb.a + '" fill="var(--fg)" font-size="11.5" font-weight="' + (isSel ? 700 : 500) + '">#' + it.n + '</text>';
        }
        out += '<title>#' + it.n + ' ' + it.title + ' (' + fmtRange(it) + ' tokens, Impact ' + it.impact + '/10, ' + it.tier + ')</title></g>';
      });

      svg.innerHTML = out;
    }

    function renderBars() {
      const list = [...filteredIssues()];
      const cmp = {
        'tokens-asc':  (a, b) => midK(a) - midK(b),
        'tokens-desc': (a, b) => midK(b) - midK(a),
        'roi-desc':    (a, b) => roiScore(b) - roiScore(a),
        'impact-desc': (a, b) => b.impact - a.impact,
        'num-asc':     (a, b) => a.n - b.n,
      }[activeSort];
      list.sort(cmp);
      document.getElementById('bars-count').textContent = list.length + ' issues shown';
      const maxVal = 1600;
      document.getElementById('bars-list').innerHTML = list.map(it => {
        const col = 'var(' + CAT_VAR[it.cat] + ')';
        const leftPct = (it.minK / maxVal) * 100;
        const widthPct = Math.max(1.5, ((it.maxK - it.minK) / maxVal) * 100);
        return '<button class="bar-row" data-num="' + it.n + '" data-selected="' + (it.n === selectedNum) + '">'
          + '<div class="bar-top"><div class="bar-title"><span class="mono" style="font-weight:700">#' + it.n + '</span><span>' + it.title + '</span></div>'
          + '<div class="bar-meta mono"><span style="color:var(--muted)">' + it.tier + '</span><strong>' + fmtRange(it) + '</strong><span class="tag">' + it.impact.toFixed(1) + '</span></div></div>'
          + '<div class="bar-track"><div class="bar-fill-bg" style="width:' + ((it.maxK / maxVal) * 100) + '%;background:' + col + '"></div>'
          + '<div class="bar-fill" style="left:' + leftPct + '%;width:' + widthPct + '%;background:' + col + '"></div></div></button>';
      }).join('');
    }

    function renderRoadmap() {
      const allowed = new Set(filteredIssues().map(i => i.n));
      document.getElementById('roadmap-phases').innerHTML = ROADMAP.map(p => {
        const items = p.items.map(n => ISSUES.find(i => i.n === n)).filter(Boolean);
        return '<div class="phase-card"><div class="phase-head"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">'
          + '<span class="badge">' + p.badge + '</span><h3>' + p.phase + '</h3></div>'
          + '<span class="mono" style="font-size:12px;color:var(--muted)">' + p.est + '</span></div>'
          + '<p style="font-size:12px;color:var(--muted)">' + p.desc + '</p><div class="phase-chips">'
          + items.map(it => '<button class="chip" data-num="' + it.n + '" data-selected="' + (it.n === selectedNum) + '" data-dim="' + (!allowed.has(it.n)) + '">'
            + '<span class="dot" style="background:var(' + CAT_VAR[it.cat] + ')"></span>'
            + '<span class="mono">#' + it.n + '</span><span>' + it.short + '</span>'
            + '<span class="mono" style="color:var(--muted)">' + it.size + '</span></button>').join('')
          + '</div></div>';
      }).join('');
    }

    function renderAll() {
      updateKPIs();
      renderDetail(selectedNum);
      renderScatter();
      renderBars();
      renderRoadmap();
    }

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach(b => b.dataset.active = b === btn ? 'true' : 'false');
        document.getElementById('view-scatter').classList.toggle('hidden', activeTab !== 'scatter');
        document.getElementById('view-bars').classList.toggle('hidden', activeTab !== 'bars');
        document.getElementById('view-roadmap').classList.toggle('hidden', activeTab !== 'roadmap');
        document.getElementById('sort-wrap').classList.toggle('hidden', activeTab !== 'bars');
      });
    });

    document.getElementById('theme-toggle').addEventListener('click', (e) => {
      themeMode = themeMode === 'auto' ? 'dark' : themeMode === 'dark' ? 'light' : 'auto';
      if (themeMode === 'auto') document.documentElement.removeAttribute('data-theme');
      else document.documentElement.setAttribute('data-theme', themeMode);
      e.target.textContent = 'Theme: ' + themeMode[0].toUpperCase() + themeMode.slice(1);
    });

    document.getElementById('tier-filter').addEventListener('change', (e) => { activeTier = e.target.value; renderAll(); });
    document.getElementById('sort-select').addEventListener('change', (e) => { activeSort = e.target.value; renderBars(); });

    ['scatter-svg', 'bars-list', 'roadmap-phases'].forEach(id => {
      document.getElementById(id).addEventListener('click', (e) => {
        const el = e.target.closest('[data-num]');
        if (!el) return;
        selectedNum = Number(el.dataset.num);
        renderAll();
      });
    });

    buildFilters();
    renderAll();
  </script>
</body>
</html>
`;
}

writeFileSync(resolve(ROOT, 'docs/roadmap-effort-map-light.svg'), buildSvg('light'));
writeFileSync(resolve(ROOT, 'docs/roadmap-effort-map-dark.svg'), buildSvg('dark'));
writeFileSync(resolve(ROOT, 'docs/roadmap.html'), buildInteractiveHtml());
console.log('Wrote docs/roadmap-effort-map-light.svg, docs/roadmap-effort-map-dark.svg, and docs/roadmap.html');
