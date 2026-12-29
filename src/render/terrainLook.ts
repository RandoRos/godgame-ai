import * as THREE from 'three';
import { SMOOTH_HEIGHT_GLSL } from './heightField';
import type { TerrainMeshUniforms } from './terrainMesh';
import type { TerrainTextures } from './texturesTerrain';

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

// ---------------------------------------------------------------------------------------------
// High-detail splat material for the subdivided terrain mesh (terrainMesh.ts).
// The legacy `colorTerrain` / `makeTerrainMaterial` above are kept so older wiring still compiles.
// ---------------------------------------------------------------------------------------------

export interface TerrainSurfaceUniforms extends TerrainMeshUniforms {
  uWaterY: { value: number };
}

const TERRAIN_SURFACE_GLSL = /* glsl */ `
  uniform sampler2DArray uTAlb;
  uniform sampler2DArray uTDet;
  uniform sampler2D uSettle;
  uniform float uSize;
  uniform float uWaterY;
  varying float vAo;
  varying vec3 vTWorld;
  varying vec3 vTNormal;
  float tHash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float tNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(tHash(i), tHash(i + vec2(1.0, 0.0)), u.x),
               mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  struct TSamp { vec3 c; float h; vec2 n; float r; float ao; };
  TSamp tSample(vec2 uv, float layer) {
    vec4 a = texture(uTAlb, vec3(uv, layer));
    vec4 d = texture(uTDet, vec3(uv, layer));
    return TSamp(a.rgb, a.a, d.xy * 2.0 - 1.0, d.z, d.w);
  }
  TSamp tMix(TSamp a, TSamp b, float t) {
    return TSamp(mix(a.c, b.c, t), mix(a.h, b.h, t), mix(a.n, b.n, t), mix(a.r, b.r, t), mix(a.ao, b.ao, t));
  }
  // Sharpened blend weight: the layer whose texture height is higher wins near the transition.
  float tHb(float w, float ha, float hb) {
    return w <= 0.001 ? 0.0 : smoothstep(-0.3, 0.3, (w - 0.5) * 4.0 + (hb - ha) * 1.2);
  }
  // Two scales and a rotation of the same layer, to hide tiling.
  TSamp tSample2(vec2 xz, float scale, float layer, float detailMix) {
    TSamp a = tSample(xz * scale, layer);
    vec2 r = mat2(0.8, -0.6, 0.6, 0.8) * xz;
    TSamp b = tSample(r * scale * 2.7 + 0.31, layer);
    TSamp m = tMix(a, b, detailMix);
    m.h = max(a.h, b.h * 0.9);
    m.n = a.n + b.n * 0.6;
    return m;
  }
`;

