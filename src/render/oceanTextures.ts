import * as THREE from 'three';

/**
 * Procedural textures for the ocean (render-only, generated once on the CPU):
 * - a tiling detail normal map (value-noise octaves + integer-frequency ripples),
 * - a tiling foam/caustics texture (Worley cells),
 * - a signed distance-to-shore field computed from the smoothed height field.
 */

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return (): number => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Adds one wrapped value-noise octave with `cells` cells per side into `h`. */
function addOctave(h: Float32Array, size: number, cells: number, amp: number, rnd: () => number): void {
  const g = new Float32Array(cells * cells);
  for (let i = 0; i < g.length; i++) g[i] = rnd();
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells;
    const y0 = Math.floor(fy), ty = fy - y0;
    const uy = ty * ty * (3 - 2 * ty);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const x0 = Math.floor(fx), tx = fx - x0;
      const ux = tx * tx * (3 - 2 * tx);
      const a = g[(y0 % cells) * cells + (x0 % cells)];
      const b = g[(y0 % cells) * cells + ((x0 + 1) % cells)];
      const c = g[((y0 + 1) % cells) * cells + (x0 % cells)];
      const d = g[((y0 + 1) % cells) * cells + ((x0 + 1) % cells)];
      h[y * size + x] += ((a * (1 - ux) + b * ux) * (1 - uy) + (c * (1 - ux) + d * ux) * uy) * amp;
    }
  }
}

/** Tiling normal map. RGB = normal (xy = -slope, z up) packed 0..1; mipmapped so distance filters it. */
export function makeWaterNormalTexture(size = 256, seed = 7): THREE.DataTexture {
  const rnd = rng(seed);
  const h = new Float32Array(size * size);
  addOctave(h, size, 8, 0.5, rnd);
  addOctave(h, size, 16, 0.3, rnd);
  addOctave(h, size, 32, 0.16, rnd);
  addOctave(h, size, 64, 0.07, rnd);
  // Directional ripples with integer frequencies so the texture still tiles.
  const swells: [number, number, number][] = [[5, 2, 0.16], [-3, 7, 0.12], [9, -5, 0.08], [-11, -8, 0.05], [14, 3, 0.04]];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let v = 0;
      for (const [kx, ky, a] of swells) v += Math.sin(((kx * x + ky * y) / size) * Math.PI * 2 + kx) * a;
      h[y * size + x] += v;
    }
  }
  const data = new Uint8Array(size * size * 4);
  const strength = 7.0;
  const at = (x: number, y: number): number => h[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      const len = Math.hypot(dx, dy, 1);
      const i = (y * size + x) * 4;
      data[i] = Math.round((-dx / len * 0.5 + 0.5) * 255);
      data[i + 1] = Math.round((-dy / len * 0.5 + 0.5) * 255);
      data[i + 2] = Math.round((1 / len * 0.5 + 0.5) * 255);
      data[i + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Wrapped Worley distances (F1, F2) for a jittered grid of `cells` x `cells` feature points. */
function worley(size: number, cells: number, rnd: () => number, f1: Float32Array, f2: Float32Array): void {
  const px = new Float32Array(cells * cells);
  const py = new Float32Array(cells * cells);
  for (let i = 0; i < cells * cells; i++) {
    px[i] = rnd();
    py[i] = rnd();
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, fy = (y / size) * cells;
      const cx = Math.floor(fx), cy = Math.floor(fy);
      let d1 = 1e9, d2 = 1e9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const gx = cx + i, gy = cy + j;
          const k = (((gy % cells) + cells) % cells) * cells + (((gx % cells) + cells) % cells);
          const dx = gx + px[k] - fx, dy = gy + py[k] - fy;
          const d = Math.sqrt(dx * dx + dy * dy);
          if (d < d1) {
            d2 = d1;
            d1 = d;
          } else if (d < d2) d2 = d;
        }
      }
      f1[y * size + x] = d1;
      f2[y * size + x] = d2;
    }
  }
}

/**
 * Tiling foam / caustics texture (RGBA8, linear):
 * R = bubbly foam lace (Worley cell borders, two scales),
 * G = fbm value noise for coverage break-up,
 * B = caustic web (thin Worley borders),
 * A = small bubbles (inverted F1 of a dense cell grid).
 */
