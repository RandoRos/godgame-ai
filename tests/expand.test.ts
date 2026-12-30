// Expand pioneers are counted explicitly and give up on banners they can't reach (#63).
import { describe, expect, it } from 'vitest';
import { fakeTerrain } from './helpers/fakeTerrain';
import { PACING, addWalker, isPioneer, mulberry32, tickWorld } from '../src/sim';
import type { Terrain, WorldState } from '../src/sim';

const mkWorld = (terrain: Terrain): WorldState => ({
  tick: 0, terrain, walkers: [], houses: [], mana: [0, 0], actions: [], swamps: [], events: [],
  stances: ['settle', 'settle'], banners: [null, null], winner: null,
});
/** Checkerboard: no tile is flat, so walkers never settle. */
const bumpy = (x: number, z: number) => 1 + ((x + z) & 1);

describe('Expand pioneers (#63)', () => {
  it('drafts at most expandMaxPioneers pioneers from the walkers out, regardless of id parity', () => {
    const w = mkWorld(fakeTerrain(32, bumpy));
    for (let i = 0; i < 20; i++) addWalker(w, 0, 2 + (i % 5), 2 + Math.floor(i / 5));
    w.banners[0] = { x: 26, z: 26 };
    const rng = mulberry32(1);
    for (let i = 0; i < 300; i++) {
      tickWorld(w, rng);
      expect(w.walkers.filter((k) => k.tribe === 0 && isPioneer(k)).length).toBeLessThanOrEqual(PACING.expandMaxPioneers);
    }
    expect(w.walkers.filter((k) => isPioneer(k)).length).toBe(PACING.expandMaxPioneers);
    // Only the pioneers march: the rest stay near home.
    const far = w.walkers.filter((k) => k.x + k.z > 30);
    expect(far.length).toBeLessThanOrEqual(PACING.expandMaxPioneers);
  });

  it('pioneers give up on a banner across the sea and settle at home instead of waiting at the shore', () => {
    // Home land x < 12, sea x = 12..15, island x >= 16 with the banner on it.
    const w = mkWorld(fakeTerrain(32, (x) => (x >= 12 && x <= 16 ? 0 : 1)));
    for (let i = 0; i < 8; i++) addWalker(w, 0, 2 + (i % 4), 10 + 2 * Math.floor(i / 4));
    w.banners[0] = { x: 24, z: 12 };
    const rng = mulberry32(2);
    for (let i = 0; i < 3000 && w.walkers.length > 0; i++) tickWorld(w, rng);
    expect(w.walkers.length).toBe(0); // everyone settled
    expect(w.houses.every((h) => h.x < 12)).toBe(true);
  });

  it('defenders do not wait at the shore for an enemy they cannot reach', () => {
    // Bumpy land on both sides of a sea strip x = 12..14; defenders rally at (8, 16), the foe stands at (16, 16).
    const w = mkWorld(fakeTerrain(32, (x, z) => (x >= 12 && x <= 15 ? 0 : bumpy(x, z))));
    w.stances = ['gather', 'settle'];
    w.banners[0] = { x: 8, z: 16 };
    const def = addWalker(w, 0, 8, 16, 4);
    const foe = addWalker(w, 1, 17, 16, 2); // 9 tiles: within defendAggroRadius + 1 once the defender steps east
    const rng = mulberry32(3);
    let maxDrift = 0;
    for (let i = 0; i < 400; i++) {
      foe.x = 16.5; foe.z = 16.5;
      tickWorld(w, rng);
      maxDrift = Math.max(maxDrift, Math.abs(Math.floor(def.x) - 8) + Math.abs(Math.floor(def.z) - 16));
    }
    expect(maxDrift).toBeLessThanOrEqual(2);
  });
});
