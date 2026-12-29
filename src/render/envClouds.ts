import * as THREE from 'three';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import type { Node, UniformNode } from 'three/webgpu';
import {
  Fn, uniform, vec2, vec3, vec4, float, floor, fract, dot, mix, smoothstep, clamp, length, normalize,
  positionWorld,
} from 'three/tsl';

/**
 * [landscape] Low, soft clouds drifting over the sea around the island (TSL `MeshBasicNodeMaterial`).
 *
 * One horizontal layer at CLOUD_Y shaded with 4-octave value noise, masked to a ring around the map
 * so the playfield stays clear, self-shadowed toward the sun. The post pipeline shares `cloudDensityTSL`
 * so shadows on the sea match the visible clouds.
 */
export const CLOUD_Y = 13;

export interface CloudUniforms {
  uCloudTime: UniformNode<'float'>;
  uCloudCentre: UniformNode<'vec2'>;
  uCloudSize: UniformNode<'float'>;
  uCloudY: UniformNode<'float'>;
}

const cldHash = Fn(([p]: [Node<'vec2'>]) => {
  const p3 = fract(vec3(p.x, p.y, p.x).mul(0.1031)).toVar();
  p3.addAssign(dot(p3, vec3(p3.y, p3.z, p3.x).add(33.33)));
  return fract(p3.x.add(p3.y).mul(p3.z));
});

const cldNoise = Fn(([p]: [Node<'vec2'>]) => {
  const i = floor(p);
  const f = fract(p);
  const u = f.mul(f).mul(float(3.0).sub(f.mul(2.0)));
  const a = cldHash(i);
  const b = cldHash(i.add(vec2(1.0, 0.0)));
  const c = cldHash(i.add(vec2(0.0, 1.0)));
  const d = cldHash(i.add(vec2(1.0, 1.0)));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
});

/** Reusable TSL cloud density node in [0, 1] at world `xz`, shared by `envClouds` and `postPipeline`. */
export function makeCloudDensityFn(u: CloudUniforms) {
  return Fn(([xz]: [Node<'vec2'>]) => {
    const w = vec2(u.uCloudTime.mul(0.35), u.uCloudTime.mul(0.2));
    const p = xz.add(w).mul(0.045);
    const n = cldNoise(p).mul(0.5)
      .add(cldNoise(p.mul(2.1).add(3.7)).mul(0.25))
      .add(cldNoise(p.mul(4.3).sub(1.9)).mul(0.15))
      .add(cldNoise(p.mul(9.1).add(7.3)).mul(0.1));
    const r = length(xz.sub(u.uCloudCentre));
    const ring = smoothstep(u.uCloudSize.mul(0.62), u.uCloudSize.mul(0.95), r)
      .mul(float(1.0).sub(smoothstep(u.uCloudSize.mul(3.0), u.uCloudSize.mul(6.0), r)));
    return smoothstep(0.5, 0.78, n.mul(float(0.75).add(ring.mul(0.35)))).mul(ring);
  });
}

export interface CloudLayer {
  mesh: THREE.Mesh;
  uniforms: CloudUniforms;
  setMapSize(size: number): void;
  /** Per frame. `sunColor` is colour x intensity (linear), `sky` the zenith/ambient colour. */
  update(timeSec: number, sunDir: THREE.Vector3, sunColor: THREE.Color, sky: THREE.Color, cameraY: number): void;
  dispose(): void;
}

export function createCloudLayer(): CloudLayer {
  const uniforms: CloudUniforms = {
    uCloudTime: uniform(0),
    uCloudCentre: uniform(new THREE.Vector2(32, 32)),
    uCloudSize: uniform(64),
    uCloudY: uniform(CLOUD_Y),
  };
  const uSunDir = uniform(new THREE.Vector3(0, 1, 0));
  const uSunCol = uniform(new THREE.Color(1, 1, 1));
  const uSkyCol = uniform(new THREE.Color(0.5, 0.6, 0.8));
  const uFade = uniform(1);

  const cloudDensity = makeCloudDensityFn(uniforms);

  const cloudColor = Fn(() => {
    const xz = positionWorld.xz;
    const d = cloudDensity(xz);
    const toSun = normalize(vec2(uSunDir.x, uSunDir.z).add(1e-4)).mul(2.2);
    const occ = cloudDensity(xz.add(toSun));
    const lit = clamp(float(1.0).sub(occ.sub(d.mul(0.35)).mul(1.3)), 0.25, 1.0);
    const col = uSkyCol.mul(0.55).add(uSunCol.mul(lit.mul(0.36))).mul(mix(0.78, 1.0, lit));
    const a = smoothstep(0.0, 0.55, d).mul(0.92).mul(uFade);
    return vec4(col, a);
  })();

  const mat = new MeshBasicNodeMaterial();
  mat.transparent = true;
  mat.depthWrite = false;
  mat.fog = true;
  mat.colorNode = cloudColor.rgb;
  mat.opacityNode = cloudColor.a;

  const geo = new THREE.PlaneGeometry(900, 900, 1, 1).rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = CLOUD_Y;
  mesh.renderOrder = 3;
  mesh.frustumCulled = false;
  mesh.name = 'envClouds';
  mesh.raycast = () => {};

  return {
    mesh,
    uniforms,
    setMapSize(size) {
      uniforms.uCloudCentre.value.set(size / 2, size / 2);
      uniforms.uCloudSize.value = size;
      mesh.position.set(size / 2, CLOUD_Y, size / 2);
    },
    update(t, sunDir, sunColor, sky, camY) {
      uniforms.uCloudTime.value = t;
      uSunDir.value.copy(sunDir);
      uSunCol.value.copy(sunColor);
      uSkyCol.value.copy(sky);
      const f = Math.min(1, Math.max(0, (camY - CLOUD_Y - 3) / 12));
      uFade.value = f;
      mesh.visible = f > 0;
    },
    dispose() {
      geo.dispose();
      mat.dispose();
    },
  };
}
