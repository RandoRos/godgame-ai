// Visual settings panel: live-tune RenderSettings (plus optional dev-only Look colour and range controls, #83/#84). Plain DOM + injected CSS + inline SVG.
import type { QualityPreset, RenderSettings } from '../render/settings';
import type { LookSettings } from '../render/look';
import { acquireTheme, createPanel, injectCss, releaseTheme, svgEl } from './theme';
import {
  LOOK_GROUPS, LOOK_SPECS, LOOK_STORAGE_KEY, createLookController, formatLookNumber, serializeLook,
  type ColorSpec, type LookController, type LookRangeSpec,
} from './lookPanelLogic';
import {
  PRESET_LABEL, PRESET_ORDER, SETTINGS_STORAGE_KEY, SETTING_GROUPS, SETTING_SPECS,
  createPatchThrottle, diffSettings, formatSettingValue, fpsTier, isEnabled, matchPreset,
  parseStoredSettings, pushSample, sanitizePatch, serializeSettings, sparklinePath,
  type ChoiceSpec, type RangeSpec, type SettingGroup, type SettingSpec,
} from './settingsPanelLogic';
import { AUDIO_STORAGE_KEY, DEFAULT_AUDIO, parseStoredAudio, sanitizeAudioSettings, type AudioSettings } from './audioLogic';

export interface LookPanelOptions {
  /** Initial dev Look values (stored `gg.lookSettings` overrides these on load). */
  initial: LookSettings;
  /** Target of Look "Reset". Default `initial`. */
  defaults?: LookSettings;
  /** Called with only the changed Look colour fields. */
  onChange(patch: Partial<LookSettings>): void;
}

export interface SettingsPanelOptions {
  /** Settings the renderer currently runs with. Stored settings (if any) are restored over these. */
  initial: RenderSettings;
  presets: Record<QualityPreset, RenderSettings>;
  /** Called with only the changed fields. Sliders are throttled to ~30 Hz. */
  onChange(patch: Partial<RenderSettings>): void;
  /** Optional dev-only Look section (#83); omitted in production unless `?look` is set. */
  look?: LookPanelOptions;
  /** Polled 4x a second while open for the FPS readout and sparkline. */
  getFps?(): number;
  /** Optional active GPU backend reporter ('webgpu' | 'webgl2') shown as a badge in the FPS bar. */
  getBackend?(): 'webgpu' | 'webgl2';
  /** Target of "Reset". Default `presets.high`. */
  defaults?: RenderSettings;
  /** Start open. Default: last open state (localStorage), else closed. */
  open?: boolean;
  /**
   * Optional Audio group (master volume, sound effects on/off), persisted under `gg.audioSettings`. `onChange` gets
   * the full settings, also once on creation with the restored values.
   */
  audio?: { initial?: AudioSettings; onChange(s: AudioSettings): void };
}

export interface SettingsPanel {
  /** Update values from outside (e.g. render clamped something). Updates UI and storage; does not fire onChange. */
  set(s: Partial<RenderSettings>): void;
  /** Current settings. */
  get(): RenderSettings;
  setOpen(open: boolean): void;
  toggle(): void;
  isOpen(): boolean;
  readonly element: HTMLElement;
  dispose(): void;
}

const OPEN_KEY = 'gg.settingsPanelOpen';
const SLIDER_HZ = 30;
const FPS_SLOTS = 60;
const FPS_CEIL = 120;
const SPARK_W = 120;
const SPARK_H = 26;

const GEAR_SVG = `<svg viewBox="0 0 32 32" aria-hidden="true">
<defs><radialGradient id="gg-gear-hub" cx=".4" cy=".35" r=".7"><stop offset="0" stop-color="#d9fbff"/><stop offset=".45" stop-color="#3fb8dc"/><stop offset="1" stop-color="#0b3f60"/></radialGradient></defs>
<path d="M13.6 2.5h4.8l.8 3.6 2.4 1 3.1-2 3.4 3.4-2 3.1 1 2.4 3.6.8v4.8l-3.6.8-1 2.4 2 3.1-3.4 3.4-3.1-2-2.4 1-.8 3.6h-4.8l-.8-3.6-2.4-1-3.1 2-3.4-3.4 2-3.1-1-2.4-3.6-.8v-4.8l3.6-.8 1-2.4-2-3.1 3.4-3.4 3.1 2 2.4-1z" fill="#1a1004"/>
<path d="M14.3 3.6h3.4l.7 3.3 3.3 1.4 2.8-1.9 2.4 2.4-1.9 2.8 1.4 3.3 3.3.7v3.4l-3.3.7-1.4 3.3 1.9 2.8-2.4 2.4-2.8-1.9-3.3 1.4-.7 3.3h-3.4l-.7-3.3-3.3-1.4-2.8 1.9-2.4-2.4 1.9-2.8-1.4-3.3-3.3-.7v-3.4l3.3-.7 1.4-3.3-1.9-2.8 2.4-2.4 2.8 1.9 3.3-1.4z" fill="url(#gg-gold)" stroke="#fff0b8" stroke-width=".6"/>
<circle cx="16" cy="16" r="6.4" fill="#2a1a06"/>
<circle cx="16" cy="16" r="5.2" fill="url(#gg-gear-hub)" stroke="#f3d488" stroke-width=".9"/>
<circle cx="14.4" cy="14.2" r="1.3" fill="#fff" opacity=".8"/>
</svg>`;

const AUDIO_ICON = '<path d="M3.5 7.5h3l4-3.5v12l-4-3.5h-3z"/><path d="M13.5 7a4 4 0 0 1 0 6"/><path d="M15.5 5a7 7 0 0 1 0 10"/>';

const COPY_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8.5" rx="1.5"/><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H4A1.5 1.5 0 0 0 2.5 3v6A1.5 1.5 0 0 0 4 10.5h.5"/></svg>';
const LOOK_ICON = '<path d="M10 3a7 7 0 1 0 0 14c1.2 0 2-.8 2-1.8 0-.5-.2-.9-.5-1.2-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H14a3 3 0 0 0 3-3A5.5 5.5 0 0 0 10 3z"/><circle cx="6.8" cy="9.2" r=".9" fill="currentColor"/><circle cx="9.6" cy="6.8" r=".9" fill="currentColor"/><circle cx="13" cy="8.2" r=".9" fill="currentColor"/>';

