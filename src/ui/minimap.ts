import type { WorldState } from '../sim/types';
import { fireMarker, mapToWorld, mapTransform, terrainPixels, worldToMap, type MapTransform } from './minimapLogic';
import { acquireTheme, createPanel, injectCss, releaseTheme } from './theme';

/** What the minimap needs from the camera. `createCameraController` satisfies this. */
export interface MinimapCamera {
  getTarget(): { x: number; z: number };
  /** Ground footprint of the view, 4 points in order (bottom-left, bottom-right, top-right, top-left). */
  getFrustumCorners(): { x: number; z: number }[];
  /** Camera yaw in radians; used when `rotate` is on. */
  getYaw?(): number;
}

export interface MinimapOptions {
  /** Click / drag on the map: move the camera here (world units). */
  onNavigate?(x: number, z: number): void;
  /** Minimum ms between redraws. Default 150. Terrain colours are rebuilt only when heights change. */
  intervalMs?: number;
  /** Turn the map with the camera so "forward" points up. Default true. */
  rotate?: boolean;
  /** Map side in CSS px at 900px viewport height (scales with the HUD unit). Default 200. */
  sizePx?: number;
}

export interface Minimap {
  /** Redraw if the throttle allows. Call once per frame; cheap otherwise. */
  update(world: WorldState, camera?: MinimapCamera | null, nowMs?: number): void;
  /** Redraw on the next update regardless of the throttle. */
  invalidate(): void;
  readonly element: HTMLElement;
  dispose(): void;
}

const CSS = `
.gg-mini{position:absolute;left:calc(16 * var(--u));top:calc(16 * var(--u));z-index:5;--c:calc(12 * var(--u))}
.gg-mini>.gg-body{padding:calc(9 * var(--u))}
.gg-mini-wrap{position:relative;width:calc(var(--mini) * var(--u));height:calc(var(--mini) * var(--u));border-radius:calc(4 * var(--u));overflow:hidden;
  box-shadow:0 0 0 calc(1 * var(--u)) #0a0703,0 0 0 calc(2 * var(--u)) rgba(230,192,106,.7),inset 0 0 calc(18 * var(--u)) rgba(0,0,0,.6)}
.gg-mini canvas{display:block;width:100%;height:100%;cursor:pointer;touch-action:none}
.gg-mini-wrap::after{content:"";position:absolute;inset:0;pointer-events:none;border-radius:inherit;box-shadow:inset 0 0 calc(14 * var(--u)) rgba(0,10,20,.65);background:radial-gradient(120% 90% at 50% 0%,rgba(140,230,255,.10),transparent 55%)}
.gg-mini-n{position:absolute;width:calc(18 * var(--u));height:calc(18 * var(--u));margin:calc(-9 * var(--u)) 0 0 calc(-9 * var(--u));border-radius:50%;display:grid;place-items:center;pointer-events:none;
  font-size:calc(10 * var(--u));font-weight:800;color:#2a1a06;background:radial-gradient(circle at 35% 30%,#fff3c4,#d9ad52 60%,#8a5f1e);box-shadow:0 0 0 calc(1 * var(--u)) #1a1004,0 calc(1 * var(--u)) calc(3 * var(--u)) rgba(0,0,0,.6)}
`;

const PPT = 4; // terrain texture pixels per tile
const TRIBE_FILL = ['#3d9bff', '#ff4a3c'] as const;
const WALKER_FILL = ['#bfe2ff', '#ffc2b8'] as const;

/**
 * Top-left minimap in an ornate frame: height-tinted terrain with cliff shading, houses as tribe dots,
 * walkers as tiny dots, swamps, and the camera's ground footprint. Click or drag to navigate.
 */
