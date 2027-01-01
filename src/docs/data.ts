// Every tunable shown on the docs page. Values are imported from the real modules where they are exported;
// the few that are module-private (TICK_MS, camera defaults, render distances) are read from the source text
// and marked `origin: 'source'`. Nothing here imports three.js.
import {
  PACING, POWER_COST, EARTHQUAKE_RADIUS, EARTHQUAKE_CHANCE, SWAMP_RADIUS, SWAMP_TILES,
  AI_PERIOD, AI_TRIBE, AI_DENSITY_RADIUS, ECO_PERIOD, ECO_PUBLISH_PERIOD, ROAD_THRESHOLD, FOREST_THRESHOLD,
  ROAD_CLEAR_THRESHOLD, FOREST_TREE_THRESHOLD, BRIDGE_MAX_SLOPE,
  MIN_HEIGHT, MAX_HEIGHT, GRID_SIZE, WATER_LEVEL, HOUSE_LEVELS, MAX_PENDING_EVENTS,
  HOUSE_EVICT_RADIUS, HOUSE_YARD_RADIUS,
} from '../sim';
import {
  SPEED_MIN, SPEED_MAX, SPEED_SNAPS, SPEED_QUICK, TICKS_PER_SECOND, HOUSE_LEVEL_NAMES,
} from '../ui/debugPanelLogic';
import { SETTINGS_STORAGE_KEY } from '../ui/settingsPanelLogic';
import { AUDIO_STORAGE_KEY, DEFAULT_AUDIO, HALF_DISTANCE } from '../ui/audioLogic';
import { LOOK_STORAGE_KEY } from '../ui/lookPanelLogic';
import { DEFAULT_LOOK, type LookKey } from '../render/look';
import { LOOK_REBAKE_MAX_WAIT, LOOK_REBAKE_SETTLE, REBAKE_ANGLE, REBAKE_MIN_INTERVAL } from '../render/envRebake';
import { constNumber, docCommentAbove, findDecl, lineOfMatch, matchNumber, trailingComment } from './source';

export interface Tunable {
  /** Display name, e.g. `PACING.walkerMoveTicks`. */
  name: string;
  /** Symbol searched for the source line. */
  symbol: string;
  path: string;
  group: string;
  value: unknown;
  unit: string;
  /** Value (or each array entry) is a tick count. */
  ticks?: boolean;
  /** Markdown page (repo path) that explains it. */
  doc: string;
  /** Description: curated, or the doc comment above the declaration. */
  note: string;
  /** 'import' = imported live from the module; 'source' = parsed from the source text. */
  origin: 'import' | 'source';
  /** 1-based source line (0 = not found). */
  line: number;
}

/** TICK_MS lives in main.ts and is not exported; read it from the source (fallback from TICKS_PER_SECOND). */
export const TICK_MS_PARSED = constNumber('src/main.ts', 'TICK_MS');
export const TICK_MS = TICK_MS_PARSED ?? 1000 / TICKS_PER_SECOND;
export const MAX_STEPS_PER_FRAME = constNumber('src/main.ts', 'MAX_STEPS_PER_FRAME') ?? 8;
export const TICKS_PER_SEC = 1000 / TICK_MS;

