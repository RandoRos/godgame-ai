import { describe, expect, it } from 'vitest';
import { fakeTerrain, flat } from './helpers/fakeTerrain';
import {
  EARTHQUAKE_RADIUS, MAX_HEIGHT, MIN_HEIGHT, POWER_COST, SCULPT_COST, SWAMP_RADIUS, SWAMP_TILES, WATER_LEVEL,
  addWalker, applyAction, canEditTile, castPower, createTerrain, isEnemyTerritory, isWaterTile, mulberry32, queueAction, tickWorld,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState =>
  ({ tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [], stances: ['settle', 'settle'], banners: [null, null], winner: null });

function stepRuleHolds(t: Terrain): boolean {
  const n = t.size + 1;
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++)
      for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [1, -1]] as const) {
        const nx = x + dx, nz = z + dz;
        if (nx >= n || nz < 0 || nz >= n) continue;
        if (Math.abs(t.heights[z * n + x]! - t.heights[nz * n + nx]!) > 1) return false;
      }
  return true;
}

describe('action queue', () => {
  it('applies queued actions only inside tickWorld and drains the queue', () => {
    const w = mkWorld(flat(8));
    w.mana[0] = 10;
    queueAction(w, { kind: 'raise', tribe: 0, x: 3, z: 3 });
    expect(w.terrain.heights[3 * 9 + 3]).toBe(1);
    expect(w.actions.length).toBe(1);
    tickWorld(w, mulberry32(1));
    expect(w.terrain.heights[3 * 9 + 3]).toBe(2);
    expect(w.mana[0]).toBeCloseTo(10 - SCULPT_COST, 6);
    expect(w.actions.length).toBe(0);
  });

  it('rejects raise/lower when out of mana or inside enemy territory (#33, #34)', () => {
    const w = mkWorld(flat(16));
    const rng = mulberry32(1);
    // Out of mana: blocked.
    expect(canEditTile(w, 0, 3, 3)).toEqual({ ok: false, reason: 'mana' });
    expect(applyAction(w, { kind: 'raise', tribe: 0, x: 3, z: 3 }, rng)).toBe(false);
    expect(w.terrain.heights[3 * 17 + 3]).toBe(1);

    // Give mana and place an enemy house at (10, 10).
    w.mana[0] = 10;
    w.houses.push({ id: 1, tribe: 1, x: 10.5, z: 10.5, level: 2 });
    expect(isEnemyTerritory(w, 0, 10, 10)).toBe(true);
    expect(isEnemyTerritory(w, 0, 12, 12)).toBe(true); // within 5x5 yard
    expect(isEnemyTerritory(w, 0, 14, 10)).toBe(true); // within territory radius 4
    expect(isEnemyTerritory(w, 0, 4, 4)).toBe(false);  // far from enemy
    expect(canEditTile(w, 0, 11, 10)).toEqual({ ok: false, reason: 'territory' });
    expect(applyAction(w, { kind: 'lower', tribe: 0, x: 11, z: 10 }, rng)).toBe(false);
    expect(w.mana[0]).toBe(10); // rejected edit spends no mana

    // Friendly house closer than enemy allows sculpting at radius 3..4, but NEVER inside enemy's 5x5 yard (<=2).
    w.houses.push({ id: 2, tribe: 0, x: 15.5, z: 10.5, level: 1 });
    expect(isEnemyTerritory(w, 0, 14, 10)).toBe(false); // distance 4 to enemy, 1 to own
    expect(isEnemyTerritory(w, 0, 12, 10)).toBe(true);  // distance 2 to enemy -> hard-protected
    expect(applyAction(w, { kind: 'raise', tribe: 0, x: 14, z: 10 }, rng)).toBe(true);
    expect(w.mana[0]).toBe(10 - SCULPT_COST);
  });

  it('drains FIFO: the first power spends the mana, the second is rejected', () => {
    for (const order of [['earthquake', 'swamp'], ['swamp', 'earthquake']] as const) {
      const w = mkWorld(createTerrain(32, 1));
      w.mana[0] = POWER_COST.earthquake;
      for (const power of order) queueAction(w, { kind: 'power', tribe: 0, power, x: 16, z: 16 });
      tickWorld(w, mulberry32(1));
      if (order[0] === 'earthquake') expect(w.swamps.length).toBe(0);
      else expect(w.swamps.length).toBeGreaterThan(0);
    }
  });

  it('ignores off-grid and non-integer raise/lower tiles', () => {
    const w = mkWorld(createTerrain(16, 1));
    const before = Array.from(w.terrain.heights);
    queueAction(w, { kind: 'raise', tribe: 0, x: -3, z: 2 });
    queueAction(w, { kind: 'lower', tribe: 0, x: 2, z: NaN });
    queueAction(w, { kind: 'raise', tribe: 0, x: 16, z: 3 }); // vertex row 16 exists, tile 16 does not
    queueAction(w, { kind: 'lower', tribe: 0, x: 3, z: 16 });
    queueAction(w, { kind: 'raise', tribe: 0, x: 4.5, z: 4 });
    tickWorld(w, mulberry32(1));
    expect(Array.from(w.terrain.heights)).toEqual(before);
  });
});

