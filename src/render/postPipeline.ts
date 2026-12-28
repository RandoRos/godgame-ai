import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { Pass, FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';
import { CLOUD_GLSL } from './envClouds';
import type { CloudUniforms } from './envClouds';

/**
 * 'high' post chain: scene -> ambient occlusion + cloud shadows -> bloom -> colour grade -> tone map + sRGB -> SMAA.
 *
 * three r188 ships no WebGL GTAOPass/SAOPass (only TSL nodes for WebGPU), so AO is our own
 * half-resolution scalable-AO style pass: view positions from the depth buffer, normals from depth
 * derivatives, 12 spiral samples with per-pixel rotation, then a depth-aware separable blur.
 */
export interface PostPipeline {
  composer: EffectComposer;
  /** Per-frame inputs for the drifting cloud shadows composited with the AO. */
  setClouds(sunDir: THREE.Vector3, timeSec: number, on: boolean): void;
  render(): void;
  setSize(width: number, height: number, pixelRatio: number): void;
  dispose(): void;
}

const FS_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const AO_FRAG = /* glsl */ `
  uniform sampler2D tDepth;
  uniform vec2 uFullRes;
  uniform vec2 uAoRes;
  uniform mat4 uProjInv;
  uniform float uProjScale;
  uniform float uRadius;
  uniform float uBias;
  uniform float uIntensity;
  varying vec2 vUv;

  vec3 viewPos(vec2 uv) {
    float d = texture2D(tDepth, uv).x;
    vec4 c = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    vec4 v = uProjInv * c;
    return v.xyz / v.w;
  }
  float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

  void main() {
    float d = texture2D(tDepth, vUv).x;
    if (d >= 0.99999) { gl_FragColor = vec4(1.0, 1e4, 0.0, 1.0); return; }
    vec3 P = viewPos(vUv);
    vec2 tx = 1.0 / uFullRes;
    vec3 pr = viewPos(vUv + vec2(tx.x, 0.0)) - P, pl = P - viewPos(vUv - vec2(tx.x, 0.0));
    vec3 pu = viewPos(vUv + vec2(0.0, tx.y)) - P, pd = P - viewPos(vUv - vec2(0.0, tx.y));
    vec3 dx = abs(pr.z) < abs(pl.z) ? pr : pl;
    vec3 dy = abs(pu.z) < abs(pd.z) ? pu : pd;
    vec3 N = normalize(cross(dx, dy));
    if (dot(N, P) > 0.0) N = -N;

    float radPx = clamp(uRadius * uProjScale * uAoRes.y / -P.z, 3.0, 80.0);
    float rnd = ign(gl_FragCoord.xy) * 6.2831853;
    float occ = 0.0;
    const int SAMPLES = 12;
    float r2 = uRadius * uRadius;
    for (int i = 0; i < SAMPLES; i++) {
      float fi = (float(i) + 0.5) / float(SAMPLES);
      float a = float(i) * 2.39996 + rnd;
      vec2 off = vec2(cos(a), sin(a)) * fi * radPx / uAoRes;
      vec3 S = viewPos(vUv + off);
      vec3 v = S - P;
      float vv = dot(v, v);
      float vn = dot(v, N);
      float f = max(0.0, 1.0 - vv / r2);
      occ += f * max(0.0, vn / sqrt(vv + 1e-4) - uBias);
    }
    float ao = clamp(1.0 - uIntensity * occ / float(SAMPLES), 0.0, 1.0);
    gl_FragColor = vec4(ao, -P.z, 0.0, 1.0);
  }`;

const BLUR_FRAG = /* glsl */ `
  uniform sampler2D tAo;
  uniform vec2 uDir;
  varying vec2 vUv;
  void main() {
    vec2 c = texture2D(tAo, vUv).xy;
    float sum = c.x, wsum = 1.0;
    for (int i = -4; i <= 4; i++) {
      if (i == 0) continue;
      vec2 s = texture2D(tAo, vUv + uDir * float(i)).xy;
      float w = exp(-float(i * i) / 12.0) * exp(-abs(s.y - c.y) / (0.03 * c.y + 0.05));
      sum += s.x * w;
      wsum += w;
    }
    gl_FragColor = vec4(sum / wsum, c.y, 0.0, 1.0);
  }`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tDiffuse;
  uniform sampler2D tAo;
  uniform sampler2D tDepth;
  uniform float uStrength;
  uniform mat4 uProjInv;
  uniform mat4 uViewInv;
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform float uCloudOn;
  uniform float uCloudY;
  uniform float uCloudDark;
  uniform float uCloudTime;
  uniform vec2 uCloudCentre;
  uniform float uCloudSize;
  varying vec2 vUv;
  ${CLOUD_GLSL}

  void main() {
    vec4 c = texture2D(tDiffuse, vUv);
    float ao = texture2D(tAo, vUv).x;
    c.rgb *= mix(1.0, ao, uStrength);
    // Cloud shadows: project the surface point along the sun onto a drifting noise layer.
    float d = texture2D(tDepth, vUv).x;
    if (uCloudOn > 0.5 && d < 0.99999 && uSunDir.y > 0.05) {
      vec4 v = uProjInv * vec4(vUv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
      vec3 wp = (uViewInv * vec4(v.xyz / v.w, 1.0)).xyz;
      vec3 q = wp + uSunDir * ((uCloudY - wp.y) / uSunDir.y);
      // [landscape] Same density as the visible cloud layer (envClouds.ts), so shadows match clouds.
      float cloud = wp.y < uCloudY ? cloudDensity(q.xz) : 0.0;
      // Mostly removes direct light: darken lit surfaces more than surfaces already in shade.
      float lum = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      c.rgb *= 1.0 - uCloudDark * cloud * smoothstep(0.02, 0.25, lum);
    }
    gl_FragColor = c;
  }`;

class AmbientOcclusionPass extends Pass {
  /** Cloud-shadow controls, shared with the pipeline. */
  readonly clouds: { sunDir: THREE.Vector3; time: number; on: boolean };
  private camera: THREE.PerspectiveCamera;
  private aoRT: THREE.WebGLRenderTarget;
  private blurRT: THREE.WebGLRenderTarget;
  private aoMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private compMat: THREE.ShaderMaterial;
  private quad: FullScreenQuad;

  constructor(camera: THREE.PerspectiveCamera, cloudU?: CloudUniforms) {
    super();
    this.camera = camera;
    this.clouds = { sunDir: new THREE.Vector3(0, 1, 0), time: 0, on: true };
    const opts = { type: THREE.HalfFloatType, depthBuffer: false, format: THREE.RGFormat };
    this.aoRT = new THREE.WebGLRenderTarget(1, 1, opts);
    this.blurRT = new THREE.WebGLRenderTarget(1, 1, opts);
    this.aoMat = new THREE.ShaderMaterial({
      uniforms: {
        tDepth: { value: null },
        uFullRes: { value: new THREE.Vector2(1, 1) },
        uAoRes: { value: new THREE.Vector2(1, 1) },
        uProjInv: { value: new THREE.Matrix4() },
        uProjScale: { value: 1 },
        uRadius: { value: 1.4 },
        uBias: { value: 0.08 },
        uIntensity: { value: 1.6 },
      },
      vertexShader: FS_VERT,
      fragmentShader: AO_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new THREE.ShaderMaterial({
      uniforms: { tAo: { value: null }, uDir: { value: new THREE.Vector2() } },
      vertexShader: FS_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.compMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tAo: { value: this.aoRT.texture },
        tDepth: { value: null },
        uStrength: { value: 0.85 },
        uProjInv: { value: new THREE.Matrix4() },
        uViewInv: { value: new THREE.Matrix4() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uTime: { value: 0 },
        uCloudOn: { value: 1 },
        uCloudY: cloudU?.uCloudY ?? { value: 13 },
        uCloudDark: { value: cloudU ? 0.45 : 0 },
        uCloudTime: cloudU?.uCloudTime ?? { value: 0 },
        uCloudCentre: cloudU?.uCloudCentre ?? { value: new THREE.Vector2(32, 32) },
        uCloudSize: cloudU?.uCloudSize ?? { value: 64 },
      },
      vertexShader: FS_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new FullScreenQuad(this.aoMat);
  }

  setSize(width: number, height: number): void {
    const w = Math.max(1, Math.floor(width / 2)), h = Math.max(1, Math.floor(height / 2));
    this.aoRT.setSize(w, h);
    this.blurRT.setSize(w, h);
    this.aoMat.uniforms.uFullRes.value.set(width, height);
    this.aoMat.uniforms.uAoRes.value.set(w, h);
  }

  render(renderer: THREE.WebGLRenderer, writeBuffer: THREE.WebGLRenderTarget, readBuffer: THREE.WebGLRenderTarget): void {
    const u = this.aoMat.uniforms;
    u.tDepth.value = readBuffer.depthTexture;
    u.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    u.uProjScale.value = this.camera.projectionMatrix.elements[5] * 0.5;
    const res = u.uAoRes.value as THREE.Vector2;

    this.quad.material = this.aoMat;
    renderer.setRenderTarget(this.aoRT);
    this.quad.render(renderer);

    this.quad.material = this.blurMat;
    this.blurMat.uniforms.tAo.value = this.aoRT.texture;
    this.blurMat.uniforms.uDir.value.set(1 / res.x, 0);
    renderer.setRenderTarget(this.blurRT);
    this.quad.render(renderer);
    this.blurMat.uniforms.tAo.value = this.blurRT.texture;
    this.blurMat.uniforms.uDir.value.set(0, 1 / res.y);
    renderer.setRenderTarget(this.aoRT);
    this.quad.render(renderer);

    this.quad.material = this.compMat;
    const cu = this.compMat.uniforms;
    cu.tDiffuse.value = readBuffer.texture;
    cu.tDepth.value = readBuffer.depthTexture;
    cu.uProjInv.value.copy(this.camera.projectionMatrixInverse);
    cu.uViewInv.value.copy(this.camera.matrixWorld);
    cu.uSunDir.value.copy(this.clouds.sunDir);
    cu.uTime.value = this.clouds.time;
    cu.uCloudOn.value = this.clouds.on ? 1 : 0;
    renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
    this.quad.render(renderer);
  }

  dispose(): void {
    this.aoRT.dispose();
    this.blurRT.dispose();
    this.aoMat.dispose();
    this.blurMat.dispose();
    this.compMat.dispose();
    this.quad.dispose();
  }
}

/** Linear-light grade before tone mapping: cool shadows, warm highlights, a touch of saturation, vignette. */
const GradeShader = {
  name: 'GradeShader',
  uniforms: {
    tDiffuse: { value: null },
    uShadowTint: { value: new THREE.Vector3(0.93, 0.98, 1.08) },
    uHighTint: { value: new THREE.Vector3(1.06, 1.0, 0.9) },
    uSaturation: { value: 1.1 },
    uVignette: { value: 0.22 },
    uAspect: { value: 16 / 9 },
    uTime: { value: 0 },
    uRays: { value: 0.0 },
    uRayColor: { value: new THREE.Vector3(1.0, 0.86, 0.62) },
  },
  vertexShader: FS_VERT,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec3 uShadowTint;
    uniform vec3 uHighTint;
    uniform float uSaturation;
    uniform float uVignette;
    uniform float uAspect;
    uniform float uTime;
    uniform float uRays;
    uniform vec3 uRayColor;
    varying vec2 vUv;
    float gHash(float x) { return fract(sin(x * 127.1) * 43758.5453); }
    float gNoise(float x) { float i = floor(x); float f = fract(x); return mix(gHash(i), gHash(i + 1.0), f * f * (3.0 - 2.0 * f)); }
    void main() {
      vec4 t = texture2D(tDiffuse, vUv);
      vec3 c = t.rgb;
      // [landscape] Soft god rays fanning in from the top-left corner (screen space, no occlusion).
      if (uRays > 0.0) {
        vec2 d = (vUv - vec2(-0.06, 1.1)) * vec2(uAspect, 1.0);
        float r = length(d);
        float ang = atan(d.y, d.x);
        float shafts = gNoise(ang * 9.0 + uTime * 0.03) * 0.65 + gNoise(ang * 23.0 - uTime * 0.05 + 4.0) * 0.35;
        shafts = smoothstep(0.3, 0.95, shafts);
        float fall = exp(-r * 2.4) * smoothstep(0.02, 0.3, r);
        float glow = exp(-r * 4.0);
        c += uRayColor * uRays * (shafts * fall * 0.5 + glow * 0.4);
      }
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c *= mix(uShadowTint, vec3(1.0), smoothstep(0.02, 0.3, l));
      c *= mix(vec3(1.0), uHighTint, smoothstep(0.35, 1.5, l));
      float l2 = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = max(mix(vec3(l2), c, uSaturation), 0.0);
      vec2 d = vUv - 0.5;
      c *= 1.0 - uVignette * smoothstep(0.15, 0.7, dot(d, d) * 2.0);
      gl_FragColor = vec4(c, t.a);
    }`,
};

export function createPostPipeline(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  cloudUniforms?: CloudUniforms,
): PostPipeline {
  const rt = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  rt.depthTexture = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  const composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  const ao = new AmbientOcclusionPass(camera, cloudUniforms);
  composer.addPass(ao);
  const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.18, 0.55, 1.1);
  composer.addPass(bloom);
  const grade = new ShaderPass(GradeShader);
  composer.addPass(grade);
  composer.addPass(new OutputPass());
  composer.addPass(new SMAAPass());

  return {
    composer,
    setClouds(sunDir, timeSec, on) {
      ao.clouds.sunDir.copy(sunDir).normalize();
      ao.clouds.time = timeSec;
      ao.clouds.on = on;
      // [landscape] God rays: strongest with a high-ish sun, gone at dusk.
      grade.uniforms.uTime.value = timeSec;
      grade.uniforms.uRays.value = 0.3 * Math.min(1, Math.max(0, (sunDir.y - 0.1) / 0.4));
    },
    render() {
      composer.render();
    },
    setSize(w, h, pr) {
      composer.setPixelRatio(pr);
      composer.setSize(w, h);
      grade.uniforms.uAspect.value = w / Math.max(1, h);
    },
    dispose() {
      for (const p of composer.passes) p.dispose();
      composer.dispose();
      rt.dispose();
      rt.depthTexture?.dispose();
    },
  };
}