const PACING_UNITS: Record<string, string> = {
  startWalkers: 'walkers', walkerMoveTicks: 'ticks per tile', marchMoveTicks: 'ticks per tile', settleChance: 'chance per tick',
  mergeChance: 'chance per tick', gatherMergeChance: 'chance per tick', maxStrength: 'strength', maxWalkersPerTribe: 'walkers',
  strandedRescueRadius: 'tiles (Chebyshev)', alarmRadius: 'tiles (Manhattan)', alarmTicks: 'ticks',
  fireStageTicks: 'ticks, per stage (1 ignition, 2 engulfed, 3 ruin)', fireFleeShare: 'share of people',
  fireSpread: 'on/off', fireSpreadHouseChance: 'chance per tick per house', fireSpreadForestChance: 'chance per tick per tile',
  fireSpreadRadius: 'tiles (Chebyshev)', fireWaterBreak: 'on/off',
  combatPeriodTicks: 'ticks', raidPeriodTicks: 'ticks', highGroundBonus: '× per level', attackAggroRadius: 'tiles (Manhattan)',
  settleAggroRadius: 'tiles (Manhattan)', defendAggroRadius: 'tiles (Manhattan)', defendLeashRadius: 'tiles (Manhattan)',
  recallDurationTicks: 'ticks', recallHomeRadius: 'tiles (Manhattan)', expandSettleRadius: 'tiles (Manhattan)',
  expandMinPioneers: 'walkers', expandMaxPioneers: 'walkers',
  musterPeriodTicks: 'ticks', musterMaxWalkers: 'walkers', musterShare: 'share of people, per tribe',
  raidMinGarrison: 'people', raidLevelDefence: '× per level above tent', burnMinStrength: 'combat strength (people + veteran)',
  minHouseSpacing: 'tiles (Chebyshev)', yardFromLevel: 'house level',
  hutFree3x3: 'free tiles', cottageFree3x3: 'free tiles', manorFree5x5: 'free tiles', castleFree5x5: 'free tiles',
  upgradeTicks: 'ticks, per level', houseMergePeriodTicks: 'ticks', houseMergeBuildBonus: 'build ticks',
  downgradeTicks: 'ticks', capacity: 'people, per level', growthTicks: 'ticks per person, per level',
  houseVeteranTicks: 'ticks per +1 combat strength', houseMaxBonus: 'strength, per level',
  startMana: 'mana', sculptCost: 'mana per edit', enemyHouseProtectRadius: 'tiles (Chebyshev)', territoryRadius: 'tiles (Chebyshev)',
  manaPerPop: 'mana per tick per person', manaPerWalker: 'mana per tick per strength', maxMana: 'mana',
  riverBlockFlow: 'flow (spring discharge)', bridgeMaxSpan: 'tiles', bridgeMinSpacing: 'tiles (Chebyshev)', bridgeBuildEffort: 'work units',
  aiPeriod: 'ticks', aiEditsPerStep: 'actions', aiPowerGraceTicks: 'ticks', aiEarthquakeGraceTicks: 'ticks',
  aiPowerPeriodTicks: 'ticks', aiPowerChance: 'chance', aiManaSpareFactor: '× power cost', aiBigYardAfterTick: 'ticks',
  aiRiverGuardRadius: 'tiles (Chebyshev)', aiRepairEditsPerStep: 'actions', aiRepairJobTicks: 'ticks',
  aiEarthquakeCooldownTicks: 'ticks',
  quakeWalkerHitChance: 'chance, [edge, epicentre]', quakeWalkerLoss: 'people, [min, max]',
  quakeHouseLossShare: 'share of people, [edge, epicentre]', quakeHouseLevelDrop: 'levels',
  quakeMaxKillShare: 'share of people in the radius', quakeEpicentreJitter: 'tiles', quakeCoreVertices: 'vertices', quakeCoreSteps: 'levels', powerCooldownTicks: 'ticks per power',
  aiAttackGraceTicks: 'ticks', aiProvokeRadius: 'tiles (Chebyshev)', aiAttackMinWalkers: 'walkers',
  aiAttackStrengthRatio: '× player population', aiMaxDominance: 'dominance', aiRetreatWalkers: 'walkers',
  aiWaveMaxTicks: 'ticks × dominance', aiWaveMaxRaiders: 'walkers', aiWaveCooldownTicks: 'ticks ÷ dominance',
};
const TICK_KEYS = new Set(['walkerMoveTicks', 'marchMoveTicks', 'combatPeriodTicks', 'raidPeriodTicks', 'musterPeriodTicks',
  'recallDurationTicks', 'upgradeTicks', 'houseMergePeriodTicks', 'houseMergeBuildBonus', 'downgradeTicks', 'growthTicks',
  'houseVeteranTicks', 'aiPeriod', 'aiPowerGraceTicks', 'aiEarthquakeGraceTicks', 'aiPowerPeriodTicks', 'aiBigYardAfterTick',
  'aiAttackGraceTicks', 'aiWaveMaxTicks', 'aiWaveCooldownTicks', 'alarmTicks', 'fireStageTicks', 'aiRepairJobTicks',
  'aiEarthquakeCooldownTicks']);

