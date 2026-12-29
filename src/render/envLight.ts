import * as THREE from 'three';

/**
 * Sun, sky bounce light and a shadow camera fitted tightly around the map every frame, so the
 * 4096 shadow map spends all its texels on the island (~45 texels per tile at 64 tiles).
 * Drifting cloud shadows live in the post pipeline (postPipeline.ts).
 */
export interface SunRig {
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** Map bounds the shadow camera must cover. */
  setBounds(size: number, minY: number, maxY: number): void;
  /** Per frame: colour/intensity from elevation, refit the shadow camera. */
  update(): void;
  setShadowQuality(q: 'low' | 'high'): void;
  /** Shadow map resolution; softer filter radius at lower sizes. Rebuilds the map on change. */
  setShadowMapSize(size: number): void;
  dispose(): void;
}

const SUN_LOW = new THREE.Color('#ff9a52');
const SUN_MID = new THREE.Color('#ffd3a0');
const SUN_HIGH = new THREE.Color('#fff1de');
const SUN_INTENSITY = 3.2;

function smooth(a: number, b: number, v: number): number {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function createSunRig(scene: THREE.Scene): SunRig {
  // Sky-coloured fill from above, warm grass/earth bounce from below. Kept low: the PMREM
  // environment already provides most ambient light.
  const hemi = new THREE.HemisphereLight('#bcd6f2', '#6b5a3a', 0.35);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(SUN_MID, SUN_INTENSITY);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.00025;
  sun.shadow.normalBias = 0.025;
  sun.shadow.radius = 2.5;
  scene.add(sun);
  scene.add(sun.target);

  let size = 64, minY = -4, maxY = 12;

  const corner = new THREE.Vector3();
  const lightView = new THREE.Matrix4();
  const dir = new THREE.Vector3();
  const tmpC = new THREE.Color();

  function fitShadow(): void {
    const cam = sun.shadow.camera;
    // Same transform the renderer uses: camera at the light, looking at the target.
    cam.position.setFromMatrixPosition(sun.matrixWorld);
    cam.lookAt(sun.target.position);
    cam.updateMatrixWorld();
    lightView.copy(cam.matrixWorldInverse);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    const top = maxY + 2;
    const m = 1; // margin in world units
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? size + m : -m, i & 2 ? top : minY - 0.5, i & 4 ? size + m : -m).applyMatrix4(lightView);
      x0 = Math.min(x0, corner.x); x1 = Math.max(x1, corner.x);
      y0 = Math.min(y0, corner.y); y1 = Math.max(y1, corner.y);
      z0 = Math.min(z0, corner.z); z1 = Math.max(z1, corner.z);
    }
    // Snap ortho bounds to shadow-map texels so edges don't shimmer when height bounds shift.
    const texW = (x1 - x0) / Math.max(1, sun.shadow.mapSize.x);
    const texH = (y1 - y0) / Math.max(1, sun.shadow.mapSize.y);
    if (texW > 0 && texH > 0) {
      x0 = Math.floor(x0 / texW) * texW;
      x1 = Math.ceil(x1 / texW) * texW;
      y0 = Math.floor(y0 / texH) * texH;
      y1 = Math.ceil(y1 / texH) * texH;
    }
    cam.left = x0; cam.right = x1; cam.bottom = y0; cam.top = y1;
    cam.near = -z1 - 1; cam.far = -z0 + 1;
    cam.updateProjectionMatrix();
  }

  return {
    sun,
    hemi,
    setBounds(s, lo, hi) {
      size = s; minY = lo; maxY = hi;
      if (sun.target.position.x !== s / 2) {
        // Keep the caller's sun direction, recentred on the map.
        dir.copy(sun.position).sub(sun.target.position);
        sun.target.position.set(s / 2, 0, s / 2);
        sun.position.copy(sun.target.position).add(dir);
      }
    },
    update() {
      sun.updateMatrixWorld();
      sun.target.updateMatrixWorld();
      dir.copy(sun.position).sub(sun.target.position).normalize();
      const e = dir.y;
      // Orange near the horizon, warm white at noon; fade out as the sun sets.
      tmpC.copy(SUN_LOW).lerp(SUN_MID, smooth(0.05, 0.35, e));
      sun.color.copy(tmpC.lerp(SUN_HIGH, smooth(0.45, 0.9, e)));
      sun.intensity = SUN_INTENSITY * smooth(-0.02, 0.18, e);
      hemi.intensity = 0.2 + 0.2 * smooth(0.0, 0.6, e);
      fitShadow();
    },
    setShadowQuality(q) {
      this.setShadowMapSize(q === 'high' ? 4096 : 2048);
    },
    setShadowMapSize(s) {
      if (sun.shadow.mapSize.x === s) return;
      sun.shadow.mapSize.set(s, s);
      sun.shadow.radius = s >= 4096 ? 2.5 : s >= 2048 ? 1.5 : 1;
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    },
    dispose() {
      sun.shadow.map?.dispose();
    },
  };
}
