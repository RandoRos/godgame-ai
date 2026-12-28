import * as THREE from 'three';
import { SMOOTH_HEIGHT_GLSL } from './heightField';

const C_FLOOR = new THREE.Color('#c9b27e');
const C_GRASS_A = new THREE.Color('#7cc152');
const C_GRASS_B = new THREE.Color('#5aa843');
const C_GRASS_C = new THREE.Color('#8fc95a');
const C_GRASS_HIGH = new THREE.Color('#4a8a3c');
const C_DIRT = new THREE.Color('#8a7350');
const C_ROCK = new THREE.Color('#8e877d');
const C_ROCK_DARK = new THREE.Color('#6c665e');
const C_SNOW = new THREE.Color('#f1f4f8');

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function valueNoise(x: number, z: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash2(x0, z0), b = hash2(x0 + 1, z0), c = hash2(x0, z0 + 1), d = hash2(x0 + 1, z0 + 1);
  return (a * (1 - ux) + b * ux) * (1 - uz) + (c * (1 - ux) + d * ux) * uz;
}

/**
 * Writes per-vertex base colour (height, slope, noise) and a cheap ambient-occlusion
 * term (concavity against the 8- and 24-neighbourhood) into `col` and `ao`.
 */
export function colorTerrain(
  heights: Float32Array,
  size: number,
  waterLevel: number,
  normals: THREE.BufferAttribute,
  col: THREE.BufferAttribute,
  ao: THREE.BufferAttribute,
): void {
  const n = size + 1;
  const tmp = new THREE.Color();
  const hAt = (x: number, z: number): number =>
    heights[Math.min(size, Math.max(0, z)) * n + Math.min(size, Math.max(0, x))];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const i = z * n + x;
      const h = heights[i];
      const rel = h - waterLevel;
      const slope = 1 - normals.getY(i); // 0 flat, ~0.3 for a one-level step
      const n1 = valueNoise(x * 0.13, z * 0.13);
      const n2 = valueNoise(x * 0.37 + 17, z * 0.37 - 5);
      if (rel <= 0) {
        tmp.copy(C_FLOOR);
      } else {
        tmp.copy(C_GRASS_A).lerp(C_GRASS_B, n1).lerp(C_GRASS_C, smooth(0.55, 0.9, n2) * 0.6);
        tmp.lerp(C_GRASS_HIGH, smooth(3, 7, rel));
        tmp.lerp(C_DIRT, smooth(0.2, 0.34, slope) * (0.25 + 0.25 * n2));
        const rocky = Math.max(smooth(5.5, 8.5, rel) * smooth(0.12, 0.3, slope), smooth(8, 10, rel) * 0.75);
        tmp.lerp(n2 > 0.5 ? C_ROCK : C_ROCK_DARK, rocky);
        tmp.lerp(C_SNOW, smooth(10.2, 11.5, rel) * (1 - smooth(0.25, 0.45, slope)));
      }
      tmp.offsetHSL(0, 0, (hash2(x, z) - 0.5) * 0.035);
      col.setXYZ(i, tmp.r, tmp.g, tmp.b);

      // Concavity: positive when neighbours are higher (valleys, foot of slopes).
      let s1 = 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) if (dx || dz) s1 += hAt(x + dx, z + dz);
      let s2 = 0;
      for (let dz = -2; dz <= 2; dz += 2) for (let dx = -2; dx <= 2; dx += 2) if (dx || dz) s2 += hAt(x + dx, z + dz);
      const c = 0.6 * (s1 / 8 - h) + 0.4 * (s2 / 8 - h) * 0.6;
      const occ = c > 0 ? 1 - Math.min(0.42, c * 0.38) : 1 + Math.min(0.06, -c * 0.05);
      ao.setX(i, occ);
    }
  }
}

export interface TerrainUniforms {
  uHeightTex: { value: THREE.Texture };
  uHf: { value: THREE.Vector2 };
  uWaterY: { value: number };
}

/** MeshStandardMaterial with a smoothed sandy shoreline, underwater tint, AO and fine noise. */
export function makeTerrainMaterial(u: TerrainUniforms): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aAo;
        varying float vAo;
        varying vec3 vWorldP;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAo = aAo;
        vWorldP = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uWaterY;
        varying float vAo;
        varying vec3 vWorldP;
        ${SMOOTH_HEIGHT_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          float hs = smoothHeight(vWorldP.xz);
          float nz = vnoise(vWorldP.xz * 1.7);
          float nf = vnoise(vWorldP.xz * 6.0);
          // Sand band from the smoothed height, so the coast reads rounded instead of stepped.
          float sandEdge = uWaterY + 0.62 + (nz - 0.5) * 0.18;
          float sand = 1.0 - smoothstep(sandEdge, sandEdge + 0.2, hs);
          sand *= 1.0 - smoothstep(uWaterY + 1.1, uWaterY + 1.5, vWorldP.y);
          vec3 sandCol = mix(lin(vec3(0.93, 0.84, 0.6)), lin(vec3(0.98, 0.91, 0.72)), nf);
          // Wet sand just above and below the waterline.
          float wet = 1.0 - smoothstep(uWaterY - 0.05, uWaterY + 0.35, min(hs, vWorldP.y) + 0.1);
          sandCol = mix(sandCol, lin(vec3(0.74, 0.64, 0.44)), wet * 0.7);
          diffuseColor.rgb = mix(diffuseColor.rgb, sandCol, max(sand, wet));
          // Fine grain on everything.
          diffuseColor.rgb *= 0.93 + 0.14 * nf;
          // Underwater: fade toward a cool sea floor with depth.
          float depth = uWaterY - vWorldP.y;
          diffuseColor.rgb = mix(diffuseColor.rgb, lin(vec3(0.2, 0.42, 0.45)), smoothstep(0.0, 3.5, depth) * 0.85);
          diffuseColor.rgb *= vAo;
        }`,
      );
  };
  mat.customProgramCacheKey = () => 'godgame-terrain-v1';
  return mat;
}
