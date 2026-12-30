// The sim's spatial index must answer exactly like the brute-force scans it replaced.
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import {
  HOUSE_YARD_RADIUS, MAX_HOUSE_LEVEL, MIN_HOUSE_SPACING, PACING, addWalker, houseLevelFor, mulberry32, stepPeople,
  swampAt,
} from '../src/sim';
import {
  beginFlatPass, flatHeight, hasHouse, hasSwamp, houseWithin, indexPeople, nearestPeopleTile, peekIndex, syncIndex,
} from '../src/sim/spatial';
import type { TribeId, WorldState } from '../src/sim';

/** Random world: blocky 1/2/3 plateaus with water patches, random houses (some sharing tiles), swamps, walkers. */
function randomWorld(seed: number): WorldState {
  const rng = mulberry32(seed);
  const size = 16 + Math.floor(rng() * 16);
  const cells: number[] = [];
  for (let i = 0; i < 64; i++) cells.push(Math.floor(rng() * 4)); // 0 = water
  const t = fakeTerrain(size, (x, z) => cells[(Math.floor(x / 4) % 8) * 8 + (Math.floor(z / 4) % 8)]!);
  const w: WorldState = { tick: 0, terrain: t, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null };
  const nh = Math.floor(rng() * 40);
  for (let i = 0; i < nh; i++)
    w.houses.push({ id: 1000 + i, tribe: (i % 2) as TribeId, x: Math.floor(rng() * size) + 0.5, z: Math.floor(rng() * size) + 0.5, level: 1 + Math.floor(rng() * 5) });
  const ns = Math.floor(rng() * 20);
  for (let i = 0; i < ns; i++) w.swamps.push({ x: Math.floor(rng() * size), z: Math.floor(rng() * size), tribe: (i % 2) as TribeId });
  const nw = Math.floor(rng() * 60);
  for (let i = 0; i < nw; i++) addWalker(w, (i % 2) as TribeId, Math.floor(rng() * size), Math.floor(rng() * size), 1 + Math.floor(rng() * 3));
  return w;
}

const bruteHouseAt = (w: WorldState, x: number, z: number) =>
  w.houses.some((h) => Math.floor(h.x) === x && Math.floor(h.z) === z);
const bruteHouseWithin = (w: WorldState, x: number, z: number, r: number) =>
  w.houses.some((h) => Math.max(Math.abs(Math.floor(h.x) - x), Math.abs(Math.floor(h.z) - z)) <= r);

/** The pre-index houseLevelFor, verbatim apart from inlined brute-force lookups. */
function bruteLevel(w: WorldState, tx: number, tz: number): number {
  const t = w.terrain;
  if (!t.isFlat(tx, tz)) return 0;
  const h = t.heightAt(tx, tz);
  let in3 = 0, in5 = 0;
  for (let dz = -2; dz <= 2; dz++)
    for (let dx = -2; dx <= 2; dx++) {
      const x = tx + dx, z = tz + dz;
      const self = dx === 0 && dz === 0;
      if (!t.isFlat(x, z) || t.heightAt(x, z) !== h) continue;
      if (!self && (bruteHouseAt(w, x, z) || swampAt(w, x, z))) continue;
      in5++;
      if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) in3++;
    }
  if (in5 >= PACING.castleFree5x5) return Math.min(5, MAX_HOUSE_LEVEL);
  if (in3 >= PACING.cottageFree3x3 && in5 >= PACING.manorFree5x5) return Math.min(4, MAX_HOUSE_LEVEL);
  if (in3 >= PACING.cottageFree3x3) return 3;
  if (in3 >= PACING.hutFree3x3) return 2;
  return 1;
}

