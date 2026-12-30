import * as THREE from 'three';

/**
 * Procedural, seamlessly tiling terrain textures, generated once at startup (deterministic, no assets).
 *
 * Two DataArrayTextures with one layer per surface type (see TERRAIN_LAYERS):
 * - albedo: sRGB RGB + height in A (used for height-based blending)
 * - detail: R,G = tangent-space normal XY (0.5-centred), B = roughness, A = cavity/AO
 */
export const TERRAIN_LAYERS = { grass: 0, dirt: 1, sand: 2, rock: 3, snow: 4 } as const;
const LAYER_COUNT = 5;
export const TERRAIN_TEX_SIZE = 512;

export interface TerrainTextures {
  albedo: THREE.DataArrayTexture;
  detail: THREE.DataArrayTexture;
  /** Layer edge length in texels (all layers share it). */
  readonly size: number;
  /** Copies of one layer's albedo and detail bytes (RGBA8, size² texels each). */
  readLayer(layer: number): { albedo: Uint8Array; detail: Uint8Array };
  /** True once `layer` holds valid pixels (either generated at startup or written via `writeLayer`). */
  isPopulated(layer: number): boolean;
  /** Generates and returns one procedural layer's bytes on demand (for skipped layers or photo->procedural toggle). */
  bakeProcedural(layer: number): { albedo: Uint8Array; detail: Uint8Array };
  /** Overwrites one layer (RGBA8, size² texels each) and flags both textures for upload (mips are rebuilt). */
  writeLayer(layer: number, albedo: Uint8Array, detail: Uint8Array): void;
  dispose(): void;
}

/** Small deterministic PRNG (render-only; independent of the sim rng). */
function rngFrom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashI(x: number, y: number, s: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Periodic value noise: period p lattice cells across the texture, smooth, in [0,1). */
function makeNoise(p: number, seed: number): (u: number, v: number) => number {
  const lat = new Float32Array(p * p);
  for (let y = 0; y < p; y++) for (let x = 0; x < p; x++) lat[y * p + x] = hashI(x, y, seed);
  return (u, v) => {
    const fx = u * p, fy = v * p;
    let x0 = Math.floor(fx), y0 = Math.floor(fy);
    const tx = fx - x0, ty = fy - y0;
    x0 = ((x0 % p) + p) % p;
    y0 = ((y0 % p) + p) % p;
    const x1 = (x0 + 1) % p, y1 = (y0 + 1) % p;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const a = lat[y0 * p + x0], b = lat[y0 * p + x1], c = lat[y1 * p + x0], d = lat[y1 * p + x1];
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
}

function makeFbm(p: number, octaves: number, seed: number, gain = 0.5): (u: number, v: number) => number {
  const ns: ((u: number, v: number) => number)[] = [];
  for (let o = 0; o < octaves; o++) ns.push(makeNoise(p << o, seed + o * 977));
  let norm = 0;
  for (let o = 0, a = 1; o < octaves; o++, a *= gain) norm += a;
  return (u, v) => {
    let s = 0, a = 1;
    for (let o = 0; o < octaves; o++, a *= gain) s += ns[o](u, v) * a;
    return s / norm;
  };
}

/** Periodic Worley noise. Returns F1, F2 (in cell units) and the id hash of the nearest cell. */
function makeWorley(p: number, seed: number): (u: number, v: number, out: Float32Array) => void {
  const jx = new Float32Array(p * p), jy = new Float32Array(p * p);
  for (let y = 0; y < p; y++) {
    for (let x = 0; x < p; x++) {
      jx[y * p + x] = hashI(x, y, seed);
      jy[y * p + x] = hashI(x, y, seed + 1);
    }
  }
  return (u, v, out) => {
    const fx = u * p, fy = v * p;
    const cx = Math.floor(fx), cy = Math.floor(fy);
    let f1 = 9, f2 = 9, id = 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const gx = cx + dx, gy = cy + dy;
        const wx = ((gx % p) + p) % p, wy = ((gy % p) + p) % p;
        const k = wy * p + wx;
        const px = gx + 0.1 + jx[k] * 0.8, py = gy + 0.1 + jy[k] * 0.8;
        const d = Math.hypot(px - fx, py - fy);
        if (d < f1) {
          f2 = f1;
          f1 = d;
          id = hashI(wx, wy, seed + 7);
        } else if (d < f2) f2 = d;
      }
    }
    out[0] = f1;
    out[1] = f2;
    out[2] = id;
  };
}

