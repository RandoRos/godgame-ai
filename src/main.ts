import { createTerrain, createWorld, tickWorld, mulberry32 } from './sim';
import { createWorldView } from './render';
import { createCameraController, createPicker, attachBrush, createHud } from './ui';

const TICK_MS = 100; // fixed simulation step, independent of frame rate
const MAX_STEPS_PER_FRAME = 5;

const container = document.body;
container.style.margin = '0';
container.style.overflow = 'hidden';

const terrain = createTerrain();
const world = createWorld(terrain);
const rng = mulberry32(12345);

const view = createWorldView(container);
const camCtl = createCameraController(view.camera, view.renderer.domElement);
camCtl.focus(terrain.size / 2, terrain.size / 2);
const picker = createPicker(view.camera, view.renderer.domElement, () => view.terrainMesh);
attachBrush(view.renderer.domElement, picker, {
  raise: (x, z) => terrain.raise(x, z),
  lower: (x, z) => terrain.lower(x, z),
});
const hud = createHud(container);
addEventListener('resize', () => view.resize());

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
  hud.update(world);
  view.render();
});