function expectIndexMatches(w: WorldState, label: string, ix = syncIndex(w)): void {
  const s = w.terrain.size;
  beginFlatPass(ix);
  const bad: string[] = [];
  for (let z = -1; z <= s; z++)
    for (let x = -1; x <= s; x++) {
      const at = `${label} tile ${x},${z}`;
      if (hasHouse(ix, x, z) !== bruteHouseAt(w, x, z)) bad.push(`${at} hasHouse`);
      if (hasSwamp(ix, x, z) !== (swampAt(w, x, z) !== undefined)) bad.push(`${at} hasSwamp`);
      if (x < 0 || z < 0 || x >= s || z >= s) continue;
      for (const r of [MIN_HOUSE_SPACING - 1, HOUSE_YARD_RADIUS])
        if (houseWithin(ix, x, z, r) !== bruteHouseWithin(w, x, z, r)) bad.push(`${at} houseWithin(${r})`);
      const fh = flatHeight(w, ix, x, z);
      if (w.terrain.isFlat(x, z) ? fh !== w.terrain.heightAt(x, z) : !Number.isNaN(fh)) bad.push(`${at} flatHeight`);
    }
  // houseLevelFor re-syncs the index, so it runs after the grid checks above.
  for (let z = 0; z < s; z++)
    for (let x = 0; x < s; x++)
      if (houseLevelFor(w, x, z) !== bruteLevel(w, x, z)) bad.push(`${label} tile ${x},${z} houseLevelFor`);
  expect(bad.slice(0, 5)).toEqual([]);
}

describe('spatial index', () => {
  it('matches brute-force queries on random worlds', () => {
    for (let seed = 1; seed <= 25; seed++) expectIndexMatches(randomWorld(seed), `seed ${seed}`);
  });

  it('stays consistent with the world arrays through stepPeople (incremental updates)', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const w = randomWorld(seed);
      const rng = mulberry32(seed);
      for (let i = 0; i < 60; i++) {
        w.tick++;
        stepPeople(w, rng);
        // peekIndex: the grids as stepPeople left them, without a re-sync.
        if (i % 10 === 0) expectIndexMatches(w, `seed ${seed} tick ${w.tick}`, peekIndex(w));
      }
    }
  });

  it('re-syncs after outside code mutates the world arrays', () => {
    const w = randomWorld(3);
    syncIndex(w);
    w.houses.push({ id: 9999, tribe: 0, x: 1.5, z: 1.5, level: 1 });
    w.swamps.splice(0, w.swamps.length, { x: 2, z: 2, tribe: 1 });
    w.houses.splice(0, 3);
    expectIndexMatches(w, 'mutated');
  });
});

describe('people grids (#60)', () => {
  it('nearestPeopleTile finds the same distance as a brute-force scan, walkers before houses, within the leash', () => {
    const rng = mulberry32(77);
    for (let k = 0; k < 60; k++) {
      const size = 24;
      const w: WorldState = {
        tick: 0, terrain: fakeTerrain(size, () => 1), walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
        stances: ['settle', 'settle'], banners: [null, null], winner: null,
      };
      for (let i = 0; i < 12; i++) addWalker(w, (i % 2) as TribeId, Math.floor(rng() * size), Math.floor(rng() * size));
      for (let i = 0; i < 8; i++) w.houses.push({ id: 100 + i, tribe: (i % 2) as TribeId, x: Math.floor(rng() * size) + 0.5, z: Math.floor(rng() * size) + 0.5, level: 1 });
      const ix = peekIndex(w);
      indexPeople(ix, w, () => false);
      const tx = Math.floor(rng() * size), tz = Math.floor(rng() * size);
      const ax = k % 3 === 0 ? -1 : Math.floor(rng() * size), az = Math.floor(rng() * size);
      const leash = 6, maxD = 8;
      const ok = (x: number, z: number) => ax < 0 || Math.abs(x - ax) + Math.abs(z - az) <= leash;
      let bw = Infinity, bh = Infinity;
      for (const o of w.walkers) if (o.tribe === 1) {
        const x = Math.floor(o.x), z = Math.floor(o.z), d = Math.abs(x - tx) + Math.abs(z - tz);
        if (d <= maxD && ok(x, z)) bw = Math.min(bw, d);
      }
      for (const h of w.houses) if (h.tribe === 1) {
        const x = Math.floor(h.x), z = Math.floor(h.z), d = Math.abs(x - tx) + Math.abs(z - tz);
        if (d <= maxD && ok(x, z)) bh = Math.min(bh, d);
      }
      const out = new Int32Array(2);
      const d = nearestPeopleTile(ix, 1, tx, tz, maxD, ax, az, leash, out);
      expect(d).toBe(Math.min(bw, bh));
      if (d < Infinity) {
        expect(Math.abs(out[0]! - tx) + Math.abs(out[1]! - tz)).toBe(d);
        const isWalker = w.walkers.some((o) => o.tribe === 1 && Math.floor(o.x) === out[0] && Math.floor(o.z) === out[1]);
        if (bw <= bh) expect(isWalker).toBe(true); // walkers take priority at equal distance
      }
    }
  });
});
