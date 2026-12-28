import * as THREE from 'three';
import { createWorldView, groundY } from './worldView';
import { WATER_LEVEL } from '../sim/types';
import type { Terrain, TribeId, WorldState } from '../sim/types';

const SIZE = 64;
const N = SIZE + 1;

/** One preview settlement: tile (x, z), tribe and house tier; the tile (and a ring for big tiers) is flattened. */
export const PREVIEW_HOUSES: { x: number; z: number; tribe: TribeId; level: number }[] = [
  { x: 12, z: 12, tribe: 0, level: 1 },
  { x: 18, z: 10, tribe: 0, level: 2 },
  { x: 10, z: 20, tribe: 0, level: 3 },
  { x: 16, z: 26, tribe: 0, level: 4 },
  { x: 12, z: 40, tribe: 0, level: 5 },
  { x: 50, z: 30, tribe: 1, level: 1 },
  { x: 46, z: 44, tribe: 1, level: 2 },
  { x: 40, z: 52, tribe: 1, level: 3 },
  { x: 50, z: 50, tribe: 1, level: 4 },
  { x: 28, z: 52, tribe: 1, level: 5 },
];

/** Island with a central mountain, a bay and flattened house pads; obeys the sim's 1-level step rule. */
class FakeTerrain implements Terrain {
  readonly size = SIZE;
  readonly heights = new Float32Array(N * N);
  constructor() {
    const h = this.heights;
    for (let z = 0; z <= SIZE; z++) {
      for (let x = 0; x <= SIZE; x++) {
        const d1 = Math.hypot(x - 32, z - 32);
        const hill = 14 * Math.exp(-(d1 * d1) / 140);
        const d2 = Math.hypot(x - 14, z - 48);
        const hill2 = 3 * Math.exp(-(d2 * d2) / 60);
        const sea = -6 * Math.exp(-(Math.hypot(x - 52, z - 12) ** 2) / 150);
        const edge = Math.min(x, z, SIZE - x, SIZE - z);
        const falloff = Math.min(1, edge / 8);
        const v = (1.2 + hill + hill2 + sea + Math.sin(x * 0.5) * Math.cos(z * 0.4) * 0.6) * falloff - (1 - falloff) * 3;
        h[z * N + x] = Math.max(-4, Math.min(12, Math.round(v)));
      }
    }
    for (let i = 0; i < h.length; i++) this.propagate(i);
    for (const s of PREVIEW_HOUSES) {
      const r = s.level >= 5 ? 2 : s.level >= 3 ? 1 : 0;
      const lvl = Math.max(1, h[(s.z) * N + s.x]);
      for (let z = s.z - r; z <= s.z + 1 + r; z++) for (let x = s.x - r; x <= s.x + 1 + r; x++) h[z * N + x] = lvl;
      for (let z = s.z - r; z <= s.z + 1 + r; z++) for (let x = s.x - r; x <= s.x + 1 + r; x++) this.propagate(z * N + x);
    }
  }
  /** Same rule as the sim: 8-neighbours differ by at most one level. */
  private propagate(start: number): void {
    const h = this.heights;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % N, z = (i - x) / N;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if ((!dx && !dz) || nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const j = nz * N + nx;
          if (h[j] > h[i] + 1) h[j] = h[i] + 1;
          else if (h[j] < h[i] - 1) h[j] = h[i] - 1;
          else continue;
          stack.push(j);
        }
      }
    }
  }
  heightAt(x: number, z: number): number {
    const cx = Math.min(SIZE, Math.max(0, Math.round(x)));
    const cz = Math.min(SIZE, Math.max(0, Math.round(z)));
    return this.heights[cz * N + cx];
  }
  raise(): void {}
  lower(): void {}
  isFlat(x: number, z: number): boolean {
    if (x < 0 || z < 0 || x >= SIZE || z >= SIZE) return false;
    const h = this.heights, k = z * N + x;
    const a = h[k];
    return a > WATER_LEVEL && h[k + 1] === a && h[k + N] === a && h[k + N + 1] === a;
  }
}

/**
 * Render-only preview with a fake world.
 * Query params: angle, dist, height (camera y), x, z, lookY (camera target), sunT (freeze the sun at time t),
 * tier=1..5 (frame the blue house of that tier up close), red=1 (use the red one).
 */
