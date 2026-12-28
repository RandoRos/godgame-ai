// UI showcase: real sim world + render view with every HUD widget wired, for screenshot loops.
// Open /ui-preview.html. URL params (all optional):
//   ticks=N   pre-run N sim ticks (default 1200)      mana=N   set player mana
//   demo=raise|lower|swamp|earthquake|flood            pin the brush feedback next to the player village
//   tip=<id>  show the power bar tooltip for a button   (raise, lower, swamp, earthquake, flood, volcano...)
//   dist=N    camera distance                           open=1   expand the debug panel
import { createTerrain, createWorld, tickWorld, mulberry32, queueAction, POWER_COST } from '../sim';
import type { PlayerAction, PowerId } from '../sim';
import { createWorldView } from '../render';
import { groundY } from '../render/worldView';
import {
  createCameraController, createPicker, attachInput, createHud, createPowerBar, createDebugPanel,
  advanceClock, createMinimap, createBrushFeedback, brushModeOf, applyGodCursor,
} from './index';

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
  { id: 'flood', label: 'Flood', key: '5' },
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
const input = attachInput(dom, picker, powerBar, emit, { onHover: (p) => { if (!demo) brush.setPick(p); } });
const hud = createHud(container);
const minimap = createMinimap(container, { onNavigate: (x, z) => camCtl.focus(x, z) });

let speed = 1;
let paused = false;
let fps = 60;
const clock = { acc: 0 };
if (q.get('open') === '1') localStorage.setItem('gg.debugPanel', JSON.stringify({ open: true, speed: 1 }));
const debug = createDebugPanel(container, {
  onSpeed: (m) => { speed = m; },
  onPause: (p) => { paused = p; },
  onStep: () => tickWorld(world, rng),
  onQuality: (ql) => view.setQuality(ql),
});

// Demo: pin the feedback two tiles from the village centre.
const demo = q.get('demo');
if (demo) {
  if (demo === 'lower') powerBar.setTerrainMode('lower');
  else if (demo !== 'raise') powerBar.select(demo as PowerId);
  const vx = Math.round(home.x + 2);
  const vz = Math.round(home.z + 1);
  brush.setPick({ vertex: { x: vx, z: vz }, tile: { x: vx, z: vz }, point: { x: vx, z: vz } });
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
  const mode = brushModeOf(powerBar);
  brush.setMode(mode);
  cursor.set(mode.kind === 'power' ? 'power' : mode.kind === 'lower' ? 'lower' : 'pointer');
  brush.update(dt / 1000);
  powerBar.update(world);
  hud.update(world);
  minimap.update(world, camCtl, now);
  view.render();
});

Object.assign(window, { __gg: { world, camCtl, powerBar, brush, minimap, input } });
