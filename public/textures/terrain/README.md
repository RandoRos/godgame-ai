# Terrain photo textures

Albedo maps for the terrain `DataArrayTexture` layers, used when the render setting `terrainPhotoTextures` is on
(see [docs/render/terrain.md](../../../docs/render/terrain.md)). Normal, roughness, height and cavity are derived from
the albedo at load time, so each surface ships as one file.

| File | Layer | Source panel | Crop (sheet px) | Size |
|---|---|---|---|---|
| `grass.webp` | grass (0) | `docs/art/reference-grass-textures.jpg`, panel 01 "lush meadow grass" (top-left) | 600² at (380, 112), seam overlap 110 | 512², 107 KB |
| `dirt.webp` | dirt (1) | `docs/art/reference-terrain-textures.jpg`, panel 02 "worn dirt footpath" (top-right) | 506² at (1650, 300), seam overlap 96 | 512², 88 KB |

## Provenance

Both sheets are AI-generated concept art made for this project (added to `docs/art/` by PR #87). The files here are
derived from them; nothing is third-party.

## Regenerating

```sh
FFMPEG=/opt/homebrew/bin/ffmpeg node scripts/textures/prepare-terrain.mjs
# or, with the sheets in another worktree:
FFMPEG=/opt/homebrew/bin/ffmpeg node scripts/textures/prepare-terrain.mjs --sheets ../art-concept-sheets/docs/art
```

Requires Node 24 and ffmpeg with libwebp (tested with ffmpeg 7.1.1 from Homebrew). ffmpeg only decodes the JPEG crop
and encodes WebP (quality 90); the seam blend, de-lighting and resampling happen in plain JS, so the output is
byte-for-byte reproducible on the same ffmpeg build. The script also writes 3×3 tiling previews to `/tmp`
(`tx-tile3x3-grass.png`, `tx-tile3x3-dirt.png`) for checking seams by eye.

## Why 512²

All five terrain layers share one 512² array (`TERRAIN_TEX_SIZE`). At the game's camera distances a 512² tile spans
1.7–1.8 world tiles, so texel density is ~290 px per tile, more than the screen shows below the closest zoom.
1024² would cost 4× the GPU memory for every layer (about 56 MB instead of 14 MB with mips across the two arrays) for
no visible gain at gameplay distance.
