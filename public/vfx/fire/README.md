# Fire VFX assets

Derived assets for the house-fire effect (`src/render/fireFx.ts`) and its crackle sound (`src/ui/fireAudio.ts`), #77.
Built by [`scripts/vfx/prepare-fire.mjs`](../../../scripts/vfx/prepare-fire.mjs). Do not edit them by hand.

## Provenance

| Source | Used for | Committed |
|---|---|---|
| `docs/art/reference-fire-vfx.jpg` (owner's AI-generated reference sheet, 2688×1512) | Flame tongues FR_01..08 (panel 01), smoke sprites (panel 03) | yes |
| `fire-reference.mp4` (owner's reference video, 1280×720, 24 fps) | 24-frame engulfed-blaze loop, crackle audio | **no**, only these derived files |

## Command

```sh
FFMPEG=/opt/homebrew/bin/ffmpeg node scripts/vfx/prepare-fire.mjs \
  --video /tmp/firesrc/fire-reference.mp4 --sheet docs/art/reference-fire-vfx.jpg --out public/vfx/fire --check /tmp
```

Plain Node plus ffmpeg (a one-time asset-prep tool, not a project dependency). Keying, resampling, the loop cross-fades
and normalisation run in JS, and ffmpeg runs with bit-exact flags, so two runs on the same ffmpeg build give identical
files (checked with md5). `--check` writes keyed previews on mid-grey (`vfx-check-flames.png`, `vfx-check-smoke.png`).

## Files

| File | Format | Size | Content |
|---|---|---|---|
| `flames.webp` | WebP RGBA, 1024×1024, 8×4 cells of 128×256 | 424 KB | RGB = grey heat (0 red tip .. 1 white core), A = soft matte, grid lines keyed out. Rows 0–2: 24-frame seamless loop of the video's engulfed blaze (frames 140–171, last 8 cross-faded into the first 8). Row 3: the sheet's FR_01..08 tongues. |
| `smoke.webp` | WebP RGBA, 512×512, 2×2 sprites of 256² | 92 KB | RGB = grey shade, A = density, from the sheet's smoke panel. |
| `crackle.ogg` | Opus, 48 kHz mono, ~45 kb/s | 33 KB | 6 s loop of the video's crackle from 2.5 s, 1 s equal-power cross-fade at the loop point, peak −1.5 dBFS. Tried first. |
| `crackle.m4a` | AAC-LC, 48 kHz mono, 64 kb/s | 50 KB | The same loop, fallback for browsers without Opus. |

Totals: textures 516 KB (budget ~1 MB), audio 84 KB for both formats (budget ~150 KB). Sparks, ash, scorch and ground
glow are procedural TSL and need no textures.
