// Tsunami wave visual (#44): timeline logic (phases, arrival from the sim's tile ticks, front position, dry tiles stay
// dry) and the pooled render layer (hidden when idle, a few draws while active, slot reuse, overlayMRT, vertex budget).
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  ARRIVAL_LEAD, COLLAPSE_TICKS, CREST_HALF_W, CREST_HEIGHT, FRONT_JITTER, GRID_BACK, GRID_DU, GRID_DV, GRID_HALF_W, GRID_NV,
  CREST_BOW, LINGER_TICKS, MAX_FALLS, OUTLINE_SHRINK, OUTLINE_SPILL, SAMPLE_N, WAVE_APPROACH_TICKS, buildWaveField, createWaveField,
  crestHeightAt, crestLag, crestTaper, fallAxis, fallHash, fallNoise, fallStrength, fxPhase, outlineEdge, sampleWater, valueNoise, waveClock, waveStartTick, type TsunamiFxSource, WRECK_STRAND, wreckBudget, wreckPieces, COLLAPSE_HOLD, CREST_END_W, type WaveClock, type WaveField,
} from '../src/render/tsunamiFxLogic';
import { createTsunamiLayer, MAX_WRECK } from '../src/render/tsunamiFx';
import { PACING } from '../src/sim/pacing';
import { groundY } from '../src/render/terrainMesh';
import { countVertexBuffers, WEBGPU_MAX_VERTEX_BUFFERS } from '../src/render/propsKit';
import { fakeTerrain } from './helpers/fakeTerrain';

// Sea for x < 4 (height 0), land at level 1 from x = 4 (tile 4 is the first land tile).
const SIZE = 24;
const terrain = fakeTerrain(SIZE, (x) => (x <= 4 ? 0 : 1));
/** Bilinear over the vertex heights, like worldView's groundY. */
const ground = (x: number, z: number) => {
  const v = SIZE + 1, x0 = Math.min(SIZE - 1, Math.max(0, Math.floor(x))), z0 = Math.min(SIZE - 1, Math.max(0, Math.floor(z)));
  const ax = Math.min(1, Math.max(0, x - x0)), az = Math.min(1, Math.max(0, z - z0));
  const h = (a: number, b: number) => terrain.heights[(z0 + b) * v + x0 + a]!;
  return (h(0, 0) * (1 - ax) + h(1, 0) * ax) * (1 - az) + (h(0, 1) * (1 - ax) + h(1, 1) * ax) * az;
};

/** A wave running +x onto tiles x = 4..9, z = 6..10 (d = x - 4), like the sim lays it out. */
function wave(id = 1, castTick = 0): TsunamiFxSource {
  const landfallTick = castTick + 30;
  const tiles: TsunamiFxSource['tiles'][number][] = [];
  for (let d = 0; d <= 5; d++) for (let z = 6; z <= 10; z++) tiles.push({ x: 4 + d, z, d, tick: landfallTick + d * 3 });
  const endTick = landfallTick + 15;
  return {
    id, x: 6.5, z: 8.5, originX: -2.5, originZ: 8.5, dirX: 1, dirZ: 0, castTick, landfallTick, endTick,
    recedeTick: endTick + 40, tiles,
  };
}

function field(w: TsunamiFxSource): WaveField {
  const f = createWaveField();
  buildWaveField(w, terrain, ground, f, new Float32Array(SIZE * SIZE), new Float32Array(SIZE * SIZE));
  return f;
}

/** Grid vertex index nearest world (x, z). */
function vertexAt(f: WaveField, x: number, z: number): number {
  const fr = f.frame;
  const u = (x - fr.ox) * fr.dx + (z - fr.oz) * fr.dz;
  const v = (x - fr.ox) * fr.px + (z - fr.oz) * fr.pz;
  const i = Math.round((u + GRID_BACK) / GRID_DU), j = Math.round((v + GRID_HALF_W) / GRID_DV);
  return i * GRID_NV + j;
}

