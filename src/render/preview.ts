import * as THREE from 'three';
import { createWorldView, groundY } from './worldView';
import { createPerfProbe } from './perfHarness';
import { PRESETS } from './settings';
import { createRiverFixture } from './freshwaterFixture';
import type { RiverFixture } from './freshwaterFixture';
import { forestCanopy, packVillages, pickFires } from './previewLayout';
import type { QualityPreset } from './settings';
import { WATER_LEVEL } from '../sim/types';
import type { Fire, FireStage, House, Terrain, TribeId, Tsunami, Walker, WorldState } from '../sim/types';
import { predictTsunami } from '../sim/tsunami';
import { PACING } from '../sim/pacing';

const SIZE = 64;
const N = SIZE + 1;

/** One preview settlement: tile (x, z), tribe, house tier and the index of its village (walkers stay in it). */
export interface PreviewHouse { x: number; z: number; tribe: TribeId; level: number; village: number }

/**
 * Village template (tile offsets from the village origin): a castle on a raised terrace, two manors,
 * cottages, huts and tents on a flat plateau, spaced like the sim spaces them (>= 2 tiles apart).
 */
const VILLAGE: [number, number, number][] = [
  [3, 3, 5], [8, 3, 4], [3, 8, 4], [12, 3, 3], [8, 8, 3], [12, 7, 3], [6, 12, 3],
  [10, 11, 2], [13, 11, 2], [15, 4, 2], [9, 14, 1], [12, 14, 1], [15, 13, 1], [2, 12, 1], [3, 15, 2],
];
/** Plateau (x0, z0, x1, z1 in tiles, relative) and the raised castle terrace. */
const PLATEAU = [0, 0, 20, 19];
const TERRACE = [0, 0, 7, 7];

/** Preview fire stage lengths in ticks (10 per second), for cycle=1; the sim's live in PACING.fireStageTicks. */
const PREVIEW_FIRE_TICKS = [0, 40, 100, 80] as const;

/**
 * End-goal stress preset (#109, `scale=endgoal`): per village, houses of each tier (index level - 1) packed onto
 * the river fixture's terraces, 105 per village. ENDGOAL_FIRES of them burn, so 180 stand.
 */
export const ENDGOAL_TIERS = [55, 28, 14, 6, 2] as const;
export const ENDGOAL_FIRES = 30;
export const ENDGOAL_WALKERS = 250;

/**
 * Village origins (north-west corner of the village's 20x19 plateau; `view=village|red` frames origin + 10):
 * blue north-west, red south-east; perf mode adds two more. The end-goal preset packs one village per tribe
 * around origin + 10 on the river fixture, blue north of the river and red south of it.
 */
function villageOrigins(perf: boolean, endgoal = false): [number, number, TribeId][] {
  if (endgoal) return [[20, 5, 0], [20, 41, 1]];
  const v: [number, number, TribeId][] = [[5, 6, 0], [39, 39, 1]];
  if (perf) v.push([5, 39, 0], [39, 6, 1]);
  return v;
}

/** River fixture tiles houses and forest keep off: water and its 8 neighbours. */
export function wetTile(f: RiverFixture): (x: number, z: number) => boolean {
  const { flow, waterSurface } = f.ecology;
  const s = f.terrain.size;
  return (x, z) => {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, nz = z + dz;
        if (nx < 0 || nz < 0 || nx >= s || nz >= s) continue;
        const i = nz * s + nx;
        if (flow[i]! > 0 || Number.isFinite(waterSurface?.[i] ?? NaN)) return true;
      }
    }
    return false;
  };
}

