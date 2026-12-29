import type { WebGPURenderer } from 'three/webgpu';

export interface GpuCapabilities {
  backend: 'webgpu' | 'webgl2';
  webgpuSupported: boolean;
  maxTextureSize: number;
}

/**
 * Inspects the active `WebGPURenderer` backend (native WebGPU or automatic WebGL2 fallback)
 * and browser WebGPU availability (`navigator.gpu`). Used by `WorldView.renderStats()`.
 */
export function detectGpuCapabilities(renderer: WebGPURenderer): GpuCapabilities {
  const backendObj = renderer.backend as unknown as {
    isWebGPUBackend?: boolean;
    device?: { limits?: { maxTextureDimension2D?: number } };
    gl?: WebGL2RenderingContext;
  } | null;
  const isWebGPU = Boolean(backendObj?.isWebGPUBackend);
  const webgpuSupported = typeof navigator !== 'undefined' && 'gpu' in navigator;

  let maxTextureSize = 0;
  if (isWebGPU) {
    maxTextureSize = backendObj?.device?.limits?.maxTextureDimension2D ?? 8192;
  } else if (backendObj?.gl) {
    maxTextureSize = Number(backendObj.gl.getParameter(backendObj.gl.MAX_TEXTURE_SIZE)) || 4096;
  }

  return {
    backend: isWebGPU ? 'webgpu' : 'webgl2',
    webgpuSupported,
    maxTextureSize,
  };
}
