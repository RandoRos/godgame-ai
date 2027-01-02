import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { float, texture, uniform, vec2, vec3 } from 'three/tsl';
import { PRESETS } from '../src/render/settings';
import {
  createWaterViewport,
  makeSkyCloudReflFn,
  resolveWaterFeatures,
  sampleRefractedScene,
} from '../src/render/waterViewport';

describe('resolveWaterFeatures (#134)', () => {
  it('maps each quality preset to the expected water features', () => {
    expect(resolveWaterFeatures(PRESETS.low)).toEqual({
      refraction: false,
      dispersion: false,
      reflections: false,
      clouds: true,
    });
    expect(resolveWaterFeatures(PRESETS.medium)).toEqual({
      refraction: true,
      dispersion: false,
      reflections: true,
      clouds: true,
    });
    expect(resolveWaterFeatures(PRESETS.high)).toEqual({
      refraction: true,
      dispersion: false,
      reflections: true,
      clouds: true,
    });
    expect(resolveWaterFeatures(PRESETS.ultra)).toEqual({
      refraction: true,
      dispersion: true,
      reflections: true,
      clouds: true,
    });
  });

  it('decouples waterRefraction from AO and planar reflections', () => {
    const noAoOrRefl = { ...PRESETS.high, ao: false, reflections: false, waterRefraction: true };
    expect(resolveWaterFeatures(noAoOrRefl)).toEqual({
      refraction: true,
      dispersion: false,
      reflections: false,
      clouds: true,
    });

    const noRefraction = { ...PRESETS.ultra, waterRefraction: false };
    expect(resolveWaterFeatures(noRefraction)).toEqual({
      refraction: false,
      dispersion: false,
      reflections: true,
      clouds: true,
    });
  });

  it('gates Ultra dispersion on refraction, reflections and reflectionScale >= 0.9', () => {
    expect(resolveWaterFeatures({ ...PRESETS.high, reflectionScale: 0.9 }).dispersion).toBe(true);
    expect(resolveWaterFeatures({ ...PRESETS.high, reflectionScale: 0.85 }).dispersion).toBe(false);
    expect(resolveWaterFeatures({ ...PRESETS.ultra, reflections: false }).dispersion).toBe(false);
  });
});

describe('waterViewport (#134)', () => {
  it('builds shared framebuffer color/depth nodes and refracted samples (with and without dispersion)', () => {
    const vp = createWaterViewport();
    expect(vp.color).toBeTruthy();
    expect(vp.depth).toBeTruthy();

    const rStd = sampleRefractedScene(vp, vec2(0.01, -0.01), float(5.0), false);
    expect(rStd.sceneCol).toBeTruthy();
    expect(rStd.bedWorld).toBeTruthy();
    expect(rStd.rayDepth).toBeTruthy();
    expect(rStd.rayDepth0).toBeTruthy();
    expect(rStd.vertDepth).toBeTruthy();
    expect(rStd.isBg).toBeTruthy();

    const rDisp = sampleRefractedScene(vp, vec2(0.01, -0.01), float(5.0), true);
    expect(rDisp.sceneCol).toBeTruthy();
    expect(rDisp.sceneCol).not.toBe(rStd.sceneCol);

    vp.dispose();
  });

  it('builds the analytic sky + cloud reflection node helper cleanly', () => {
    const dummy = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
    dummy.needsUpdate = true;
    const fn = makeSkyCloudReflFn(
      vec3(0.6, 0.7, 0.8),
      vec3(0.15, 0.3, 0.6),
      vec3(3, 2.7, 2.3),
      vec3(0.5, 0.7, 0.4),
      uniform(1),
      texture(dummy),
    );
    expect(fn(vec3(0, 1, 0), vec3(0, 0.6, 0.8))).toBeTruthy();
    dummy.dispose();
  });
});
