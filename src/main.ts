import { createTerrain, createWorld, tickWorld, mulberry32, queueAction, drainEvents, POWER_COST } from './sim';
import type { PlayerAction } from './sim';
import { createWorldView } from './render';
import { groundY } from './render/worldView';
import { DEFAULT_SETTINGS, PRESETS } from './render/settings';
import {
  createCameraController, createPicker, attachInput, createHud,
  createPowerBar, createDebugPanel, advanceClock,
  createMinimap, createBrushFeedback, brushModeOf, applyGodCursor, createSettingsPanel,
  createCommandBar, createGameOverOverlay, createAlertFeed,
  type PowerSource,
} from './ui';

const TICK_MS = 100; // fixed simulation step, independent of frame rate
const MAX_STEPS_PER_FRAME = 8; // caps catch-up so 20x speed slows down instead of stalling a frame

const container = document.getElementById('app')!;
container.style.position = 'relative';

const terrain = createTerrain();
const world = createWorld(terrain);
const rng = mulberry32(12345);

const view = createWorldView(container);
const dom = view.renderer.domElement;
const gy = (x: number, z: number) => groundY(terrain, x, z);
const camCtl = createCameraController(view.camera, dom, { size: terrain.size, groundY: gy });
camCtl.focus(terrain.size / 2, terrain.size / 2);
const picker = createPicker(view.camera, dom, () => view.terrainMesh, terrain.size);
let disarmOrder = () => {};
const powerBar = createPowerBar(container, {
  powers: [
    { id: 'swamp', label: 'Swamp', cost: POWER_COST.swamp, key: '3' },
    { id: 'earthquake', label: 'Earthquake', cost: POWER_COST.earthquake, key: '4' },
    { id: 'flood', label: 'Flood', cost: POWER_COST.flood, key: '5' },
  ],
  terrain: { raiseKey: '1', lowerKey: '2', onMode: () => disarmOrder() },
  locked: [
    { id: 'volcano', label: 'Volcano' },
    { id: 'knight', label: 'Knight' },
    { id: 'armageddon', label: 'Armageddon' },
  ],
  onSelect: (id) => { if (id !== null) disarmOrder(); },
});
const commandBar = createCommandBar(container, {
  onSettle: () => {
    queueAction(world, { kind: 'clearBanner', tribe: 0 });
    queueAction(world, { kind: 'setStance', tribe: 0, stance: 'settle' });
  },
  onOrderArm: (mode) => { if (mode !== null) powerBar.select(null); },
  onCancel: () => {
    if (powerBar.selected() !== null) {
      powerBar.select(null);
      return;
    }
    queueAction(world, { kind: 'clearBanner', tribe: 0 });
    queueAction(world, { kind: 'setStance', tribe: 0, stance: 'settle' });
  },
  hasArmedPower: () => powerBar.selected() !== null,
});
disarmOrder = () => commandBar.setOrderTarget(null);
const alerts = createAlertFeed(container, { onFocus: (x, z) => camCtl.focus(x, z) });
const gameOver = createGameOverOverlay(container, { onRestart: () => location.reload() });
const brush = createBrushFeedback(view.scene, { groundY: gy, size: terrain.size });
const cursor = applyGodCursor(container);
// UI emits power targets as integer tile coords; the sim expects a continuous point, so aim at the tile centre.
const emit = (a: PlayerAction) => {
  brush.pulse();
  queueAction(world, a.kind === 'power' ? { ...a, x: a.x + 0.5, z: a.z + 0.5 } : a);
};
const powerSource: PowerSource = {
  selected: () => powerBar.selected(),
  affordable: (id) => powerBar.affordable(id),
  terrainMode: () => powerBar.terrainMode(),
  orderTarget: () => commandBar.orderTarget(),
  onOrderIssued: () => commandBar.setOrderTarget(null),
};
const input = attachInput(dom, picker, powerSource, emit, { onHover: (p) => brush.setPick(p) });
const minimap = createMinimap(container, { onNavigate: (x, z) => camCtl.focus(x, z) });
const hud = createHud(container);
let speed = 1;
let paused = false;
let fps = 60;
const clock = { acc: 0 };
const settings = createSettingsPanel(container, {
  initial: DEFAULT_SETTINGS,
  presets: PRESETS,
  onChange: (patch) => view.applySettings(patch),
  getFps: () => fps,
  getBackend: () => view.backend(),
});
const debug = createDebugPanel(container, {
  onSpeed: (m) => { speed = m; },
  onPause: (p) => { paused = p; },
  onStep: () => tickWorld(world, rng),
  onOpenSettings: () => settings.toggle(),
});
const onResize = () => view.resize();
addEventListener('resize', onResize);

let last = performance.now();
let disposed = false;
const housesByLevel = [0, 0, 0, 0, 0];
void view.ready.then(() => {
  if (disposed) return;
  last = performance.now();
  view.renderer.setAnimationLoop((now: number) => {
    const dt = Math.max(0, Math.min(now - last, 250));
    last = now;
    fps += (1000 / Math.max(dt, 1) - fps) * 0.1;
    const { steps } = advanceClock(clock, dt, speed, paused, TICK_MS, MAX_STEPS_PER_FRAME);
    for (let i = 0; i < steps; i++) tickWorld(world, rng);
    const events = drainEvents(world);
    alerts.pushEvents(events, now);
    alerts.update(now);
    housesByLevel.fill(0);
    for (const h of world.houses) housesByLevel[h.level - 1]++;
    debug.update({
      tick: world.tick, fps, walkers: world.walkers.length, houses: world.houses.length,
      housesByLevel, mana: [world.mana[0], world.mana[1]],
    });
    camCtl.update(dt / 1000);
    view.update(world, events);
    const mode = brushModeOf(powerBar);
    brush.setMode(mode);
    cursor.set(commandBar.orderTarget() !== null || mode.kind === 'power' ? 'power' : mode.kind === 'lower' ? 'lower' : 'pointer');
    brush.update(dt / 1000);
    minimap.update(world, camCtl, now);
    powerBar.update(world);
    commandBar.update(world);
    hud.update(world);
    gameOver.update(world);
    view.render();
  });
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposed = true;
    view.renderer.setAnimationLoop(null);
    removeEventListener('resize', onResize);
    input.dispose(); settings.dispose(); debug.dispose(); powerBar.dispose(); commandBar.dispose(); alerts.dispose(); gameOver.dispose(); brush.dispose(); minimap.dispose(); cursor.dispose(); hud.dispose(); camCtl.dispose();
    view.dispose();
    container.replaceChildren();
  });
}
