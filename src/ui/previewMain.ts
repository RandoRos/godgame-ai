// UI showcase: real sim world + render view with every HUD widget wired, for screenshot loops.
// Open /ui-preview.html. URL params (all optional):
//   ticks=N   pre-run N sim ticks (default 1200)      mana=N   set player mana
//   demo=raise|lower|swamp|earthquake|tsunami          pin the brush feedback next to the player village
//   tip=<id>  show the power bar tooltip for a button   (raise, lower, swamp, earthquake, tsunami, volcano...)
//   dist=N    camera distance                           open=1   expand the debug panel
//   settings=1  open the visual settings panel           fresh=1  ignore stored render settings
import { createTerrain, createWorld, tickWorld, mulberry32, queueAction, POWER_COST, createQueuedHeights } from '../sim';
import type { PlayerAction, PowerId } from '../sim';
import { createWorldView } from '../render';
import { groundY } from '../render/worldView';
import { DEFAULT_SETTINGS, PRESETS, type RenderSettings } from '../render/settings';
import { DEFAULT_LOOK } from '../render/look';
import {
  createCameraController, createPicker, attachInput, createHud, createPowerBar, createDebugPanel,
  advanceClock, createMinimap, createBrushFeedback, brushModeOf, applyGodCursor, createSettingsPanel,
  SETTINGS_STORAGE_KEY, LOOK_STORAGE_KEY, isLookEnabled, createTsunamiPreviewCache,
} from './index';
import type { Tile } from './picking';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d);

const TICK_MS = 100;
const container = document.getElementById('app')!;
container.style.position = 'relative';

const terrain = createTerrain();
const world = createWorld(terrain);
const rng = mulberry32(12345);
for (let i = 0, n = num('ticks', 1200); i < n; i++) tickWorld(world, rng);
if (q.has('mana')) world.mana[0] = num('mana', 0);

const view = createWorldView(container);
const dom = view.renderer.domElement;
const gy = (x: number, z: number): number => groundY(terrain, x, z);
const camCtl = createCameraController(view.camera, dom, { size: terrain.size, groundY: gy });
if (q.has('dist')) camCtl.setDistance(num('dist', 34));

// Focus on the player's village.
const mine = world.houses.filter((h) => h.tribe === 0);
const home = mine.length
  ? { x: mine.reduce((s, h) => s + h.x + 0.5, 0) / mine.length, z: mine.reduce((s, h) => s + h.z + 0.5, 0) / mine.length }
  : { x: terrain.size / 2, z: terrain.size / 2 };
camCtl.focus(home.x, home.z);

const picker = createPicker(view.camera, dom, () => view.terrainMesh, terrain.size);
const brush = createBrushFeedback(view.scene, { groundY: gy, size: terrain.size });
const cursor = applyGodCursor(container);

const powers: { id: PowerId; label: string; key: string }[] = [
  { id: 'swamp', label: 'Swamp', key: '3' },
  { id: 'earthquake', label: 'Earthquake', key: '4' },
  { id: 'tsunami', label: 'Tsunami', key: '5' },
];
const powerBar = createPowerBar(container, {
  powers: powers.map((p) => ({ ...p, cost: POWER_COST[p.id] })),
  terrain: { raiseKey: '1', lowerKey: '2' },
  locked: [
    { id: 'volcano', label: 'Volcano' },
    { id: 'knight', label: 'Knight' },
    { id: 'armageddon', label: 'Armageddon' },
  ],
  onSelect: () => {},
});
const emit = (a: PlayerAction): void => {
  brush.pulse();
  queueAction(world, a.kind === 'power' ? { ...a, x: a.x + 0.5, z: a.z + 0.5 } : a);
};
const queuedHeights = createQueuedHeights();
const input = attachInput(dom, picker, {
  selected: () => powerBar.selected(),
  affordable: (id) => queuedHeights.canAffordPower(world, 0, id),
  terrainMode: () => powerBar.terrainMode(),
  canEdit: (x, z, op) => queuedHeights.canEdit(world, 0, x, z, op).ok,
}, emit, {
  cornerHeights: (x, z) => queuedHeights.cornerHeights(world, x, z),
  onHover: (p) => { if (!demo) { hover = p?.tile ?? null; brush.setPick(p); } },
});
const hud = createHud(container);
const minimap = createMinimap(container, { onNavigate: (x, z) => camCtl.focus(x, z) });

