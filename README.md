# godgame-ai

A modern-3D god game inspired by *Populous* (working title). Shape terraced islands with your cursor, guide followers to settle flat land and grow villages into castles, unleash elemental powers, and outlast a rival AI tribe.

Built with **TypeScript (strict)**, **three.js (WebGPU + TSL with WebGL2 fallback)**, **Vite**, and **Vitest**.

## Quick start

Requirements: Node 24 and `pnpm`.

```bash
pnpm install
pnpm dev          # Game at /, render preview at /preview.html, live docs at /docs.html
pnpm typecheck    # Strict TypeScript check
pnpm test         # Headless Vitest suite
pnpm build        # Production build
```

- **Developer docs**: [docs/README.md](docs/README.md) (plus interactive live reference at `/docs.html` during `pnpm dev`)
- **Interactive backlog map**: [docs/roadmap.html](docs/roadmap.html) (self-contained — open directly in any browser or at `/docs/roadmap.html` during `pnpm dev`)
- **Project rules & workflow**: [AGENTS.md](AGENTS.md)
- **Art targets & references**: [docs/art/README.md](docs/art/README.md)

---

## Open Backlog: Effort / Token Cost vs. Impact

A priority map of the **44 open GitHub issues** (42 actionable issues + 2 umbrella epics, [#78](https://github.com/RandoRos/godgame-ai/issues/78) and [#75](https://github.com/RandoRos/godgame-ai/issues/75)). Token estimates account for the [`AGENTS.md`](AGENTS.md) model tiers (all Epic #78 art/shader tasks run on Top tier at max effort with multi-pass WebGPU screenshots and Top-tier review, roughly 2.5–3.5× a Mid-tier code PR).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/roadmap-effort-map-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="docs/roadmap-effort-map-light.svg">
  <img alt="Open backlog effort and token cost versus impact map" src="docs/roadmap-effort-map-light.svg">
</picture>

> **Interactive version:** open [docs/roadmap.html](docs/roadmap.html) locally in a browser (or `/docs/roadmap.html` on `pnpm dev`) for clickable issue inspection, category/tier filters, sortable token-cost bars, and the phased roadmap.
> Regenerate both SVGs and `docs/roadmap.html` from one source after updating issues: `node scripts/roadmap-svg.mjs`

### Recommended execution order

#### Phase 0 — Immediate unblockers & cheap wins *(~140k–270k tokens)*
| Issue | Summary | Tier | Est. Tokens | Why first |
|---|---|---|---|---|
| [#143](https://github.com/RandoRos/godgame-ai/issues/143) | Design: roof colours (natural vs. tribe-tinted) | Fast | 15–35k | Textures exist; locks village look before `#102`. |
| [#135](https://github.com/RandoRos/godgame-ai/issues/135) | Held brush while paused queues over-mana edits | Mid | 50–95k | Real player-facing bug, small headless-tested fix. |
| [#85](https://github.com/RandoRos/godgame-ai/issues/85) | Terrain & foliage tint sliders in Look panel | Mid | 75–140k | Speeds up `#102`/`#89`/`#90` tuning without reload loops. |
| [#142](https://github.com/RandoRos/godgame-ai/issues/142) | Add CI workflow (blocked on PAT `workflow` scope) | User | 5–15k | Commit `db74b25` is already ready in local `ci` worktree. |

#### Phase 1 — High-ROI visual & gameplay foundation *(~860k–1.55M tokens)*
| Issue | Summary | Tier | Est. Tokens | Notes |
|---|---|---|---|---|
| [#102](https://github.com/RandoRos/godgame-ai/issues/102) | Lighting contrast, coastal aerial haze & earthy palette | Top | 300–550k | **#1 visual ROI** — sets lighting baseline before terrain/coast. |
| [#89](https://github.com/RandoRos/godgame-ai/issues/89) | Photo terrain: fix wide-view grass colour & blade scale | Top | 220–400k | Fixes flat olive grass at default zoom; unblocks `#90`. |
| [#64](https://github.com/RandoRos/godgame-ai/issues/64) | Lakes on generated map are still square pits | Top | 180–320k | Big immediate visual improvement on real gameplay maps. |
| [#96](https://github.com/RandoRos/godgame-ai/issues/96) | Camera: keyboard rotation, trackpad gestures & tilt | Mid | 85–160k | High daily UX win on Mac trackpad. |
| [#66](https://github.com/RandoRos/godgame-ai/issues/66) | Difficulty presets: Easy / Normal / Hard | Mid | 110–190k | Resolves [#65](https://github.com/RandoRos/godgame-ai/issues/65) and [#136](https://github.com/RandoRos/godgame-ai/issues/136) together. |
| [#20](https://github.com/RandoRos/godgame-ai/issues/20) | Dead code: unused `highlight.ts` & snow layer | Fast | 25–50k | Quick cleanup filler. |

#### Phase 2 — World detail, coast & first iconic power *(~2.3M–4.1M tokens)*
- **Terrain & village detail**: [#90](https://github.com/RandoRos/godgame-ai/issues/90) (clover/turf/moss/sand/rock panels, 320–580k) · [#91](https://github.com/RandoRos/godgame-ai/issues/91) (footpaths & cobble yards, 450–820k) · [#139](https://github.com/RandoRos/godgame-ai/issues/139) (organic crops & villager silhouettes, 450–750k, watch [#16](https://github.com/RandoRos/godgame-ai/issues/16) walker VBO limit).
- **Coast & Tsunami polish**: [#22](https://github.com/RandoRos/godgame-ai/issues/22) (W3 surf foam & coastal rocks, 450–780k) · **bundle [#137](https://github.com/RandoRos/godgame-ai/issues/137) + [#138](https://github.com/RandoRos/godgame-ai/issues/138)** (Tsunami landfall wall & crest spray puffs in one PR to save ~40% screenshot/review overhead).
- **First locked power**: [#67](https://github.com/RandoRos/godgame-ai/issues/67) (Unlock Volcano, 450–820k).
- **Dev-tools prep**: [#16](https://github.com/RandoRos/godgame-ai/issues/16) (walker VBO budget, 65–120k) · [#18](https://github.com/RandoRos/godgame-ai/issues/18) (perf harness GPU timers, 85–150k).

#### Phase 3 — Remaining powers, water finish, audio & saves *(~3.3M–5.9M tokens)*
- **Water & terrain finishers**: [#106](https://github.com/RandoRos/godgame-ai/issues/106) (terrace stairs, after `#91`) · [#127](https://github.com/RandoRos/godgame-ai/issues/127) (W4 waterfall plunge mist & god-hand ripples) · [#131](https://github.com/RandoRos/godgame-ai/issues/131) (W5 Tsunami shared refraction & W3/W4 integration) · [#5](https://github.com/RandoRos/godgame-ai/issues/5) (wider great rivers & deeper valleys).
- **Powers & systems**: [#68](https://github.com/RandoRos/godgame-ai/issues/68) (Knight) · [#69](https://github.com/RandoRos/godgame-ai/issues/69) (Armageddon) · [#70](https://github.com/RandoRos/godgame-ai/issues/70) (Leader & papal magnet) · [#71](https://github.com/RandoRos/godgame-ai/issues/71) (Sound effects & music) · [#10](https://github.com/RandoRos/godgame-ai/issues/10) → [#74](https://github.com/RandoRos/godgame-ai/issues/74) (Save/load & replays).

#### Phase 4 — Big bets & endgame polish
- **Major multi-PR expansions**: [#49](https://github.com/RandoRos/godgame-ai/issues/49) (Town leveling & fortifications — palisades to stone walls, 900k–1.6M) · [#46](https://github.com/RandoRos/godgame-ai/issues/46) (Day & Night cycle, 600k–1.1M) · [#45](https://github.com/RandoRos/godgame-ai/issues/45) (Heavy Rain replacing Swamp, 550k–1.0M) · [#50](https://github.com/RandoRos/godgame-ai/issues/50) (Landmarks & special resources, 800k–1.5M) · [#72](https://github.com/RandoRos/godgame-ai/issues/72) (Tutorial, 180–340k).
- **Minor polish / deferred**: [#14](https://github.com/RandoRos/godgame-ai/issues/14) (animated cached shadows) · [#9](https://github.com/RandoRos/godgame-ai/issues/9) (`createWorldView` load yield) · [#8](https://github.com/RandoRos/godgame-ai/issues/8) (WebGL2 cold start) · [#24](https://github.com/RandoRos/godgame-ai/issues/24) (JS chunk split) · [#15](https://github.com/RandoRos/godgame-ai/issues/15) (CSM version guard) · [#25](https://github.com/RandoRos/godgame-ai/issues/25) (final game title).
- **Umbrella Epics**: [#78](https://github.com/RandoRos/godgame-ai/issues/78) (Visual upgrade to village target) · [#75](https://github.com/RandoRos/godgame-ai/issues/75) (Individual settler simulation with resources, food & jobs — separate multi-week track).