/** PACING fields whose markdown page is more specific than pacing.md. */
const PACING_DOCS: Record<string, string> = {
  settleAggroRadius: 'orders.md', defendAggroRadius: 'orders.md', defendLeashRadius: 'orders.md',
  recallDurationTicks: 'orders.md', recallHomeRadius: 'orders.md', expandSettleRadius: 'orders.md',
  expandMinPioneers: 'orders.md', expandMaxPioneers: 'orders.md',
  houseMergePeriodTicks: 'house-consolidation.md', houseMergeBuildBonus: 'house-consolidation.md',
  houseVeteranTicks: 'veterans-and-soldiers.md', houseMaxBonus: 'veterans-and-soldiers.md',
  sculptCost: 'sculpt-cost-and-territory.md', enemyHouseProtectRadius: 'sculpt-cost-and-territory.md',
  territoryRadius: 'sculpt-cost-and-territory.md', startMana: 'sculpt-cost-and-territory.md',
  riverBlockFlow: 'bridges-and-pathfinding.md', bridgeMaxSpan: 'bridges-and-pathfinding.md',
  bridgeMinSpacing: 'bridges-and-pathfinding.md', bridgeBuildEffort: 'bridges-and-pathfinding.md',
  strandedRescueRadius: 'bridges-and-pathfinding.md', alarmRadius: 'combat-stances-banners.md',
  alarmTicks: 'combat-stances-banners.md', burnMinStrength: 'combat-stances-banners.md',
  fireStageTicks: 'combat-stances-banners.md', fireFleeShare: 'combat-stances-banners.md', fireSpread: 'combat-stances-banners.md',
  fireSpreadHouseChance: 'combat-stances-banners.md', fireSpreadForestChance: 'combat-stances-banners.md',
  fireSpreadRadius: 'combat-stances-banners.md', fireWaterBreak: 'combat-stances-banners.md', aiRiverGuardRadius: 'ai.md',
  aiRepairEditsPerStep: 'ai.md', aiRepairJobTicks: 'ai.md', quakeWalkerHitChance: 'powers.md', quakeWalkerLoss: 'powers.md',
  quakeHouseLossShare: 'powers.md', quakeHouseLevelDrop: 'powers.md', quakeMaxKillShare: 'powers.md',
  quakeEpicentreJitter: 'powers.md', quakeCoreVertices: 'powers.md', quakeCoreSteps: 'powers.md', powerCooldownTicks: 'powers.md',
};

function pacingGroup(key: string): string {
  if (key.startsWith('ai')) return 'Rival AI';
  if (key.startsWith('fire')) return 'Fire';
  if (key.startsWith('quake')) return 'Powers';
  if (/^(river|bridge)/.test(key)) return 'Rivers & bridges';
  if (/^(sculptCost|enemyHouseProtectRadius|territoryRadius)$/.test(key)) return 'Sculpting';
  if (/mana/i.test(key)) return 'Mana';
  if (/^(recall|expand|settleAggro|defend)/.test(key)) return 'Orders';
  if (/combat|raid|highGround|aggro|muster|burn|alarm/i.test(key)) return 'Combat';
  if (/House|yard|Free|upgrade|downgrade|capacity|growth|Merge/i.test(key)) return 'Houses';
  return 'Walkers';
}

function make(t: Omit<Tunable, 'line' | 'note'> & { note?: string }, find?: RegExp): Tunable {
  const line = find ? lineOfMatch(t.path, find) : findDecl(t.path, t.symbol);
  const note = t.note ?? (line ? docCommentAbove(t.path, line) || trailingComment(t.path, line) : '');
  return { ...t, line, note };
}

const SIM = 'docs/sim/';
const RENDER = 'docs/render/';
const UI = 'docs/ui/';

function pacingRows(): Tunable[] {
  return Object.entries(PACING).map(([key, value]) => make({
    name: `PACING.${key}`, symbol: key, path: 'src/sim/pacing.ts', group: pacingGroup(key), value,
    unit: PACING_UNITS[key] ?? (TICK_KEYS.has(key) || /Ticks?$/.test(key) ? 'ticks' : ''),
    ticks: TICK_KEYS.has(key) || /Ticks?$/.test(key), doc: `${SIM}${PACING_DOCS[key] ?? 'pacing.md'}`, origin: 'import',
  }));
}