/** Preview houses: the VILLAGE template per origin, or with `endgoal` (needs the river fixture) packed villages. */
export function buildHouses(perf: boolean, endgoal?: RiverFixture | null): PreviewHouse[] {
  if (endgoal) {
    const villages = villageOrigins(perf, true).map(([ox, oz, tribe]) => ({ cx: ox + 10, cz: oz + 10, tribe, tiers: ENDGOAL_TIERS }));
    return packVillages(endgoal.terrain, wetTile(endgoal), villages);
  }
  const out: PreviewHouse[] = [];
  villageOrigins(perf).forEach(([ox, oz, tribe], village) => {
    for (const [x, z, level] of VILLAGE) {
      // Mirror the red village so its castle faces the island centre.
      const mx = tribe === 1 ? PLATEAU[2] - 1 - x : x;
      const mz = tribe === 1 ? PLATEAU[3] - 1 - z : z;
      out.push({ x: ox + mx, z: oz + mz, tribe, level, village });
    }
  });
  return out;
}

const QS = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);
/** scale=endgoal: the end-goal stress preset (implies perf=1). */
const ENDGOAL = QS.get('scale') === 'endgoal';
const PERF = QS.get('perf') === '1' || ENDGOAL;
/** view=tsunami&terrace=1: a terraced south coast for the Tsunami (cascades over two steps). */
const TERRACE_FIX = QS.get('view') === 'tsunami' && QS.get('terrace') === '1' && !ENDGOAL;
/** The end-goal preset's world: the river fixture (rivers, falls, lake, delta) with villages and a forest. */
const ENDGOAL_FIXTURE: RiverFixture | null = ENDGOAL ? createRiverFixture() : null;
export const PREVIEW_HOUSES: PreviewHouse[] = buildHouses(PERF, ENDGOAL_FIXTURE);
if (ENDGOAL_FIXTURE) ENDGOAL_FIXTURE.ecology.forest = forestCanopy(ENDGOAL_FIXTURE.terrain.size, PREVIEW_HOUSES, wetTile(ENDGOAL_FIXTURE));

/** Island with a central mountain, a bay and flattened house pads; obeys the sim's 1-level step rule. */
class FakeTerrain implements Terrain {
  readonly size = SIZE;
  readonly heights = new Float32Array(N * N);
  constructor() {
    const h = this.heights;
    for (let z = 0; z <= SIZE; z++) {
      for (let x = 0; x <= SIZE; x++) {
        const d1 = Math.hypot(x - 32, z - 32);
        const hill = 14 * Math.exp(-(d1 * d1) / 140);
        const d2 = Math.hypot(x - 14, z - 48);
        const hill2 = 3 * Math.exp(-(d2 * d2) / 60);
        const sea = -6 * Math.exp(-(Math.hypot(x - 52, z - 12) ** 2) / 150);
        const edge = Math.min(x, z, SIZE - x, SIZE - z);
        const falloff = Math.min(1, edge / 8);
        const v = (1.2 + hill + hill2 + sea + Math.sin(x * 0.5) * Math.cos(z * 0.4) * 0.6) * falloff - (1 - falloff) * 3;
        h[z * N + x] = Math.max(-4, Math.min(12, Math.round(v)));
      }
    }
    for (let i = 0; i < h.length; i++) this.propagate(i);
    // view=tsunami&terrace=1 (#44): terrace the south coast (x 13..31) so the default wave there climbs two steps,
    // pours down into a level-1 trough and climbs again: rows z 60..51 get levels 0 1 1 2 2 1 1 2 2 3.
    if (TERRACE_FIX) {
      const rows: Record<number, number> = { 60: 0, 59: 1, 58: 1, 57: 2, 56: 2, 55: 1, 54: 1, 53: 2, 52: 2, 51: 3 };
      for (let z = 51; z <= 60; z++) for (let x = 13; x <= 31; x++) h[z * N + x] = rows[z]!;
      for (let z = 51; z <= 60; z++) for (let x = 13; x <= 31; x++) this.propagate(z * N + x);
    }
    // Flat village plateaus (level 2) with a raised castle terrace (level 3).
    const flatten = (x0: number, z0: number, x1: number, z1: number, lvl: number): void => {
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) h[z * N + x] = lvl;
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) this.propagate(z * N + x);
    };
    for (const [ox, oz, tribe] of villageOrigins(PERF)) {
      flatten(ox + PLATEAU[0], oz + PLATEAU[1], ox + PLATEAU[2], oz + PLATEAU[3], 2);
      const tx0 = tribe === 1 ? PLATEAU[2] - TERRACE[2] : TERRACE[0];
      const tz0 = tribe === 1 ? PLATEAU[3] - TERRACE[3] : TERRACE[1];
      flatten(ox + tx0, oz + tz0, ox + tx0 + (TERRACE[2] - TERRACE[0]), oz + tz0 + (TERRACE[3] - TERRACE[1]), 3);
    }
  }
  /** Same rule as the sim: 8-neighbours differ by at most one level. */
  private propagate(start: number): void {
    const h = this.heights;
    const stack = [start];
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % N, z = (i - x) / N;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, nz = z + dz;
          if ((!dx && !dz) || nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
          const j = nz * N + nx;
          if (h[j] > h[i] + 1) h[j] = h[i] + 1;
          else if (h[j] < h[i] - 1) h[j] = h[i] - 1;
          else continue;
          stack.push(j);
        }
      }
    }
  }
  heightAt(x: number, z: number): number {
    const cx = Math.min(SIZE, Math.max(0, Math.round(x)));
    const cz = Math.min(SIZE, Math.max(0, Math.round(z)));
    return this.heights[cz * N + cx];
  }
  raise(): void {}
  lower(): void {}
  isFlat(x: number, z: number): boolean {
    if (x < 0 || z < 0 || x >= SIZE || z >= SIZE) return false;
    const h = this.heights, k = z * N + x;
    const a = h[k];
    return a > WATER_LEVEL && h[k + 1] === a && h[k + N] === a && h[k + N + 1] === a;
  }
}