interface Layer {
  /** linear-ish working colour 0..1 (written as sRGB bytes) */
  r: Float32Array;
  g: Float32Array;
  b: Float32Array;
  h: Float32Array;
  rough: Float32Array;
}

function newLayer(N: number): Layer {
  const k = N * N;
  return { r: new Float32Array(k), g: new Float32Array(k), b: new Float32Array(k), h: new Float32Array(k), rough: new Float32Array(k) };
}

const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const sat = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
const sstep = (a: number, b: number, v: number): number => {
  const t = sat((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** Stamps an elongated soft stroke (grass blade, twig) with wrap-around. */
function stroke(
  L: Layer, N: number, x: number, y: number, ang: number, len: number, width: number,
  col: [number, number, number], height: number, taper = true,
): void {
  const steps = Math.max(2, Math.ceil(len * 1.5));
  const cx = Math.cos(ang), cy = Math.sin(ang);
  const r = Math.max(0.5, width);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const px = x + cx * len * t, py = y + cy * len * t;
    const w = taper ? r * (1 - t * 0.8) : r;
    const hh = height * (taper ? 0.4 + 0.6 * t : 1);
    const ix0 = Math.floor(px - w - 1), ix1 = Math.ceil(px + w + 1);
    const iy0 = Math.floor(py - w - 1), iy1 = Math.ceil(py + w + 1);
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        const d = Math.hypot(ix - px, iy - py);
        const a = sat(1 - d / (w + 0.5));
        if (a <= 0) continue;
        const k = (((iy % N) + N) % N) * N + (((ix % N) + N) % N);
        if (hh * a + 0.001 < L.h[k]) continue;
        L.h[k] = Math.max(L.h[k], hh * a);
        L.r[k] = mix(L.r[k], col[0], a);
        L.g[k] = mix(L.g[k], col[1], a);
        L.b[k] = mix(L.b[k], col[2], a);
      }
    }
  }
}

/** Stamps a rounded pebble (dome) with wrap-around. */
function pebble(L: Layer, N: number, x: number, y: number, rx: number, ry: number, ang: number, col: [number, number, number], height: number, rough: number): void {
  const R = Math.max(rx, ry) + 1;
  const c = Math.cos(ang), s = Math.sin(ang);
  for (let iy = Math.floor(y - R); iy <= Math.ceil(y + R); iy++) {
    for (let ix = Math.floor(x - R); ix <= Math.ceil(x + R); ix++) {
      const dx = ix - x, dy = iy - y;
      const lx = (dx * c + dy * s) / rx, ly = (-dx * s + dy * c) / ry;
      const d2 = lx * lx + ly * ly;
      if (d2 >= 1) continue;
      const dome = Math.sqrt(1 - d2);
      const k = (((iy % N) + N) % N) * N + (((ix % N) + N) % N);
      const hh = height * (0.3 + 0.7 * dome);
      if (hh < L.h[k]) continue;
      const edge = sstep(0, 0.35, dome);
      L.h[k] = hh;
      const shade = 0.75 + 0.3 * dome;
      L.r[k] = mix(L.r[k], col[0] * shade, edge);
      L.g[k] = mix(L.g[k], col[1] * shade, edge);
      L.b[k] = mix(L.b[k], col[2] * shade, edge);
      L.rough[k] = mix(L.rough[k], rough, edge);
    }
  }
}

