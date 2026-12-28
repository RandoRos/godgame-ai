import { createTerrain, createWorld, tickWorld, mulberry32, queueAction, POWER_COST } from './sim';
import type { PlayerAction } from './sim';
import { createWorldView } from './render';
import {
  createCameraController, createPicker, attachInput, createHud,
  createPowerBar, createTileHighlighter,
} from './ui';

const TICK_MS = 100; // fixed simulation step, independent of frame rate
const MAX_STEPS_PER_FRAME = 5;

const container = document.getElementById('app')!;
container.style.position = 'relative';

const terrain = createTerrain();
const world = createWorld(terrain);
const rng = mulberry32(12345);

const view = createWorldView(container);
const dom = view.renderer.domElement;
const camCtl = createCameraController(view.camera, dom, { size: terrain.size });
camCtl.focus(terrain.size / 2, terrain.size / 2);
const picker = createPicker(view.camera, dom, () => view.terrainMesh, terrain.size);
const highlight = createTileHighlighter(view.scene, (x, z) => terrain.heightAt(x, z));
const powerBar = createPowerBar(container, {
  powers: [
    { id: 'swamp', label: 'Swamp', cost: POWER_COST.swamp, key: '1' },
    { id: 'earthquake', label: 'Earthquake', cost: POWER_COST.earthquake, key: '2' },
    { id: 'flood', label: 'Flood', cost: POWER_COST.flood, key: '3' },
  ],
  onSelect: () => {},
});
// UI emits power targets as integer tile coords; the sim expects a continuous point, so aim at the tile centre.
const emit = (a: PlayerAction) =>
  queueAction(world, a.kind === 'power' ? { ...a, x: a.x + 0.5, z: a.z + 0.5 } : a);
const input = attachInput(dom, picker, powerBar, emit, {
  onHover: (p) => highlight.setTile(p?.tile ?? null),
});
const hud = createHud(container);
const onResize = () => view.resize();
addEventListener('resize', onResize);

let last = performance.now();
let acc = 0;
view.renderer.setAnimationLoop((now: number) => {
  const dt = Math.min(now - last, 250);
  last = now;
  acc += dt;
  let steps = 0;
  while (acc >= TICK_MS && steps < MAX_STEPS_PER_FRAME) {
    tickWorld(world, rng);
    acc -= TICK_MS;
    steps++;
  }
  camCtl.update(dt / 1000);
  view.update(world);
  highlight.update();
  powerBar.update(world);
  hud.update(world);
  view.render();
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    view.renderer.setAnimationLoop(null);
    removeEventListener('resize', onResize);
    input.dispose(); powerBar.dispose(); highlight.dispose(); hud.dispose(); camCtl.dispose();
    view.dispose();
    container.replaceChildren();
  });
}