describe('power validation', () => {
  it('rejects without mana: no mana change, no terrain change, no swamps', () => {
    const w = mkWorld(createTerrain(32, 1));
    w.mana[0] = POWER_COST.earthquake - 1;
    const before = Array.from(w.terrain.heights);
    for (const p of ['earthquake', 'swamp', 'flood'] as const) {
      w.mana[0] = POWER_COST[p] - 0.5;
      expect(castPower(w, 0, p, 16, 16, mulberry32(1))).toBe(false);
      expect(w.mana[0]).toBe(POWER_COST[p] - 0.5);
    }
    expect(Array.from(w.terrain.heights)).toEqual(before);
    expect(w.swamps).toEqual([]);
  });

  it('rejects off-grid or non-finite targets', () => {
    const w = mkWorld(createTerrain(32, 1));
    w.mana[1] = 10_000;
    for (const [x, z] of [[-1, 4], [4, -0.1], [33, 0], [0, 32.5], [NaN, 3], [3, Infinity]])
      for (const p of ['earthquake', 'swamp', 'flood'] as const) expect(castPower(w, 1, p, x!, z!, mulberry32(1))).toBe(false);
    expect(w.mana[1]).toBe(10_000);
  });

  it('only charges the caster tribe', () => {
    const w = mkWorld(flat(16));
    w.mana = [100, 100];
    expect(castPower(w, 1, 'swamp', 8, 8, mulberry32(1))).toBe(true);
    expect(w.mana).toEqual([100, 100 - POWER_COST.swamp]);
  });
});

describe('earthquake', () => {
  it('changes heights only within the radius, keeps the step rule, deducts mana, is deterministic', () => {
    const run = () => {
      const w = mkWorld(createTerrain(32, 2));
      w.mana[0] = POWER_COST.earthquake + 5;
      const before = Float32Array.from(w.terrain.heights);
      expect(castPower(w, 0, 'earthquake', 16, 16, mulberry32(9))).toBe(true);
      return { w, before };
    };
    const { w, before } = run();
    expect(w.mana[0]).toBe(5);
    expect(stepRuleHolds(w.terrain)).toBe(true);
    let changed = 0;
    const n = 33;
    for (let i = 0; i < before.length; i++) {
      if (before[i] === w.terrain.heights[i]) continue;
      changed++;
      const x = i % n, z = Math.floor(i / n);
      // Step-rule propagation can push a slope beyond the disc, but never farther than the height range.
      expect(Math.hypot(x - 16, z - 16)).toBeLessThanOrEqual(EARTHQUAKE_RADIUS + MAX_HEIGHT - MIN_HEIGHT);
    }
    expect(changed).toBeGreaterThan(5);
    expect(Array.from(run().w.terrain.heights)).toEqual(Array.from(w.terrain.heights));
  });

  it('destroys houses it tilts on the next people step', () => {
    const w = mkWorld(createTerrain(32, 1));
    // Find a flat tile near the centre for the house.
    let tile: [number, number] | null = null;
    for (let z = 10; z < 22 && !tile; z++) for (let x = 10; x < 22 && !tile; x++) if (w.terrain.isFlat(x, z)) tile = [x, z];
    expect(tile).not.toBeNull();
    w.houses.push({ id: 1, tribe: 0, x: tile![0] + 0.5, z: tile![1] + 0.5, level: 1 });
    w.mana[1] = 1e6;
    const rng = mulberry32(3);
    for (let i = 0; i < 20 && w.terrain.isFlat(tile![0], tile![1]); i++) castPower(w, 1, 'earthquake', tile![0], tile![1], rng);
    expect(w.terrain.isFlat(tile![0], tile![1])).toBe(false);
    tickWorld(w, rng);
    expect(w.houses.find((h) => h.id === 1)).toBeUndefined();
  });
});