function grassLayer(N: number): Layer {
  const L = newLayer(N);
  const rnd = rngFrom(11);
  const base = makeFbm(4, 5, 101);
  const clump = makeFbm(8, 3, 131);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, k = y * N + x;
      const n = base(u, v);
      // Soil showing between blades: dark, low.
      L.r[k] = mix(0.09, 0.13, n);
      L.g[k] = mix(0.16, 0.22, n);
      L.b[k] = mix(0.04, 0.06, n);
      L.h[k] = 0.05 * n;
      L.rough[k] = 0.95;
    }
  }
  const BLADES = Math.round(N * N * 0.085);
  for (let i = 0; i < BLADES; i++) {
    const x = rnd() * N, y = rnd() * N;
    const c = clump(x / N, y / N);
    const t = rnd();
    // Lush mid green, with lighter tips and a few yellow/olive blades.
    const g: [number, number, number] =
      t < 0.05 ? [0.46, 0.56, 0.16] : t < 0.2 ? [0.2, 0.56, 0.12] : [mix(0.1, 0.2, rnd()), mix(0.46, 0.68, rnd()), mix(0.08, 0.15, rnd())];
    const shade = 0.75 + 0.35 * c;
    const ang = rnd() * Math.PI * 2;
    stroke(L, N, x, y, ang, 3 + rnd() * 7, 0.6 + rnd() * 0.5, [g[0] * shade, g[1] * shade, g[2] * shade], 0.35 + 0.65 * rnd() * (0.6 + 0.4 * c));
  }
  // Tiny flowers, sparse.
  for (let i = 0; i < N * N * 0.0006; i++) {
    const t = rnd();
    const col: [number, number, number] = t < 0.5 ? [0.95, 0.95, 0.9] : t < 0.8 ? [0.98, 0.85, 0.3] : [0.75, 0.55, 0.9];
    pebble(L, N, rnd() * N, rnd() * N, 1.2, 1.2, 0, col, 1.0, 0.8);
  }
  for (let k = 0; k < N * N; k++) {
    L.rough[k] = mix(0.98, 0.82, L.h[k]);
    // Self-shadowing: deeper in the sward = darker.
    const ao = 0.72 + 0.28 * sat(L.h[k] * 1.4);
    L.r[k] *= ao;
    L.g[k] *= ao;
    L.b[k] *= ao;
  }
  return L;
}

function dirtLayer(N: number): Layer {
  const L = newLayer(N);
  const rnd = rngFrom(23);
  const f = makeFbm(6, 5, 211);
  const fine = makeNoise(128, 223);
  const W = makeWorley(10, 227);
  const w = new Float32Array(3);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, k = y * N + x;
      const n = f(u, v), g = fine(u, v);
      W(u, v, w);
      const crack = 1 - sstep(0.0, 0.06, w[1] - w[0]);
      const t = sat(n * 1.2 - 0.1);
      L.r[k] = mix(0.32, 0.46, t) * (0.9 + 0.2 * g);
      L.g[k] = mix(0.24, 0.34, t) * (0.9 + 0.2 * g);
      L.b[k] = mix(0.15, 0.22, t) * (0.9 + 0.2 * g);
      L.h[k] = 0.35 * n + 0.08 * g - crack * 0.2;
      L.rough[k] = 0.92;
      L.r[k] *= 1 - crack * 0.35;
      L.g[k] *= 1 - crack * 0.35;
      L.b[k] *= 1 - crack * 0.35;
    }
  }
  for (let i = 0; i < 900; i++) {
    const s = 1 + rnd() * rnd() * 7;
    const tone = 0.35 + rnd() * 0.35;
    const col: [number, number, number] = [tone * 1.05, tone * 0.98, tone * 0.9];
    pebble(L, N, rnd() * N, rnd() * N, s, s * (0.6 + rnd() * 0.4), rnd() * 3.14, col, 0.55 + 0.45 * rnd(), 0.7);
  }
  for (let i = 0; i < 120; i++) {
    stroke(L, N, rnd() * N, rnd() * N, rnd() * 6.28, 6 + rnd() * 14, 0.7, [0.3, 0.22, 0.14], 0.45, false);
  }
  return L;
}

