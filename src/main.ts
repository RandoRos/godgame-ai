import {
  createTerrain, createWorld, tickWorld, mulberry32, queueAction, drainEvents, POWER_COST, SCULPT_COST, createQueuedHeights,
} from './sim';
import type { PlayerAction } from './sim';
import { createWorldView } from './render';
import { groundY } from './render/worldView';
import { DEFAULT_SETTINGS, PRESETS } from './render/settings';
import {
  createCameraController, startingCameraFor, createPicker, attachInput, createHud,
  createPowerBar, createDebugPanel, advanceClock,
  createMinimap, createBrushFeedback, brushModeOf, applyGodCursor, createSettingsPanel, isLookEnabled,
  createCommandBar, createGameOverOverlay, createAlertFeed,
  createLoadingScreen, nextPaint, createInspectTooltip, createAudio, createFireAudio,
  createEditWarningCache, effectiveTerrainOp, createTsunamiPreviewCache, parseSandbox, applySandboxCheats, formatGameTime,
  type PowerSource, type PickResult,
} from './ui';

const TICK_MS = 100; // fixed simulation step, independent of frame rate
const MAX_STEPS_PER_FRAME = 8; // caps catch-up so 20x speed slows down instead of stalling a frame

const container = document.getElementById('app')!;
container.style.position = 'relative';

// Boot runs in stages behind the loading screen (src/ui/loadingScreen.ts), yielding a paint between
// stages so the bar moves. Disposers run in reverse on HMR, so a reload mid-boot cleans up too.
const disposers: Array<() => void> = [];
let disposed = false;
const loading = createLoadingScreen();
disposers.push(() => loading.dispose());

async function stage(id: string): Promise<boolean> {
  loading.stage(id);
  performance.mark(`gg-boot:${id}`);
  await nextPaint();
  return !disposed;
}

