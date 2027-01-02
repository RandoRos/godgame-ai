# Theme and icons (`src/ui/theme.ts`, `src/ui/icons.ts`)

**Purpose.** The shared look of every HUD panel: dark teal/navy glass inside a gilded, bevelled, chamfered frame with
corner flourishes, plus hand-made SVG icons.

## `theme.ts`

| Symbol | Value / signature | Notes |
|---|---|---|
| [`UNIT`](../../src/ui/theme.ts#L9) | `clamp(0.8px, calc(100vh / 900), 1.7px)` | The size unit `--u`. Every HUD size is `calc(N * var(--u))`, so the UI scales with viewport height. |
| [`FONT`](../../src/ui/theme.ts#L11) | `"Avenir Next", "Segoe UI Variable Text", ...` | UI font stack. |
| [`COLORS`](../../src/ui/theme.ts#L13) | gold `#e6c06a`, goldLight `#fff0b8`, goldDark `#6e4a16`, text `#eef2f5`, textDim `#b9c6cf`, blue `#4aa8ff`, blueDeep `#1d5fb8`, red `#ff5a4e`, redDeep `#a8231c`, danger `#ff8a80` | |
| [`acquireTheme`](../../src/ui/theme.ts#L100) / [`releaseTheme`](../../src/ui/theme.ts#L112) | ref-counted | Inject the shared CSS and SVG gradients once; every widget calls them in create/dispose. |
| [`createPanel`](../../src/ui/theme.ts#L131) | `(className, corners = true) => { root, body }` | Ornate panel: frame, four corner ornaments, body. |
| [`injectCss`](../../src/ui/theme.ts#L123), [`svgEl`](../../src/ui/theme.ts#L153), [`ORNAMENT_SVG`](../../src/ui/theme.ts#L60) | | Helpers. |

Shared CSS classes: `.gg-ui`, `.gg-panel`, `.gg-frame`, `.gg-orn`, `.gg-tip` (tooltip), `.gg-kbd` (key badge).
Shared SVG gradients (`url(#gg-gold)`, `#gg-gem`, `#gg-green`, `#gg-blue`, `#gg-red`, `#gg-earth`, `#gg-grass`, `#gg-lava`, `#gg-rock`,
`#gg-steel`, `#gg-water`, `#gg-swamp`, `#gg-mana`, `#gg-shield`) are injected once and referenced by icons.

The docs page ([`docs.html`](../../docs.html)) uses `acquireTheme` and `createPanel`, so it shares this look.

## `icons.ts`

[`ICONS`](../../src/ui/icons.ts#L15): 64×64 SVGs for `raise`, `lower`, `swamp`, `earthquake`, `tsunami` (a curling wave with foam over a cottage on the shore), `volcano`, `knight`, `armageddon`, `mana`,
and small 24×24 `lock`, `person`, `drop`, `house`. Every shape has a dark outline so it reads on any plate.
[`PLATES`](../../src/ui/icons.ts#L96): button plate colour per id (e.g. raise `#2f7a3a`, tsunami `#1a6a86`). [`iconSvg`](../../src/ui/icons.ts#L107)`(id)` looks one up.
