import * as THREE from 'three';
import { GRID_SIZE } from '../sim/types';

export interface Tile { x: number; z: number }

export interface Picker {
  pickTile(event: PointerEvent): Tile | null;
}

/** Convert a world hit point to integer grid coords (nearest vertex), clamped to the grid. */
export function worldToTile(x: number, z: number, size: number = GRID_SIZE): Tile {
  const c = (v: number): number => Math.min(size, Math.max(0, Math.round(v)));
  return { x: c(x), z: c(z) };
}

export function createPicker(
  camera: THREE.Camera,
  dom: HTMLElement,
  getTarget: () => THREE.Object3D,
): Picker {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  return {
    pickTile(event: PointerEvent): Tile | null {
      const rect = dom.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return null;
      ndc.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -(((event.clientY - rect.top) / rect.height) * 2 - 1),
      );
      camera.updateMatrixWorld();
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObject(getTarget(), true)[0];
      if (!hit) return null;
      return worldToTile(hit.point.x, hit.point.z);
    },
  };
}
