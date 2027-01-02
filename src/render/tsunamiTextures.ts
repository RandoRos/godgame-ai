// Tsunami spray sprite atlas (#44), painted once at start-up from a fixed seed (deterministic, no files to load).
// 2x2 cells, RGBA8 linear: A = coverage (sharp-edged water clumps and droplets), R = thickness (dense cores shade a
// little darker, like self-shadowed spray), G = 0..1 height in the cell (lets the shader fade a sheet's ragged top).
//   cell 0: dense whitewater clump ringed by droplets (plume bodies, the crest's whitewater lip)
//   cell 1: vertical sheet of streaks with a ragged, droplet-strewn top (sheets thrown up at landfall, cascades)
//   cell 2: loose droplet spray over a faint mist (spindrift, plume edges)
//   cell 3: radial burst of streaks from the bottom centre (impact bursts)
import * as THREE from 'three';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Cells per side of the atlas. */
export const SPRAY_ATLAS_CELLS = 2;

export function makeSprayAtlas(size = 512, seed = 44): THREE.DataTexture {
  const rnd = rng(seed);
  const cs = size / SPRAY_ATLAS_CELLS;
  // Shapes are laid out for 128 px cells; K scales every radius and offset in pixels to the real cell size.
  const K = cs / 128;
  const dens = new Float32Array(size * size);
  const gauss = (): number => (rnd() + rnd() + rnd() - 1.5) / 1.5;
  // Adds a (possibly stretched, rotated) ellipse with a sharp edge into the density field of cell (cx, cy).
  const blob = (cx: number, cy: number, x: number, y: number, rx0: number, ry0: number, rot: number, amt: number): void => {
    const rx = rx0 * K, ry = ry0 * K;
    const c = Math.cos(rot), s = Math.sin(rot);
    const ext = Math.max(rx, ry) + 1.5;
    const x0 = Math.max(0, Math.floor(x - ext)), x1 = Math.min(cs - 1, Math.ceil(x + ext));
    const y0 = Math.max(0, Math.floor(y - ext)), y1 = Math.min(cs - 1, Math.ceil(y + ext));
    for (let py = y0; py <= y1; py++) {
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - x, dy = py + 0.5 - y;
        const u = (dx * c + dy * s) / rx, v = (-dx * s + dy * c) / ry;
        const r = Math.sqrt(u * u + v * v);
        // Soft rim (~1.5 px of a 128 px cell), then solid.
        const edge = Math.min(1, Math.max(0, (1 - r) * Math.min(rx, ry) / (1.5 * K) + 0.5));
        if (edge <= 0) continue;
        const k = (cy * cs + py) * size + cx * cs + px;
        dens[k] = dens[k]! + amt * edge * (0.75 + 0.25 * (1 - r * r));
      }
    }
  };
  const C = cs / 2;
  // Cell 0: clump.
  for (let i = 0; i < 120; i++) {
    const a = rnd() * Math.PI * 2, d = Math.min(C * 0.62, Math.abs(gauss()) * C * 0.62);
    const r = Math.max(2, (1 - d / (C * 0.8)) * (4 + rnd() * 12));
    blob(0, 0, C + Math.cos(a) * d, C + Math.sin(a) * d * 0.9, r, r * (0.8 + rnd() * 0.4), rnd() * 3, 0.3);
  }
  for (let i = 0; i < 120; i++) {
    const a = rnd() * Math.PI * 2, d = C * (0.45 + 0.5 * Math.sqrt(rnd()));
    const r = 0.7 + rnd() * 1.8 * (1 - d / C);
    blob(0, 0, C + Math.cos(a) * d, C + Math.sin(a) * d, r, r, 0, 1);
  }
  // Cell 1: sheet of streaks, denser at the bottom, ragged top.
  for (let i = 0; i < 130; i++) {
    const x = C + gauss() * C * 0.6;
    const top = cs * (0.15 + 0.35 * rnd()) + Math.abs(x - C) * 0.5;
    const len = (cs * 0.95 - top) * (0.4 + 0.6 * rnd());
    const w = 0.8 + rnd() * 2.4;
    blob(1, 0, x, cs - 4 * K - len / 2, w, len / (2 * K), (rnd() - 0.5) * 0.08, 0.28);
  }
  for (let i = 0; i < 140; i++) {
    const x = C + gauss() * C * 0.6, y = cs * (0.06 + 0.5 * rnd());
    const r = 0.7 + rnd() * 1.6;
    blob(1, 0, x, y, r, r * (1 + rnd() * 2.5), 0, 1);
  }
  // Cell 2: droplets over a faint mist.
  for (let i = 0; i < 24; i++) {
    const a = rnd() * Math.PI * 2, d = Math.abs(gauss()) * C * 0.35, r = 8 + rnd() * 14;
    blob(0, 1, C + Math.cos(a) * d, C + Math.sin(a) * d, r, r, 0, 0.035);
  }
  for (let i = 0; i < 320; i++) {
    const a = rnd() * Math.PI * 2, d = C * 0.9 * Math.sqrt(rnd());
    const r = 0.6 + rnd() * (2.6 - 1.8 * d / C);
    blob(0, 1, C + Math.cos(a) * d, C + Math.sin(a) * d, r, r, 0, 1);
  }
  // Cell 3: radial burst from the bottom centre.
  for (let i = 0; i < 80; i++) {
    const a = -Math.PI / 2 + gauss() * 1.0, d0 = rnd() * C * 0.3, len = C * (0.35 + 0.6 * rnd());
    const d = d0 + len / 2;
    const w = 1 + rnd() * 3 * (1 - d / (C * 1.3));
    blob(1, 1, C + Math.cos(a) * d, cs - 6 * K + Math.sin(a) * d, len / (2 * K), Math.max(0.8, w), a, 0.5);
  }
  for (let i = 0; i < 18; i++) {
    const r = 6 + rnd() * 10;
    blob(1, 1, C + gauss() * C * 0.3, cs - (10 + rnd() * 18) * K, r, r * 0.8, 0, 0.5);
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const lx = (x % cs) / cs, ly = (y % cs) / cs;
      // Window: nothing reaches the cell border (no bleeding between cells in the mips).
      // Wide smooth window so stacked sprites never show a square quad edge.
      const wl = Math.min(1, lx * 5, (1 - lx) * 5, ly * 5, (1 - ly) * 5);
      const win = wl * wl * (3 - 2 * wl);
      const d = dens[y * size + x]!;
      const a = (1 - Math.exp(-d * 2.2)) * win;
      const k = (y * size + x) * 4;
      data[k] = Math.round(Math.min(1, d / 2.5) * 255);
      data[k + 1] = Math.round((1 - ly) * 255);
      data[k + 2] = 0;
      data[k + 3] = Math.round(Math.min(1, a) * 255);
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}
