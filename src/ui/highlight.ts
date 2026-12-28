import * as THREE from 'three';
import type { Tile } from './picking';

export interface TileHighlighter {
  /** Show the outline at a tile (0..size-1), or hide it with null. */
  setTile(tile: Tile | null): void;
  /** Re-read corner heights for the current tile. Call per frame so it follows terrain edits. */
  update(): void;
  dispose(): void;
}

const LIFT = 0.04; // above the surface to avoid z-fighting
const INSET = 0.03; // keeps the outline inside the tile so neighbours don't share a line

/**
 * Subtle outline square on the hovered tile. Corners follow the terrain, so it drapes over slopes.
 * @param getHeight vertex height at integer (x, z), e.g. `(x, z) => terrain.heightAt(x, z)`.
 */
export function createTileHighlighter(
  scene: THREE.Scene,
  getHeight: (x: number, z: number) => number,
): TileHighlighter {
  const positions = new Float32Array(4 * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.LineBasicMaterial({
    color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false,
  });
  const line = new THREE.LineLoop(geo, mat);
  line.visible = false;
  line.renderOrder = 10;
  line.frustumCulled = false; // bounds change every move; not worth recomputing
  scene.add(line);

  let tile: Tile | null = null;
  // Corners in loop order. Heights are read at the vertex, positions are inset.
  const corners: ReadonlyArray<[number, number]> = [[0, 0], [1, 0], [1, 1], [0, 1]];

  const update = (): void => {
    if (!tile) return;
    corners.forEach(([dx, dz], i) => {
      const vx = tile!.x + dx;
      const vz = tile!.z + dz;
      positions[i * 3] = vx + (dx ? -INSET : INSET);
      positions[i * 3 + 1] = getHeight(vx, vz) + LIFT;
      positions[i * 3 + 2] = vz + (dz ? -INSET : INSET);
    });
    geo.attributes.position!.needsUpdate = true;
  };

  return {
    setTile(t) {
      if (t && tile && t.x === tile.x && t.z === tile.z) return;
      tile = t ? { x: t.x, z: t.z } : null;
      line.visible = tile !== null;
      update();
    },
    update,
    dispose() {
      scene.remove(line);
      geo.dispose();
      mat.dispose();
    },
  };
}