export function makeFoamTexture(size = 256, seed = 11): THREE.DataTexture {
  const rnd = rng(seed);
  const n = size * size;
  const a1 = new Float32Array(n), a2 = new Float32Array(n);
  const b1 = new Float32Array(n), b2 = new Float32Array(n);
  const c1 = new Float32Array(n), c2 = new Float32Array(n);
  const d1 = new Float32Array(n), d2 = new Float32Array(n);
  worley(size, 6, rnd, a1, a2);
  worley(size, 14, rnd, b1, b2);
  worley(size, 5, rnd, c1, c2);
  worley(size, 28, rnd, d1, d2);
  const g = new Float32Array(n);
  addOctave(g, size, 4, 0.5, rnd);
  addOctave(g, size, 8, 0.27, rnd);
  addOctave(g, size, 16, 0.15, rnd);
  addOctave(g, size, 32, 0.08, rnd);
  const ss = (e0: number, e1: number, x: number): number => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const data = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const lace = Math.max(1 - ss(0.0, 0.32, a2[i] - a1[i]), 0.75 * (1 - ss(0.0, 0.22, b2[i] - b1[i])));
    const caustic = 1 - ss(0.0, 0.16, c2[i] - c1[i]);
    const bubble = 1 - ss(0.12, 0.42, d1[i]);
    data[i * 4] = Math.round(Math.min(1, lace) * 255);
    data[i * 4 + 1] = Math.round(Math.min(1, g[i]) * 255);
    data[i * 4 + 2] = Math.round(caustic * 255);
    data[i * 4 + 3] = Math.round(bubble * 255);
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

const INF = 1e20;

/** 1-D squared Euclidean distance transform (Felzenszwalb & Huttenlocher). */
function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) {
      k--;
      s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const dq = q - v[k];
    d[q] = dq * dq + f[v[k]];
  }
}

/** In-place 2-D squared EDT of a w x w grid (0 at features, INF elsewhere). */
function edt2d(grid: Float64Array, w: number): void {
  const f = new Float64Array(w), d = new Float64Array(w), z = new Float64Array(w + 1);
  const v = new Int32Array(w);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < w; y++) f[y] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let y = 0; y < w; y++) grid[y * w + x] = d[y];
  }
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) grid[y * w + x] = d[x];
  }
}

/**
 * Signed distance to the shoreline in world units (positive over water, negative on land),
 * sampled on the same grid as the height field (`width` texels, `res` texels per unit).
 * `surface` holds surface heights; water is where height < waterY. Lightly blurred so iso-lines
 * (surf lines) run smoothly around corners. Writes into `out` (length width * width).
 */
export function computeShoreDistance(surface: ArrayLike<number>, width: number, res: number, waterY: number, out: Float32Array): void {
  const n = width * width;
  const toLand = new Float64Array(n);
  const toWater = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const water = surface[i] < waterY;
    toLand[i] = water ? INF : 0;
    toWater[i] = water ? 0 : INF;
  }
  edt2d(toLand, width);
  edt2d(toWater, width);
  const tmp = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const water = surface[i] < waterY;
    // Half a texel puts the zero crossing between the last land and first water texel.
    const dt = water ? Math.sqrt(toLand[i]) - 0.5 : -(Math.sqrt(toWater[i]) - 0.5);
    // Clamp "no land at all" maps to a large distance.
    tmp[i] = Math.max(-64, Math.min(64 * res, dt)) / res;
  }
  // Two 3x3 box passes: rounds the medial-axis creases of the exact EDT.
  for (let pass = 0; pass < 2; pass++) {
    const src = pass === 0 ? tmp : out;
    const dst = pass === 0 ? out : tmp;
    for (let y = 0; y < width; y++) {
      for (let x = 0; x < width; x++) {
        let acc = 0;
        for (let j = -1; j <= 1; j++) {
          const yy = Math.min(width - 1, Math.max(0, y + j));
          for (let i = -1; i <= 1; i++) {
            const xx = Math.min(width - 1, Math.max(0, x + i));
            acc += src[yy * width + xx];
          }
        }
        dst[y * width + x] = acc / 9;
      }
    }
  }
  out.set(tmp);
}