const out = new Float32Array(SAMPLE_N);
function waterAt(w: TsunamiFxSource, f: WaveField, x: number, z: number, now: number): Float32Array {
  const k = vertexAt(f, x, z);
  const c = waveClock(w, now, f.frame.dMax, {} as WaveClock);
  sampleWater(c, f.arrival[k]!, f.d[k]!, f.cover[k]!, f.sea[k] === 1, f.taper[k]!, f.ground[k]!, out);
  return out;
}

describe('tsunami visual timeline', () => {
  it('phases follow the sim ticks, then linger while the wet ground fades', () => {
    const w = wave();
    expect(fxPhase(w, 0)).toBe('incoming');
    expect(fxPhase(w, 29.9)).toBe('incoming');
    expect(fxPhase(w, 30)).toBe('landed');
    expect(fxPhase(w, w.endTick)).toBe('receding');
    expect(fxPhase(w, w.recedeTick)).toBe('linger');
    expect(fxPhase(w, w.recedeTick + LINGER_TICKS)).toBe('done');
  });

  it('land arrival at a tile centre is the sim tile tick minus the lead', () => {
    const w = wave();
    const f = field(w);
    for (const t of w.tiles) {
      const k = vertexAt(f, t.x + 0.5, t.z + 0.5);
      expect(f.arrival[k]).toBeCloseTo(t.tick - ARRIVAL_LEAD, 5);
      expect(f.cover[k]).toBeGreaterThan(0.75); // the noisy outline never dries a hit tile's centre
      expect(f.sea[k]).toBe(0);
    }
  });

  it('the sea crest leaves the origin at the cast tick and reaches the coast at landfall', () => {
    const w = wave();
    const f = field(w);
    expect(f.arrival[vertexAt(f, w.originX, w.originZ)]).toBeCloseTo(w.castTick, 3);
    // uCoast sits half a tile before the first land tile centres: the coastline at x = 4.
    const coast = f.arrival[vertexAt(f, 4, 8.5)]!;
    expect(coast).toBeGreaterThan(w.landfallTick - 2);
    expect(coast).toBeLessThanOrEqual(w.landfallTick);
    const mid = f.arrival[vertexAt(f, (w.originX + 4) / 2, 8.5)]!;
    expect(mid).toBeGreaterThan(w.castTick + 10);
    expect(mid).toBeLessThan(w.landfallTick - 10);
  });

  it('the front is over a tile when the sim hits it, and not yet over the tiles ahead', () => {
    const w = wave();
    const f = field(w);
    const t = w.tiles.find((q) => q.d === 3 && q.z === 8)!;
    expect(waterAt(w, f, t.x + 0.5, t.z + 0.5, t.tick)[0]).toBeGreaterThan(0.05);
    expect(waterAt(w, f, t.x + 2.5, t.z + 0.5, t.tick)[0]).toBe(0);
    // Drawn ARRIVAL_LEAD ticks early (the water is already running inland at landfall), but never earlier.
    expect(waterAt(w, f, t.x + 0.5, t.z + 0.5, t.tick - ARRIVAL_LEAD - 0.6)[0]).toBe(0);
    // Lead plus the fingered front stay within about one tile (the sim hits a tile every 3 ticks).
    expect(ARRIVAL_LEAD + FRONT_JITTER).toBeLessThanOrEqual(3);
  });

  it('dry land outside the plan never gets water', () => {
    const w = wave();
    const f = field(w);
    // Beyond the reach (x = 12) and beside the band (z = 12) are land the sim does not hit.
    for (const [x, z] of [[12.5, 8.5], [6.5, 12.6], [6.5, 4.4]] as const) {
      const k = vertexAt(f, x, z);
      expect(f.cover[k], `${x},${z}`).toBe(0);
      for (const now of [30, 40, 50, 70]) {
        const s = waterAt(w, f, x, z, now);
        expect(s[0], `${x},${z}@${now}`).toBe(0);
        expect(s[3]).toBe(0);
      }
    }
  });

  it('the shore beside the band takes no water from the sea tiles next to it (no curtain up a cliff face)', () => {
    const w = wave();
    const f = field(w);
    // x = 4.3 is land (the ground rises from x = 4), its nearest tile centres are sea tile 3 and dry land tile 4.
    for (const z of [4.4, 11.6, 12.6]) {
      const k = vertexAt(f, 4.3, z);
      expect(f.sea[k], `sea ${z}`).toBe(0);
      expect(f.cover[k], `cover ${z}`).toBe(0);
    }
    // The same shore inside the band is flooded.
    expect(f.cover[vertexAt(f, 4.3, 8.5)]).toBeGreaterThan(0.4);
  });

  it('drains: the land is empty near the end of the recede, wet ground fades during the linger', () => {
    const w = wave();
    const f = field(w);
    const x = 6.5, z = 8.5;
    expect(waterAt(w, f, x, z, w.endTick)[0]).toBeGreaterThan(0.05);
    expect(waterAt(w, f, x, z, w.recedeTick)[0]).toBeLessThan(0.01);
    expect(waterAt(w, f, x, z, w.recedeTick)[3]).toBeGreaterThan(0);
    expect(waterAt(w, f, x, z, w.recedeTick + LINGER_TICKS)[3]).toBe(0);
  });
});

