import * as THREE from 'three';

/** Texels per world unit in the smoothed height texture. */
export const HF_RES = 4;

/**
 * Smoothed, upsampled copy of the terrain heights as a half-float texture.
 * Render-only: used by the terrain and water shaders to draw a rounded shoreline
 * and depth-based water colour over the 1:1 (stair-stepped) terrain mesh.
 * Texel i sits at world coordinate i / HF_RES, so uv = (xz * HF_RES + 0.5) / width.
 */
export interface HeightField {
  texture: THREE.DataTexture;
  width: number;
  update(heights: Float32Array, size: number): void;
  dispose(): void;
}

function boxBlur(src: Float32Array, dst: Float32Array, w: number, r: number, horizontal: boolean): void {
  const norm = 1 / (2 * r + 1);
  for (let line = 0; line < w; line++) {
    let acc = 0;
    const at = (i: number): number => {
      const c = i < 0 ? 0 : i >= w ? w - 1 : i;
      return horizontal ? src[line * w + c] : src[c * w + line];
    };
    for (let i = -r; i <= r; i++) acc += at(i);
    for (let i = 0; i < w; i++) {
      if (horizontal) dst[line * w + i] = acc * norm;
      else dst[i * w + line] = acc * norm;
      acc += at(i + r + 1) - at(i - r);
    }
  }
}

export function createHeightField(): HeightField {
  let width = 0;
  let a = new Float32Array(0);
  let b = new Float32Array(0);
  let half = new Uint16Array(1);
  let texture = new THREE.DataTexture(half, 1, 1, THREE.RedFormat, THREE.HalfFloatType);

  const hf: HeightField = {
    texture,
    width,
    update(heights, size) {
      const n = size + 1;
      const w = size * HF_RES + 1;
      if (w !== width) {
        width = w;
        a = new Float32Array(w * w);
        b = new Float32Array(w * w);
        half = new Uint16Array(w * w);
        texture.dispose();
        texture = new THREE.DataTexture(half, w, w, THREE.RedFormat, THREE.HalfFloatType);
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearFilter;
        texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.generateMipmaps = false;
        hf.texture = texture;
        hf.width = w;
      }
      // Bilinear upsample of vertex heights.
      for (let j = 0; j < w; j++) {
        const fz = j / HF_RES;
        const z0 = Math.min(size - 1, Math.floor(fz));
        const tz = fz - z0;
        for (let i = 0; i < w; i++) {
          const fx = i / HF_RES;
          const x0 = Math.min(size - 1, Math.floor(fx));
          const tx = fx - x0;
          const k = z0 * n + x0;
          const h00 = heights[k], h10 = heights[k + 1], h01 = heights[k + n], h11 = heights[k + n + 1];
          a[j * w + i] = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
        }
      }
      // Two separable box passes approximate a gaussian (~0.6 tile radius).
      const r = Math.max(1, Math.round(HF_RES * 0.6));
      for (let pass = 0; pass < 2; pass++) {
        boxBlur(a, b, w, r, true);
        boxBlur(b, a, w, r, false);
      }
      for (let i = 0; i < a.length; i++) half[i] = THREE.DataUtils.toHalfFloat(a[i]);
      texture.needsUpdate = true;
    },
    dispose() {
      texture.dispose();
    },
  };
  return hf;
}

/** GLSL helper shared by terrain and water shaders. Requires uniforms uHeightTex, uHf (= HF_RES, width). */
export const SMOOTH_HEIGHT_GLSL = /* glsl */ `
  uniform sampler2D uHeightTex;
  uniform vec2 uHf;
  float smoothHeight(vec2 xz) {
    return texture2D(uHeightTex, (xz * uHf.x + 0.5) / uHf.y).r;
  }
  vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), u.x),
               mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), u.x), u.y);
  }
`;