function simRows(): Tunable[] {
  const r = (name: string, path: string, group: string, value: unknown, unit: string, doc: string, ticks = false, note?: string): Tunable =>
    make({ name, symbol: name, path, group, value, unit, ticks, doc, origin: 'import', note });
  return [
    r('POWER_COST', 'src/sim/powers.ts', 'Powers', POWER_COST, 'mana', `${SIM}powers.md`),
    r('EARTHQUAKE_RADIUS', 'src/sim/powers.ts', 'Powers', EARTHQUAKE_RADIUS, 'tiles', `${SIM}powers.md`),
    r('EARTHQUAKE_CHANCE', 'src/sim/powers.ts', 'Powers', EARTHQUAKE_CHANCE, 'chance per vertex', `${SIM}powers.md`),
    r('SWAMP_RADIUS', 'src/sim/powers.ts', 'Powers', SWAMP_RADIUS, 'tiles', `${SIM}powers.md`),
    r('SWAMP_TILES', 'src/sim/powers.ts', 'Powers', SWAMP_TILES, 'tiles per cast', `${SIM}powers.md`),
    r('AI_PERIOD', 'src/sim/ai.ts', 'Rival AI', AI_PERIOD, 'ticks', `${SIM}ai.md`, true),
    r('AI_TRIBE', 'src/sim/ai.ts', 'Rival AI', AI_TRIBE, 'tribe id', `${SIM}ai.md`),
    r('AI_DENSITY_RADIUS', 'src/sim/ai.ts', 'Rival AI', AI_DENSITY_RADIUS, 'tiles (Chebyshev)', `${SIM}ai.md`),
    r('ECO_PERIOD', 'src/sim/ecology.ts', 'Ecology', ECO_PERIOD, 'ticks', `${SIM}ecology.md`, true),
    r('ECO_PUBLISH_PERIOD', 'src/sim/ecology.ts', 'Ecology', ECO_PUBLISH_PERIOD, 'ticks', `${SIM}ecology.md`, true),
    r('ROAD_THRESHOLD', 'src/sim/ecology.ts', 'Ecology', ROAD_THRESHOLD, 'wear (0..255)', `${SIM}ecology.md`),
    r('FOREST_THRESHOLD', 'src/sim/ecology.ts', 'Ecology', FOREST_THRESHOLD, 'density (0..255)', `${SIM}ecology.md`),
    r('ROAD_CLEAR_THRESHOLD', 'src/sim/ecology.ts', 'Ecology', ROAD_CLEAR_THRESHOLD, 'wear (0..255)', `${SIM}ecology.md`),
    r('FOREST_TREE_THRESHOLD', 'src/sim/ecology.ts', 'Ecology', FOREST_TREE_THRESHOLD, 'density (0..255)', `${SIM}ecology.md`),
    r('BRIDGE_MAX_SLOPE', 'src/sim/hydrology.ts', 'Rivers & bridges', BRIDGE_MAX_SLOPE, 'height levels (tile slope)', `${SIM}bridges-and-pathfinding.md`),
    r('GRID_SIZE', 'src/sim/types.ts', 'Map', GRID_SIZE, 'tiles per side', `${SIM}terrain.md`),
    r('WATER_LEVEL', 'src/sim/types.ts', 'Map', WATER_LEVEL, 'height level', `${SIM}terrain.md`),
    r('MIN_HEIGHT', 'src/sim/terrain.ts', 'Map', MIN_HEIGHT, 'height level', `${SIM}terrain.md`),
    r('MAX_HEIGHT', 'src/sim/terrain.ts', 'Map', MAX_HEIGHT, 'height level', `${SIM}terrain.md`),
    r('HOUSE_LEVELS', 'src/sim/types.ts', 'Houses', HOUSE_LEVELS, 'tiers', `${SIM}people-and-houses.md`),
    r('HOUSE_YARD_RADIUS', 'src/sim/people.ts', 'Houses', HOUSE_YARD_RADIUS, 'tiles (Chebyshev)', `${SIM}people-and-houses.md`),
    r('HOUSE_EVICT_RADIUS', 'src/sim/people.ts', 'Houses', HOUSE_EVICT_RADIUS, 'tiles (Chebyshev)', `${SIM}people-and-houses.md`),
    r('MAX_PENDING_EVENTS', 'src/sim/events.ts', 'Events', MAX_PENDING_EVENTS, 'events', `${SIM}events.md`),
  ];
}

