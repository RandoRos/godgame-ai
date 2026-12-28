import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { WATER_LEVEL } from '../sim/types';
import type { WorldState, TribeId } from '../sim/types';

/** Bilinear ground height at continuous world (x,z); matches the rendered mesh surface. */
function groundY(t: WorldState['terrain'], x: number, z: number): number {
  const x0 = Math.floor(x), z0 = Math.floor(z);
  const fx = x - x0, fz = z - z0;
  const h00 = t.heightAt(x0, z0), h10 = t.heightAt(x0 + 1, z0);
  const h01 = t.heightAt(x0, z0 + 1), h11 = t.heightAt(x0 + 1, z0 + 1);
  return (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
}

export interface WorldView {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  terrainMesh: THREE.Mesh;
  update(world: WorldState): void;
  render(): void;
  resize(): void;
  dispose(): void;
  /** Directional sun; move/rotate it to change time of day. */
  sun: THREE.DirectionalLight;
  /** 'high' enables bloom post-processing, 'low' renders directly. */
  setQuality(q: 'low' | 'high'): void;
}

const TRIBE_COLORS: Record<TribeId, THREE.Color> = {
  0: new THREE.Color('#3b7bff'),
  1: new THREE.Color('#e5413a'),
};

const MAX_HOUSES = 2048;
const MAX_WALKERS = 4096;

const C_DEEP = new THREE.Color('#c9b27a');
const C_SAND = new THREE.Color('#e3d29a');
const C_GRASS_LOW = new THREE.Color('#5fa84a');
const C_GRASS_HIGH = new THREE.Color('#3f7f3a');
const C_ROCK = new THREE.Color('#7d7a74');
const C_SNOW = new THREE.Color('#f4f6fa');

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function makeWaterMaterial(sunDir: THREE.Vector3): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uSunDir: { value: sunDir },
        uShallow: { value: new THREE.Color('#4fc3d9') },
        uDeep: { value: new THREE.Color('#0b4f86') },
      },
    ]),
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
      uniform vec3 uSunDir;
      uniform vec3 uShallow;
      uniform vec3 uDeep;
      varying vec3 vWorld;
      #include <fog_pars_fragment>
      vec2 waveGrad(vec2 p, float t) {
        vec2 g = vec2(0.0);
        g += vec2(0.9, 0.4) * cos(dot(p, vec2(0.9, 0.4)) * 1.7 + t * 1.3) * 0.5;
        g += vec2(-0.5, 0.8) * cos(dot(p, vec2(-0.5, 0.8)) * 2.3 - t * 1.1) * 0.35;
        g += vec2(0.2, -1.0) * cos(dot(p, vec2(0.2, -1.0)) * 3.9 + t * 1.9) * 0.2;
        return g;
      }
      void main() {
        vec2 g = waveGrad(vWorld.xz, uTime) * 0.25;
        vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
        vec3 v = normalize(cameraPosition - vWorld);
        float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
        vec3 col = mix(uDeep, uShallow, 0.35 + 0.65 * fres);
        vec3 h = normalize(normalize(uSunDir) + v);
        float spec = pow(max(dot(n, h), 0.0), 140.0);
        col += vec3(1.0, 0.92, 0.75) * spec * 1.5;
        float foam = smoothstep(0.93, 1.0, sin(vWorld.x * 1.3 + uTime) * sin(vWorld.z * 1.1 - uTime * 0.8)) * 0.06;
        col += foam;
        gl_FragColor = vec4(col, mix(0.62, 0.9, fres));
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
  });
}