export function startPreview(container: HTMLElement): () => void {
  const view = createWorldView(container);
  const terrain = new FakeTerrain();
  const world: WorldState = { tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [] };
  PREVIEW_HOUSES.forEach((s, i) => world.houses.push({ id: i * 4, tribe: s.tribe, x: s.x + 0.5, z: s.z + 0.5, level: s.level }));
  for (let i = 0; i < 40; i++) {
    const home = PREVIEW_HOUSES[i % PREVIEW_HOUSES.length];
    world.walkers.push({ id: 100 + i, tribe: home.tribe, x: home.x + 0.5, z: home.z + 0.5, strength: 10 + (i % 5) * 15 });
  }
  for (let dz = 0; dz < 3; dz++) for (let dx = 0; dx < 3; dx++) if (dx + dz < 4) world.swamps.push({ x: 34 + dx, z: 46 + dz, tribe: 1 });

  let raf = 0;
  let hq = true;
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'q') {
      hq = !hq;
      view.setQuality(hq ? 'high' : 'low');
    }
  };
  window.addEventListener('keydown', onKey);
  const onResize = (): void => view.resize();
  window.addEventListener('resize', onResize);

  // Optional fixed camera for screenshots, e.g. preview.html?angle=0.8&dist=14&height=9&x=18&z=20
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d);
  const tier = num('tier', 0);
  const focus = tier ? PREVIEW_HOUSES.find((s) => s.level === tier && s.tribe === (q.get('red') === '1' ? 1 : 0)) : undefined;
  const fy = focus ? terrain.heightAt(focus.x, focus.z) : 7;
  const cam = {
    angle: q.has('angle') ? Number(q.get('angle')) : focus ? 0.5 : undefined,
    dist: num('dist', focus ? 0.75 + tier * 0.42 : 56),
    height: num('height', focus ? fy + 0.45 + tier * 0.24 : 30),
    x: num('x', focus ? focus.x + 0.5 : 32),
    z: num('z', focus ? focus.z + 0.5 : 32),
    lookY: num('lookY', focus ? fy + 0.1 + tier * 0.07 : 7),
  };
  // Debug: hide=veg,houses,walkers hides layers by mesh name prefix.
  const hide = (q.get('hide') ?? '').split(',').filter(Boolean);
  // Debug probe for screenshot reviews: __probe(u, v) -> what is under normalised screen point (u, v).
  const rc = new THREE.Raycaster();
  Object.assign(window as object, {
    __view: view,
    __probe: (u: number, v: number) => {
      rc.setFromCamera(new THREE.Vector2(u * 2 - 1, 1 - v * 2), view.camera);
      const hit = rc.intersectObjects(view.scene.children.filter((o) => o.visible && o.name !== ''), false)[0]
        ?? rc.intersectObject(view.terrainMesh, false)[0];
      return hit ? `${hit.object.name || 'terrain'}@${hit.point.x.toFixed(2)},${hit.point.y.toFixed(2)},${hit.point.z.toFixed(2)}` : 'sky';
    },
    /** Labels a cols x rows grid: object name, entity surface id (aMat) or terrain height band. */
    __labels: (cols: number, rows: number) => {
      const out: string[] = [];
      const targets = view.scene.children.filter((o) => o.visible && o.name !== '');
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          rc.setFromCamera(new THREE.Vector2(((i + 0.5) / cols) * 2 - 1, 1 - ((j + 0.5) / rows) * 2), view.camera);
          const a = rc.intersectObjects(targets, false)[0];
          const b = rc.intersectObject(view.terrainMesh, false)[0];
          const hit = a && (!b || a.distance < b.distance) ? a : b;
          if (!hit) out.push('sky');
          else if (!hit.object.name) out.push(hit.point.y < 0.2 ? 'water' : `terrain${Math.round(hit.point.y)}`);
          else {
            const m = (hit.object as THREE.Mesh).geometry.getAttribute('aMat');
            out.push(m && hit.face ? `${hit.object.name}:m${m.getX(hit.face.a)}` : hit.object.name);
          }
        }
      }
      return out.join('|');
    },
  });
  const sunT = q.has('sunT') ? Number(q.get('sunT')) : undefined;
  const t0 = performance.now();
  const loop = (): void => {
    const t = (performance.now() - t0) / 1000;
    const ts = sunT ?? t;
    // slow sun arc
    const a = 0.5 + 0.35 * Math.sin(ts * 0.15);
    view.sun.position.set(32 + Math.cos(ts * 0.1) * 70, 20 + a * 70, 32 + Math.sin(ts * 0.1) * 70);
    // Walkers move in 100 ms steps like the sim tick; some stand still.
    const tick = Math.floor(t * 10);
    world.walkers.forEach((w, i) => {
      const home = PREVIEW_HOUSES[i % PREVIEW_HOUSES.length];
      const ang = (i % 4 === 0 ? 0 : tick * 0.03) + i;
      const r = 0.9 + (i % 3) * 0.5;
      w.x = home.x + 0.5 + Math.cos(ang) * r;
      w.z = home.z + 0.5 + Math.sin(ang) * r;
    });
    // orbiting camera
    const ca = cam.angle ?? t * 0.08;
    const cx = cam.x + Math.cos(ca) * cam.dist, cz = cam.z + Math.sin(ca) * cam.dist;
    view.camera.position.set(cx, Math.max(cam.height, groundY(terrain, cx, cz) + 0.8), cz);
    view.camera.lookAt(cam.x, cam.lookY, cam.z);
    view.update(world);
    if (hide.length) view.scene.traverse((o) => { if (hide.some((h) => o.name.startsWith(h))) o.visible = false; });
    view.render();
    raf = requestAnimationFrame(loop);
  };
  loop();
  return () => {
    cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    view.dispose();
  };
}