describe('swamp', () => {
  it('creates up to SWAMP_TILES owned swamps on flat, house-free tiles within the radius', () => {
    const w = mkWorld(flat(16));
    w.houses.push({ id: 1, tribe: 0, x: 8.5, z: 8.5, level: 1 });
    w.mana[1] = POWER_COST.swamp;
    expect(castPower(w, 1, 'swamp', 8.5, 8.5, mulberry32(2))).toBe(true);
    expect(w.mana[1]).toBe(0);
    expect(w.swamps.length).toBe(SWAMP_TILES);
    const keys = new Set(w.swamps.map((s) => `${s.x},${s.z}`));
    expect(keys.size).toBe(w.swamps.length);
    for (const s of w.swamps) {
      expect(s.tribe).toBe(1);
      expect(w.terrain.isFlat(s.x, s.z)).toBe(true);
      expect(`${s.x},${s.z}`).not.toBe('8,8');
      expect(Math.hypot(s.x + 0.5 - 8.5, s.z + 0.5 - 8.5)).toBeLessThanOrEqual(SWAMP_RADIUS);
    }
  });

  it('is rejected (no mana spent) when no flat tile is in range', () => {
    const w = mkWorld(fakeTerrain(16, () => -1));
    w.mana[0] = 100;
    expect(castPower(w, 0, 'swamp', 8, 8, mulberry32(1))).toBe(false);
    expect(w.mana[0]).toBe(100);
  });

  it('kills an enemy walker standing on it and is consumed', () => {
    const w = mkWorld(flat(16));
    w.swamps.push({ x: 5, z: 5, tribe: 1 }, { x: 9, z: 9, tribe: 1 });
    addWalker(w, 0, 5, 5);
    tickWorld(w, mulberry32(1));
    expect(w.walkers.filter((k) => k.tribe === 0).length).toBe(0);
    expect(w.swamps).toEqual([{ x: 9, z: 9, tribe: 1 }]);
  });

  it('kills enemy walkers that step onto it; own walkers never step on own swamps', () => {
    // A sloped (unbuildable) land corridor, tiles z = 3..5, surrounded by water; swamps span x = 6..10,
    // separating tribe 1 (west) from tribe 0 (east) so local auto-engage doesn't kill tribe 0 before it hits a swamp.
    const t = fakeTerrain(16, (_x, z) => (z === 4 ? 1 : z === 5 ? 2 : -1));
    const w = mkWorld(t);
    for (let z = 3; z <= 5; z++) for (let x = 6; x <= 10; x++) w.swamps.push({ x, z, tribe: 1 });
    const total = w.swamps.length;
    addWalker(w, 0, 11, 4);
    addWalker(w, 1, 5, 4);
    const rng = mulberry32(4);
    let enemyDied = false;
    for (let i = 0; i < 400; i++) {
      tickWorld(w, rng);
      for (const k of w.walkers)
        if (k.tribe === 1) expect(w.swamps.some((s) => s.x === Math.floor(k.x) && s.z === Math.floor(k.z))).toBe(false);
      if (!w.walkers.some((k) => k.tribe === 0)) { enemyDied = true; break; }
    }
    expect(enemyDied).toBe(true);
    expect(w.swamps.length).toBe(total - 1); // exactly one swamp consumed
    expect(w.houses).toEqual([]);
  });
});

