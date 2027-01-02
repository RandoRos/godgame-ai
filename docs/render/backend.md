# Renderer backend (`src/render/backend.ts`, `worldView.ts`)

**Purpose.** The game renders with three.js r188 [`WebGPURenderer`](../../src/render/worldView.ts#L2) from `three/webgpu`. It uses
native WebGPU when the browser has it and falls back to WebGL2 automatically. All custom shading is written in
TSL (Three Shading Language) node materials, which three compiles to WGSL for WebGPU and GLSL for WebGL2.

## Renderer setup (in `createWorldView`)

| Setting | Value |
|---|---|
| Constructor | `new WebGPURenderer({ antialias: true, powerPreference: 'high-performance' })` |
| Pixel ratio | `min(devicePixelRatio, 2) × renderScale` (set in `resize`) |
| Output colour space | `SRGBColorSpace` |
| Tone mapping | `AgXToneMapping`, exposure from `RenderSettings.exposure` (default 1.0) |
| Dithering | `renderer.dithering = true`, applied in the post pipeline's output transform on both backends |
| Shadows | `shadowMap.enabled = true`, `PCFShadowMap`, with a CSM shadow node on the sun ([sky, light, shadows](sky-light-shadows.md)) |

`WebGPURenderer` needs an async `init()`. [`WorldView.ready`](../../src/render/worldView.ts#L868) is that promise; `main.ts` and the preview start
their loops only after it resolves. `render()` and `resize()` do nothing until then.

## `detectGpuCapabilities(renderer)`

[`detectGpuCapabilities`](../../src/render/backend.ts#L13) returns a [`GpuCapabilities`](../../src/render/backend.ts#L3):

| Field | Source |
|---|---|
| `backend` | `'webgpu'` if `renderer.backend.isWebGPUBackend`, else `'webgl2'` |
| `webgpuSupported` | `'gpu' in navigator` |
| `maxTextureSize` | WebGPU device limit `maxTextureDimension2D` (8192 if missing), or WebGL `MAX_TEXTURE_SIZE` (4096 if 0) |

Used by `WorldView.backend()` (shown in the settings panel) and `WorldView.renderStats()`.

## Rules that follow from the backend

- Legacy `onBeforeCompile` shader patches and raw GLSL `ShaderMaterial` do not run under `WebGPURenderer`.
  New materials must be node materials (`MeshStandardNodeMaterial`, `MeshBasicNodeMaterial`) with TSL graphs.
- In TSL fragment code, keep texture samples in uniform control flow (WGSL requires it). `terrainLook.ts` samples every
  layer up front for this reason.
- Post-processing uses `RenderPipeline` from `three/webgpu`, not `EffectComposer` ([post pipeline](post-pipeline.md)).

## Testing a specific backend

The agent browser (`/Applications/Orca.app/Contents/Resources/agent-browser-darwin-arm64`) can force WebGPU with
`--webgpu` (mentioned in the [migration notes](../architecture/webgpu-migration.md)). The settings panel shows which backend is
active. I did not find a URL switch in the code that forces the WebGL2 fallback.
