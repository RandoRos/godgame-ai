// Territory protection covers corners moved by the step-rule propagation (#57).
import { describe, expect, it } from 'vitest';
import {
  addWalker, applyAction, canEditTile, createTerrain, editTouchesEnemyTerritory, isEnemyTerritory, lowerTile, mulberry32, raiseTile,
  stepAI, tileEditFootprint,
} from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [100, 100], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});

/** A real (propagating) terrain levelled to height 2 everywhere, built only through raise/lower. */
function levelTerrain(size: number): Terrain {
  const t = createTerrain(size, 3);
  for (let pass = 0; pass < 40; pass++)
    for (let z = 0; z <= size; z++)
      for (let x = 0; x <= size; x++) {
        const h = t.heights[z * (size + 1) + x]!;
        if (h < 2) t.raise(x, z); else if (h > 2) t.lower(x, z);
      }
  return t;
}

describe('tileEditFootprint', () => {
  it('lists exactly the vertices raiseTile / lowerTile change, without editing the terrain', () => {
    const rng = mulberry32(9);
    for (let k = 0; k < 300; k++) {
      const t = createTerrain(24, 1 + (k % 5));
      const tx = Math.floor(rng() * 24), tz = Math.floor(rng() * 24);
      const dir = rng() < 0.5 ? 1 : -1;
      for (let j = 0; j < k % 4; j++) (dir > 0 ? raiseTile : lowerTile)(t, tx, tz); // build some cliffs first
      const before = t.heights.slice();
      const fp = tileEditFootprint(t, tx, tz, dir as 1 | -1);
      expect(t.heights).toEqual(before);
      (dir > 0 ? raiseTile : lowerTile)(t, tx, tz);
      const changed: number[] = [];
      for (let i = 0; i < before.length; i++) if (t.heights[i] !== before[i]) changed.push(i);
      expect([...fp].sort((a, b) => a - b)).toEqual(changed);
    }
  });
});

describe('territory protection with propagation (#57)', () => {
  it('repeated raises just outside rival territory never tilt the rival tent, and refused raises cost no mana', () => {
    const t = levelTerrain(32);
    const w = mkWorld(t);
    w.houses.push({ id: 1, tribe: 1, x: 10.5, z: 16.5, level: 1 });
    const tx = 15, tz = 16; // Chebyshev distance 5: outside territoryRadius 4
    expect(isEnemyTerritory(w, 0, tx, tz)).toBe(false);
    const n = t.size + 1;
    const corners = () => [t.heights[16 * n + 10], t.heights[16 * n + 11], t.heights[17 * n + 10], t.heights[17 * n + 11]];
    const c0 = corners();
    let accepted = 0, refused = 0;
    for (let i = 0; i < 10; i++) {
      const mana = w.mana[0];
      if (applyAction(w, { kind: 'raise', tribe: 0, x: tx, z: tz }, mulberry32(1))) accepted++;
      else { refused++; expect(w.mana[0]).toBe(mana); }
    }
    expect(accepted).toBeGreaterThan(0); // the first raises stay outside the territory
    expect(refused).toBeGreaterThan(0); // the pyramid would reach the territory edge
    expect(corners()).toEqual(c0);
    expect(t.isFlat(10, 16)).toBe(true);
    // The shared check agrees with the sim for the brush: blocked, with the territory reason.
    expect(canEditTile(w, 0, tx, tz, 'raise')).toEqual({ ok: false, reason: 'territory' });
    expect(canEditTile(w, 0, tx, tz)).toEqual({ ok: false, reason: 'territory' }); // no op: conservative
  });

  it('allows edits whose propagation stays outside the territory', () => {
    const w = mkWorld(levelTerrain(32));
    w.houses.push({ id: 1, tribe: 1, x: 4.5, z: 4.5, level: 1 });
    expect(canEditTile(w, 0, 20, 20, 'raise')).toEqual({ ok: true });
    expect(canEditTile(w, 0, 20, 20, 'lower')).toEqual({ ok: true });
    expect(editTouchesEnemyTerritory(w, 0, 20, 20, 'raise')).toBe(false);
  });

  it('the rival AI never queues an edit that would move a corner of player territory', () => {
    const t = levelTerrain(32);
    const w = mkWorld(t);
    w.houses.push({ id: 1, tribe: 0, x: 10.5, z: 16.5, level: 1 });
    w.houses.push({ id: 2, tribe: 1, x: 17.5, z: 16.5, level: 1 });
    // Rough ground between the villages, and rival walkers on it, give the AI something to flatten near the border.
    for (let z = 14; z <= 18; z++) for (let x = 14; x <= 16; x++) for (let k = 0; k < (x + z) % 3 + 1; k++) raiseTile(t, x, z);
    addWalker(w, 1, 15, 15); addWalker(w, 1, 15, 17);
    const inside: number[] = []; // vertices strictly inside player territory
    const n = t.size + 1;
    for (let vz = 1; vz < t.size; vz++)
      for (let vx = 1; vx < t.size; vx++)
        if (isEnemyTerritory(w, 1, vx - 1, vz - 1) && isEnemyTerritory(w, 1, vx, vz - 1) &&
            isEnemyTerritory(w, 1, vx - 1, vz) && isEnemyTerritory(w, 1, vx, vz)) inside.push(vz * n + vx);
    const before = inside.map((i) => t.heights[i]);
    const rng = mulberry32(3);
    let edits = 0;
    for (let step = 0; step < 200; step++) {
      w.tick += 100;
      w.mana[1] = 100;
      stepAI(w, 1, rng, false, false);
      for (const a of w.actions) {
        if (a.kind !== 'raise' && a.kind !== 'lower') continue;
        edits++;
        expect(editTouchesEnemyTerritory(w, 1, a.x, a.z, a.kind)).toBe(false);
        applyAction(w, a, rng);
      }
      w.actions = [];
    }
    expect(edits).toBeGreaterThan(0);
    expect(inside.map((i) => t.heights[i])).toEqual(before);
  });
});
