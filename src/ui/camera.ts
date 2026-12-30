import * as THREE from 'three';
import { GRID_SIZE } from '../sim/types';
import {
  clamp, damp, dampAngle, orbitOffset, panDelta, rayToGround, zoomDist, type CamState,
} from './cameraMath';

export interface CameraOptions {
  pitch?: number; // radians above horizon
  minDist?: number;
  maxDist?: number;
  panSpeed?: number; // world units/sec at dist 30 (scales with zoom)
  rotateSpeed?: number; // radians per pixel
  damping?: number;
  bounds?: { min: number; max: number };
  /** Terrain size in tiles; pass `terrain.size`. Sets default bounds and start position. Default GRID_SIZE. */
  size?: number;
  /** Initial look-at target on the ground (clamped to bounds). Default map centre `(size / 2, size / 2)`. */
  target?: { x: number; z: number };
  /** Start distance from the target. Default 22 (a village fills a good part of the screen). */
  distance?: number;
  /** Start yaw (radians). Default PI/4 (looking diagonally across the map). */
  yaw?: number;
  /**
   * Vertical field of view in degrees applied to the camera. Default 40 (gentle perspective).
   * Pass null to leave the camera's fov untouched.
   */
  fov?: number | null;
  /**
   * Smooth ground height under the target, e.g. `(x, z) => groundY(terrain, x, z)`. The camera then
   * looks at the ground instead of y=0, so hills stay centred. Missing means y=0 (old behaviour).
   */
  groundY?: (x: number, z: number) => number;
}

export interface CameraController {
  update(dt: number): void;
  dispose(): void;
  /** Glide the target to (x, z), clamped to bounds. */
  focus(x: number, z: number): void;
  /** Current (smoothed) look-at point on the ground. */
  getTarget(): { x: number; z: number };
  /** Current yaw in radians. The camera sits at target + (sin yaw, ., cos yaw) * dist. */
  getYaw(): number;
  /** Current distance from the target. */
  getDistance(): number;
  /** Zoom to a distance (clamped to min/max), smoothed. */
  setDistance(d: number): void;
  /**
   * Ground footprint of the view: screen corners projected onto y = planeY (default 0), in order
   * bottom-left, bottom-right, top-right, top-left. Rays above the horizon are clamped to a finite range.
   */
  getFrustumCorners(planeY?: number): { x: number; z: number }[];
}

const KEYS: Record<string, 'l' | 'r' | 'u' | 'd'> = {
  KeyA: 'l', ArrowLeft: 'l', KeyD: 'r', ArrowRight: 'r',
  KeyW: 'u', ArrowUp: 'u', KeyS: 'd', ArrowDown: 'd',
};

export function createCameraController(
  camera: THREE.PerspectiveCamera,
  dom: HTMLElement,
  opts: CameraOptions = {},
): CameraController {
  const pitch = opts.pitch ?? THREE.MathUtils.degToRad(47);
  const minDist = opts.minDist ?? 8;
  const maxDist = opts.maxDist ?? 150;
  const fov = opts.fov === undefined ? 40 : opts.fov;
  if (fov !== null) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  const groundY = opts.groundY;
  const panSpeed = opts.panSpeed ?? 30;
  const rotateSpeed = opts.rotateSpeed ?? 0.006;
  const lambda = opts.damping ?? 10;
  const bMin = opts.bounds?.min ?? 0;
  const size = opts.size ?? GRID_SIZE;
  const bMax = opts.bounds?.max ?? size;

  const mid = size / 2;
  const startX = clamp(opts.target?.x ?? mid, bMin, bMax);
  const startZ = clamp(opts.target?.z ?? mid, bMin, bMax);
  const target: CamState = {
    x: startX, z: startZ, yaw: opts.yaw ?? Math.PI / 4, dist: clamp(opts.distance ?? 22, minDist, maxDist),
  };
  const cur: CamState = { ...target };
  let lookY = groundY ? Math.max(0, groundY(startX, startZ)) : 0;
  const held = new Set<string>();
  let rotating = false;

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.code in KEYS && !e.ctrlKey && !e.metaKey && !e.altKey) {
      held.add(KEYS[e.code]);
      e.preventDefault();
    }
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    if (e.code in KEYS) held.delete(KEYS[e.code]);
  };
  const onBlur = (): void => held.clear();
  const onDown = (e: PointerEvent): void => {
    if (e.button === 1 || e.button === 2) {
      rotating = true;
      try { dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      e.preventDefault();
    }
  };
  const onMove = (e: PointerEvent): void => {
    if (rotating) target.yaw -= e.movementX * rotateSpeed;
  };
  const onUp = (e: PointerEvent): void => {
    if (e.button === 1 || e.button === 2) {
      rotating = false;
      try { dom.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
  };
  const onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    target.dist = zoomDist(target.dist, e.deltaY, minDist, maxDist);
  };
  const onContext = (e: Event): void => e.preventDefault();

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  dom.addEventListener('pointerdown', onDown);
  dom.addEventListener('pointermove', onMove);
  dom.addEventListener('pointerup', onUp);
  dom.addEventListener('pointercancel', onUp);
  dom.addEventListener('wheel', onWheel, { passive: false });
  dom.addEventListener('contextmenu', onContext);

  const apply = (): void => {
    const o = orbitOffset(cur.yaw, pitch, cur.dist);
    camera.position.set(cur.x + o.x, lookY + o.y, cur.z + o.z);
    camera.lookAt(cur.x, lookY, cur.z);
  };
  apply();

  const ndc = new THREE.Vector3();
  const corners: ReadonlyArray<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

  return {
    update(dt: number): void {
      const right = (held.has('r') ? 1 : 0) - (held.has('l') ? 1 : 0);
      const forward = (held.has('u') ? 1 : 0) - (held.has('d') ? 1 : 0);
      const speed = panSpeed * (target.dist / 30);
      const d = panDelta(cur.yaw, right, forward, speed, dt);
      target.x = clamp(target.x + d.dx, bMin, bMax);
      target.z = clamp(target.z + d.dz, bMin, bMax);
      cur.x = damp(cur.x, target.x, lambda, dt);
      cur.z = damp(cur.z, target.z, lambda, dt);
      cur.dist = damp(cur.dist, target.dist, lambda, dt);
      cur.yaw = dampAngle(cur.yaw, target.yaw, lambda, dt);
      // Sea level floor: never look below the water surface.
      if (groundY) lookY = damp(lookY, Math.max(0, groundY(cur.x, cur.z)), lambda * 0.5, dt);
      apply();
    },
    focus(x: number, z: number): void {
      target.x = clamp(x, bMin, bMax);
      target.z = clamp(z, bMin, bMax);
    },
    getTarget: () => ({ x: cur.x, z: cur.z }),
    getYaw: () => cur.yaw,
    getDistance: () => cur.dist,
    setDistance(d: number): void {
      target.dist = clamp(d, minDist, maxDist);
    },
    getFrustumCorners(planeY = 0) {
      camera.updateMatrixWorld();
      const o = camera.position;
      const maxRange = cur.dist * 4;
      return corners.map(([nx, ny]) => {
        ndc.set(nx, ny, 0.5).unproject(camera).sub(o);
        return rayToGround(o, ndc, planeY, maxRange);
      });
    },
    dispose(): void {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerup', onUp);
      dom.removeEventListener('pointercancel', onUp);
      dom.removeEventListener('wheel', onWheel);
      dom.removeEventListener('contextmenu', onContext);
    },
  };
}