/** MeshStandardMaterial with height-blended grass/dirt/sand/rock/snow from procedural texture arrays. */
export function makeTerrainSurfaceMaterial(u: TerrainSurfaceUniforms, tex: TerrainTextures): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0 });
  const uniforms = { ...u, uTAlb: { value: tex.albedo }, uTDet: { value: tex.detail } };
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aAo;
        varying float vAo;
        varying vec3 vTWorld;
        varying vec3 vTNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAo = aAo;
        vTWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTNormal = normalize(mat3(modelMatrix) * objectNormal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${TERRAIN_SURFACE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        vec3 tN = vec3(0.0, 1.0, 0.0);
        float tRough = 0.9;
        float tAo = 1.0;
        {
          vec3 P = vTWorld;
          vec3 Ng = normalize(vTNormal);
          float slope = 1.0 - Ng.y;
          float m1 = tNoise(P.xz * 0.11);
          float m2 = tNoise(P.xz * 0.37 + 7.3);
          float m3 = tNoise(P.xz * 1.9 - 3.1);
          float macro = m1 * 0.65 + m2 * 0.35;
          float n1 = macro - 0.5;

          // [landscape] Grass: lush saturated green, sunlit yellow-green meadows, darker clumps.
          TSamp L = tSample2(P.xz, 0.34, 0.0, 0.45);
          float meadow = smoothstep(0.5, 0.8, macro);
          vec3 tint = mix(vec3(1.1, 1.12, 0.62), vec3(1.5, 1.22, 0.4), meadow * 0.7);
          tint = mix(tint, vec3(0.72, 0.95, 0.62), smoothstep(0.62, 0.2, m2) * 0.35);
          tint = mix(tint, vec3(0.85, 0.86, 0.66), smoothstep(6.0, 10.0, P.y) * 0.6);
          tint *= 0.9 + 0.28 * m3;
          L.c *= tint;
          // Sparse small flowers (white, yellow, pink) on open grass.
          {
            vec2 fc = floor(P.xz * 7.0);
            float fh = tHash(fc + 13.7);
            vec2 fp = fract(P.xz * 7.0) - 0.5 - (vec2(tHash(fc + 1.3), tHash(fc + 5.1)) - 0.5) * 0.6;
            float fl = (1.0 - smoothstep(0.05, 0.12, length(fp))) * step(0.93 - 0.05 * meadow, fh);
            vec3 fcol = fh > 0.985 ? vec3(0.9, 0.45, 0.6) : fh > 0.965 ? vec3(0.98, 0.85, 0.25) : vec3(0.95, 0.95, 0.88);
            L.c = mix(L.c, fcol, fl * 0.85);
          }

          TSamp S = tSample(P.xz * 0.45, 2.0);
          S.c *= vec3(1.04, 1.0, 0.92);

          // Horizontal coordinate along the face (x+z or x-z, whichever runs along it).
          float hc = abs(Ng.x + Ng.z) > abs(Ng.x - Ng.z) ? P.x - P.z : P.x + P.z;
          // Weights.
          float W = uWaterY;
          float lvl = P.y - floor(P.y - 1e-4);   // position within the current step, 0..1
          float cliff = smoothstep(0.42, 0.62, slope + n1 * 0.08);
          float settle = texture2D(uSettle, P.xz / uSize).r;
          settle = smoothstep(0.3, 0.7, settle + (m3 - 0.5) * 0.45 + (L.h - 0.5) * 0.3);
          float wDirt = max(settle, smoothstep(0.25, 0.4, slope) * (1.0 - cliff) * 0.6);
          float wSand = 1.0 - smoothstep(W + 0.45, W + 0.7, P.y + n1 * 0.3);
          float wWet = 1.0 - smoothstep(W - 0.04, W + 0.12, P.y + (m3 - 0.5) * 0.06);
          // High peaks turn rocky (grey-brown) with grass in the hollows.
          float wPeak = smoothstep(8.5, 10.0, P.y + n1 * 1.6) * smoothstep(0.35, 0.6, m2 * 0.7 + m3 * 0.3);
          // Grass lip: the top of each cliff stays grass and rolls over the edge.
          float lip = smoothstep(0.8, 0.9, lvl + (m3 - 0.5) * 0.12 + (tNoise(vec2(hc * 4.0, 1.0)) - 0.5) * 0.1);
          float under = smoothstep(0.55, 0.8, lvl) * (1.0 - lip);
          float foot = 1.0 - smoothstep(0.0, 0.16, lvl);
          float wRock = cliff * (1.0 - lip * step(W + 0.3, P.y));

          // [perf] Dirt and the rock/strata layer only where they get weight (big flat or grassy areas
          // skip ~5 texture samples and ~15 noise evaluations). Output is unchanged: tHb() returns 0
          // for weights <= 0.001, so skipped layers never contribute.
          TSamp D = L;
          if (wDirt > 0.001) {
            D = tSample2(P.xz, 0.4, 1.0, 0.35);
            D.c *= vec3(1.08, 0.98, 0.86);
          }
          TSamp R = L;
          TSamp ry = L;
          vec3 rockN = Ng;
          if (wRock > 0.001 || wPeak * (1.0 - wSand) * (1.0 - cliff) > 0.001) {
            // Rock detail, triplanar (used as grain/normal under the procedural strata).
            vec3 bw = pow(abs(Ng), vec3(4.0));
            bw /= dot(bw, vec3(1.0));
            float rs = 0.3;
            TSamp rx = tSample(P.zy * rs, 3.0);
            ry = tSample(P.xz * rs, 3.0);
            TSamp rz = tSample(P.xy * rs, 3.0);
            R = tMix(tMix(rx, rz, bw.z / max(bw.x + bw.z, 1e-4)), ry, bw.y);
            vec3 tX = vec3(rx.n * 0.5 + Ng.zy, Ng.x);
            vec3 tY = vec3(ry.n * 0.5 + Ng.xz, Ng.y);
            vec3 tZ = vec3(rz.n * 0.5 + Ng.xy, Ng.z);
            rockN = normalize(tX.zyx * bw.x + tY.xzy * bw.y + tZ * bw.z);
            rockN = normalize(mix(Ng, rockN, 0.15));

            // Layered sedimentary strata: bands keyed on world height, wavy, with streaks and cracks.
            float yy = P.y + (tNoise(vec2(hc * 0.6, 3.0)) - 0.5) * 0.14 + (tNoise(vec2(hc * 2.3, 9.0)) - 0.5) * 0.05;
            // Uneven bed thickness: ~3 beds per level.
            float fb = yy * 4.5 + tNoise(vec2(yy * 1.7, hc * 0.05 + 2.0)) * 1.2;
            float bid = floor(fb);
            float bf = fract(fb);
            float bh = tHash(vec2(bid, 7.31));
            vec3 sA = vec3(0.36, 0.22, 0.12), sB = vec3(0.56, 0.38, 0.19), sC = vec3(0.6, 0.49, 0.34), sD = vec3(0.25, 0.16, 0.1);
            vec3 strata = bh < 0.35 ? sA : bh < 0.68 ? sB : bh < 0.82 ? sC : sD;
            float streak = tNoise(vec2(hc * 1.5, yy * 22.0)) * 0.5 + tNoise(vec2(hc * 4.0, yy * 45.0)) * 0.3 + tNoise(vec2(hc * 9.0, yy * 9.0)) * 0.2;
            strata *= 0.72 + 0.5 * streak;
            strata *= 0.85 + 0.3 * smoothstep(0.2, 0.8, tNoise(vec2(hc * 0.7, yy * 3.0)));
            // Grooves between beds and vertical cracks.
            float groove = smoothstep(0.0, 0.1, bf) * smoothstep(1.0, 0.88, bf);
            float crack = smoothstep(0.8, 0.92, tNoise(vec2(hc * 4.0, yy * 0.9 + 4.0)));
            strata *= mix(0.45, 1.0, groove) * (1.0 - 0.6 * crack);
            // fine laminations inside each bed
            strata *= 0.88 + 0.12 * sin(yy * 95.0 + streak * 4.0);
            R.c = strata;
            R.h = 0.4 + 0.4 * groove + 0.2 * R.h;
            R.r = 0.9;
            // Bed ledges catch light: tilt the face normal up at the top of each bed, down under it.
            rockN = normalize(rockN * vec3(0.6, 1.0, 0.6) + Ng * 0.4 + vec3(0.0, (groove - 0.6) * 0.8 - crack * 0.2, 0.0));
          }

          float t;
          t = tHb(wDirt, L.h, D.h); L = tMix(L, D, t);
          S.c *= vec3(1.0, 0.92, 0.76); // warmer golden sand (reads white from far otherwise)
          t = tHb(wSand, L.h, S.h); L = tMix(L, S, t);
          L.c *= mix(1.0, 0.55, wWet);
          L.r = mix(L.r, 0.22, wWet);
          vec3 topN = normalize(vec3(L.n.x + Ng.x, Ng.y, L.n.y + Ng.z));
          // Lip grass on the face: keep the grass colour, round the normal toward up.
          vec3 lipN = normalize(Ng + vec3(0.0, 1.6, 0.0));
          topN = normalize(mix(topN, lipN, cliff * lip));
          float tr = tHb(wRock, L.h, R.h);
          L = tMix(L, R, tr);
          vec3 Nw = normalize(mix(topN, rockN, tr));
          // Shadowed band under the overhanging lip and dark crevice at the foot.
          L.c *= 1.0 - cliff * (under * 0.35 + foot * 0.3);
          float tp = tHb(wPeak * (1.0 - wSand), L.h, R.h);
          TSamp Pk = R;
          Pk.c = mix(vec3(0.42, 0.37, 0.31), vec3(0.3, 0.25, 0.2), m3) * (0.7 + 0.6 * dot(ry.c, vec3(0.333)));
          L = tMix(L, Pk, tp * (1.0 - cliff));

          // Underwater: sandy seabed, a little cooler and darker with depth (water absorbs the rest).
          float depth = W - P.y;
          L.c = mix(L.c, S.c * vec3(0.72, 0.86, 0.8), smoothstep(0.1, 0.8, depth) * (1.0 - cliff * 0.5));
          L.c = mix(L.c, vec3(0.1, 0.2, 0.2), smoothstep(0.5, 4.0, depth) * 0.45);

          diffuseColor.rgb *= L.c * mix(1.0, vAo, 0.5);
          tN = Nw;
          tRough = L.r;
          tAo = L.ao * vAo;
        }`,
      )
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = tRough;')
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize((viewMatrix * vec4(tN, 0.0)).xyz);`,
      )
      .replace(
        '#include <aomap_fragment>',
        `#include <aomap_fragment>
        reflectedLight.indirectDiffuse *= tAo;
        reflectedLight.indirectSpecular *= tAo;`,
      );
  };
  mat.customProgramCacheKey = () => 'godgame-terrain-surface-v3';
  return mat;
}