function sandLayer(N: number): Layer {
  const L = newLayer(N);
  const rnd = rngFrom(37);
  const warp = makeFbm(4, 3, 301);
  const f = makeFbm(8, 4, 311);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, k = y * N + x;
      const wv = warp(u, v);
      // Wind ripples: integer frequency keeps the pattern periodic.
      const rip = 0.5 + 0.5 * Math.sin((v * 14 + u * 2 + wv * 1.6) * Math.PI * 2);
      const ripple = Math.pow(rip, 1.6);
      const grain = hashI(x, y, 313);
      const n = f(u, v);
      L.h[k] = 0.55 * ripple + 0.25 * n + 0.1 * grain;
      const t = 0.55 + 0.25 * n + 0.15 * ripple;
      const dark = grain > 0.93 ? 0.7 : grain < 0.03 ? 1.12 : 1;
      L.r[k] = mix(0.62, 0.86, t) * dark;
      L.g[k] = mix(0.52, 0.76, t) * dark;
      L.b[k] = mix(0.34, 0.54, t) * dark;
      L.rough[k] = 0.9;
    }
  }
  // Shell fragments and small pebbles.
  for (let i = 0; i < 160; i++) {
    const s = 0.8 + rnd() * 1.8;
    pebble(L, N, rnd() * N, rnd() * N, s, s * 0.7, rnd() * 3, rnd() < 0.5 ? [0.92, 0.88, 0.8] : [0.5, 0.45, 0.38], 0.8, 0.6);
  }
  return L;
}

function rockLayer(N: number): Layer {
  const L = newLayer(N);
  const W = makeWorley(7, 401);
  const W2 = makeWorley(19, 409);
  const f = makeFbm(4, 6, 411, 0.55);
  const lich = makeFbm(6, 4, 419);
  const w = new Float32Array(3), w2 = new Float32Array(3);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, k = y * N + x;
      W(u, v, w);
      W2(u, v, w2);
      const n = f(u, v);
      const big = sstep(0.0, 0.12, w[1] - w[0]);
      const small = sstep(0.0, 0.08, w2[1] - w2[0]);
      // Strata bands give a layered sedimentary feel.
      const strata = 0.5 + 0.5 * Math.sin((v * 9 + n * 0.8) * Math.PI * 2);
      const facet = w[2] * 0.4 + (1 - w[0]) * 0.25;
      L.h[k] = sat(facet * big + n * 0.45 - (1 - small) * 0.12 + strata * 0.08);
      const tone = 0.34 + 0.22 * n + 0.12 * w[2] + 0.06 * strata;
      const crev = big * (0.75 + 0.25 * small);
      L.r[k] = tone * 1.04 * crev;
      L.g[k] = tone * 1.0 * crev;
      L.b[k] = tone * 0.94 * crev;
      // Lichen on the exposed faces.
      const l = sstep(0.6, 0.75, lich(u, v)) * big;
      L.r[k] = mix(L.r[k], 0.5, l * 0.45);
      L.g[k] = mix(L.g[k], 0.52, l * 0.45);
      L.b[k] = mix(L.b[k], 0.32, l * 0.45);
      L.rough[k] = mix(0.92, 0.68, big * n);
    }
  }
  return L;
}

function snowLayer(N: number): Layer {
  const L = newLayer(N);
  const f = makeFbm(4, 5, 501);
  const fine = makeNoise(64, 509);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N, v = y / N, k = y * N + x;
      const n = f(u, v), g = fine(u, v);
      L.h[k] = 0.7 * n + 0.15 * g;
      const t = sstep(0.25, 0.75, n);
      L.r[k] = mix(0.74, 0.95, t);
      L.g[k] = mix(0.8, 0.97, t);
      L.b[k] = mix(0.9, 1.0, t);
      const sparkle = hashI(x, y, 511) > 0.985 ? 0.25 : 0;
      L.rough[k] = 0.62 - sparkle;
    }
  }
  return L;
}

function toSrgbByte(c: number): number {
  const v = sat(c);
  return Math.round(255 * Math.pow(v, 1 / 2.2));
}

const LAYER_GENERATORS: readonly ((N: number) => Layer)[] = [grassLayer, dirtLayer, sandLayer, rockLayer, snowLayer];
const LAYER_STRENGTH = [1.4, 2.2, 1.2, 3.2, 1.0] as const;

