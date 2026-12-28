import * as THREE from 'three';
import { GRID_SIZE } from '../sim/types';

export interface Tile { x: number; z: number }

/** Anything with screen coordinates. PointerEvent and MouseEvent both satisfy this. */
export interface ScreenPos { clientX: number; clientY: number }

export interface PickResult {
  /** Nearest vertex, 0..size. Target for raise/lower. */
  vertex: Tile;
  /** Tile containing the hit, 0..size-1. Target for powers and the hover highlight. */
  tile: Tile;
  /** Raw world-space hit (x, z). */
  point: { x: number; z: number };
}

export interface Picker {
  /** Full pick under a screen position, or null if nothing was hit. */
  pick(pos: ScreenPos): PickResult | null;
  /** Nearest vertex under a screen position. Kept for backward compatibility. */
  pickTile(pos: ScreenPos): Tile | null;
}

/** Convert a world hit point to integer grid coords (nearest vertex), clamped to 0..size. */
export function worldToTile(x: number, z: number, size: number = GRID_SIZE): Tile {
  const c = (v: number): number => Math.min(size, Math.max(0, Math.round(v)));
  return { x: c(x), z: c(z) };
}

/** Convert a world hit point to the tile that contains it, clamped to 0..size-1. */
export function worldToCell(x: number, z: number, size: number = GRID_SIZE): Tile {
  const c = (v: number): number => Math.min(size - 1, Math.max(0, Math.floor(v)));
  return { x: c(x), z: c(z) };
}

/**
 * @param size terrain size in tiles; pass `terrain.size`. Defaults to GRID_SIZE for older callers.
 */
export function createPicker(
  camera: THREE.Camera,
  dom: HTMLElement,
  getTarget: () => THREE.Object3D,
  size: number = GRID_SIZE,
): Picker {
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const pick = (pos: ScreenPos): PickResult | null => {
    const rect = dom.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    ndc.set(
      ((pos.clientX - rect.left) / rect.width) * 2 - 1,
      -(((pos.clientY - rect.top) / rect.height) * 2 - 1),
    );
    camera.updateMatrixWorld();
    raycaster.setFromCamera(ndc, camera);
    const hit = raycaster.intersectObject(getTarget(), true)[0];
    if (!hit) return null;
    const { x, z } = hit.point;
    return { vertex: worldToTile(x, z, size), tile: worldToCell(x, z, size), point: { x, z } };
  };
  return {
    pick,
    pickTile: (pos) => pick(pos)?.vertex ?? null,
  };
}
