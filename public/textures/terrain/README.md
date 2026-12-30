# Terrain photo textures

Pre-baked terrain maps for the `DataArrayTexture` layers, used when the render setting `terrainPhotoTextures` is on
(see [docs/render/terrain.md](../../../docs/render/terrain.md)). Each surface ships as two opaque RGB WebPs so grading,
height derivation and Sobel normals happen offline instead of stalling startup on the main thread:

- `<layer>.webp` — pre-graded sRGB albedo (opaque RGB)
- `<layer>-detail.webp` — `R` = Sobel normal X, `G` = Sobel normal Y, `B` = derived height (opaque RGB)

| Files | Layer | Source panel | Crop (sheet px) | Size |
|---|---|---|---|---|
| `grass.webp`, `grass-detail.webp` | grass (0) | `docs/art/reference-grass-textures.jpg`, panel 01 "lush meadow grass" (top-left) | 600² at (380, 112), seam overlap 110 | 512², 85 KB + 129 KB |
| `dirt.webp`, `dirt-detail.webp` | dirt (1) | `docs/art/reference-terrain-textures.jpg`, panel 02 "worn dirt footpath" (top-right) | 506² at (1650, 300), seam overlap 96 | 512², 82 KB + 157 KB |

## Provenance

Both sheets are AI-generated concept art made for this project (added to `docs/art/` by PR #87). The files here are
derived from them; nothing is third-party.

## Regenerating

```sh
FFMPEG=/opt/homebrew/bin/ffmpeg node scripts/textures/prepare-terrain.mjs
```

Requires Node 24 and ffmpeg with libwebp (tested with ffmpeg 7.1.1 from Homebrew). ffmpeg only decodes the JPEG crop
and encodes WebP (quality 90 albedo, 92 detail); the smooth seam blend, linear de-lighting, height/normal baking,
grading and resampling happen in plain JS, so the output is byte-for-byte reproducible on the same ffmpeg build. The
script also writes 3×3 tiling previews to `/tmp` (`tx-tile3x3-grass.png`, `tx-tile3x3-dirt.png`) for checking seams by
eye.

## Why 512²

All five terrain layers share one 512² array (`TERRAIN_TEX_SIZE`). At the game's camera distances a 512² tile spans
~1.0–1.7 world tiles, so texel density is ~300–540 px per tile, more than the screen shows below the closest zoom.
1024² would cost 4× the GPU memory for every layer (about 56 MB instead of 14 MB with mips across the two arrays) for
no visible gain at gameplay distance.