/** Dev Look defaults (#83, #84): tuned live in the settings panel's Look section. */
function lookRows(): Tunable[] {
  const lk = (key: LookKey, unit: string, doc: string): Tunable => make({
    name: `DEFAULT_LOOK.${key}`, symbol: key, path: 'src/render/look.ts', group: 'Render', value: DEFAULT_LOOK[key],
    unit, doc, origin: 'import',
  });
  const r = (name: string, path: string, value: unknown, unit: string, doc: string): Tunable =>
    make({ name, symbol: name, path, group: 'Render', value, unit, doc, origin: 'import' });
  const sky = `${RENDER}sky-light-shadows.md`;
  return [
    r('LOOK_STORAGE_KEY', 'src/ui/lookPanelLogic.ts', LOOK_STORAGE_KEY, 'localStorage key', `${UI}settings-panel.md`),
    lk('sunIntensity', 'light intensity', sky),
    lk('shadowSoftness', 'PCF radius at High', sky),
    lk('hemiBase', 'hemisphere intensity at the horizon', sky),
    lk('hemiRange', 'extra hemisphere intensity with sun height', sky),
    lk('skyGain', '×', sky),
    r('REBAKE_MIN_INTERVAL', 'src/render/envRebake.ts', REBAKE_MIN_INTERVAL, 's', sky),
    r('REBAKE_ANGLE', 'src/render/envRebake.ts', REBAKE_ANGLE, 'rad', sky),
    r('LOOK_REBAKE_SETTLE', 'src/render/envRebake.ts', LOOK_REBAKE_SETTLE, 's', sky),
    r('LOOK_REBAKE_MAX_WAIT', 'src/render/envRebake.ts', LOOK_REBAKE_MAX_WAIT, 's', sky),
  ];
}

function uiRows(): Tunable[] {
  const r = (name: string, path: string, value: unknown, unit: string, doc: string): Tunable =>
    make({ name, symbol: name, path, group: 'UI', value, unit, doc, origin: 'import' });
  const d = 'src/ui/debugPanelLogic.ts';
  return [
    r('SPEED_MIN', d, SPEED_MIN, '× speed', `${UI}debug-panel.md`),
    r('SPEED_MAX', d, SPEED_MAX, '× speed', `${UI}debug-panel.md`),
    r('SPEED_SNAPS', d, SPEED_SNAPS, '× speed', `${UI}debug-panel.md`),
    r('SPEED_QUICK', d, SPEED_QUICK, '× speed', `${UI}debug-panel.md`),
    r('TICKS_PER_SECOND', d, TICKS_PER_SECOND, 'ticks per second', `${UI}debug-panel.md`),
    r('HOUSE_LEVEL_NAMES', d, HOUSE_LEVEL_NAMES, '', `${UI}debug-panel.md`),
    r('SETTINGS_STORAGE_KEY', 'src/ui/settingsPanelLogic.ts', SETTINGS_STORAGE_KEY, 'localStorage key', `${UI}settings-panel.md`),
    r('AUDIO_STORAGE_KEY', 'src/ui/audioLogic.ts', AUDIO_STORAGE_KEY, 'localStorage key', `${UI}audio.md`),
    r('DEFAULT_AUDIO', 'src/ui/audioLogic.ts', DEFAULT_AUDIO, '', `${UI}audio.md`),
    r('HALF_DISTANCE', 'src/ui/audioLogic.ts', HALF_DISTANCE, 'tiles', `${UI}audio.md`),
  ];
}