/**
 * Render-only preview with a fake world.
 * Query params: angle, dist, height (camera y), x, z, lookY (camera target), sunT (freeze the sun at time t),
 * tier=1..5 (frame the blue house of that tier up close), red=1 (use the red one), view=village|red (high
 * three-quarter view of a whole village), view=river (freshwater fixture; shot=wide|falls|lake|meander|delta), walkers=N, perf=1 (four villages, 60 houses, 240 walkers, sun frozen unless sunT is given).
 * scale=endgoal (#109, implies perf=1): end-goal stress preset on the river fixture (rivers, falls, lake, delta):
 * two packed villages of 105 plots each (ENDGOAL_TIERS, all five tiers), ENDGOAL_FIRES of them burning at stages
 * 1-3, 180 standing houses, 250 walkers, a dense forest on the free land; shot= frames it like view=river.
 * view=fire (#77): the house of `tier` (default 3; red=1 for the rival's) burns at stage=1|2|3 (ignition, engulfed,
 * ruin; default 2), p=0..1 progress through the stage (default 0.5), cycle=1 plays ignition -> engulfed -> ruin in a
 * loop (PREVIEW_FIRE_TICKS), fires=all sets every house of the framed village on fire at mixed stages (perf check).
 * view=tsunami (#44): a Tsunami from the sim's predictor (`predictTsunami`) aimed at tx,tz (default the blue village's
 * west coast) frozen tt ticks after the cast (fractions allowed; default 12 ticks before landfall; 70 = landfall), or tt=loop to play it;
 * houses and walkers on tiles the wave has reached are gone, as in the sim. With scale=endgoal (perf), tx,tz default
 * to the east coast below the red village (51.5,43.5: ~60 lowland tiles flooded). terrace=1 terraces the south coast
 * (levels 0 1 1 2 2 1 1 2 2 3 inland) and aims there (22.5,60.5), so the flood crosses steps and cascades.
 */
export interface PreviewOptions {
  /** Called every frame after `view.update` (previewMain.ts wires the fire audio here). */
  onFrame?(view: ReturnType<typeof createWorldView>): void;
}