describe('tsunami wave shape (pass 1)', () => {
  it('the crest grows as it approaches, peaks several house heights tall near landfall, then collapses', () => {
    const w = wave();
    const c = (t: number) => waveClock(w, t, 5, {} as WaveClock).crest;
    let prev = -1;
    for (let t = 0; t <= 29; t++) { expect(c(t)).toBeGreaterThanOrEqual(prev); prev = c(t); }
    expect(c(0)).toBeLessThan(0.35 * CREST_HEIGHT);
    expect(c(29)).toBeGreaterThan(0.9 * CREST_HEIGHT);
    expect(CREST_HEIGHT).toBeGreaterThan(3 * 1.2); // a cottage is ~1.2 tall
    expect(c(w.landfallTick + COLLAPSE_TICKS)).toBe(0);
    expect(c(w.landfallTick + 3)).toBeGreaterThan(0.2 * CREST_HEIGHT); // still behind the landfall plume
    for (const t of [0, 7.5, 20, 29.5, 31, 33]) expect(crestHeightAt(w, t)).toBeCloseTo(c(t), 6);
  });

  it('curls and breaks toward the coast, and its speed carries it to the coast at landfall', () => {
    const w = wave();
    const a = waveClock(w, 2, 5, {} as WaveClock), b = waveClock(w, 29, 5, {} as WaveClock);
    expect(b.curl).toBeGreaterThan(a.curl);
    expect(a.breaking).toBe(0);
    expect(b.breaking).toBeGreaterThanOrEqual(0.5);
    expect(waveClock(w, 31, 5, {} as WaveClock).breaking).toBe(1);
    expect(waveClock(w, 10, 5, {} as WaveClock, 9).speed).toBeCloseTo(9 / 30, 6);
  });

  it('the crest is full height across its core and tapers to a point before the grid side (no blunt ends)', () => {
    for (let v = 0; v <= CREST_HALF_W; v += 0.2) expect(crestTaper(v)).toBeGreaterThan(0.7);
    for (const v of [GRID_HALF_W, -GRID_HALF_W, GRID_HALF_W - 0.75, -(GRID_HALF_W - 0.75)]) expect(crestTaper(v)).toBe(0);
    // The last tiles before the end thin smoothly: each step outward from the core is lower than the core's floor.
    const mid = (CREST_HALF_W + GRID_HALF_W - 0.75) / 2;
    expect(crestTaper(mid)).toBeLessThan(0.7);
    expect(crestTaper(GRID_HALF_W - 1.2)).toBeLessThan(crestTaper(mid));
  });

  it('the crest line bows: its ends lag the centre by up to CREST_BOW ticks, symmetric and growing outward', () => {
    expect(crestLag(0)).toBe(0);
    expect(crestLag(GRID_HALF_W)).toBeCloseTo(CREST_BOW, 6);
    expect(crestLag(GRID_HALF_W + 5)).toBeCloseTo(CREST_BOW, 6);
    let prev = -1;
    for (let v = 0; v <= GRID_HALF_W; v += 0.5) {
      expect(crestLag(v)).toBeCloseTo(crestLag(-v), 9);
      expect(crestLag(v)).toBeGreaterThan(prev);
      prev = crestLag(v);
    }
  });

  it('the flood outline wobbles but stays within OUTLINE_SHRINK inside / OUTLINE_SPILL outside the hit tiles', () => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 2000; i++) {
      const x = (i * 0.731) % 40, z = (i * 1.379) % 40, box = ((i * 0.173) % 4) - 2;
      const e = outlineEdge(x, z, box, (i % 7) * 0.3, (i % 5) * 0.3);
      expect(e).toBeGreaterThanOrEqual(box - OUTLINE_SHRINK - 1e-9);
      expect(e).toBeLessThanOrEqual(Math.max(0.3, box + OUTLINE_SPILL) + 1e-9);
      if (box >= 0.5) expect(e).toBeGreaterThanOrEqual(0.15 - 1e-9); // tile centres stay inside
      lo = Math.min(lo, e - box); hi = Math.max(hi, e - box);
    }
    expect(hi - lo).toBeGreaterThan(1); // irregular: the noise moves the edge by more than a tile overall
  });

  it('no land water more than OUTLINE_SPILL tiles from a tile the sim hits', () => {
    const w = wave();
    const f = field(w);
    const fr = f.frame;
    for (let i = 0; i < fr.nu; i++) for (let j = 0; j < GRID_NV; j++) {
      const k = i * GRID_NV + j;
      if (f.sea[k] === 1 || f.cover[k]! < 0.05) continue;
      const u = i * GRID_DU - GRID_BACK, v = j * GRID_DV - GRID_HALF_W;
      const x = fr.ox + fr.dx * u + fr.px * v, z = fr.oz + fr.dz * u + fr.pz * v;
      let dMin = Infinity;
      for (const t of w.tiles) dMin = Math.min(dMin, Math.hypot(Math.max(t.x - x, 0, x - t.x - 1), Math.max(t.z - z, 0, z - t.z - 1)));
      expect(dMin).toBeLessThanOrEqual(OUTLINE_SPILL + 0.05);
    }
  });

  it('samples SAMPLE_N values, and the swell at sea rides the bowed sea timeline (seaArr), not the land arrival', () => {
    expect(SAMPLE_N).toBe(9);
    const w = wave();
    const c = waveClock(w, 20, 5, {} as WaveClock);
    const a = new Float32Array(SAMPLE_N), b = new Float32Array(SAMPLE_N);
    sampleWater(c, 25, 0, 1, true, 1, -1, a, 1, 0, 2, 20.5);
    sampleWater(c, 25, 0, 1, true, 1, -1, b, 1, 0, 2, 40);
    expect(a[0]).toBeGreaterThan(b[0]! + 0.5); // crest (seaArr just passed) vs a swell still far off
  });

  it('the swell does not ride onto dry land ahead of the front (no fins standing in the grass)', () => {
    const w = wave();
    const c = waveClock(w, 27, 5, {} as WaveClock);
    const out = new Float32Array(SAMPLE_N);
    // Land vertex whose front arrives 2 ticks from now, while the crest at sea is right in front of it.
    sampleWater(c, 29, 0, 1, false, 1, 0.5, out, 1, 0, 2, 27.2);
    expect(out[0]).toBe(0);
    expect(out[1]).toBe(0);
  });

  it('value noise is deterministic, in [0, 1) and continuous', () => {
    for (let i = 0; i < 50; i++) {
      const x = i * 0.37, z = i * 0.91;
      const n = valueNoise(x, z, 7);
      expect(n).toBe(valueNoise(x, z, 7));
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThan(1);
      expect(Math.abs(valueNoise(x + 1e-3, z, 7) - n)).toBeLessThan(0.01);
    }
  });

  it('the fingered front only ever runs early: land jitter is within [0, FRONT_JITTER] ticks and zero at sea', () => {
    const w = wave();
    const f = field(w);
    for (let k = 0; k < f.frame.nu * GRID_NV; k++) {
      expect(f.jit[k]).toBeGreaterThanOrEqual(0);
      expect(f.jit[k]).toBeLessThanOrEqual(1);
      if (f.sea[k] === 1) expect(f.jit[k]).toBe(0);
    }
    expect(FRONT_JITTER).toBeGreaterThan(0);
    expect(FRONT_JITTER).toBeLessThan(ARRIVAL_LEAD + 3); // a tile is hit every 3 ticks: never more than ~one tile early
  });

  it('records cascade points where the flood pours down a terrace step inside the band, and none on flat land', () => {
    // Land at level 2 for x = 6..8, level 1 from x = 10: the flood runs +x and pours down the step at x = 9.
    const terr = fakeTerrain(SIZE, (x) => (x <= 4 ? 0 : x <= 5 ? 1 : x <= 8 ? 2 : 1));
    // The real terraced surface (cliff faces between levels), as the game passes it in.
    const gnd = (x: number, z: number) => groundY(terr, x, z);
    const w = wave();
    const f = createWaveField();
    buildWaveField(w, terr, gnd, f, new Float32Array(SIZE * SIZE), new Float32Array(SIZE * SIZE));
    expect(f.nFalls).toBeLessThanOrEqual(MAX_FALLS);
    let onStep = 0;
    for (let n = 0; n < f.nFalls; n++) {
      const x = f.falls[n * 4]!, z = f.falls[n * 4 + 1]!;
      expect(f.falls[n * 4 + 2]).toBeGreaterThanOrEqual(0.45);
      // Only on a level change between wet vertices (the coast, the 1->2 step at x = 6, the 2->1 step at x = 9).
      const atCoast = x < 6.6, atStep = x > 7.9 && x < 10.1;
      expect(atCoast || atStep, `fall at ${x}`).toBe(true);
      if (atStep) onStep++;
      expect(z).toBeGreaterThan(5.5);
      expect(z).toBeLessThan(11.5);
    }
    expect(onStep).toBeGreaterThan(0);
    // The flat-land fixture has no terrace inside the band: no cascade inland of the coast lip.
    const flat = field(w);
    for (let n = 0; n < flat.nFalls; n++) expect(flat.falls[n * 4]!).toBeLessThan(5.1);
  });
});