export function createWorldView(container: HTMLElement): WorldView {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const fogColor = new THREE.Color('#bcd6ec');
  scene.fog = new THREE.FogExp2(fogColor, 0.006);

  // Sky gradient dome
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uTop: { value: new THREE.Color('#2f6fbf') },
      uHorizon: { value: fogColor },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `uniform vec3 uTop; uniform vec3 uHorizon; varying vec3 vDir;
      void main(){ float t = smoothstep(-0.05, 0.6, vDir.y); gl_FragColor = vec4(mix(uHorizon, uTop, t), 1.0);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), skyMat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  scene.add(sky);

  const camera = new THREE.PerspectiveCamera(50, 1, 0.5, 1200);
  camera.position.set(32, 45, 80);
  camera.lookAt(32, 0, 32);

  // Lights
  const hemi = new THREE.HemisphereLight('#bfdcff', '#6b5a3c', 0.55);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#ffe2b0', 3.0);
  sun.position.set(60, 70, 30);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 3;
  scene.add(sun);
  scene.add(sun.target);

  const sunDirUniform = new THREE.Vector3();

  function fitShadow(size: number): void {
    const half = size * 0.75;
    const c = sun.shadow.camera;
    c.left = -half;
    c.right = half;
    c.top = half;
    c.bottom = -half;
    c.near = 1;
    c.far = size * 4;
    c.updateProjectionMatrix();
  }

  // Terrain
  let terrainSize = -1;
  let terrainHash = 0;
  let terrainGeo = new THREE.BufferGeometry();
  const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  terrainMesh.castShadow = true;
  scene.add(terrainMesh);

  // Water
  const waterMat = makeWaterMaterial(sunDirUniform);
  const water = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), waterMat);
  water.position.y = WATER_LEVEL;
  water.renderOrder = 1;
  scene.add(water);

  function hashHeights(h: Float32Array): number {
    const u = new Uint32Array(h.buffer, h.byteOffset, h.length);
    let x = 2166136261;
    for (let i = 0; i < u.length; i++) {
      x ^= u[i];
      x = Math.imul(x, 16777619);
    }
    return x >>> 0;
  }

  function buildTerrain(world: WorldState): void {
    const size = world.terrain.size;
    const n = size + 1;
    const heights = world.terrain.heights;
    if (size !== terrainSize) {
      terrainGeo.dispose();
      terrainGeo = new THREE.BufferGeometry();
      const pos = new Float32Array(n * n * 3);
      const col = new Float32Array(n * n * 3);
      const idx = new Uint32Array(size * size * 6);
      let k = 0;
      for (let z = 0; z < size; z++) {
        for (let x = 0; x < size; x++) {
          const a = z * n + x;
          const b = a + 1;
          const c = a + n;
          const d = c + 1;
          // alternate diagonal for less visible grid bias
          if ((x + z) & 1) {
            idx.set([a, c, b, b, c, d], k);
          } else {
            idx.set([a, c, d, a, d, b], k);
          }
          k += 6;
        }
      }
      terrainGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      terrainGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      terrainGeo.setIndex(new THREE.BufferAttribute(idx, 1));
      terrainMesh.geometry = terrainGeo;
      terrainSize = size;

      water.scale.set(size * 6, 1, size * 6);
      water.position.x = size / 2;
      water.position.z = size / 2;
      sun.target.position.set(size / 2, 0, size / 2);
      fitShadow(size);
    }
    const pos = terrainGeo.getAttribute('position') as THREE.BufferAttribute;
    const col = terrainGeo.getAttribute('color') as THREE.BufferAttribute;
    for (let z = 0; z < n; z++) {
      for (let x = 0; x < n; x++) {
        const i = z * n + x;
        pos.setXYZ(i, x, heights[i], z);
      }
    }
    terrainGeo.computeVertexNormals();
    const nrm = terrainGeo.getAttribute('normal') as THREE.BufferAttribute;
    const tmp = new THREE.Color();
    for (let i = 0; i < n * n; i++) {
      const h = heights[i];
      const ny = nrm.getY(i);
      const slope = 1 - ny; // 0 flat
      // base by height
      const rel = h - WATER_LEVEL;
      if (rel < 0.3) {
        tmp.copy(C_DEEP).lerp(C_SAND, smooth(-2, 0, rel));
      } else {
        tmp.copy(C_SAND).lerp(C_GRASS_LOW, smooth(0.3, 1.1, rel));
        tmp.lerp(C_GRASS_HIGH, smooth(2, 6, rel));
        tmp.lerp(C_ROCK, smooth(7, 10, rel));
        tmp.lerp(C_SNOW, smooth(11, 14, rel));
      }
      // steep slopes -> rock (except underwater)
      if (rel > 0.2) tmp.lerp(C_ROCK, smooth(0.18, 0.4, slope));
      // tiny deterministic variation to break banding
      const v = ((Math.sin(i * 12.9898) * 43758.5453) % 1) * 0.03;
      tmp.offsetHSL(0, 0, v);
      col.setXYZ(i, tmp.r, tmp.g, tmp.b);
    }
    pos.needsUpdate = true;
    col.needsUpdate = true;
    terrainGeo.computeBoundingSphere();
    terrainGeo.computeBoundingBox();
  }

  // Entities
  const houseBody = new THREE.InstancedMesh(
    new THREE.BoxGeometry(0.7, 0.5, 0.7).translate(0, 0.25, 0),
    new THREE.MeshStandardMaterial({ roughness: 0.8 }),
    MAX_HOUSES,
  );
  const houseRoof = new THREE.InstancedMesh(
    new THREE.ConeGeometry(0.6, 0.4, 4).rotateY(Math.PI / 4).translate(0, 0.7, 0),
    new THREE.MeshStandardMaterial({ roughness: 0.7 }),
    MAX_HOUSES,
  );
  const walkerMesh = new THREE.InstancedMesh(
    new THREE.CapsuleGeometry(0.1, 0.22, 3, 8).translate(0, 0.21, 0),
    new THREE.MeshStandardMaterial({ roughness: 0.6 }),
    MAX_WALKERS,
  );
  const wallColor = new THREE.Color('#efe6d2');
  for (const m of [houseBody, houseRoof, walkerMesh]) {
    m.castShadow = true;
    m.receiveShadow = true;
    m.frustumCulled = false;
    m.count = 0;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(m);
  }
  const tmpM = new THREE.Matrix4();
  const tmpQ = new THREE.Quaternion();
  const tmpP = new THREE.Vector3();
  const tmpS = new THREE.Vector3();
  const upAxis = new THREE.Vector3(0, 1, 0);

  function updateEntities(world: WorldState): void {
    const t = world.terrain;
    const hc = Math.min(world.houses.length, MAX_HOUSES);
    for (let i = 0; i < hc; i++) {
      const h = world.houses[i];
      const s = 0.8 + 0.25 * Math.max(0, h.level);
      tmpP.set(h.x, groundY(t, h.x, h.z), h.z);
      tmpQ.setFromAxisAngle(upAxis, (h.id * 0.7) % (Math.PI / 2));
      tmpS.set(s, s, s);
      tmpM.compose(tmpP, tmpQ, tmpS);
      houseBody.setMatrixAt(i, tmpM);
      houseRoof.setMatrixAt(i, tmpM);
      houseBody.setColorAt(i, wallColor);
      houseRoof.setColorAt(i, TRIBE_COLORS[h.tribe]);
    }
    houseBody.count = houseRoof.count = hc;
    houseBody.instanceMatrix.needsUpdate = houseRoof.instanceMatrix.needsUpdate = true;
    if (houseBody.instanceColor) houseBody.instanceColor.needsUpdate = true;
    if (houseRoof.instanceColor) houseRoof.instanceColor.needsUpdate = true;

    const wc = Math.min(world.walkers.length, MAX_WALKERS);
    for (let i = 0; i < wc; i++) {
      const w = world.walkers[i];
      const s = 0.85 + Math.min(1.5, Math.max(0, w.strength) * 0.01);
      tmpP.set(w.x, groundY(t, w.x, w.z), w.z);
      tmpQ.identity();
      tmpS.set(s, s, s);
      tmpM.compose(tmpP, tmpQ, tmpS);
      walkerMesh.setMatrixAt(i, tmpM);
      walkerMesh.setColorAt(i, TRIBE_COLORS[w.tribe]);
    }
    walkerMesh.count = wc;
    walkerMesh.instanceMatrix.needsUpdate = true;
    if (walkerMesh.instanceColor) walkerMesh.instanceColor.needsUpdate = true;
  }

  // Post-processing
  let quality: 'low' | 'high' = 'high';
  let composer: EffectComposer | null = null;
  let bloom: UnrealBloomPass | null = null;
  function buildComposer(w: number, h: number): void {
    composer?.dispose();
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(w, h), 0.25, 0.6, 0.92);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    composer.setPixelRatio(renderer.getPixelRatio());
    composer.setSize(w, h);
  }

  function resize(): void {
    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    if (quality === 'high') buildComposer(w, h);
  }

  const clock = new THREE.Clock();
  const dirTmp = new THREE.Vector3();

  function update(world: WorldState): void {
    const hsh = hashHeights(world.terrain.heights);
    if (hsh !== terrainHash || world.terrain.size !== terrainSize) {
      terrainHash = hsh;
      buildTerrain(world);
    }
    updateEntities(world);
  }

  function render(): void {
    waterMat.uniforms.uTime.value = clock.getElapsedTime();
    dirTmp.copy(sun.position).sub(sun.target.position).normalize();
    sunDirUniform.copy(dirTmp);
    // Dim the light toward the horizon
    const elev = Math.max(0, dirTmp.y);
    sun.intensity = 3.0 * Math.min(1, elev * 3);
    sky.position.copy(camera.position);
    sky.scale.setScalar(camera.far * 0.9);
    if (quality === 'high' && composer) composer.render();
    else renderer.render(scene, camera);
  }

  function setQuality(q: 'low' | 'high'): void {
    quality = q;
    renderer.shadowMap.enabled = true;
    sun.shadow.mapSize.set(q === 'high' ? 2048 : 1024, q === 'high' ? 2048 : 1024);
    sun.shadow.map?.dispose();
    sun.shadow.map = null;
    if (q === 'high') {
      buildComposer(Math.max(1, container.clientWidth), Math.max(1, container.clientHeight));
    } else {
      composer?.dispose();
      composer = null;
      bloom = null;
    }
  }

  function dispose(): void {
    composer?.dispose();
    bloom = null;
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose?.();
    });
    houseBody.dispose();
    houseRoof.dispose();
    walkerMesh.dispose();
    sun.shadow.map?.dispose();
    renderer.dispose();
    renderer.domElement.remove();
  }

  resize();

  return { scene, camera, renderer, terrainMesh, update, render, resize, dispose, sun, setQuality };
}