export function createMinimap(container: HTMLElement, opts: MinimapOptions = {}): Minimap {
  acquireTheme();
  const style = injectCss(CSS);
  const { root, body } = createPanel('gg-mini');
  root.style.setProperty('--mini', String(opts.sizePx ?? 200));
  root.setAttribute('aria-label', 'Minimap');
  const wrap = document.createElement('div');
  wrap.className = 'gg-mini-wrap';
  const canvas = document.createElement('canvas');
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', 'Minimap. Click or drag to move the camera.');
  const north = document.createElement('div');
  north.className = 'gg-mini-n';
  north.textContent = 'N';
  north.title = 'North';
  wrap.append(canvas, north);
  body.append(wrap);
  container.append(root);

  const ctx = canvas.getContext('2d')!;
  const terrainCanvas = document.createElement('canvas');
  const tctx = terrainCanvas.getContext('2d')!;
  const interval = opts.intervalMs ?? 150;
  const rotate = opts.rotate ?? true;

  let snapshot: Float32Array | null = null;
  let snapSize = -1;
  let last = -Infinity;
  let dirty = true;
  let xf: MapTransform | null = null;
  let dragging: number | null = null;

  function terrainChanged(world: WorldState): boolean {
    const h = world.terrain.heights;
    if (!snapshot || snapSize !== world.terrain.size || snapshot.length !== h.length) return true;
    for (let i = 0; i < h.length; i++) if (snapshot[i] !== h[i]) return true;
    return false;
  }
  function rebuildTerrain(world: WorldState): void {
    const size = world.terrain.size;
    snapshot = Float32Array.from(world.terrain.heights);
    snapSize = size;
    const W = size * PPT;
    if (terrainCanvas.width !== W) { terrainCanvas.width = W; terrainCanvas.height = W; }
    const img = new ImageData(terrainPixels(snapshot, size, PPT) as Uint8ClampedArray<ArrayBuffer>, W, W);
    tctx.putImageData(img, 0, 0);
  }

  function draw(world: WorldState, cam: MinimapCamera | null | undefined, nowMs = performance.now()): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const css = wrap.clientWidth || 200;
    const px = Math.round(css * dpr);
    if (canvas.width !== px) { canvas.width = px; canvas.height = px; }
    if (terrainChanged(world)) rebuildTerrain(world);
    const size = world.terrain.size;
    const yaw = rotate ? (cam?.getYaw?.() ?? 0) : 0;
    const t = mapTransform(size, px, yaw, rotate);
    xf = t;

    // Sea.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createRadialGradient(px * 0.5, px * 0.45, px * 0.1, px * 0.5, px * 0.5, px * 0.75);
    g.addColorStop(0, '#1c6a9e');
    g.addColorStop(1, '#0a2f52');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, px, px);

    // Terrain.
    ctx.save();
    ctx.translate(px / 2, px / 2);
    ctx.rotate(t.angle);
    ctx.scale(t.scale, t.scale);
    ctx.translate(-size / 2, -size / 2);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(terrainCanvas, 0, 0, size, size);
    // Flowing rivers & highland springs (from world.ecology).
    const eco = world.ecology;
    if (eco && eco.size === size) {
      ctx.fillStyle = 'rgba(72, 224, 240, 0.85)';
      for (let z = 0; z < size; z++) {
        for (let x = 0; x < size; x++) {
          if (eco.flow[z * size + x]! > 0) ctx.fillRect(x, z, 1, 1);
        }
      }
      ctx.fillStyle = '#d8ffff';
      for (const sp of eco.springs) ctx.fillRect(sp.x, sp.z, 1.1, 1.1);
    }
    ctx.fillStyle = 'rgba(40,58,22,.85)';
    for (const s of world.swamps) ctx.fillRect(s.x, s.z, 1, 1);
    ctx.restore();

    // Walkers, then houses on top.
    const wr = Math.max(1, 0.9 * dpr);
    for (const w of world.walkers) {
      const p = worldToMap(w.x, w.z, t);
      ctx.fillStyle = WALKER_FILL[w.tribe];
      ctx.fillRect(p.x - wr, p.y - wr, wr * 2, wr * 2);
    }
    ctx.lineWidth = Math.max(1, dpr);
    ctx.strokeStyle = 'rgba(8,10,14,.9)';
    for (const h of world.houses) {
      const p = worldToMap(h.x + 0.5, h.z + 0.5, t);
      ctx.beginPath();
      ctx.arc(p.x, p.y, (1.6 + h.level * 0.45) * dpr, 0, Math.PI * 2);
      ctx.fillStyle = TRIBE_FILL[h.tribe];
      ctx.fill();
      ctx.stroke();
    }

    // Fires (#77): burning houses flash, ruins are charcoal dots.
    for (const f of world.fires ?? []) {
      const mk = fireMarker(f.stage, f.level, nowMs);
      if (!mk) continue;
      const p = worldToMap(f.x + 0.5, f.z + 0.5, t); // same offset as the house dots it replaces
      ctx.beginPath();
      ctx.arc(p.x, p.y, mk.radius * dpr, 0, Math.PI * 2);
      ctx.fillStyle = mk.fill;
      ctx.fill();
      ctx.stroke();
    }

    // Active rally / attack banners (diamond ping markers).
    for (const tribe of [0, 1] as const) {
      const b = world.banners[tribe];
      if (!b) continue;
      const p = worldToMap(b.x + 0.5, b.z + 0.5, t);
      const r = 4.2 * dpr;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - r);
      ctx.lineTo(p.x + r, p.y);
      ctx.lineTo(p.x, p.y + r);
      ctx.lineTo(p.x - r, p.y);
      ctx.closePath();
      ctx.fillStyle = tribe === 1 ? '#ff4a3a' : world.stances[0] === 'attack' ? '#ffaa38' : '#66d0ff';
      ctx.fill();
      ctx.lineWidth = Math.max(1.2, 1.3 * dpr);
      ctx.strokeStyle = '#fff5cc';
      ctx.stroke();
    }

    // Camera footprint.
    if (cam) {
      const corners = cam.getFrustumCorners();
      if (corners.length >= 3) {
        ctx.beginPath();
        corners.forEach((c, i) => {
          const p = worldToMap(c.x, c.z, t);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.closePath();
        ctx.fillStyle = 'rgba(255,226,140,.13)';
        ctx.fill();
        ctx.lineJoin = 'round';
        ctx.lineWidth = 3 * dpr;
        ctx.strokeStyle = 'rgba(20,12,2,.55)';
        ctx.stroke();
        ctx.lineWidth = 1.5 * dpr;
        ctx.strokeStyle = '#ffd97a';
        ctx.stroke();
      }
      const tg = worldToMap(cam.getTarget().x, cam.getTarget().z, t);
      ctx.beginPath();
      ctx.arc(tg.x, tg.y, 2.2 * dpr, 0, Math.PI * 2);
      ctx.fillStyle = '#fff3c4';
      ctx.fill();
    }

    // North marker on the rim, pointing at world -z.
    const nDir = { x: Math.sin(t.angle), y: -Math.cos(t.angle) };
    const r = 0.5 - 14 / 200;
    north.style.left = `${(0.5 + nDir.x * r) * 100}%`;
    north.style.top = `${(0.5 + nDir.y * r) * 100}%`;
  }

  let lastWorld: WorldState | null = null;
  let lastCam: MinimapCamera | null | undefined = null;

  const navigate = (e: PointerEvent): void => {
    if (!xf || !opts.onNavigate) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0) return;
    const k = xf.px / rect.width;
    const w = mapToWorld((e.clientX - rect.left) * k, (e.clientY - rect.top) * k, xf);
    const s = xf.size;
    opts.onNavigate(Math.min(s, Math.max(0, w.x)), Math.min(s, Math.max(0, w.z)));
    dirty = true;
  };
  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    dragging = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    navigate(e);
  };
  const onMove = (e: PointerEvent): void => {
    if (dragging === e.pointerId) navigate(e);
  };
  const onUp = (e: PointerEvent): void => {
    if (dragging !== e.pointerId) return;
    dragging = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onWheel = (e: WheelEvent): void => e.preventDefault();
  const onContext = (e: Event): void => e.preventDefault();
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerup', onUp);
  canvas.addEventListener('pointercancel', onUp);
  canvas.addEventListener('lostpointercapture', onUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('contextmenu', onContext);

  return {
    update(world, camera, nowMs = performance.now()) {
      lastWorld = world;
      lastCam = camera;
      // While dragging, redraw every frame so the footprint tracks the pointer.
      if (!dirty && dragging === null && nowMs - last < interval) return;
      last = nowMs;
      dirty = false;
      draw(world, camera, nowMs);
    },
    invalidate() {
      dirty = true;
      if (lastWorld) draw(lastWorld, lastCam);
    },
    element: root,
    dispose() {
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('lostpointercapture', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('contextmenu', onContext);
      root.remove();
      style.remove();
      releaseTheme();
    },
  };
}
