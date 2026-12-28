import * as THREE from 'three';
import { GRID_SIZE } from '../sim/types';
import {
  clamp, damp, dampAngle, orbitOffset, panDelta, zoomDist, type CamState,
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
}

export interface CameraController {
  update(dt: number): void;
  dispose(): void;
  focus(x: number, z: number): void;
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
  const pitch = opts.pitch ?? THREE.MathUtils.degToRad(50);
  const minDist = opts.minDist ?? 12;
  const maxDist = opts.maxDist ?? 120;
  const panSpeed = opts.panSpeed ?? 30;
  const rotateSpeed = opts.rotateSpeed ?? 0.006;
  const lambda = opts.damping ?? 10;
  const bMin = opts.bounds?.min ?? 0;
  const size = opts.size ?? GRID_SIZE;
  const bMax = opts.bounds?.max ?? size;

  const mid = size / 2;
  const target: CamState = { x: mid, z: mid, yaw: Math.PI / 4, dist: 60 };
  const cur: CamState = { ...target };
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
    camera.position.set(cur.x + o.x, o.y, cur.z + o.z);
    camera.lookAt(cur.x, 0, cur.z);
  };
  apply();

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
      apply();
    },
    focus(x: number, z: number): void {
      target.x = clamp(x, bMin, bMax);
      target.z = clamp(z, bMin, bMax);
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
