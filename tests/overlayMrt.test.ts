import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { overlayMRT, SCENE_NORMAL } from '../src/render/sceneNormals';
import { createEffectsLayer } from '../src/render/effects';

describe('additive overlays keep the ground normal and velocity (brush box shadow)', () => {
  it('overlayMRT writes only the normal and velocity attachments', () => {
    const m = overlayMRT() as unknown as { outputNodes: Record<string, unknown> };
    expect(Object.keys(m.outputNodes).sort()).toEqual([SCENE_NORMAL, 'velocity'].sort());
  });

  it('VFX rings use overlayMRT', () => {
    const scene = new THREE.Scene();
    const fx = createEffectsLayer(scene);
    const rings = scene.getObjectByName('vfx-rings') as THREE.Mesh;
    expect((rings.material as unknown as { mrtNode: unknown }).mrtNode).not.toBeNull();
    fx.dispose();
  });
});
