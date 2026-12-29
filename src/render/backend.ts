import type * as THREE from 'three';

export interface GpuCapabilities {
  backend: 'webgl2' | 'webgl1';
  webgpuSupported: boolean;
  multiDraw: boolean;
  maxTextureSize: number;
  maxVertexUniforms: number;
  maxSamples: number;
}

/**
 * Inspects active WebGL2 capabilities and browser WebGPU availability (`navigator.gpu`).
 * Used by `WorldView.renderStats()` and prepares the clean branch point for `WebGPURenderer` + TSL.
 */
export function detectGpuCapabilities(renderer: THREE.WebGLRenderer): GpuCapabilities {
  const gl = renderer.getContext();
  const isWebGL2 = renderer.capabilities.isWebGL2;
  const multiDraw = Boolean(gl.getExtension('WEBGL_multi_draw'));
  const webgpuSupported = typeof navigator !== 'undefined' && 'gpu' in navigator;
  return {
    backend: isWebGL2 ? 'webgl2' : 'webgl1',
    webgpuSupported,
    multiDraw,
    maxTextureSize: renderer.capabilities.maxTextureSize,
    maxVertexUniforms: renderer.capabilities.maxVertexUniforms,
    maxSamples: renderer.capabilities.maxSamples,
  };
}