export function startPreview(container: HTMLElement, opts: PreviewOptions = {}): () => void {
  const view = createWorldView(container);
  const qs = new URLSearchParams(location.search);
  // view=river: hand-authored freshwater test world (great river, falls, lake, pond, delta), no villages.
  const riverView = qs.get('view') === 'river' && !ENDGOAL;
  const fixture = ENDGOAL_FIXTURE ?? (riverView ? createRiverFixture() : null);
  const terrain: Terrain = fixture ? fixture.terrain : new FakeTerrain();
  const world: WorldState = {
    tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
    stances: ['settle', 'settle'], banners: [null, null], winner: null,
  };
  if (fixture) world.ecology = fixture.ecology;
  if (!riverView) PREVIEW_HOUSES.forEach((s, i) => world.houses.push({ id: i * 4, tribe: s.tribe, x: s.x + 0.5, z: s.z + 0.5, level: s.level }));
  // Walkers commute between pairs of houses of their own village (?walkers=N, default 80; perf=1 gives 240,
  // scale=endgoal 250).
  const walkerN = riverView ? 0 : qs.has('walkers') ? Number(qs.get('walkers')) : ENDGOAL ? ENDGOAL_WALKERS : PERF ? 240 : 80;
  const routes: [PreviewHouse, PreviewHouse][] = [];
  const byVillage: PreviewHouse[][] = [];
  for (const h of PREVIEW_HOUSES) (byVillage[h.village] ??= []).push(h);
  for (let i = 0; i < walkerN && PREVIEW_HOUSES.length; i++) {
    const a = PREVIEW_HOUSES[i % PREVIEW_HOUSES.length]!;
    const g = byVillage[a.village]!;
    const b = g[(i * 7 + 3) % g.length]!;
    routes.push([a, b]);
    world.walkers.push({ id: 100 + i, tribe: a.tribe, x: a.x + 0.5, z: a.z + 0.5, strength: 1 + (i % 5) });
  }
  // A 3x3 swamp patch (south-west on the island, on free lowland east of the red village in the end-goal preset).
  const [swx, swz] = ENDGOAL ? [48, 49] : TERRACE_FIX ? [40, 57] : [27, 54];
  if (!riverView) for (let dz = 0; dz < 3; dz++) for (let dx = 0; dx < 3; dx++) if (dx + dz < 4) world.swamps.push({ x: swx + dx, z: swz + dz, tribe: 1 });
  // scale=endgoal: ENDGOAL_FIRES houses spread over both villages burn at stages 1, 2, 3 (halfway through each).
  if (ENDGOAL && qs.get('view') !== 'fire') {
    const burn = new Set<number>();
    const fires: Fire[] = [];
    for (const { index, stage } of pickFires(world.houses.length, ENDGOAL_FIRES)) {
      const h = world.houses[index]!;
      const len = PREVIEW_FIRE_TICKS[stage];
      burn.add(index);
      fires.push({ id: h.id, tribe: h.tribe, x: h.x, z: h.z, level: h.level, stage, stageTicks: len, ticksLeft: Math.max(1, Math.round(len / 2)) });
    }
    world.houses = world.houses.filter((_, i) => !burn.has(i));
    world.fires = fires;
  }
  // view=fire: turn the framed house (or with fires=all every house of its village) into fires.
  const fireView = qs.get('view') === 'fire';
  const fireCycle = fireView && qs.get('cycle') === '1';
  if (fireView) {
    const tierQ = Number(qs.get('tier') ?? 3) || 3;
    const tribeQ: TribeId = qs.get('red') === '1' ? 1 : 0;
    const stageQ = Math.min(3, Math.max(1, Number(qs.get('stage') ?? 2) || 2)) as FireStage;
    const pQ = Math.min(1, Math.max(0, Number(qs.get('p') ?? 0.5)));
    const all = qs.get('fires') === 'all';
    const fires: Fire[] = [];
    world.houses = world.houses.filter((h) => {
      const framed = h.tribe === tribeQ && h.level === tierQ && !fires.some((f) => f.level === tierQ);
      if (!framed && !(all && h.tribe === tribeQ)) return true;
      const stage = (all && !framed ? 1 + (h.id % 3) : stageQ) as FireStage;
      const len = PREVIEW_FIRE_TICKS[stage];
      fires.push({ id: h.id, tribe: h.tribe, x: h.x, z: h.z, level: h.level, stage, stageTicks: len, ticksLeft: Math.max(1, Math.round(len * (1 - pQ))) });
      return false;
    });
    world.fires = fires;
  }

  // view=tsunami: one wave built like castTsunami (castTick 0), frozen or looped by `tt`.
  const tsuView = qs.get('view') === 'tsunami';
  let tsuWave: Tsunami | null = null;
  const tsuHouses: House[] = world.houses.slice();
  const tsuWalkers: Walker[] = world.walkers.slice();
  const ttQ = qs.get('tt') ?? String(Math.max(0, PACING.tsunamiTravelTicks - 12));
  if (tsuView) {
    const [dx, dz] = ENDGOAL ? [51.5, 43.5] : TERRACE_FIX ? [22.5, 60.5] : [4.5, 16.5];
    let tx = Number(qs.get('tx') ?? dx), tz = Number(qs.get('tz') ?? dz);
    let plan = predictTsunami(world, tx, tz);
    // No coast in reach of the target: take the nearest target (rings of 1..16 tiles, fixed order) that has one.
    for (let r = 1; !plan && r <= 16; r++) {
      for (let a = 0; !plan && a < 8 * r; a++) {
        const ang = (a / (8 * r)) * Math.PI * 2;
        const x = Math.floor(tx + Math.cos(ang) * r) + 0.5, z = Math.floor(tz + Math.sin(ang) * r) + 0.5;
        plan = predictTsunami(world, x, z);
        if (plan) { tx = x; tz = z; }
      }
    }
    if (plan) {
      const landfallTick = PACING.tsunamiTravelTicks;
      const tiles = plan.tiles.map((c) => ({ ...c, tick: landfallTick + Math.round(c.d * PACING.tsunamiTicksPerTile) }));
      tiles.sort((a, b) => a.tick - b.tick || a.d - b.d || a.z - b.z || a.x - b.x);
      const endTick = tiles[tiles.length - 1]!.tick;
      tsuWave = {
        id: 9001, tribe: 1, x: tx, z: tz, originX: plan.originX, originZ: plan.originZ, dirX: plan.dirX, dirZ: plan.dirZ,
        castTick: 0, landfallTick, endTick, recedeTick: endTick + PACING.tsunamiRecedeTicks, phase: 'incoming',
        tiles, next: 0, hitWalkers: [], killed: [0, 0], housesDestroyed: [0, 0],
      };
    } else console.warn(`[preview] view=tsunami: no wave for target ${tx},${tz}`);
  }
  const tsuHitTick = new Map<number, number>();
  if (tsuWave) for (const c of tsuWave.tiles) tsuHitTick.set(c.z * SIZE + c.x, c.tick);
  const tsuHit = (x: number, z: number, tick: number): boolean => (tsuHitTick.get(Math.floor(z) * SIZE + Math.floor(x)) ?? Infinity) <= tick;
  /** Sets world.tick, world.tsunamis, houses and walkers for `tt` ticks after the cast; returns the sub-tick fraction. */
  const applyTsunami = (tt: number): number => {
    const w = tsuWave!;
    const tick = Math.floor(tt);
    world.tick = tick;
    w.phase = tick < w.landfallTick ? 'incoming' : tick < w.endTick ? 'landed' : 'receding';
    world.tsunamis = tick < w.recedeTick ? [w] : [];
    world.houses = tsuHouses.filter((h) => !tsuHit(h.x, h.z, tick));
    world.walkers = tsuWalkers.filter((p) => !tsuHit(p.x, p.z, tick));
    return tt - tick;
  };
  let tsuAlpha = 0;
  if (tsuWave && ttQ !== 'loop') tsuAlpha = applyTsunami(Number(ttQ) || 0);

  let raf = 0;
  let hq = true;
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'q') {
      hq = !hq;
      view.setQuality(hq ? 'high' : 'low');
    }
  };
  window.addEventListener('keydown', onKey);
  const onResize = (): void => view.resize();
  window.addEventListener('resize', onResize);

  // Optional fixed camera for screenshots, e.g. preview.html?angle=0.8&dist=14&height=9&x=18&z=20
  const q = new URLSearchParams(location.search);
  const num = (k: string, d: number): number => (q.has(k) ? Number(q.get(k)) : d);
  const tier = num('tier', fireView ? 3 : 0);
  const focus = tier ? PREVIEW_HOUSES.find((s) => s.level === tier && s.tribe === (q.get('red') === '1' ? 1 : 0)) : undefined;
  const fy = focus ? groundY(terrain, focus.x + 0.5, focus.z + 0.5) : 7;
  // view=village|red: the reference's high three-quarter view over the blue (or red) village.
  const viewName = q.get('view');
  const vo = viewName === 'red' ? villageOrigins(PERF, ENDGOAL)[1] : viewName === 'village' ? villageOrigins(PERF, ENDGOAL)[0] : undefined;
  const vy = vo ? groundY(terrain, vo[0] + 10, vo[1] + 10) : 0;
  // Fire shots pull back and look higher so the smoke column fits.
  const tierDist = fireView ? [0, 4.2, 4.6, 5.4, 6.6, 8.2] : [0, 2.2, 2.6, 3.4, 4.6, 6.2];
  // view=river&shot=wide|falls|lake|meander|delta: framed shots of the freshwater fixture (other params override).
  const RIVER_SHOTS: Record<string, [number, number, number, number, number, number]> = {
    // angle, dist, height, x, z, lookY
    wide: [1.95, 30, 34, 36, 33, 2],
    falls: [2.2, 9, 11.5, 15, 30, 4.5],
    lake: [1.7, 10, 10, 27, 32, 3.5],
    meander: [1.75, 11, 10.5, 39, 36, 2.6],
    delta: [1.95, 11, 9, 54, 33, 0.8],
  };
  const shot = riverView || (ENDGOAL && q.has('shot')) ? RIVER_SHOTS[q.get('shot') ?? 'wide'] ?? RIVER_SHOTS.wide! : undefined;
  // view=tsunami: the default game camera's pitch (~45°), standing inland to the side of the wave's path, looking
  // back out to sea over the target so the swell, the landfall and the run over the village all fit. Framed for the
  // 14-tile band (about 30 tiles of swell with its tapered ends): a little farther back (dist 17, height 18) and
  // looking 2 tiles inland of the target (was 15, 16 and 4 for the 7-tile band).
  const tsuCam = tsuWave
    ? (() => {
      const w = tsuWave, lx = w.x + w.dirX * 2, lz = w.z + w.dirZ * 2;
      return { angle: num('angle', Math.atan2(w.dirZ, w.dirX) + 0.55), dist: num('dist', 17), height: num('height', 18), x: num('x', lx), z: num('z', lz), lookY: num('lookY', 1.2) };
    })()
    : undefined;
  const cam = tsuCam ?? (shot
    ? { angle: num('angle', shot[0]), dist: num('dist', shot[1]), height: num('height', shot[2]), x: num('x', shot[3]), z: num('z', shot[4]), lookY: num('lookY', shot[5]) }
    : vo
    ? { angle: q.has('angle') ? Number(q.get('angle')) : vo[2] ? -1.9 : 1.25, dist: num('dist', 13), height: num('height', vy + 13), x: num('x', vo[0] + 10), z: num('z', vo[1] + 9.5), lookY: num('lookY', vy) }
    : {
      // scale=endgoal holds the camera still (angle 0.8, from the south-east over both villages and the falls) so
      // runs are repeatable; angle=orbit orbits like perf=1.
      angle: q.get('angle') === 'orbit' ? undefined : q.has('angle') ? Number(q.get('angle')) : focus ? 0.5 : ENDGOAL ? 0.8 : undefined,
      dist: num('dist', focus ? tierDist[tier] : 56),
      height: num('height', focus ? fy + tierDist[tier] * 0.8 : 30),
      x: num('x', focus ? focus.x + 0.5 : 32),
      z: num('z', focus ? focus.z + 0.5 : 32),
      lookY: num('lookY', focus ? fy + 0.25 + tier * 0.05 + (fireView ? 0.6 + tier * 0.12 : 0) : 7),
    });
  // Debug: hide=veg,houses,walkers hides layers by mesh name prefix.
  const hide = (q.get('hide') ?? '').split(',').filter(Boolean);
  // Debug probe for screenshot reviews: __probe(u, v) -> what is under normalised screen point (u, v).
  const rc = new THREE.Raycaster();
  Object.assign(window as object, {
    __view: view,
    __world: world,
    __tsunami: () => tsuWave,
    __probe: (u: number, v: number) => {
      rc.setFromCamera(new THREE.Vector2(u * 2 - 1, 1 - v * 2), view.camera);
      const hit = rc.intersectObjects(view.scene.children.filter((o) => o.visible && o.name !== ''), false)[0]
        ?? rc.intersectObject(view.terrainMesh, false)[0];
      return hit ? `${hit.object.name || 'terrain'}@${hit.point.x.toFixed(2)},${hit.point.y.toFixed(2)},${hit.point.z.toFixed(2)}` : 'sky';
    },
    /** Labels a cols x rows grid: object name, entity surface id (aMat) or terrain height band. */
    __labels: (cols: number, rows: number) => {
      const out: string[] = [];
      const targets = view.scene.children.filter((o) => o.visible && o.name !== '');
      for (let j = 0; j < rows; j++) {
        for (let i = 0; i < cols; i++) {
          rc.setFromCamera(new THREE.Vector2(((i + 0.5) / cols) * 2 - 1, 1 - ((j + 0.5) / rows) * 2), view.camera);
          const a = rc.intersectObjects(targets, false)[0];
          const b = rc.intersectObject(view.terrainMesh, false)[0];
          const hit = a && (!b || a.distance < b.distance) ? a : b;
          if (!hit) out.push('sky');
          else if (!hit.object.name) out.push(hit.point.y < 0.2 ? 'water' : `terrain${Math.round(hit.point.y)}`);
          else {
            const m = (hit.object as THREE.Mesh).geometry.getAttribute('aMat');
            out.push(m && hit.face ? `${hit.object.name}:m${m.getX(hit.face.a)}` : hit.object.name);
          }
        }
      }
      return out.join('|');
    },
  });
  // perf=1: expose the perf harness as window.__perf.run(frames, warmup, { maxMs }) -> Promise<PerfReport>
  // (defaults: 120 frames after 20 warmup frames, capped at 15 s; logs a `[perf]` line).
  let probe: ReturnType<typeof createPerfProbe> | null = null;
  let disposed = false;
  // q=low|medium|high|ultra applies a settings preset.
  const qual = q.get('q');
  if (qual && qual in PRESETS) view.applySettings(PRESETS[qual as QualityPreset]);
  // photo=0|1: terrain photo textures off/on (A/B against the procedural layers).
  if (q.has('photo')) view.applySettings({ terrainPhotoTextures: q.get('photo') !== '0' });
  Object.assign(window as object, { __presets: PRESETS });
  // perf=1 freezes the sun (unless sunT is given) so runs are comparable and the shadow cache
  // measures camera motion, not a sun that moves every frame.
  const sunT = q.has('sunT') ? Number(q.get('sunT')) : PERF ? 0 : undefined;
  const t0 = performance.now();
  const loop = (): void => {
    if (disposed) return;
    const t = (performance.now() - t0) / 1000;
    const ts = sunT ?? t;
    // slow sun arc
    const a = 0.5 + 0.35 * Math.sin(ts * 0.15);
    view.sun.position.set(32 + Math.cos(ts * 0.1) * 70, 20 + a * 70, 32 + Math.sin(ts * 0.1) * 70);
    // Walkers move in 100 ms steps like the sim tick; some stand still.
    const tick = Math.floor(t * 10);
    if (fireCycle && world.fires) {
      const total = PREVIEW_FIRE_TICKS[1] + PREVIEW_FIRE_TICKS[2] + PREVIEW_FIRE_TICKS[3];
      let k = tick % total;
      let stage: FireStage = 1;
      while (stage < 3 && k >= PREVIEW_FIRE_TICKS[stage]) { k -= PREVIEW_FIRE_TICKS[stage]; stage = (stage + 1) as FireStage; }
      for (const f of world.fires) { f.stage = stage; f.stageTicks = PREVIEW_FIRE_TICKS[stage]; f.ticksLeft = f.stageTicks - k; }
    }
    if (tsuWave && ttQ === 'loop') tsuAlpha = applyTsunami((t * 10) % (tsuWave.recedeTick + 40));
    const live = tsuWave ? new Set(world.walkers) : null;
    (tsuWave ? tsuWalkers : world.walkers).forEach((w, i) => {
      if (live && !live.has(w)) return;
      const [a, b] = routes[i];
      // Ping-pong along the route at ~0.6 tiles/s, offset sideways so walkers do not stack.
      const ax = a.x + 0.5 + 0.9, az = a.z + 0.5 + 0.9, bx = b.x + 0.5 + 0.9, bz = b.z + 0.5 + 0.9;
      const len = Math.max(0.5, Math.hypot(bx - ax, bz - az));
      const u = ((tick * 0.06 + i * 3.7) / len) % 2;
      const f = u < 1 ? u : 2 - u;
      const side = ((i % 5) - 2) * 0.12;
      w.x = ax + (bx - ax) * f - ((bz - az) / len) * side;
      w.z = az + (bz - az) * f + ((bx - ax) / len) * side;
    });
    // orbiting camera
    const ca = cam.angle ?? t * 0.08;
    const cx = cam.x + Math.cos(ca) * cam.dist, cz = cam.z + Math.sin(ca) * cam.dist;
    view.camera.position.set(cx, Math.max(cam.height, groundY(terrain, cx, cz) + 0.8), cz);
    view.camera.lookAt(cam.x, cam.lookY, cam.z);
    const upd = (): void => {
      view.update(world, undefined, tsuAlpha);
      opts.onFrame?.(view);
      if (hide.length) view.scene.traverse((o) => { if (hide.some((h) => o.name.startsWith(h))) o.visible = false; });
    };
    if (probe) probe.frame(upd, () => view.render());
    else {
      upd();
      view.render();
    }
    raf = requestAnimationFrame(loop);
  };
  void view.ready.then(() => {
    if (disposed) return;
    if (PERF) {
      probe = createPerfProbe(view.renderer, view.scene, view.camera);
      Object.assign(window as object, { __perf: probe });
    }
    // view=tsunami with a frozen tt: show the layer the cast first (tick 0, every house standing), as the game does,
    // so it records the houses on the wave's tiles and draws their wreckage at tt.
    if (tsuWave && ttQ !== 'loop') {
      applyTsunami(0);
      view.update(world, undefined, 0);
      tsuAlpha = applyTsunami(Number(ttQ) || 0);
    }
    loop();
  });
  return () => {
    disposed = true;
    cancelAnimationFrame(raf);
    probe?.dispose();
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('resize', onResize);
    view.dispose();
  };
}