describe('tsunami render layer', () => {
  const cam = new THREE.PerspectiveCamera();
  cam.position.set(6, 16, 24);
  cam.lookAt(6, 0, 8);
  cam.updateMatrixWorld();
  const BUDGET = WEBGPU_MAX_VERTEX_BUFFERS - 1;

  it('is hidden and free when idle', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    fx.update(undefined, 100, 0, terrain, ground, cam, false);
    fx.update([], 101, 0.5, terrain, ground, cam, false);
    expect(fx.stats()).toEqual({ waves: 0, spray: 0, wreck: 0, draws: 0 });
    scene.traverse((o) => { if ((o as THREE.Mesh).isMesh) expect(o.visible, o.name).toBe(false); });
    fx.dispose();
  });

  it('draws an active wave in two calls, with overlayMRT node materials within the vertex-buffer budget', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    fx.update([wave()], 24, 0.5, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(1);
    expect(fx.stats().spray).toBeGreaterThan(0);
    expect(fx.stats().draws).toBe(2);
    for (const name of ['vfx-tsunami-0', 'vfx-tsunami-spray']) {
      const m = scene.getObjectByName(name) as THREE.Mesh;
      expect(m, name).toBeDefined();
      expect(m.visible, name).toBe(true);
      const mat = m.material as unknown as { isNodeMaterial: boolean; mrtNode: unknown };
      expect(mat.isNodeMaterial, name).toBe(true);
      expect(mat.mrtNode, name).toBeTruthy();
      expect(countVertexBuffers(m), name).toBeLessThanOrEqual(BUDGET);
    }
    fx.dispose();
  });

  it('keeps a wave in its slot after the sim drops it, then hides once the linger is over', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    const w = wave();
    fx.update([w], 40, 0, terrain, ground, cam, false);
    const sheet = scene.getObjectByName('vfx-tsunami-0')!;
    // The sim removes the wave at recedeTick; the wet ground lingers.
    fx.update([], w.recedeTick + 5, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(1);
    expect(sheet.visible).toBe(true);
    fx.update([], w.recedeTick + LINGER_TICKS + 1, 0, terrain, ground, cam, false);
    expect(fx.stats()).toEqual({ waves: 0, spray: 0, wreck: 0, draws: 0 });
    expect(sheet.visible).toBe(false);
    fx.dispose();
  });

  it('reuses slots: the same wave keeps its slot, a fourth wave steals the oldest without thrashing on later frames', () => {
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    const waves = [wave(1, 0), wave(2, 2), wave(3, 4)];
    for (let t = 20; t < 24; t++) fx.update(waves, t, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(3);
    const four = [...waves, wave(4, 6)];
    fx.update(four, 24, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(3);
    // Subsequent frames with the same 4 waves must NOT steal slots back and forth (which would rebuild WaveField every frame).
    let groundCalls = 0;
    const trackedGround = (x: number, z: number) => { groundCalls++; return ground(x, z); };
    for (let t = 25; t < 28; t++) fx.update(four, t, 0, terrain, trackedGround, cam, false);
    expect(groundCalls).toBeLessThan(1000); // one buildWaveField alone samples >5,000 vertices
    const visible = [0, 1, 2].filter((i) => scene.getObjectByName(`vfx-tsunami-${i}`)!.visible).length;
    expect(visible).toBe(3);
    expect(scene.getObjectByName('vfx-tsunami-3')).toBeUndefined();
    fx.dispose();
  });

  it('with a longer warning delay (tsunamiTravelTicks = 70), stays hidden during the warning lead and rises over the final WAVE_APPROACH_TICKS', () => {
    const landfallTick = PACING.tsunamiTravelTicks;
    const w: TsunamiFxSource = {
      ...wave(9, 0),
      landfallTick,
      endTick: landfallTick + 15,
      recedeTick: landfallTick + 55,
      tiles: wave(9, 0).tiles.map((t) => ({ ...t, tick: landfallTick + t.d * 3 })),
    };
    expect(waveStartTick(w)).toBe(landfallTick - WAVE_APPROACH_TICKS);
    expect(crestHeightAt(w, 0)).toBe(0);
    expect(crestHeightAt(w, waveStartTick(w) - 1)).toBe(0);
    expect(crestHeightAt(w, landfallTick - 1)).toBeGreaterThan(0.9 * CREST_HEIGHT);
    const scene = new THREE.Scene();
    const fx = createTsunamiLayer(scene);
    // Warning window: wave is slotted, sea stays calm (0 draws).
    fx.update([w], 10, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(0);
    // Approach window: wave rises and draws.
    fx.update([w], landfallTick - 10, 0, terrain, ground, cam, false);
    expect(fx.stats().waves).toBe(1);
    fx.dispose();
  });

  it('is deterministic for a frozen tick: the same spray count each frame', () => {
    const fx = createTsunamiLayer(new THREE.Scene());
    fx.update([wave()], 31, 0.25, terrain, ground, cam, false);
    const a = fx.stats().spray;
    fx.update([wave()], 31, 0.25, terrain, ground, cam, false);
    expect(fx.stats().spray).toBe(a);
    fx.dispose();
  });
});

describe('cascade fall noise', () => {
  it('stays in [0, 1] and is deterministic', () => {
    for (let i = 0; i < 400; i++) {
      const x = (i * 0.37) % 96, z = (i * 1.13) % 96;
      const n = fallNoise(x, z);
      expect(n).toBeGreaterThanOrEqual(0);
      expect(n).toBeLessThanOrEqual(1);
      expect(fallNoise(x, z)).toBe(n);
      expect(fallStrength(n)).toBeGreaterThanOrEqual(0);
      expect(fallStrength(n)).toBeLessThanOrEqual(1);
    }
    expect(fallHash(-3, 5)).toBeGreaterThanOrEqual(0);
  });

  it('runs along the lip with a fixed sign, so the falls stay put when the flow reverses', () => {
    const a = fallAxis(0.6, 0.8, { x: 0, z: 0 });
    const b = fallAxis(-0.6, -0.8, { x: 0, z: 0 });
    expect(a.x).toBeCloseTo(b.x, 12);
    expect(a.z).toBeCloseTo(b.z, 12);
    expect(a.x * 0.6 + a.z * 0.8).toBeCloseTo(0, 12); // across the flow
    // Constant along the flow: moving down the face does not change which fall you are in.
    expect(fallNoise(3 + 0.6 * 5, 7 + 0.8 * 5, a.x, a.z)).toBeCloseTo(fallNoise(3, 7, a.x, a.z), 10);
  });

  it('breaks a straight terrace lip into a few separate falls with gaps between', () => {
    // Count the runs of fall (strength > 0.5) along 8-tile lips at many positions; most should hold 2-4 falls.
    let ok = 0, total = 0;
    for (let z = 0.5; z < 64; z += 1.7) {
      for (let x0 = 0; x0 < 64; x0 += 8) {
        let runs = 0, inFall = false, gaps = 0;
        for (let k = 0; k <= 64; k++) {
          const on = fallStrength(fallNoise(x0 + k / 8, z)) > 0.5;
          if (on && !inFall) runs++;
          if (!on) gaps++;
          inFall = on;
        }
        total++;
        if (runs >= 2 && runs <= 4 && gaps > 0) ok++;
      }
    }
    expect(ok / total).toBeGreaterThan(0.6);
  });
});

describe('tsunami wreckage and crest hold (pass 4)', () => {
  it('sheds 10 + 3 x level pieces per house, clamped to the house levels', () => {
    expect(wreckPieces(1)).toBe(13);
    expect(wreckPieces(5)).toBe(25);
    expect(wreckPieces(0)).toBe(13);
    expect(wreckPieces(9)).toBe(25);
    expect(WRECK_STRAND).toBeGreaterThan(0.3);
    expect(WRECK_STRAND).toBeLessThan(0.5);
  });

  it('holds the crest at full height for COLLAPSE_HOLD ticks after landfall, then lowers it', () => {
    const w: TsunamiFxSource = { id: 1, castTick: 0, landfallTick: 30, endTick: 52, recedeTick: 92 } as unknown as TsunamiFxSource;
    expect(COLLAPSE_HOLD).toBeGreaterThan(0);
    expect(crestHeightAt(w, 30 + COLLAPSE_HOLD)).toBeCloseTo(crestHeightAt(w, 30), 5);
    const mid = crestHeightAt(w, 30 + (COLLAPSE_HOLD + COLLAPSE_TICKS) / 2);
    expect(mid).toBeLessThan(crestHeightAt(w, 30));
    expect(mid).toBeGreaterThan(0);
    expect(crestHeightAt(w, 30 + COLLAPSE_TICKS + 0.01)).toBe(0);
  });
});

describe('tsunami width follows the sim band (#44, 14-tile band)', () => {
  it('the crest core is the sim band and the grid adds the tapered ends on a whole number of columns', () => {
    expect(CREST_HALF_W).toBe(PACING.tsunamiHalfWidth);
    expect(GRID_HALF_W).toBeGreaterThanOrEqual(CREST_HALF_W + CREST_END_W - 1e-9);
    expect(GRID_HALF_W).toBeLessThan(CREST_HALF_W + CREST_END_W + GRID_DV);
    expect(Math.abs(GRID_HALF_W / GRID_DV - Math.round(GRID_HALF_W / GRID_DV))).toBeLessThan(1e-6);
    expect(GRID_NV).toBe(Math.round((2 * GRID_HALF_W) / GRID_DV) + 1);
    // Same per-frame vertex budget across the wave as the 7-tile band's grid (97 columns).
    expect(GRID_NV).toBeLessThanOrEqual(97);
    // Full height out to the band's edge tiles, a taper at least as long as the old one (7.75 tiles) past them.
    expect(crestTaper(CREST_HALF_W)).toBeGreaterThan(0.7);
    expect(crestTaper(-CREST_HALF_W)).toBeGreaterThan(0.7);
    expect(GRID_HALF_W - 0.75 - CREST_HALF_W).toBeGreaterThanOrEqual(7.75);
  });

  it('the bow keeps its shape at the wider grid: the lag at a given share of the half width scales with the width', () => {
    // Old grid: 4 ticks at 12 tiles. The bow's depth in tiles grows with the width (a scaled parabola).
    expect(CREST_BOW).toBeCloseTo(4 * GRID_HALF_W / 12, 9);
    expect(crestLag(GRID_HALF_W / 2)).toBeCloseTo(CREST_BOW / 4, 9);
  });

  it('a band-wide wave floods every hit tile across the whole band, and the water stays on the band', () => {
    const hw = PACING.tsunamiHalfWidth;
    const landfallTick = 30, tiles: TsunamiFxSource['tiles'][number][] = [];
    for (let d = 0; d <= 5; d++) for (let z = 0; z < SIZE; z++) if (Math.abs(z + 0.5 - 11.5) <= hw) tiles.push({ x: 4 + d, z, d, tick: landfallTick + d * 3 });
    const w: TsunamiFxSource = {
      id: 7, x: 6.5, z: 11.5, originX: -4.5, originZ: 11.5, dirX: 1, dirZ: 0, castTick: 0, landfallTick,
      endTick: landfallTick + 15, recedeTick: landfallTick + 55, tiles,
    };
    const f = field(w);
    expect(tiles.length).toBe(6 * 15);
    for (const t of tiles) expect(f.cover[vertexAt(f, t.x + 0.5, t.z + 0.5)]!).toBeGreaterThanOrEqual(0.5);
    // Two tiles past the band's edge tiles the land stays dry (OUTLINE_SPILL = 1).
    for (let d = 0; d <= 5; d++) {
      expect(f.cover[vertexAt(f, 4 + d + 0.5, 11.5 + hw + 2)]!).toBe(0);
      expect(f.cover[vertexAt(f, 4 + d + 0.5, 11.5 - hw - 2)]!).toBe(0);
    }
  });

  it('wreckage: full pieces while they fit, an even share (at least 6) over a dense village', () => {
    expect(wreckBudget(5, 0, MAX_WRECK)).toBe(25);
    expect(wreckBudget(5, 10, MAX_WRECK)).toBe(25);
    expect(wreckBudget(1, 48, MAX_WRECK)).toBe(Math.min(13, Math.floor(MAX_WRECK / 48)));
    expect(wreckBudget(5, 48, MAX_WRECK) * 48).toBeLessThanOrEqual(MAX_WRECK);
    expect(wreckBudget(5, 1000, MAX_WRECK)).toBe(6);
    // 20 manors (22 pieces each) shed in full: about twice the old 7-tile band's worst case.
    expect(wreckBudget(4, 20, MAX_WRECK)).toBe(wreckPieces(4));
  });
});