describe('flood', () => {
  it('lowers every land vertex by exactly 1 and leaves water vertices alone', () => {
    const w = mkWorld(createTerrain(48, 3));
    const before = Float32Array.from(w.terrain.heights);
    w.mana[0] = POWER_COST.flood;
    expect(castPower(w, 0, 'flood', 0, 0, mulberry32(1))).toBe(true);
    expect(w.mana[0]).toBe(0);
    for (let i = 0; i < before.length; i++)
      expect(w.terrain.heights[i]).toBe(before[i]! > WATER_LEVEL ? before[i]! - 1 : before[i]!);
    expect(stepRuleHolds(w.terrain)).toBe(true);
  });

  it('is rejected when there is no land', () => {
    const w = mkWorld(fakeTerrain(8, () => WATER_LEVEL));
    w.mana[0] = 1000;
    expect(castPower(w, 0, 'flood', 4, 4, mulberry32(1))).toBe(false);
    expect(w.mana[0]).toBe(1000);
  });

  it('drowns a house on a lone islet; its occupant dies with no land around', () => {
    // Only vertices (4..5, 4..5) are land (height 1): tile (4,4) is flat, neighbours are shore.
    const t = fakeTerrain(10, (x, z) => (x >= 4 && x <= 5 && z >= 4 && z <= 5 ? 1 : 0));
    const w = mkWorld(t);
    w.houses.push({ id: 1, tribe: 0, x: 4.5, z: 4.5, level: 1 });
    w.mana[1] = POWER_COST.flood;
    queueAction(w, { kind: 'power', tribe: 1, power: 'flood', x: 1, z: 1 });
    tickWorld(w, mulberry32(1));
    expect(w.houses).toEqual([]);
    expect(w.walkers).toEqual([]);
  });
});

describe('house destruction and water rule', () => {
  it('a tilted house is removed and its occupant released as a walker on land', () => {
    const w = mkWorld(flat(10));
    w.mana[1] = 10;
    w.houses.push({ id: 1, tribe: 1, x: 4.5, z: 4.5, level: 2 });
    // Tribe 1 tilts its own neighbouring tile (enemy sculpting near tribe 1's house is blocked by territory rules).
    queueAction(w, { kind: 'lower', tribe: 1, x: 5, z: 5 });
    tickWorld(w, mulberry32(1));
    expect(w.houses).toEqual([]);
    expect(w.walkers.length).toBe(1);
    const k = w.walkers[0]!;
    expect(k.tribe).toBe(1);
    expect(k.strength).toBe(1);
    expect(Math.max(Math.abs(Math.floor(k.x) - 4), Math.abs(Math.floor(k.z) - 4))).toBeLessThanOrEqual(1);
    expect(isWaterTile(w.terrain, Math.floor(k.x), Math.floor(k.z))).toBe(false);
  });

  it('isWaterTile: water only when all four corners are at or below WATER_LEVEL; off-grid is water', () => {
    const t = fakeTerrain(4, (x) => (x <= 1 ? WATER_LEVEL : 1));
    expect(isWaterTile(t, 0, 0)).toBe(true); // corners x=0,1 -> all water
    expect(isWaterTile(t, 1, 0)).toBe(false); // shore: corners x=1 water, x=2 land
    expect(isWaterTile(t, 2, 0)).toBe(false);
    expect(isWaterTile(t, -1, 0)).toBe(true);
    expect(isWaterTile(t, 4, 0)).toBe(true);
  });

  it('walkers survive on shore tiles and drown on fully submerged tiles', () => {
    const t = fakeTerrain(8, (x) => (x <= 1 ? WATER_LEVEL : 1));
    const w = mkWorld(t);
    addWalker(w, 0, 0, 3); // submerged
    addWalker(w, 0, 1, 3); // shore
    tickWorld(w, mulberry32(1));
    expect(w.walkers.length).toBe(1);
    expect(w.walkers[0]!.id).toBe(2);
  });
});
