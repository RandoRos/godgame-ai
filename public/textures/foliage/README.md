# Foliage textures

Pre-baked maps for the tree and bush canopies and the leaf-tuft cards ([#104](https://github.com/RandoRos/godgame-ai/issues/104),
see [docs/render/vegetation.md](../../../docs/render/vegetation.md#foliage-materials-104)). Grading, height derivation, Sobel
normals and alpha keying happen offline, so nothing is computed on the main thread at startup.

| File | Content | Source | Size |
|---|---|---|---|
| `broadleaf-detail.webp` | `R` = Sobel normal X, `G` = Sobel normal Y, `B` = band-passed leaf-cluster height (opaque RGB, no albedo) | `docs/art/textures/tex-leaves-broadleaf.jpg` (2048², box-downscaled 4×) | 512², 172 KB |
| `conifer-detail.webp` | same layout | `docs/art/textures/tex-leaves-conifer.jpg` | 512², 168 KB |
| `leaf-cards.webp` | sRGB albedo + alpha matte, 2×2 atlas of 256² sprigs (black keyed to alpha, colour bled into the transparent area) | `docs/art/textures/tex-leaf-tufts.jpg`, cells (0,0), (2,1), (1,2), (3,3) of the 4×4 grid | 512², 28 KB |

GPU memory: three 512² RGBA8 textures with mipmaps, about 1.4 MB each, 4.2 MB total.

The canopy maps carry no albedo. Canopy hue comes from the per-vertex gradient, and the shader tints it by the cluster
height (`FOLIAGE_LOOKS` in `src/render/foliage.ts`), so one fetch per triplanar plane gives normal, AO and colour variation.

## Provenance

The source textures are AI-generated art made for this project (`docs/art/textures/`, see
[docs/art/README.md](../../../docs/art/README.md#seamless-material-textures)). The files here are derived from them; nothing is
third-party.

## Regenerating

```sh
FFMPEG=/opt/homebrew/bin/ffmpeg node scripts/textures/prepare-foliage.mjs
```

Options: `--src <dir>` (default `docs/art/textures`), `--out <dir>` (default `public/textures/foliage`), `--check <dir>`
(default `/tmp`: 3×3 tiling previews `tx-tile3x3-<name>.png` and the keyed atlas `tx-leaf-cards.png`). Tuning lives in the
`CANOPIES` table at the top of the script (cluster blur radius and band-pass strength per map).