let speed = 1;
let paused = false;
let fps = 60;
const clock = { acc: 0 };
let hover: Tile | null = null;
const tsunamiPreview = createTsunamiPreviewCache();
if (q.get('open') === '1') localStorage.setItem('gg.debugPanel', JSON.stringify({ open: true, speed: 1 }));
// applySettings is being added to WorldView concurrently; call it only if present.
const applySettings = (patch: Partial<RenderSettings>): void => {
  (view as { applySettings?: (p: Partial<RenderSettings>) => void }).applySettings?.(patch);
};
if (q.get('fresh') === '1') {
  localStorage.removeItem(SETTINGS_STORAGE_KEY);
  localStorage.removeItem(LOOK_STORAGE_KEY);
}
const settings = createSettingsPanel(container, {
  initial: DEFAULT_SETTINGS,
  presets: PRESETS,
  onChange: applySettings,
  look: isLookEnabled(import.meta.env.DEV, location.search)
    ? { initial: DEFAULT_LOOK, onChange: (patch) => view.applyLook(patch) }
    : undefined,
  getFps: () => fps,
  ...(q.get('settings') === '1' ? { open: true } : {}),
});
const debug = createDebugPanel(container, {
  onSpeed: (m) => { speed = m; },
  onPause: (p) => { paused = p; },
  onStep: () => tickWorld(world, rng),
  onOpenSettings: () => settings.toggle(),
});

// Demo: pin the feedback two tiles from the village centre.
const demo = q.get('demo');
if (demo) {
  if (demo === 'lower') powerBar.setTerrainMode('lower');
  else if (demo !== 'raise') powerBar.select(demo as PowerId);
  const tx = Math.floor(home.x + num('dx', 2));
  const tz = Math.floor(home.z + num('dz', 1));
  brush.setPick({ vertex: { x: tx, z: tz }, tile: { x: tx, z: tz }, point: { x: tx + 0.5, z: tz + 0.5 } });
  hover = { x: tx, z: tz };
}
const tip = q.get('tip');
if (tip) {
  setTimeout(() => {
    const labels = [...powerBar.element.querySelectorAll<HTMLElement>('.gg-pbtn')];
    const el = labels.find((b) => b.querySelector('.gg-plabel')?.textContent?.toLowerCase() === tip);
    el?.dispatchEvent(new PointerEvent('pointerenter'));
  }, 300);
}

addEventListener('resize', () => view.resize());
let last = performance.now();
const housesByLevel = [0, 0, 0, 0, 0];
view.renderer.setAnimationLoop((now: number) => {
  const dt = Math.min(now - last, 250);
  last = now;
  fps += (1000 / Math.max(dt, 1) - fps) * 0.1;
  const { steps } = advanceClock(clock, dt, speed, paused, TICK_MS, 8);
  for (let i = 0; i < steps; i++) tickWorld(world, rng);
  housesByLevel.fill(0);
  for (const h of world.houses) housesByLevel[h.level - 1]++;
  debug.update({
    tick: world.tick, fps, walkers: world.walkers.length, houses: world.houses.length,
    housesByLevel, mana: [world.mana[0], world.mana[1]],
  });
  camCtl.update(dt / 1000);
  view.update(world);
  const mode = brushModeOf(powerBar, false, input.levelOp());
  const wave = mode.kind === 'power' && mode.power === 'tsunami' ? tsunamiPreview.evaluate(world, hover) : null;
  brush.setTsunamiPlan(wave);
  brush.setMode(mode.kind === 'power' && mode.power === 'tsunami' ? { ...mode, invalid: wave === null } : mode);
  cursor.set(mode.kind === 'power' ? 'power' : mode.kind === 'lower' ? 'lower' : 'pointer');
  brush.update(dt / 1000);
  powerBar.update(world, {
    mana: queuedHeights.mana(world, 0),
    cooldownLeft: (id) => queuedHeights.powerCooldownLeft(world, 0, id),
  });
  hud.update(world, [queuedHeights.mana(world, 0), queuedHeights.mana(world, 1)]);
  minimap.update(world, camCtl, now);
  view.render();
});

Object.assign(window, { __gg: { world, camCtl, powerBar, brush, minimap, input, settings } });
