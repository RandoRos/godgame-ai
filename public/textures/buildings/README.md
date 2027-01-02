# Building photo textures

Pre-baked building surface maps for the two `DataArrayTexture`s in
[`src/render/texturesBuildings.ts`](../../../src/render/texturesBuildings.ts), used by the entity material for photo
detail and weathering (#105, see [docs/render/models-and-props.md](../../../docs/render/models-and-props.md)). Each
surface ships as two opaque RGB WebPs, so grading, de-lighting, height and normals are done offline:

- `<layer>.webp`: graded sRGB albedo, normalised to mean luminance sRGB 128 (the shader multiplies the model's vertex
  colour by `texel / mean`, so the palette and tribe tints still decide the colour).
- `<layer>-detail.webp`: `R` = Sobel normal X, `G` = Sobel normal Y, `B` = derived height.

| Files | Layer | Source | Size |
|---|---|---|---|
| `stone.webp`, `stone-detail.webp` | stone (0) | `docs/art/textures/tex-stone-masonry.jpg` | 512², 88 KB + 146 KB |
| `thatch.webp`, `thatch-detail.webp` | thatch (1) | `docs/art/textures/tex-thatch.jpg` | 512², 125 KB + 161 KB |
| `plaster.webp`, `plaster-detail.webp` | plaster (2) | `docs/art/textures/tex-plaster.jpg` | 512², 7 KB + 140 KB |
| `timber.webp`, `timber-detail.webp` | timber (3) | `docs/art/textures/tex-timber.jpg` | 512², 62 KB + 113 KB |
| `shingle.webp`, `shingle-detail.webp` | shingle (4) | `docs/art/textures/tex-roof-shingles.jpg` | 512², 76 KB + 111 KB |
| `slate.webp`, `slate-detail.webp` | slate (5) | `docs/art/textures/tex-roof-slate.jpg` | 512², 72 KB + 122 KB |

Download total about 1.22 MB. GPU memory: 2 arrays × 6 layers × 512² × 4 B = 12 MB (16 MB with mips). The plaster
albedo is tiny because de-lighting and spot suppression leave it almost flat; its structure lives in the detail map.

## Provenance

The sources are AI-generated seamless tiles made for this project (`docs/art/textures/`, listed in
[docs/art/README.md](../../../docs/art/README.md)). Nothing here is third-party.

## Regenerating

```sh
FFMPEG=/opt/homebrew/bin/ffmpeg node scripts/textures/prepare-buildings.mjs
```

Options: `--src` (default `docs/art/textures`), `--out` (default `public/textures/buildings`), `--check` (default `/tmp`,
where the 3×3 tiling previews `bt-tile3x3-<layer>.png` go). Requires Node 24 and ffmpeg with libwebp (tested with ffmpeg
7.1.1 from Homebrew). ffmpeg decodes the JPEG, does the exact 4× box downsample (`flags=area`, which keeps the tile
seamless) and encodes WebP (quality 90 albedo, 92 detail). De-lighting, spot suppression (plaster), the horizontal
flatten that removes the repeating dark patches (thatch), height, normals and grading are plain JS. Per-layer settings
are in `MATERIALS` at the top of the script.

## Why 512²

One 512² tile spans 0.36–0.75 model units (`BUILDING_TILE`), so a cottage wall shows about 1.5–3 tiles and texel density
is well above what the screen shows at the closest zoom. 1024² would quadruple memory to about 43 MB with mips for no
visible gain at gameplay distance.