/** Module-private constants read from source text. A null value means the pattern no longer matches. */
function sourceRows(): Tunable[] {
  const c = (name: string, path: string, group: string, unit: string, doc: string, ticks = false): Tunable =>
    make({ name, symbol: name, path, group, value: constNumber(path, name), unit, ticks, doc, origin: 'source' });
  const opt = (label: string, path: string, re: RegExp, unit: string, doc: string, note: string): Tunable =>
    make({ name: label, symbol: label, path, group: 'Camera & input', value: matchNumber(path, re), unit, doc, origin: 'source', note }, re);
  const cam = 'src/ui/camera.ts';
  return [
    c('TICK_MS', 'src/main.ts', 'Game loop', 'ms per tick', 'docs/architecture/overview.md'),
    c('MAX_STEPS_PER_FRAME', 'src/main.ts', 'Game loop', 'ticks per frame', 'docs/architecture/overview.md'),
    opt('camera pitch', cam, /opts\.pitch \?\? THREE\.MathUtils\.degToRad\(([\d.]+)\)/, 'degrees', `${UI}camera.md`, 'Fixed angle above the horizon.'),
    opt('camera minDist', cam, /opts\.minDist \?\? ([\d.]+)/, 'world units', `${UI}camera.md`, 'Closest zoom.'),
    opt('camera maxDist', cam, /opts\.maxDist \?\? ([\d.]+)/, 'world units', `${UI}camera.md`, 'Farthest zoom.'),
    opt('camera distance', cam, /opts\.distance \?\? ([\d.]+)/, 'world units', `${UI}camera.md`, 'Start distance from the target.'),
    opt('camera fov', cam, /opts\.fov === undefined \? ([\d.]+)/, 'degrees', `${UI}camera.md`, 'Vertical field of view.'),
    opt('camera panSpeed', cam, /opts\.panSpeed \?\? ([\d.]+)/, 'units/s at distance 30', `${UI}camera.md`, 'Keyboard pan speed; scales with zoom.'),
    opt('camera rotateSpeed', cam, /opts\.rotateSpeed \?\? ([\d.]+)/, 'rad per pixel', `${UI}camera.md`, 'Middle/right drag rotation.'),
    opt('camera damping', cam, /opts\.damping \?\? ([\d.]+)/, '1/s', `${UI}camera.md`, 'Exponential smoothing rate.'),
    opt('brush repeat intervalMs', 'src/ui/brush.ts', /deps\.intervalMs \?\? ([\d.]+)/, 'ms', `${UI}brush.md`, 'Minimum time between repeated raise/lower while the button is held.'),
    opt('minimap intervalMs', 'src/ui/minimap.ts', /opts\.intervalMs \?\? ([\d.]+)/, 'ms', `${UI}minimap.md`, 'Minimum time between minimap redraws.'),
    c('LIFETIME_MS', 'src/ui/alerts.ts', 'UI', 'ms', `${UI}alerts.md`),
    c('MAX_TOASTS', 'src/ui/alerts.ts', 'UI', 'toasts', `${UI}alerts.md`),
    c('DAMAGE_THROTTLE_MS', 'src/ui/alerts.ts', 'UI', 'ms', `${UI}alerts.md`),
    c('FOG_DENSITY', 'src/render/worldView.ts', 'Render', 'FogExp2 density', `${RENDER}world-view.md`),
    c('TERRAIN_PIXEL_ERROR', 'src/render/worldView.ts', 'Render', 'pixels', `${RENDER}world-view.md`),
    c('MAX_HOUSES', 'src/render/worldView.ts', 'Render', 'instances', `${RENDER}world-view.md`),
    c('MAX_WALKERS', 'src/render/worldView.ts', 'Render', 'instances', `${RENDER}world-view.md`),
    c('MAX_SWAMPS', 'src/render/worldView.ts', 'Render', 'tiles', `${RENDER}world-view.md`),
    c('SUN_DISTANCE', 'src/render/worldView.ts', 'Render', 'world units', `${RENDER}world-view.md`),
    c('TERRAIN_SUB', 'src/render/terrainMesh.ts', 'Render', 'subdivisions per tile', `${RENDER}terrain.md`),
    c('TERRAIN_CHUNK', 'src/render/terrainMesh.ts', 'Render', 'tiles per chunk', `${RENDER}terrain.md`),
    c('CLIFF_HALF', 'src/render/terrainMesh.ts', 'Render', 'level space', `${RENDER}terrain.md`),
    c('HF_RES', 'src/render/heightField.ts', 'Render', 'texels per tile', `${RENDER}terrain.md`),
    c('TERRAIN_TEX_SIZE', 'src/render/texturesTerrain.ts', 'Render', 'px', `${RENDER}terrain.md`),
    c('HOUSE_LOD_DISTANCE', 'src/render/models.ts', 'Render', 'world units', `${RENDER}models-and-props.md`),
    c('WALKER_LOD_DISTANCE', 'src/render/models.ts', 'Render', 'world units', `${RENDER}models-and-props.md`),
    c('WALKER_MAX_DISTANCE', 'src/render/models.ts', 'Render', 'world units', `${RENDER}models-and-props.md`),
    c('WALKER_SKIRT_DISTANCE', 'src/render/models.ts', 'Render', 'world units', `${RENDER}contact-shadows.md`),
    c('VEG_SKIRT_DISTANCE', 'src/render/vegetation.ts', 'Render', 'world units', `${RENDER}contact-shadows.md`),
    c('SKIRT_GAIN', 'src/render/contactShadows.ts', 'Render', 'alpha gain', `${RENDER}contact-shadows.md`),
    c('VEG_LOD_DISTANCE', 'src/render/vegetation.ts', 'Render', 'world units', `${RENDER}vegetation.md`),
    c('GRASS_RADIUS', 'src/render/vegetation.ts', 'Render', 'world units', `${RENDER}vegetation.md`),
    c('VEG_CHUNK', 'src/render/vegetation.ts', 'Render', 'tiles per chunk', `${RENDER}vegetation.md`),
    c('VEG_BUDGET_MS', 'src/render/vegetation.ts', 'Render', 'ms per frame', `${RENDER}vegetation.md`),
    c('VEG_SCAN_INTERVAL_MS', 'src/render/vegetation.ts', 'Render', 'ms', `${RENDER}vegetation.md`),
    c('RIVER_DETAIL_INTERVAL', 'src/render/rivers.ts', 'Render', 's', `${RENDER}rivers.md`),
    c('WAVE_COUNT', 'src/render/oceanWaves.ts', 'Render', 'waves', `${RENDER}ocean.md`),
    c('BLOOM_STRENGTH', 'src/render/postPipeline.ts', 'Render', 'node strength at bloomStrength 0.35', `${RENDER}post-pipeline.md`),
    c('AO_SCALE', 'src/render/postPipeline.ts', 'Render', 'GTAO scale at aoIntensity 1', `${RENDER}post-pipeline.md`),
    c('GOD_RAYS', 'src/render/postPipeline.ts', 'Render', 'ray strength at godRayStrength 1', `${RENDER}post-pipeline.md`),
    c('CASCADE_MARGIN', 'src/render/envLight.ts', 'Render', '× fitted half-width', `${RENDER}sky-light-shadows.md`),
    c('SHADOW_SUN_EPS', 'src/render/envLight.ts', 'Render', 'rad', `${RENDER}sky-light-shadows.md`),
    c('SHADOW_BUDGET', 'src/render/envLight.ts', 'Render', 'cascades per frame', `${RENDER}sky-light-shadows.md`),
    c('CASTER_REFRESH_MS', 'src/render/envLight.ts', 'Render', 'ms', `${RENDER}sky-light-shadows.md`),
    c('SOFT_MOVE', 'src/render/shadowCache.ts', 'Render', '× margin', `${RENDER}sky-light-shadows.md`),
    c('ENV_SIZE', 'src/render/envSky.ts', 'Render', 'px', `${RENDER}sky-light-shadows.md`),
    c('CLOUD_Y', 'src/render/envClouds.ts', 'Render', 'world units', `${RENDER}sky-light-shadows.md`),
    c('MAX_PARTICLES', 'src/render/effects.ts', 'Render', 'particles', `${RENDER}effects.md`),
    c('MAX_RINGS', 'src/render/effects.ts', 'Render', 'rings', `${RENDER}effects.md`),
    c('MAX_FLAMES', 'src/render/fireFx.ts', 'Render', 'flame billboards', `${RENDER}effects.md`),
    c('MAX_SMOKE', 'src/render/fireFx.ts', 'Render', 'smoke puffs', `${RENDER}effects.md`),
    c('MAX_SPARKS', 'src/render/fireFx.ts', 'Render', 'sparks', `${RENDER}effects.md`),
    c('MAX_ASH', 'src/render/fireFx.ts', 'Render', 'ash flakes', `${RENDER}effects.md`),
    c('FAR_LOD', 'src/render/fireFxLogic.ts', 'Render', '× rates', `${RENDER}effects.md`),
    c('FULL_FIRES', 'src/render/fireFxLogic.ts', 'Render', 'fires', `${RENDER}effects.md`),
    c('LEVEL_TAU', 'src/render/fireFxLogic.ts', 'Render', 's', `${RENDER}effects.md`),
  ];
}

export function allTunables(): Tunable[] {
  return [...sourceRows().filter((t) => t.group === 'Game loop'), ...pacingRows(), ...simRows(), ...uiRows(), ...lookRows(),
    ...sourceRows().filter((t) => t.group !== 'Game loop')];
}
