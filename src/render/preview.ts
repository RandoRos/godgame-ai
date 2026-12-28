import { createWorldView } from './worldView';
import type { Terrain, WorldState } from '../sim/types';

class FakeTerrain implements Terrain {
  readonly size = 64;
  readonly heights = new Float32Array(65 * 65);
  constructor() {
    for (let z = 0; z <= 64; z++) {
      for (let x = 0; x <= 64; x++) {
        const d1 = Math.hypot(x - 32, z - 32);
        const hill = 14 * Math.exp(-(d1 * d1) / 140);
        const d2 = Math.hypot(x - 14, z - 48);
        const hill2 = 3 * Math.exp(-(d2 * d2) / 60);
        const sea = -6 * Math.exp(-(Math.hypot(x - 52, z - 12) ** 2) / 150);
        const edge = Math.min(x, z, 64 - x, 64 - z);
        const falloff = Math.min(1, edge / 8);
        const h = (1.2 + hill + hill2 + sea + Math.sin(x * 0.5) * Math.cos(z * 0.4) * 0.2) * falloff - (1 - falloff) * 3;
        // Integer levels like the real sim, so the preview shows the same stepped coast.
        this.heights[z * 65 + x] = Math.max(-4, Math.min(12, Math.round(h)));
      }
    }
  }
  heightAt(x: number, z: number): number {
    const cx = Math.min(63.999, Math.max(0, x));
    const cz = Math.min(63.999, Math.max(0, z));
    const x0 = Math.floor(cx), z0 = Math.floor(cz);
    const fx = cx - x0, fz = cz - z0;
    const h = this.heights;
    const a = h[z0 * 65 + x0], b = h[z0 * 65 + x0 + 1], c = h[(z0 + 1) * 65 + x0], d = h[(z0 + 1) * 65 + x0 + 1];
    return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + d * fx) * fz;
  }
  raise(): void {}
  lower(): void {}
  isFlat(x: number, z: number): boolean {
    return this.heightAt(x, z) > 0.3;
  }
}

export function startPreview(container: HTMLElement): () => void {
  const view = createWorldView(container);
  const terrain = new FakeTerrain();
  const world: WorldState = { tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [] };
  const spots: [number, number, 0 | 1][] = [[17, 19, 0], [21, 16, 0], [14, 23, 0], [46, 41, 1], [49, 45, 1], [43, 47, 1], [12, 44, 0], [17, 49, 0], [50, 38, 1]];
  spots.forEach(([x, z, tribe], i) => world.houses.push({ id: i, tribe, x: x + 0.5, z: z + 0.5, level: (i % 3) + 1 }));
  for (let i = 0; i < 30; i++) world.walkers.push({ id: 100 + i, tribe: spots[i % spots.length][2], x: 0, z: 0, strength: 10 });
  for (let dz = 0; dz < 3; dz++) for (let dx = 0; dx < 3; dx++) if (dx + dz < 4) world.swamps.push({ x: 26 + dx, z: 46 + dz, tribe: 1 });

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
  const cam = {
    angle: q.has('angle') ? Number(q.get('angle')) : undefined,
    dist: num('dist', 56),
    height: num('height', 30),
    x: num('x', 32),
    z: num('z', 32),
    lookY: num('lookY', 7),
  };
  const t0 = performance.now();
  const loop = (): void => {
    const t = (performance.now() - t0) / 1000;
    // slow sun arc
    const a = 0.5 + 0.35 * Math.sin(t * 0.15);
    view.sun.position.set(32 + Math.cos(t * 0.1) * 70, 20 + a * 70, 32 + Math.sin(t * 0.1) * 70);
    // Walkers move in 100 ms steps like the sim tick; some stand still.
    const tick = Math.floor(t * 10);
    world.walkers.forEach((w, i) => {
      const home = spots[i % spots.length];
      const ang = (i % 4 === 0 ? 0 : tick * 0.04) + i;
      w.x = home[0] + 0.5 + Math.cos(ang) * (2 + (i % 3));
      w.z = home[1] + 0.5 + Math.sin(ang) * (2 + (i % 3));
    });
    // orbiting camera
    const ca = cam.angle ?? t * 0.08;
    view.camera.position.set(cam.x + Math.cos(ca) * cam.dist, cam.height, cam.z + Math.sin(ca) * cam.dist);
    view.camera.lookAt(cam.x, cam.lookY, cam.z);
    view.update(world);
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
