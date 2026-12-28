import * as THREE from 'three';
import { sampleSurfaceGrid } from './terrainMesh';

/** Texels per world unit in the smoothed height texture. */
export const HF_RES = 4;

/**
 * Upsampled copy of the rendered terrain surface as a half-float texture.
 * Render-only: used by the water shader for depth-based colour and shore foam.
 * Samples the same smooth surface as the terrain mesh (terrainMesh.ts), lightly blurred.
 * Texel i sits at world coordinate i / HF_RES, so uv = (xz * HF_RES + 0.5) / width.
 * [landscape] R = surface height (light blur). G = wide blur (~2 tiles) of max(height, water - 2),
 * a "coast proximity" field: it rises smoothly toward every coast, including at cliff bases,
 * so the water shader can draw surf bands and turquoise shallows hugging the shoreline.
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

export function createHeightField(waterY = 0): HeightField {
  let width = 0;
  let a = new Float32Array(0);
  let b = new Float32Array(0);
  let c = new Float32Array(0);
  let half = new Uint16Array(2);
  let texture = new THREE.DataTexture(half, 1, 1, THREE.RGFormat, THREE.HalfFloatType);

  const hf: HeightField = {
    texture,
    width,
    update(heights, size) {
      const w = size * HF_RES + 1;
      if (w !== width) {
        width = w;
        a = new Float32Array(w * w);
        b = new Float32Array(w * w);
        c = new Float32Array(w * w);
        half = new Uint16Array(w * w * 2);
        texture.dispose();
        texture = new THREE.DataTexture(half, w, w, THREE.RGFormat, THREE.HalfFloatType);
        texture.magFilter = THREE.LinearFilter;
        texture.minFilter = THREE.LinearFilter;
        texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
        texture.generateMipmaps = false;
        hf.texture = texture;
        hf.width = w;
      }
      // Sample the rendered (Hermite-patch) surface so water depth matches the visible shore.
      sampleSurfaceGrid(heights, size, HF_RES, a);
      // One light separable box pass only softens texel steps; the surface is already smooth.
      boxBlur(a, b, w, 1, true);
      boxBlur(b, a, w, 1, false);
      // Coast field: clamp the deep sea floor so it doesn't dominate, then blur wide (3 passes ~ gaussian).
      for (let i = 0; i < a.length; i++) c[i] = Math.max(a[i], waterY - 2);
      const r = HF_RES;
      for (let k = 0; k < 3; k++) {
        boxBlur(c, b, w, Math.round(r), true);
        boxBlur(b, c, w, Math.round(r), false);
      }
      for (let i = 0; i < a.length; i++) {
        half[i * 2] = THREE.DataUtils.toHalfFloat(a[i]);
        half[i * 2 + 1] = THREE.DataUtils.toHalfFloat(c[i]);
      }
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
  float coastHeight(vec2 xz) {
    return texture2D(uHeightTex, (xz * uHf.x + 0.5) / uHf.y).g;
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