async function boot(): Promise<void> {
  if (!(await stage('land'))) return;
  const terrain = createTerrain();
  loading.progress(0.4);
  await nextPaint();
  if (disposed) return;
  // Dev sandbox (`/?sandbox`, dev builds only): a premade world for testing expensive powers. See docs/ui/debug-panel.md.
  const sandbox = parseSandbox(import.meta.env.DEV, location.search);
  const world = createWorld(terrain, sandbox?.worldSeed ?? 1);
  const rng = mulberry32(12345);
  if (sandbox) {
    for (let i = 0; i < sandbox.warpTicks; i++) {
      tickWorld(world, rng);
      if (i % 600 === 0) drainEvents(world);
    }
    drainEvents(world);
    applySandboxCheats(world);
    console.info(`[sandbox] world seed ${sandbox.worldSeed}, starts at ${formatGameTime(world.tick)}; blue mana stays full, no power cooldowns`);
  }
  // One sim step; the sandbox refills the player's mana after each.
  const step = sandbox ? () => { tickWorld(world, rng); applySandboxCheats(world); } : () => tickWorld(world, rng);

  if (!(await stage('paint'))) return;
  // Creates the renderer and starts its async init; texture bakes, sky, materials and layers are built here.
  const view = createWorldView(container);
  disposers.push(() => view.dispose());
  // Surface init failures through the boot error path instead of an unhandled rejection.
  const ready = view.ready.then(() => null, (e: unknown) => e ?? new Error('Renderer init failed'));
  loading.progress(0.5);
  await nextPaint();
  if (disposed) return;
  const dom = view.renderer.domElement;
  const gy = (x: number, z: number) => groundY(terrain, x, z);
  const startCam = startingCameraFor(world, sandbox ? 1 : 0); // the sandbox opens on the rival's coastal village
  const camCtl = createCameraController(view.camera, dom, {
    size: terrain.size, groundY: gy, target: startCam.target, yaw: startCam.yaw,
  });
  disposers.push(() => camCtl.dispose());
  const picker = createPicker(view.camera, dom, () => view.terrainMesh, terrain.size);
  let disarmOrder = () => {};
  const powerBar = createPowerBar(container, {
    powers: [
      { id: 'swamp', label: 'Swamp', cost: POWER_COST.swamp, key: '3' },
      { id: 'earthquake', label: 'Earthquake', cost: POWER_COST.earthquake, key: '4' },
      { id: 'tsunami', label: 'Tsunami', cost: POWER_COST.tsunami, key: '5' },
    ],
    terrain: { raiseKey: '1', lowerKey: '2', cost: SCULPT_COST, onMode: (m) => { if (m !== null) disarmOrder(); } },
    locked: [
      { id: 'volcano', label: 'Volcano' },
      { id: 'knight', label: 'Knight' },
      { id: 'armageddon', label: 'Armageddon' },
    ],
    onSelect: (id) => { if (id !== null) disarmOrder(); },
  });
  disposers.push(() => powerBar.dispose());
  const commandBar = createCommandBar(container, {
    onSettle: () => {
      queueAction(world, { kind: 'clearBanner', tribe: 0 });
      queueAction(world, { kind: 'setStance', tribe: 0, stance: 'settle' });
    },
    onOrderArm: (mode) => { if (mode !== null) powerBar.clearAll(); },
    onCancel: () => {
      if (powerBar.hasActiveTool()) {
        powerBar.clearAll();
        return;
      }
      queueAction(world, { kind: 'clearBanner', tribe: 0 });
      queueAction(world, { kind: 'setStance', tribe: 0, stance: 'settle' });
    },
    hasArmedPower: () => powerBar.hasActiveTool(),
  });
  disposers.push(() => commandBar.dispose());
  disarmOrder = () => commandBar.setOrderTarget(null);
  const alerts = createAlertFeed(container, { onFocus: (x, z) => camCtl.focus(x, z) });
  disposers.push(() => alerts.dispose());
  const gameOver = createGameOverOverlay(container, { onRestart: () => location.reload() });
  disposers.push(() => gameOver.dispose());
  const brush = createBrushFeedback(view.scene, { groundY: gy, size: terrain.size });
  disposers.push(() => brush.dispose());
  const inspectTip = createInspectTooltip(container);
  disposers.push(() => inspectTip.dispose());
  const cursor = applyGodCursor(container);
  disposers.push(() => cursor.dispose());
  let lastPick: PickResult | null = null;
  // UI emits power targets as integer tile coords; the sim expects a continuous point, so aim at the tile centre.
  const emit = (a: PlayerAction) => {
    brush.pulse();
    queueAction(world, a.kind === 'power' ? { ...a, x: a.x + 0.5, z: a.z + 0.5 } : a);
  };
  // Drag-to-level and paused mana/cooldown checks read the projected state after queued actions (#117, #135).
  const queuedHeights = createQueuedHeights();
  const powerSource: PowerSource = {
    selected: () => powerBar.selected(),
    affordable: (id) => queuedHeights.canAffordPower(world, 0, id),
    terrainMode: () => powerBar.terrainMode(),
    canEdit: (x, z, op) => queuedHeights.canEdit(world, 0, x, z, op).ok,
    orderTarget: () => commandBar.orderTarget(),
    onOrderIssued: () => commandBar.setOrderTarget(null),
    onRightCancel: () => {
      if (commandBar.orderTarget() !== null) commandBar.setOrderTarget(null);
      else if (powerBar.hasActiveTool()) powerBar.clearAll();
    },
  };
  const input = attachInput(dom, picker, powerSource, emit, {
    cornerHeights: (x, z) => queuedHeights.cornerHeights(world, x, z),
    onHover: (p, screen) => {
      lastPick = p;
      brush.setPick(p);
      inspectTip.setHover(p?.tile ?? null, screen ?? null);
    },
  });
  disposers.push(() => input.dispose());
  const minimap = createMinimap(container, { onNavigate: (x, z) => camCtl.focus(x, z) });
  disposers.push(() => minimap.dispose());
  const hud = createHud(container);
  disposers.push(() => hud.dispose());
  let speed = 1;
  let paused = false;
  let fps = 60;
  const clock = { acc: 0 };
  // Sound (#71, #77): one AudioContext, unlocked on the first click or key press; the fire crackle follows the fires.
  const audio = createAudio();
  disposers.push(() => audio.dispose());
  const fireAudio = createFireAudio(audio, import.meta.env.BASE_URL);
  const settings = createSettingsPanel(container, {
    initial: DEFAULT_SETTINGS,
    presets: PRESETS,
    onChange: (patch) => view.applySettings(patch),
    look: isLookEnabled(import.meta.env.DEV, location.search)
      ? { initial: view.getLook(), onChange: (patch) => view.applyLook(patch) }
      : undefined,
    getFps: () => fps,
    getBackend: () => view.backend(),
    audio: { onChange: (s) => audio.setSettings(s) },
  });
  disposers.push(() => settings.dispose());
  const debug = createDebugPanel(container, {
    onSpeed: (m) => { speed = m; },
    onPause: (p) => { paused = p; },
    onStep: step,
    onOpenSettings: () => settings.toggle(),
  });
  disposers.push(() => debug.dispose());
  const onResize = () => view.resize();
  addEventListener('resize', onResize);
  disposers.push(() => removeEventListener('resize', onResize));
  loading.progress(0.75);
  await nextPaint();
  if (disposed) return;
  // First full build of terrain mesh, vegetation, houses and walkers.
  view.update(world);

  if (!(await stage('renderer'))) return;
  // Terrain photo textures (fetched since createWorldView); falls back to procedural layers on failure.
  await view.loadTextures((p) => loading.progress(p * 0.9));
  if (disposed) return;
  const initError = await ready;
  if (disposed) return;
  if (initError !== null) throw initError;
  console.info(`[boot] renderer backend: ${view.backend()}`);
  if (import.meta.env.DEV) {
    // Dev-only console handle for testers (#17); stripped from production builds.
    Object.assign(window, { __gg: { renderStats: () => view.renderStats(), info: view.renderer.info } });
    disposers.push(() => { Reflect.deleteProperty(window, '__gg'); });
  }

  if (!(await stage('shaders'))) return;
  // Build pipelines asynchronously before the first frame (including initially hidden banners & VFX).
  await view.warmUp((p) => loading.progress(p));
  if (disposed) return;

  if (!(await stage('light'))) return;
  // Two warm-up frames behind the screen: the first builds whatever compileAsync could not
  // (post passes, shadow and reflection targets), the second confirms a steady frame.
  camCtl.update(0);
  view.update(world, []);
  view.render();
  loading.progress(0.5);
  await nextPaint();
  if (disposed) return;
  view.update(world, []);
  view.render();
  await nextPaint();
  if (disposed) return;

  // Game time starts now: the loop (and so the clock) only runs from the reveal on.
  let last = performance.now();
  const housesByLevel = [0, 0, 0, 0, 0];
  const editWarnings = createEditWarningCache(); // #115: warn (never block) before an edit costs the player houses
  const tsunamiPreview = createTsunamiPreviewCache(); // #44: the predicted wave under the cursor
  view.renderer.setAnimationLoop((now: number) => {
    const dt = Math.max(0, Math.min(now - last, 250));
    last = now;
    fps += (1000 / Math.max(dt, 1) - fps) * 0.1;
    const { steps } = advanceClock(clock, dt, speed, paused, TICK_MS, MAX_STEPS_PER_FRAME);
    for (let i = 0; i < steps; i++) step();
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
    view.update(world, events, clock.acc / TICK_MS); // sub-tick fraction for interpolating effects (Tsunami, #44)
    fireAudio.update(view.fireSounds(), view.camera);
    const order = commandBar.orderTarget();
    const tMode = powerBar.selected() === null && order === null ? powerBar.terrainMode() : null;
    // The op a click would fire: during a drag-to-level the levelling op (#117, 'level' = nothing fires there),
    // else the armed tool inverted while Shift/Ctrl is held. Warn (never block) before it costs the player houses (#115).
    const level = tMode !== null ? input.levelOp() : null;
    const op = level === 'raise' || level === 'lower' ? level : effectiveTerrainOp(tMode, brush.inverted());
    const editCheck = op !== null && level !== 'level' && lastPick ? queuedHeights.canEdit(world, 0, lastPick.tile.x, lastPick.tile.z, op) : null;
    const warning = op !== null && level !== 'level' && lastPick && editCheck?.ok ? editWarnings.evaluate(world, 0, lastPick.tile.x, lastPick.tile.z, op) : null;
    const mode = order !== null ? { kind: 'none' as const } : brushModeOf(powerBar, editCheck ? !editCheck.ok : false, level, warning !== null);
    const wave = mode.kind === 'power' && mode.power === 'tsunami' ? tsunamiPreview.evaluate(world, lastPick?.tile ?? null) : null;
    brush.setTsunamiPlan(wave);
    brush.setMode(mode.kind === 'power' && mode.power === 'tsunami' ? { ...mode, invalid: wave === null } : mode);
    brush.setWarnTiles(warning?.tiles ?? null);
    cursor.set(order !== null || mode.kind === 'power' ? 'power' : mode.kind === 'lower' ? 'lower' : 'pointer');
    brush.update(dt / 1000);
    inspectTip.setBlockReason(editCheck && !editCheck.ok ? editCheck.reason : null);
    inspectTip.setEditWarning(warning?.text ?? null);
    inspectTip.update(world, order === null && mode.kind === 'none');
    minimap.update(world, camCtl, now);
    powerBar.update(world, {
      mana: queuedHeights.mana(world, 0),
      cooldownLeft: (id) => queuedHeights.powerCooldownLeft(world, 0, id),
    });
    commandBar.update(world);
    hud.update(world, [queuedHeights.mana(world, 0), queuedHeights.mana(world, 1)]);
    gameOver.update(world);
    view.render();
  });
  disposers.push(() => view.renderer.setAnimationLoop(null));
  performance.mark('gg-boot:reveal');
  const revealAt = performance.now();
  await loading.reveal();
  const timings = loading.timings().map((t) => `${t.id} ${Math.round(t.ms)}ms`).join(', ');
  console.info(`[boot] ${timings}; reveal at ${Math.round(revealAt)}ms after navigation`);
}

boot().catch((err: unknown) => {
  if (disposed) return;
  console.error('[boot] startup failed', err);
  loading.fail(err);
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disposed = true;
    for (const d of disposers.reverse()) {
      try { d(); } catch (e) { console.warn('[hmr] dispose failed', e); }
    }
    container.replaceChildren();
  });
}
