import * as THREE from 'three';
import { SMOOTH_HEIGHT_GLSL } from './heightField';
import type { TerrainUniforms } from './terrainLook';

export interface WaterUniforms extends TerrainUniforms {
  uTime: { value: number };
  uSunDir: { value: THREE.Vector3 };
  uSize: { value: number };
  uSky: { value: THREE.Color };
}

/** Depth-shaded water: turquoise shallows, dark deep water, shore foam, small animated waves. */
export function makeWaterMaterial(u: WaterUniforms): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...u },
    vertexShader: /* glsl */ `
      #include <fog_pars_vertex>
      varying vec3 vWorld;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorld = wp.xyz;
        vec4 mvPosition = viewMatrix * wp;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform float uWaterY;
      uniform float uSize;
      uniform vec3 uSunDir;
      uniform vec3 uSky;
      varying vec3 vWorld;
      ${SMOOTH_HEIGHT_GLSL}
      #include <fog_pars_fragment>
      vec2 waveGrad(vec2 p, float t) {
        vec2 g = vec2(0.0);
        g += vec2(0.9, 0.4) * cos(dot(p, vec2(0.9, 0.4)) * 1.3 + t * 1.2) * 0.5;
        g += vec2(-0.5, 0.8) * cos(dot(p, vec2(-0.5, 0.8)) * 2.1 - t * 1.0) * 0.35;
        g += vec2(0.2, -1.0) * cos(dot(p, vec2(0.2, -1.0)) * 3.7 + t * 1.7) * 0.2;
        g += vec2(0.7, 0.7) * cos(dot(p, vec2(0.7, 0.7)) * 6.3 - t * 2.3) * 0.12;
        return g;
      }
      void main() {
        vec2 outside = max(vec2(0.0), max(-vWorld.xz, vWorld.xz - uSize));
        float depth = uWaterY - smoothHeight(vWorld.xz) + length(outside) * 0.4;

        vec2 g = waveGrad(vWorld.xz, uTime) * 0.16;
        vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
        vec3 v = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - max(dot(n, v), 0.0), 4.0);

        vec3 shallow = lin(vec3(0.30, 0.86, 0.80));
        vec3 mid = lin(vec3(0.08, 0.60, 0.76));
        vec3 deep = lin(vec3(0.04, 0.30, 0.55));
        vec3 abyss = lin(vec3(0.02, 0.15, 0.34));
        vec3 col = mix(shallow, mid, smoothstep(0.0, 1.0, depth));
        col = mix(col, deep, smoothstep(0.8, 3.5, depth));
        col = mix(col, abyss, smoothstep(3.5, 10.0, depth));
        col = mix(col, uSky, fres * 0.3);

        vec3 sd = normalize(uSunDir);
        vec3 h = normalize(sd + v);
        float spec = pow(max(dot(n, h), 0.0), 220.0);
        col += vec3(1.0, 0.9, 0.7) * spec * 2.0 * smoothstep(0.0, 0.15, sd.y);

        // Foam: solid at the shore, plus thin bands rolling in over the shallows.
        float fn = vnoise(vWorld.xz * 2.2 + vec2(uTime * 0.25, -uTime * 0.2));
        float fn2 = vnoise(vWorld.xz * 5.0 - vec2(uTime * 0.4, uTime * 0.1));
        float shore = 1.0 - smoothstep(0.02, 0.3 + 0.12 * fn, depth);
        float band = smoothstep(0.55, 0.95, sin(depth * 11.0 - uTime * 1.8 + fn * 4.0));
        band *= 1.0 - smoothstep(0.15, 0.8, depth);
        float foam = clamp(shore * (0.7 + 0.5 * fn2) + band * fn2 * 0.75, 0.0, 1.0);
        col = mix(col, vec3(0.96, 0.99, 1.0), foam * 0.9);

        float alpha = mix(0.5, 0.94, smoothstep(0.1, 2.5, depth));
        alpha = max(alpha, foam * 0.95);
        alpha = mix(alpha, 1.0, fres * 0.5);
        gl_FragColor = vec4(col, alpha);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
}