/** Small line icons per group, drawn in currentColor. */
const GROUP_ICON: Record<SettingGroup, string> = {
  Performance: '<path d="M3 13a7 7 0 0 1 14 0" /><path d="M10 13l3.5-4.5" /><circle cx="10" cy="13" r="1.2" fill="currentColor"/>',
  Lighting: '<circle cx="10" cy="10" r="3.4"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/>',
  Effects: '<path d="M10 2.5l1.8 4.9 4.9 1.8-4.9 1.8L10 15.9l-1.8-4.9-4.9-1.8 4.9-1.8z"/><path d="M15.5 13.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  Water: '<path d="M10 2.8c2.6 3.4 4.8 6 4.8 8.6a4.8 4.8 0 0 1-9.6 0c0-2.6 2.2-5.2 4.8-8.6z"/><path d="M7.8 12a2.3 2.3 0 0 0 2.2 2" />',
  World: '<path d="M10 2.8l4.6 7.4h-2.6l3.6 5.6H4.4L8 10.2H5.4z"/><path d="M10 15.8v2"/>',
};

const CSS = `
.gg-set-gear{position:absolute;left:calc(16 * var(--u));top:calc(248 * var(--u));z-index:6;width:calc(44 * var(--u));height:calc(44 * var(--u));padding:0;border:0;border-radius:50%;cursor:pointer;
  background:radial-gradient(circle at 50% 35%,#1d4656,#081822 70%);box-shadow:0 0 0 calc(1.5 * var(--u)) #1a1004,0 0 0 calc(3 * var(--u)) #c99a45,0 0 0 calc(4 * var(--u)) #1a1004,0 calc(4 * var(--u)) calc(12 * var(--u)) rgba(0,0,0,.55);transition:box-shadow .15s,transform .15s}
.gg-set-gear svg{width:76%;height:76%;margin:12%;display:block;transition:transform .5s cubic-bezier(.3,1.4,.5,1)}
.gg-set-gear:hover{box-shadow:0 0 0 calc(1.5 * var(--u)) #1a1004,0 0 0 calc(3 * var(--u)) #f3d488,0 0 0 calc(4 * var(--u)) #1a1004,0 0 calc(16 * var(--u)) rgba(110,220,255,.55)}
.gg-set-gear:hover svg{transform:rotate(45deg)}
.gg-set-gear[aria-expanded=true]{box-shadow:0 0 0 calc(1.5 * var(--u)) #1a1004,0 0 0 calc(3 * var(--u)) #ffe9a0,0 0 0 calc(4 * var(--u)) #1a1004,0 0 calc(18 * var(--u)) rgba(255,190,60,.7)}
.gg-set-gear[aria-expanded=true] svg{transform:rotate(90deg)}
.gg-set-gear:focus-visible{outline:calc(2 * var(--u)) solid #7fdcff;outline-offset:calc(4 * var(--u))}
.gg-set-gear .gg-kbd{position:absolute;right:calc(-10 * var(--u));bottom:calc(-4 * var(--u));height:calc(14 * var(--u));font-size:calc(8.5 * var(--u))}

.gg-set{position:absolute;left:calc(16 * var(--u));top:calc(304 * var(--u));width:calc(292 * var(--u));z-index:6;--c:calc(10 * var(--u));font-size:calc(12 * var(--u));line-height:1.3;
  transform-origin:calc(22 * var(--u)) calc(-30 * var(--u));transition:opacity .16s ease-out,transform .16s ease-out}
.gg-set[data-open=false]{opacity:0;transform:translateY(calc(-6 * var(--u))) scale(.97);pointer-events:none;visibility:hidden;transition:opacity .12s,transform .12s,visibility 0s .12s}
.gg-set>.gg-body{display:flex;flex-direction:column;max-height:calc(100vh - 320 * var(--u));padding:calc(6 * var(--u)) calc(5 * var(--u)) calc(6 * var(--u))}
.gg-set-head{display:flex;align-items:center;gap:calc(8 * var(--u));padding:calc(5 * var(--u)) calc(8 * var(--u)) calc(7 * var(--u))}
.gg-set-title{font-size:calc(12.5 * var(--u));font-weight:700;letter-spacing:.16em;text-transform:uppercase;color:#f3dfa6;text-shadow:0 1px 0 #000,0 0 calc(8 * var(--u)) rgba(255,200,90,.25)}
.gg-set-badge{margin-left:auto;padding:calc(2 * var(--u)) calc(8 * var(--u));border-radius:calc(9 * var(--u));font-size:calc(10 * var(--u));font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#ffe7a6;background:rgba(255,200,90,.1);border:calc(1 * var(--u)) solid rgba(230,192,106,.6)}
.gg-set-badge.custom{color:#9fe8ff;border-color:rgba(110,210,255,.6);background:rgba(80,190,255,.1)}
.gg-set-x{width:calc(22 * var(--u));height:calc(22 * var(--u));padding:0;border-radius:50%;border:calc(1 * var(--u)) solid #7a5f2c;background:linear-gradient(180deg,#1d3a46,#0b1820);color:#e6c06a;font:700 calc(13 * var(--u))/1 sans-serif;cursor:pointer}
.gg-set-x:hover{border-color:#f3d488;color:#fff3c4}

.gg-set-fps{display:grid;grid-template-columns:auto 1fr;align-items:center;gap:calc(10 * var(--u));margin:0 calc(4 * var(--u)) calc(8 * var(--u));padding:calc(6 * var(--u)) calc(9 * var(--u));border-radius:calc(5 * var(--u));background:rgba(0,8,14,.45);box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(230,192,106,.22)}
.gg-set-fps-num{font-size:calc(22 * var(--u));font-weight:700;font-variant-numeric:tabular-nums;line-height:1;color:#8ff0a0;text-shadow:0 0 calc(8 * var(--u)) currentColor}
.gg-set-fps-num small{display:block;font-size:calc(9 * var(--u));letter-spacing:.14em;color:#b9c6cf;text-shadow:none;margin-top:calc(2 * var(--u))}
.gg-set-backend{display:inline-block;margin-top:calc(3 * var(--u));padding:calc(1 * var(--u)) calc(5 * var(--u));border-radius:calc(3 * var(--u));font-size:calc(8.5 * var(--u));font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:#9fe8ff;background:rgba(70,190,255,.14);border:calc(1 * var(--u)) solid rgba(110,220,255,.45)}
.gg-set-backend[data-api=webgl2]{color:#ffd388;background:rgba(255,190,80,.12);border-color:rgba(230,192,106,.45)}
.gg-set-fps[data-tier=ok] .gg-set-fps-num{color:#ffd36a}
.gg-set-fps[data-tier=bad] .gg-set-fps-num{color:#ff7d70}
.gg-set-fps svg{width:100%;height:calc(${SPARK_H} * var(--u));display:block;overflow:visible}
.gg-set-fps .gg-spark-line{fill:none;stroke:#8ff0a0;stroke-width:1.4;vector-effect:non-scaling-stroke;filter:drop-shadow(0 0 2px rgba(143,240,160,.7))}
.gg-set-fps[data-tier=ok] .gg-spark-line{stroke:#ffd36a}
.gg-set-fps[data-tier=bad] .gg-spark-line{stroke:#ff7d70}
.gg-set-fps .gg-spark-fill{fill:rgba(143,240,160,.12);stroke:none}
.gg-set-fps .gg-spark-ref{stroke:rgba(230,192,106,.35);stroke-width:1;stroke-dasharray:3 3;vector-effect:non-scaling-stroke}

.gg-set-presets{display:grid;grid-template-columns:repeat(4,1fr) auto;gap:calc(4 * var(--u));margin:0 calc(4 * var(--u)) calc(8 * var(--u))}
.gg-set-btn{padding:calc(6 * var(--u)) calc(4 * var(--u));border-radius:calc(4 * var(--u));border:calc(1 * var(--u)) solid #7a5f2c;background:linear-gradient(180deg,#1d3a46,#0b1820);color:#eef2f5;font:600 calc(11 * var(--u))/1.1 sans-serif;font-family:inherit;cursor:pointer;transition:border-color .15s,box-shadow .15s,color .15s;box-shadow:inset 0 calc(1 * var(--u)) 0 rgba(255,255,255,.1);white-space:nowrap}
.gg-set-btn:hover:not(:disabled){border-color:#f3d488;box-shadow:0 0 calc(8 * var(--u)) rgba(110,220,255,.4),inset 0 calc(1 * var(--u)) 0 rgba(255,255,255,.15)}
.gg-set-btn:active:not(:disabled){transform:translateY(calc(1 * var(--u)))}
.gg-set-btn:focus-visible,.gg-set-sw:focus-visible,.gg-set-x:focus-visible,.gg-set-ghead:focus-visible{outline:calc(2 * var(--u)) solid #7fdcff;outline-offset:calc(1 * var(--u))}
.gg-set-btn[aria-pressed=true]{border-color:#ffe9a0;color:#ffe7a6;background:linear-gradient(180deg,#3a3418,#141106);box-shadow:0 0 calc(8 * var(--u)) rgba(255,190,60,.5),inset 0 0 calc(6 * var(--u)) rgba(255,214,110,.3)}
.gg-set-btn:disabled{cursor:default;opacity:.45}
.gg-set-reset{padding-left:calc(8 * var(--u));padding-right:calc(8 * var(--u));color:#e6c06a}

.gg-set-scroll{-webkit-mask-image:linear-gradient(180deg,#000 calc(100% - 22 * var(--u)),transparent);mask-image:linear-gradient(180deg,#000 calc(100% - 22 * var(--u)),transparent);padding-bottom:calc(16 * var(--u))!important;overflow-y:auto;overscroll-behavior:contain;min-height:0;flex:1;padding:0 calc(4 * var(--u));scrollbar-width:thin;scrollbar-color:#a8813a rgba(0,0,0,.3)}
.gg-set-scroll::-webkit-scrollbar{width:calc(6 * var(--u))}
.gg-set-scroll::-webkit-scrollbar-thumb{background:linear-gradient(180deg,#e6c06a,#8a5c1c);border-radius:calc(3 * var(--u))}
.gg-set-scroll::-webkit-scrollbar-track{background:rgba(0,0,0,.25);border-radius:calc(3 * var(--u))}
.gg-set-group{margin-bottom:calc(6 * var(--u));border-radius:calc(5 * var(--u));background:rgba(0,10,18,.32);box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(230,192,106,.16)}
.gg-set-ghead{display:flex;align-items:center;gap:calc(7 * var(--u));width:100%;padding:calc(7 * var(--u)) calc(8 * var(--u));border:0;background:linear-gradient(90deg,rgba(230,192,106,.14),transparent 80%);border-radius:calc(5 * var(--u)) calc(5 * var(--u)) 0 0;color:#f3dfa6;font:700 calc(10.5 * var(--u))/1 sans-serif;font-family:inherit;letter-spacing:.14em;text-transform:uppercase;cursor:pointer;text-align:left}
.gg-set-ghead svg{width:calc(15 * var(--u));height:calc(15 * var(--u));fill:none;stroke:#e6c06a;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;flex:none}
.gg-set-ghead .gg-set-chev{margin-left:auto;color:#e6c06a;transition:transform .15s}
.gg-set-group[data-open=false] .gg-set-chev{transform:rotate(-90deg)}
.gg-set-group[data-open=false] .gg-set-gbody{display:none}
.gg-set-group[data-open=false] .gg-set-ghead{border-radius:calc(5 * var(--u))}
.gg-set-gbody{padding:calc(2 * var(--u)) calc(9 * var(--u)) calc(7 * var(--u))}
.gg-set-row{padding:calc(3 * var(--u)) 0;transition:opacity .15s}
.gg-set-row.dep{padding-left:calc(12 * var(--u));border-left:calc(1 * var(--u)) solid rgba(230,192,106,.25);margin-left:calc(3 * var(--u))}
.gg-set-row.off{opacity:.42}
.gg-set-row.off *{cursor:default!important}
.gg-set-line{display:flex;align-items:center;justify-content:space-between;gap:calc(8 * var(--u));color:#c9d4db}
.gg-set-line b{color:#fff;font-variant-numeric:tabular-nums;font-weight:600;min-width:calc(40 * var(--u));text-align:right}
.gg-set-row.changed .gg-set-line>span::after{content:"";display:inline-block;width:calc(5 * var(--u));height:calc(5 * var(--u));margin-left:calc(5 * var(--u));border-radius:50%;background:#7fdcff;box-shadow:0 0 calc(5 * var(--u)) #7fdcff;vertical-align:middle}

.gg-set-range{-webkit-appearance:none;appearance:none;width:100%;height:calc(14 * var(--u));margin:calc(1 * var(--u)) 0 0;background:transparent;cursor:pointer;--p:50%}
.gg-set-range::-webkit-slider-runnable-track{height:calc(5 * var(--u));border-radius:calc(3 * var(--u));background:linear-gradient(90deg,#f3d488,#c58a2e var(--p),rgba(0,0,0,.55) var(--p));box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(0,0,0,.6),0 0 0 calc(1 * var(--u)) rgba(230,192,106,.25)}
.gg-set-range::-moz-range-track{height:calc(5 * var(--u));border-radius:calc(3 * var(--u));background:rgba(0,0,0,.55)}
.gg-set-range::-moz-range-progress{height:calc(5 * var(--u));border-radius:calc(3 * var(--u));background:linear-gradient(90deg,#f3d488,#c58a2e)}
.gg-set-range::-webkit-slider-thumb{-webkit-appearance:none;width:calc(14 * var(--u));height:calc(14 * var(--u));margin-top:calc(-4.5 * var(--u));border-radius:50%;background:radial-gradient(circle at 40% 35%,#fffbe6,#e6c06a 45%,#8a5c1c);box-shadow:0 0 0 calc(1 * var(--u)) #1a1004,0 calc(1 * var(--u)) calc(3 * var(--u)) rgba(0,0,0,.6)}
.gg-set-range::-moz-range-thumb{width:calc(13 * var(--u));height:calc(13 * var(--u));border:0;border-radius:50%;background:radial-gradient(circle at 40% 35%,#fffbe6,#e6c06a 45%,#8a5c1c);box-shadow:0 0 0 calc(1 * var(--u)) #1a1004}
.gg-set-range:hover::-webkit-slider-thumb,.gg-set-range:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 calc(1 * var(--u)) #1a1004,0 0 calc(8 * var(--u)) rgba(255,214,110,.9)}
.gg-set-range:focus-visible{outline:none}
.gg-set-range:focus-visible::-webkit-slider-runnable-track{box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(0,0,0,.6),0 0 0 calc(2 * var(--u)) #7fdcff}

.gg-set-sw{position:relative;flex:none;width:calc(34 * var(--u));height:calc(18 * var(--u));padding:0;border-radius:calc(9 * var(--u));border:calc(1 * var(--u)) solid #6b5226;background:linear-gradient(180deg,#081016,#14232b);cursor:pointer;transition:background .15s,border-color .15s,box-shadow .15s}
.gg-set-sw::after{content:"";position:absolute;top:calc(2 * var(--u));left:calc(2 * var(--u));width:calc(12 * var(--u));height:calc(12 * var(--u));border-radius:50%;background:radial-gradient(circle at 40% 35%,#e9eef2,#8a97a2 60%,#3c4650);box-shadow:0 calc(1 * var(--u)) calc(2 * var(--u)) rgba(0,0,0,.6);transition:transform .15s,background .15s}
.gg-set-sw[aria-checked=true]{border-color:#f3d488;background:linear-gradient(180deg,#8a6420,#e0b356);box-shadow:0 0 calc(8 * var(--u)) rgba(255,190,60,.45)}
.gg-set-sw[aria-checked=true]::after{transform:translateX(calc(16 * var(--u)));background:radial-gradient(circle at 40% 35%,#fffdf0,#fff0b8 50%,#c99a45)}
.gg-set-sw:hover{border-color:#f3d488}
.gg-set-seg{display:flex;gap:calc(3 * var(--u))}
.gg-set-seg .gg-set-btn{padding:calc(3 * var(--u)) calc(8 * var(--u));font-size:calc(10.5 * var(--u))}

.gg-set-foot{display:flex;gap:calc(5 * var(--u));align-items:center;margin:calc(6 * var(--u)) calc(4 * var(--u)) 0;padding-top:calc(7 * var(--u));border-top:calc(1 * var(--u)) solid rgba(230,192,106,.25)}
.gg-set-foot .gg-set-btn{flex:1}
.gg-set-copy{display:flex;align-items:center;justify-content:center;gap:calc(6 * var(--u))}
.gg-set-copy svg{width:calc(13 * var(--u));height:calc(13 * var(--u));fill:none;stroke:#e6c06a;stroke-width:1.6;stroke-linejoin:round}
.gg-set-copy.ok svg{stroke:#8ff0a0}
.gg-set-copy.ok{border-color:#8ff0a0;color:#c9ffd2;box-shadow:0 0 calc(8 * var(--u)) rgba(120,240,150,.45)}
.gg-set-hint{padding-right:calc(4 * var(--u));color:#93a3ad;font-size:calc(10 * var(--u));display:flex;align-items:center;gap:calc(4 * var(--u));white-space:nowrap}

.gg-look-group{box-shadow:inset 0 0 0 calc(1 * var(--u)) rgba(110,220,255,.32)}
.gg-look-tag{padding:calc(1 * var(--u)) calc(5 * var(--u));border-radius:calc(3 * var(--u));font-size:calc(8.5 * var(--u));font-weight:700;letter-spacing:.1em;color:#9fe8ff;background:rgba(70,190,255,.16);border:calc(1 * var(--u)) solid rgba(110,220,255,.45)}
.gg-look-sub{margin:calc(6 * var(--u)) 0 calc(1 * var(--u));font-size:calc(8.5 * var(--u));font-weight:700;letter-spacing:.14em;text-transform:uppercase;color:#9fe8ff;opacity:.8;border-bottom:calc(1 * var(--u)) solid rgba(110,220,255,.18);padding-bottom:calc(1 * var(--u))}
.gg-look-sub:first-child{margin-top:0}
.gg-look-pick{display:flex;align-items:center;gap:calc(6 * var(--u))}
.gg-look-hex{font:600 calc(10.5 * var(--u))/1 ui-monospace,SFMono-Regular,Menlo,monospace;color:#dce6ec;text-transform:uppercase;min-width:calc(54 * var(--u));text-align:right}
.gg-look-color{-webkit-appearance:none;appearance:none;width:calc(28 * var(--u));height:calc(18 * var(--u));padding:0;border-radius:calc(4 * var(--u));border:calc(1 * var(--u)) solid #9a7c42;background:transparent;cursor:pointer;overflow:hidden}
.gg-look-color::-webkit-color-swatch-wrapper{padding:0}
.gg-look-color::-webkit-color-swatch{border:0;border-radius:calc(3 * var(--u))}
.gg-look-color::-moz-color-swatch{border:0;border-radius:calc(3 * var(--u))}
.gg-look-color:hover,.gg-look-color:focus-visible{border-color:#f3d488;box-shadow:0 0 calc(7 * var(--u)) rgba(110,220,255,.55);outline:none}
.gg-look-actions{display:grid;grid-template-columns:1fr 1fr auto;gap:calc(4 * var(--u));margin-top:calc(6 * var(--u));padding-top:calc(6 * var(--u));border-top:calc(1 * var(--u)) solid rgba(110,220,255,.2)}
.gg-look-status{min-height:calc(13 * var(--u));margin-top:calc(4 * var(--u));font-size:calc(10 * var(--u));color:#9fe8ff;text-align:center}
.gg-look-status.err{color:#ff8f85}
`;

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(TEXTAREA|SELECT)$/.test(el.tagName ?? '')
    || (el.tagName === 'INPUT' && !/^(range|checkbox|button|color)$/.test((el as HTMLInputElement).type)));
}
function readStore(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writeStore(key: string, v: string): void {
  try { localStorage.setItem(key, v); } catch { /* storage unavailable: settings just won't persist */ }
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for insecure contexts / denied permission.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

/**
 * Collapsible visual settings panel under the minimap, opened with the gear button, F2 or G.
 * On creation it restores `gg.renderSettings` from localStorage over `opts.initial` and, if that
 * differs, fires `onChange` once with the difference so the renderer starts in sync.
 */
export function createSettingsPanel(container: HTMLElement, opts: SettingsPanelOptions): SettingsPanel {
  const presets = opts.presets;
  const defaults = opts.defaults ?? presets.high;
  let cur = parseStoredSettings(readStore(SETTINGS_STORAGE_KEY), opts.initial);
  let open = opts.open ?? readStore(OPEN_KEY) === '1';

  acquireTheme();
  const style = injectCss(CSS);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const noFocusSteal = (b: HTMLElement): void => {
    // Keep keyboard focus on the canvas for mouse users so WASD keeps driving the camera.
    b.addEventListener('pointerdown', (e) => e.preventDefault());
  };
  const button = (cls: string, text: string, onClick: () => void, title?: string): HTMLButtonElement => {
    const b = el('button', cls, text);
    b.type = 'button';
    if (title) b.title = title;
    noFocusSteal(b);
    b.addEventListener('click', onClick);
    return b;
  };

  // Gear button.
  const gear = el('button', 'gg-ui gg-set-gear');
  gear.type = 'button';
  gear.title = 'Visual settings (F2 / G)';
  gear.setAttribute('aria-label', 'Visual settings');
  gear.append(svgEl(GEAR_SVG), el('span', 'gg-kbd', 'F2'));
  noFocusSteal(gear);
  gear.addEventListener('click', () => setOpen(!open));

  // Panel.
  const { root, body } = createPanel('gg-set');
  root.id = 'gg-settings';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', 'Visual settings');
  gear.setAttribute('aria-controls', root.id);

  const head = el('div', 'gg-set-head');
  const badge = el('span', 'gg-set-badge', 'High');
  const close = button('gg-set-x', '×', () => setOpen(false), 'Close (F2)');
  close.setAttribute('aria-label', 'Close visual settings');
  head.append(el('span', 'gg-set-title', 'Visual settings'), badge, close);

  // FPS readout + sparkline.
  const fpsBox = el('div', 'gg-set-fps');
  const fpsNum = el('div', 'gg-set-fps-num', '--');
  const fpsMs = el('small', undefined, 'FPS');
  const backendBadge = el('span', 'gg-set-backend', '');
  if (!opts.getBackend) backendBadge.style.display = 'none';
  const fpsWrap = el('div');
  fpsWrap.append(fpsNum, fpsMs, backendBadge);
  const spark = svgEl(`<svg viewBox="0 0 ${SPARK_W} ${SPARK_H}" preserveAspectRatio="none" aria-hidden="true">
<line class="gg-spark-ref" x1="0" x2="${SPARK_W}" y1="${SPARK_H - (60 / FPS_CEIL) * SPARK_H}" y2="${SPARK_H - (60 / FPS_CEIL) * SPARK_H}"/>
<path class="gg-spark-fill" d=""/><path class="gg-spark-line" d=""/></svg>`);
  const sparkFill = spark.querySelector('.gg-spark-fill')!;
  const sparkLine = spark.querySelector('.gg-spark-line')!;
  fpsBox.append(fpsWrap, spark);
  fpsBox.title = 'Frames per second, last 15 s (dashed line = 60)';
  if (!opts.getFps) fpsBox.style.display = 'none';

  // Presets.
  const presetRow = el('div', 'gg-set-presets');
  const presetBtns = PRESET_ORDER.map((p) => {
    const b = button('gg-set-btn', PRESET_LABEL[p], () => applyAll(presets[p]), `${PRESET_LABEL[p]} preset`);
    presetRow.append(b);
    return { p, b };
  });
  const resetBtn = button('gg-set-btn gg-set-reset', '↺ Reset', () => applyAll(defaults), 'Reset to defaults');
  presetRow.append(resetBtn);

  // Groups.
  const scroll = el('div', 'gg-set-scroll');
  interface Row { spec: SettingSpec; row: HTMLElement; render(): void }
  const rows: Row[] = [];
  for (const g of SETTING_GROUPS) {
    const grp = el('section', 'gg-set-group');
    grp.dataset.open = 'true';
    const gh = el('button', 'gg-set-ghead');
    gh.type = 'button';
    noFocusSteal(gh);
    gh.setAttribute('aria-expanded', 'true');
    gh.append(svgEl(`<svg viewBox="0 0 20 20" aria-hidden="true">${GROUP_ICON[g]}</svg>`), g, el('span', 'gg-set-chev', '▾'));
    gh.addEventListener('click', () => {
      const o = grp.dataset.open !== 'true';
      grp.dataset.open = String(o);
      gh.setAttribute('aria-expanded', String(o));
    });
    const gb = el('div', 'gg-set-gbody');
    for (const spec of SETTING_SPECS.filter((s) => s.group === g)) rows.push(buildRow(spec, gb));
    grp.append(gh, gb);
    scroll.append(grp);
  }

  // Optional dev-only Look section (#83): colour pickers, JSON copy/paste, own localStorage key.
  let lookStatusTimer: ReturnType<typeof setTimeout> | null = null;
  let lookCtrl: LookController | null = null;
  if (opts.look) {
    const lookOpts = opts.look;
    const grp = el('section', 'gg-set-group gg-look-group');
    grp.dataset.open = 'true';
    grp.dataset.lookPanel = 'true';
    const gh = el('button', 'gg-set-ghead');
    gh.type = 'button';
    noFocusSteal(gh);
    gh.setAttribute('aria-expanded', 'true');
    gh.append(
      svgEl(`<svg viewBox="0 0 20 20" aria-hidden="true">${LOOK_ICON}</svg>`),
      'Look',
      el('span', 'gg-look-tag', 'DEV'),
      el('span', 'gg-set-chev', '▾'),
    );
    gh.addEventListener('click', () => {
      const o = grp.dataset.open !== 'true';
      grp.dataset.open = String(o);
      gh.setAttribute('aria-expanded', String(o));
    });
    const gb = el('div', 'gg-set-gbody');

    const status = el('div', 'gg-look-status', '');
    status.setAttribute('role', 'status');
    const flashLookStatus = (msg: string, isErr = false): void => {
      status.textContent = msg;
      status.classList.toggle('err', isErr);
      if (lookStatusTimer !== null) clearTimeout(lookStatusTimer);
      lookStatusTimer = setTimeout(() => { status.textContent = ''; status.classList.remove('err'); }, 2400);
    };

    const lookRows: Array<{ render(): void }> = [];
    const lookResetBtn = button('gg-set-btn gg-set-reset', '↺ Reset', () => ctrl.reset(), 'Reset Look values to code defaults');
    const renderLook = (): void => {
      for (const r of lookRows) r.render();
      lookResetBtn.disabled = !ctrl.isModified();
    };

    const ctrl = createLookController({
      initial: lookOpts.initial,
      defaults: lookOpts.defaults,
      readStore: () => readStore(LOOK_STORAGE_KEY),
      writeStore: (raw) => writeStore(LOOK_STORAGE_KEY, raw),
      onChange: (patch) => lookOpts.onChange(patch),
      onRender: renderLook,
    });
    lookCtrl = ctrl;

    const buildRangeRow = (spec: LookRangeSpec): void => {
      const row = el('div', 'gg-set-row');
      if (spec.hint) row.title = `${spec.hint} Double-click to reset.`;
      const line = el('div', 'gg-set-line');
      const val = el('b');
      line.append(el('span', undefined, spec.label), val);
      const input = el('input', 'gg-set-range');
      input.type = 'range';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.setAttribute('aria-label', spec.label);
      // Live: each input event commits; the controller emits only changed keys and debounces storage.
      input.addEventListener('input', () => ctrl.commit({ [spec.key]: Number(input.value) }));
      input.addEventListener('keydown', (e) => {
        if (/^(Arrow|Page|Home|End)/.test(e.key)) e.stopPropagation();
      });
      input.addEventListener('pointerup', () => input.blur());
      row.addEventListener('dblclick', () => ctrl.commit({ [spec.key]: ctrl.defaults[spec.key] }));
      row.append(line, input);
      gb.append(row);
      lookRows.push({
        render() {
          const v = ctrl.get()[spec.key];
          if (document.activeElement !== input || Number(input.value) !== v) input.value = String(v);
          input.style.setProperty('--p', `${((v - spec.min) / (spec.max - spec.min)) * 100}%`);
          const text = formatLookNumber(spec, v);
          val.textContent = text;
          input.setAttribute('aria-valuetext', text);
          row.classList.toggle('changed', v !== ctrl.defaults[spec.key]);
        },
      });
    };

    const buildColorRow = (spec: ColorSpec): void => {
      const row = el('div', 'gg-set-row');
      if (spec.hint) row.title = `${spec.hint} Double-click to reset.`;
      const line = el('div', 'gg-set-line');
      const label = el('span', undefined, spec.label);
      const pick = el('div', 'gg-look-pick');
      const initialVal = ctrl.get()[spec.key];
      const hex = el('span', 'gg-look-hex', initialVal);
      const input = el('input', 'gg-look-color');
      input.type = 'color';
      input.value = initialVal;
      input.setAttribute('aria-label', spec.label);
      input.addEventListener('input', () => ctrl.commit({ [spec.key]: input.value }));
      row.addEventListener('dblclick', () => ctrl.commit({ [spec.key]: ctrl.defaults[spec.key] }));
      pick.append(hex, input);
      line.append(label, pick);
      row.append(line);
      gb.append(row);
      lookRows.push({
        render() {
          const v = ctrl.get()[spec.key];
          if (input.value.toLowerCase() !== v) input.value = v;
          hex.textContent = v;
          row.classList.toggle('changed', v !== ctrl.defaults[spec.key]);
        },
      });
    };

    for (const g of LOOK_GROUPS) {
      const specs = LOOK_SPECS.filter((sp) => sp.group === g);
      if (specs.length === 0) continue;
      gb.append(el('div', 'gg-look-sub', g));
      for (const spec of specs) {
        if (spec.kind === 'range') buildRangeRow(spec);
        else buildColorRow(spec);
      }
    }

    const actions = el('div', 'gg-look-actions');
    const lookCopyBtn = button('gg-set-btn', 'Copy values', () => {
      void copyText(serializeLook(ctrl.get())).then((ok) => {
        flashLookStatus(ok ? 'Copied Look JSON' : 'Copy failed', !ok);
      });
    }, 'Copy Look values as JSON to clipboard');
    const lookPasteBtn = button('gg-set-btn', 'Paste values', () => {
      void (async () => {
        let raw: string | null = null;
        try {
          raw = await navigator.clipboard.readText();
        } catch {
          raw = window.prompt('Paste Look JSON:');
        }
        if (raw === null) return;
        const res = ctrl.pasteText(raw);
        if (!res.ok) {
          flashLookStatus(res.error, true);
          return;
        }
        flashLookStatus(res.message);
      })();
    }, 'Paste Look JSON from clipboard');
    actions.append(lookCopyBtn, lookPasteBtn, lookResetBtn);
    gb.append(actions, status);
    grp.append(gh, gb);
    scroll.append(grp);

    renderLook();
  }

  // Optional Audio group: separate from RenderSettings (own storage key), so presets and "Copy settings" ignore it.
  let audioSaveTimer: ReturnType<typeof setTimeout> | null = null;
  let audioCur: AudioSettings | null = null;
  if (opts.audio) {
    const audioOpts = opts.audio;
    const audioDefaults = audioOpts.initial ?? DEFAULT_AUDIO;
    let cur = parseStoredAudio(readStore(AUDIO_STORAGE_KEY), audioDefaults);
    audioCur = cur;
    const grp = el('section', 'gg-set-group');
    grp.dataset.open = 'true';
    grp.dataset.audioPanel = 'true';
    const gh = el('button', 'gg-set-ghead');
    gh.type = 'button';
    noFocusSteal(gh);
    gh.setAttribute('aria-expanded', 'true');
    gh.append(svgEl(`<svg viewBox="0 0 20 20" aria-hidden="true">${AUDIO_ICON}</svg>`), 'Audio', el('span', 'gg-set-chev', '▾'));
    gh.addEventListener('click', () => {
      const o = grp.dataset.open !== 'true';
      grp.dataset.open = String(o);
      gh.setAttribute('aria-expanded', String(o));
    });
    const gb = el('div', 'gg-set-gbody');
    // Master volume.
    const volRow = el('div', 'gg-set-row');
    const volLine = el('div', 'gg-set-line');
    const volVal = el('b');
    volLine.append(el('span', undefined, 'Master volume'), volVal);
    const vol = el('input', 'gg-set-range');
    vol.type = 'range'; vol.min = '0'; vol.max = '1'; vol.step = '0.01';
    vol.setAttribute('aria-label', 'Master volume');
    vol.addEventListener('keydown', (e) => { if (/^(Arrow|Page|Home|End)/.test(e.key)) e.stopPropagation(); });
    vol.addEventListener('pointerup', () => vol.blur());
    volRow.append(volLine, vol);
    // Sound effects toggle.
    const sfxRow = el('div', 'gg-set-row');
    const sfxLine = el('div', 'gg-set-line');
    const sw = el('button', 'gg-set-sw');
    sw.type = 'button';
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-label', 'Sound effects');
    noFocusSteal(sw);
    sfxLine.append(el('span', undefined, 'Sound effects'), sw);
    sfxRow.append(sfxLine);
    sfxRow.title = 'Fire crackle and other effect sounds. Sound starts after your first click or key press.';
    gb.append(volRow, sfxRow);
    grp.append(gh, gb);
    scroll.append(grp);
    const renderAudio = (): void => {
      if (document.activeElement !== vol) vol.value = String(cur.master);
      vol.style.setProperty('--p', `${cur.master * 100}%`);
      volVal.textContent = `${Math.round(cur.master * 100)}%`;
      vol.disabled = !cur.sfx;
      volRow.classList.toggle('off', !cur.sfx);
      volRow.classList.toggle('changed', Math.abs(cur.master - audioDefaults.master) > 1e-4);
      sw.setAttribute('aria-checked', String(cur.sfx));
      sfxRow.classList.toggle('changed', cur.sfx !== audioDefaults.sfx);
    };
    const commitAudio = (patch: Partial<AudioSettings>): void => {
      cur = sanitizeAudioSettings({ ...cur, ...patch }, cur);
      audioCur = cur;
      renderAudio();
      audioOpts.onChange({ ...cur });
      if (audioSaveTimer !== null) clearTimeout(audioSaveTimer);
      audioSaveTimer = setTimeout(() => { audioSaveTimer = null; writeStore(AUDIO_STORAGE_KEY, JSON.stringify(cur)); }, 200);
    };
    vol.addEventListener('input', () => commitAudio({ master: Number(vol.value) }));
    vol.addEventListener('dblclick', () => commitAudio({ master: audioDefaults.master }));
    sw.addEventListener('click', () => commitAudio({ sfx: !cur.sfx }));
    renderAudio();
    audioOpts.onChange({ ...cur });
  }

  // Footer.
  const foot = el('div', 'gg-set-foot');
  const copyBtn = button('gg-set-btn gg-set-copy', '', () => void doCopy(), 'Copy the current settings as JSON');
  const copyLabel = el('span', undefined, 'Copy settings');
  copyBtn.append(svgEl(COPY_SVG), copyLabel);
  const hint = el('span', 'gg-set-hint');
  hint.append(el('span', 'gg-kbd', 'F2'), 'toggle');
  foot.append(copyBtn, hint);

  body.append(head, fpsBox, presetRow, scroll, foot);
  container.append(gear, root);

  // Changes: toggles/choices emit immediately, sliders through a 30 Hz throttle.
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  const persist = (): void => {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { saveTimer = null; writeStore(SETTINGS_STORAGE_KEY, serializeSettings(cur)); }, 200);
  };
  const throttle = createPatchThrottle(1000 / SLIDER_HZ, (p) => opts.onChange(p), {
    set: (fn, ms) => setTimeout(fn, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  }, () => performance.now());

  function commit(patch: Partial<RenderSettings>, throttled: boolean): void {
    const clean = sanitizePatch(patch);
    const next = { ...cur, ...clean };
    const diff = diffSettings(cur, next);
    if (Object.keys(diff).length === 0) return;
    cur = next;
    renderAll();
    persist();
    if (throttled) throttle.push(diff);
    else { throttle.flush(); opts.onChange(diff); }
  }
  function applyAll(s: RenderSettings): void {
    commit(s, false);
  }

  function buildRow(spec: SettingSpec, parent: HTMLElement): Row {
    const row = el('div', spec.dep ? 'gg-set-row dep' : 'gg-set-row');
    const line = el('div', 'gg-set-line');
    const name = el('span', undefined, spec.label);
    if (spec.hint) row.title = spec.hint;
    line.append(name);
    row.append(line);
    parent.append(row);
    const mark = (): void => {
      row.classList.toggle('off', !isEnabled(spec, cur));
      row.classList.toggle('changed', !sameVal(cur[spec.key], defaults[spec.key]));
    };
    if (spec.kind === 'toggle') {
      const sw = el('button', 'gg-set-sw');
      sw.type = 'button';
      sw.setAttribute('role', 'switch');
      sw.setAttribute('aria-label', spec.label);
      noFocusSteal(sw);
      sw.addEventListener('click', () => { if (isEnabled(spec, cur)) commit({ [spec.key]: !cur[spec.key] }, false); });
      line.append(sw);
      return { spec, row, render() { sw.setAttribute('aria-checked', String(cur[spec.key] === true)); sw.disabled = !isEnabled(spec, cur); mark(); } };
    }
    if (spec.kind === 'choice') return choiceRow(spec, row, line, mark);
    return rangeRow(spec, row, line, mark);
  }
  function choiceRow(spec: ChoiceSpec, row: HTMLElement, line: HTMLElement, mark: () => void): Row {
    const seg = el('div', 'gg-set-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', spec.label);
    const btns = spec.options.map((o, i) => {
      const b = button('gg-set-btn', spec.labels[i]!, () => commit({ [spec.key]: o }, false), `${o}px`);
      seg.append(b);
      return { o, b };
    });
    line.append(seg);
    return {
      spec, row,
      render() {
        const on = isEnabled(spec, cur);
        for (const { o, b } of btns) { b.setAttribute('aria-pressed', String(cur[spec.key] === o)); b.disabled = !on; }
        mark();
      },
    };
  }
  function rangeRow(spec: RangeSpec, row: HTMLElement, line: HTMLElement, mark: () => void): Row {
    const val = el('b');
    line.append(val);
    const input = el('input', 'gg-set-range');
    input.type = 'range';
    input.min = String(spec.min);
    input.max = String(spec.max);
    input.step = String(spec.step);
    input.setAttribute('aria-label', spec.label);
    input.addEventListener('input', () => commit({ [spec.key]: Number(input.value) }, true));
    input.addEventListener('change', () => throttle.flush());
    // Arrow keys belong to the slider while it has focus, not the camera.
    input.addEventListener('keydown', (e) => {
      if (/^(Arrow|Page|Home|End)/.test(e.key)) e.stopPropagation();
    });
    input.addEventListener('pointerup', () => input.blur());
    input.addEventListener('dblclick', () => commit({ [spec.key]: defaults[spec.key] }, false));
    row.append(input);
    return {
      spec, row,
      render() {
        const v = cur[spec.key] as number;
        if (document.activeElement !== input || Number(input.value) !== v) input.value = String(v);
        input.style.setProperty('--p', `${((v - spec.min) / (spec.max - spec.min)) * 100}%`);
        const text = formatSettingValue(spec, v);
        val.textContent = text;
        input.setAttribute('aria-valuetext', text);
        input.disabled = !isEnabled(spec, cur);
        mark();
      },
    };
  }

  function renderAll(): void {
    for (const r of rows) r.render();
    const p = matchPreset(cur, presets);
    badge.textContent = p ? PRESET_LABEL[p] : 'Custom';
    badge.classList.toggle('custom', !p);
    for (const { p: q, b } of presetBtns) b.setAttribute('aria-pressed', String(q === p));
    resetBtn.disabled = Object.keys(diffSettings(defaults, cur)).length === 0;
  }

  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  async function doCopy(): Promise<void> {
    const ok = await copyText(serializeSettings(cur));
    copyLabel.textContent = ok ? 'Copied to clipboard' : 'Copy failed';
    copyBtn.classList.toggle('ok', ok);
    if (copyTimer !== null) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { copyLabel.textContent = 'Copy settings'; copyBtn.classList.remove('ok'); }, 1600);
  }

  // FPS polling.
  const samples: number[] = [];
  let fpsTimer: ReturnType<typeof setInterval> | null = null;
  const pollFps = (): void => {
    if (!opts.getFps) return;
    const f = opts.getFps();
    pushSample(samples, f, FPS_SLOTS);
    fpsNum.textContent = String(Math.round(f));
    fpsMs.textContent = `FPS · ${(1000 / Math.max(1, f)).toFixed(1)} ms`;
    if (opts.getBackend) {
      const api = opts.getBackend();
      backendBadge.textContent = api === 'webgpu' ? 'WebGPU' : 'WebGL2';
      backendBadge.dataset.api = api;
    }
    fpsBox.dataset.tier = fpsTier(f);
    const d = sparklinePath(samples, SPARK_W, SPARK_H, FPS_CEIL, FPS_SLOTS);
    sparkLine.setAttribute('d', d);
    sparkFill.setAttribute('d', d ? `${d}L${SPARK_W} ${SPARK_H}L${SPARK_W - (SPARK_W / (FPS_SLOTS - 1)) * (samples.length - 1)} ${SPARK_H}Z` : '');
  };
  const startFps = (): void => {
    if (!opts.getFps || fpsTimer !== null) return;
    pollFps();
    fpsTimer = setInterval(pollFps, 250);
  };
  const stopFps = (): void => {
    if (fpsTimer !== null) clearInterval(fpsTimer);
    fpsTimer = null;
  };

  function setOpen(v: boolean): void {
    open = v;
    root.dataset.open = String(open);
    root.setAttribute('aria-hidden', String(!open));
    gear.setAttribute('aria-expanded', String(open));
    writeStore(OPEN_KEY, open ? '1' : '0');
    if (open) startFps(); else stopFps();
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTypingTarget(e.target)) return;
    if (e.key === 'F2' || e.key === 'g' || e.key === 'G') {
      e.preventDefault();
      setOpen(!open);
    }
  };
  window.addEventListener('keydown', onKey);
  // Wheel over the panel scrolls it; don't let it reach the page.
  root.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });

  renderAll();
  setOpen(open);
  const restored = diffSettings(opts.initial, cur);
  if (Object.keys(restored).length) opts.onChange(restored);

  return {
    set(s) {
      const next = { ...cur, ...sanitizePatch(s) };
      if (Object.keys(diffSettings(cur, next)).length === 0) return;
      cur = next;
      renderAll();
      persist();
    },
    get: () => ({ ...cur }),
    setOpen,
    toggle: () => setOpen(!open),
    isOpen: () => open,
    element: root,
    dispose() {
      window.removeEventListener('keydown', onKey);
      throttle.dispose();
      stopFps();
      if (saveTimer !== null) { clearTimeout(saveTimer); writeStore(SETTINGS_STORAGE_KEY, serializeSettings(cur)); }
      lookCtrl?.dispose();
      if (audioSaveTimer !== null && audioCur) { clearTimeout(audioSaveTimer); writeStore(AUDIO_STORAGE_KEY, JSON.stringify(audioCur)); }
      if (lookStatusTimer !== null) clearTimeout(lookStatusTimer);
      if (copyTimer !== null) clearTimeout(copyTimer);
      gear.remove();
      root.remove();
      style.remove();
      releaseTheme();
    },
  };
}

function sameVal(a: unknown, b: unknown): boolean {
  return typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-4 : a === b;
}


