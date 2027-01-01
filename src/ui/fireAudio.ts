// Fire crackle (#77): one looped crackle whose gain follows the summed loudness of every burning house near the
// camera's look-at point (audioLogic.fireMix). One voice total, however many fires burn, so it stays cheap.
import * as THREE from 'three';
import type { AudioEngine } from './audio';
import { fireMix, lookAtPoint } from './audioLogic';

/** Loop id and files (public/vfx/fire, from scripts/vfx/prepare-fire.mjs): Opus first, AAC for Safari. */
export const FIRE_LOOP = 'fire';
export const FIRE_LOOP_URLS = ['vfx/fire/crackle.ogg', 'vfx/fire/crackle.m4a'] as const;

export interface FireSound { x: number; y: number; z: number; ignite: number; engulf: number; ruin: number }

export interface FireAudio {
  /** Call once per frame with the fire layer's sound sources. */
  update(fires: readonly FireSound[], camera: THREE.Camera): void;
  /** Last mixed loudness 0..1 (before master volume), for tests and debugging. */
  level(): number;
}

export function createFireAudio(audio: AudioEngine, base = '/'): FireAudio {
  void audio.load(FIRE_LOOP, FIRE_LOOP_URLS.map((u) => base + u));
  const pos = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const look = { x: 0, y: 0, z: 0 };
  let last = 0;
  return {
    update(fires, camera) {
      if (fires.length === 0) {
        last = 0;
      } else {
        camera.getWorldPosition(pos);
        camera.getWorldDirection(dir);
        // Look-at point on the plane of the nearest-looking fire height (fires sit on terrain, ~1..6 units up).
        let gy = 0;
        for (const f of fires) gy += f.y;
        const dist = lookAtPoint(pos, dir, gy / fires.length, look);
        last = fireMix(fires, look, dist);
      }
      audio.setGain(FIRE_LOOP, last);
    },
    level: () => last,
  };
}