function packProceduralLayer(L: Layer, N: number, strength: number): { albedo: Uint8Array; detail: Uint8Array } {
  const px = N * N;
  const albedo = new Uint8Array(px * 4);
  const detail = new Uint8Array(px * 4);
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < px; k++) {
    if (L.h[k] < lo) lo = L.h[k];
    if (L.h[k] > hi) hi = L.h[k];
  }
  const span = hi - lo || 1;
  const s = strength * (N / 256);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const k = y * N + x;
      const xl = y * N + ((x + N - 1) % N), xr = y * N + ((x + 1) % N);
      const yl = ((y + N - 1) % N) * N + x, yr = ((y + 1) % N) * N + x;
      const dx = ((L.h[xr] - L.h[xl]) / span) * s;
      const dy = ((L.h[yr] - L.h[yl]) / span) * s;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const hn = (L.h[k] - lo) / span;
      // Cavity: lower than neighbours -> darker ambient.
      const avg = (L.h[xl] + L.h[xr] + L.h[yl] + L.h[yr]) / 4;
      const cav = sat(0.85 + ((L.h[k] - avg) / span) * 6 + hn * 0.15);
      albedo[k * 4] = toSrgbByte(L.r[k]);
      albedo[k * 4 + 1] = toSrgbByte(L.g[k]);
      albedo[k * 4 + 2] = toSrgbByte(L.b[k]);
      albedo[k * 4 + 3] = Math.round(hn * 255);
      detail[k * 4] = Math.round((-dx * inv * 0.5 + 0.5) * 255);
      detail[k * 4 + 1] = Math.round((-dy * inv * 0.5 + 0.5) * 255);
      detail[k * 4 + 2] = Math.round(sat(L.rough[k]) * 255);
      detail[k * 4 + 3] = Math.round(cav * 255);
    }
  }
  return { albedo, detail };
}

/**
 * Generates procedural terrain layers. Pass `skipLayers` to defer layers that will be overwritten by photo
 * textures at boot; call `bakeProcedural(layer)` later if a photo layer fails to load or is toggled off.
 */
export function createTerrainTextures(N = TERRAIN_TEX_SIZE, skipLayers?: ReadonlySet<number>): TerrainTextures {
  const px = N * N;
  const layerBytes = px * 4;
  const alb = new Uint8Array(layerBytes * LAYER_COUNT);
  const det = new Uint8Array(layerBytes * LAYER_COUNT);
  const populated = new Array<boolean>(LAYER_COUNT).fill(false);
  for (let li = 0; li < LAYER_COUNT; li++) {
    if (skipLayers?.has(li)) continue;
    const packed = packProceduralLayer(LAYER_GENERATORS[li]!(N), N, LAYER_STRENGTH[li]!);
    alb.set(packed.albedo, li * layerBytes);
    det.set(packed.detail, li * layerBytes);
    populated[li] = true;
  }
  const mk = (data: Uint8Array, srgb: boolean): THREE.DataArrayTexture => {
    const t = new THREE.DataArrayTexture(data, N, N, LAYER_COUNT);
    t.format = THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  const albedo = mk(alb, true);
  const detail = mk(det, false);
  return {
    albedo,
    detail,
    size: N,
    readLayer(layer) {
      if (layer < 0 || layer >= LAYER_COUNT) throw new RangeError(`terrain layer ${layer} out of range`);
      const o = layer * layerBytes;
      return { albedo: alb.slice(o, o + layerBytes), detail: det.slice(o, o + layerBytes) };
    },
    isPopulated(layer) {
      if (layer < 0 || layer >= LAYER_COUNT) throw new RangeError(`terrain layer ${layer} out of range`);
      return populated[layer]!;
    },
    bakeProcedural(layer) {
      if (layer < 0 || layer >= LAYER_COUNT) throw new RangeError(`terrain layer ${layer} out of range`);
      return packProceduralLayer(LAYER_GENERATORS[layer]!(N), N, LAYER_STRENGTH[layer]!);
    },
    writeLayer(layer, a, d) {
      if (layer < 0 || layer >= LAYER_COUNT) throw new RangeError(`terrain layer ${layer} out of range`);
      if (a.length !== layerBytes || d.length !== layerBytes) throw new RangeError('terrain layer size mismatch');
      alb.set(a, layer * layerBytes);
      det.set(d, layer * layerBytes);
      populated[layer] = true;
      albedo.needsUpdate = true;
      detail.needsUpdate = true;
    },
    dispose() {
      albedo.dispose();
      detail.dispose();
    },
  };
}
