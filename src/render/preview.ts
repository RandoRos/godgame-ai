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
        this.heights[z * 65 + x] = (1.2 + hill + hill2 + sea + Math.sin(x * 0.5) * Math.cos(z * 0.4) * 0.2) * falloff - (1 - falloff) * 3;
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
  const spots: [number, number, 0 | 1][] = [[20, 20, 0], [22, 24, 0], [18, 26, 0], [45, 40, 1], [48, 44, 1], [43, 46, 1], [30, 30, 0]];
  spots.forEach(([x, z, tribe], i) => world.houses.push({ id: i, tribe, x, z, level: i % 3 }));
  for (let i = 0; i < 24; i++) world.walkers.push({ id: i, tribe: (i % 2) as 0 | 1, x: 0, z: 0, strength: 10 });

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

  const t0 = performance.now();
  const loop = (): void => {
    const t = (performance.now() - t0) / 1000;
    // slow sun arc
    const a = 0.5 + 0.35 * Math.sin(t * 0.15);
    view.sun.position.set(32 + Math.cos(t * 0.1) * 70, 20 + a * 70, 32 + Math.sin(t * 0.1) * 70);
    world.walkers.forEach((w, i) => {
      const home = spots[i % spots.length];
      const ang = t * 0.4 + i;
      w.x = home[0] + Math.cos(ang) * (2 + (i % 3));
      w.z = home[1] + Math.sin(ang) * (2 + (i % 3));
    });
    // orbiting camera
    const ca = t * 0.08;
    view.camera.position.set(32 + Math.cos(ca) * 55, 38, 32 + Math.sin(ca) * 55);
    view.camera.lookAt(32, 2, 32);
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
