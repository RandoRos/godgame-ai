// Disaster casualties (#99): people killed by Earthquake and Tsunami (#44). Pure TS, deterministic given the rng.
import { emitEvent } from './events';
import { damageHouse, housePopulation } from './people';
import type { House, TribeId, Walker, WorldState } from './types';

/** How hard a disaster hits people. Pairs are [at the edge of the area, at its centre], linear in between. */
export interface CasualtyParams {
  /** Cause reported in `walkerDied` and `disasterCasualties` events. */
  cause: 'quake' | 'tsunami';
  /** Chance a walker in the area is hit. */
  walkerHitChance: readonly [number, number];
  /** People (strength) a hit walker loses, [min, max], uniform whole people. */
  walkerLoss: readonly [number, number];
  /** Share of a house's people who die (every house in the area is hit; each keeps at least one person). */
  houseLossShare: readonly [number, number];
  /** Levels a house drops when its tile is still flat (tilted houses are destroyed by `removeInvalidHouses`). */
  houseLevelDrop: number;
  /** Cap on people killed, as a share of all people in the area. */
  maxKillShare: number;
}

type Victim = { house: House; walker?: undefined; k: number } | { walker: Walker; house?: undefined; k: number };

const lerp = (p: readonly [number, number], k: number) => p[0] + (p[1] - p[0]) * k;

/**
 * Kill people inside a disaster area. `intensity(x, z)` gives, for a world position, 1 at the centre down to 0 at the
 * edge, and a negative value outside the area. Victims are visited by intensity (centre first; ties keep houses then
 * walkers in array order), so when the kill cap (`maxKillShare` of the people in the area, rounded down) runs out,
 * the edge is spared. Each walker rolls the rng once to be hit (and once more for its loss); houses use no rng.
 * Flat houses also drop `houseLevelDrop` levels. Emits `walkerDied` (cause), `houseDamaged`, `houseDowngraded` and,
 * when anyone died, one `disasterCasualties` at (cx, cz). Dead walkers are removed from `world.walkers`.
 * Walkers whose id is in `spare` are skipped (a Tsunami hits each walker once, #44).
 * Returns the people killed per tribe.
 */
export function applyDisasterCasualties(
  world: WorldState, cx: number, cz: number, intensity: (x: number, z: number) => number, p: CasualtyParams,
  rng: () => number, spare?: ReadonlySet<number>,
): [number, number] {
  const victims: Victim[] = [];
  let people = 0;
  for (const house of world.houses) {
    const k = intensity(house.x, house.z);
    if (k >= 0) { victims.push({ house, k: Math.min(1, k) }); people += housePopulation(house); }
  }
  for (const walker of world.walkers) {
    if (spare?.has(walker.id)) continue;
    const k = intensity(walker.x, walker.z);
    if (k >= 0) { victims.push({ walker, k: Math.min(1, k) }); people += walker.strength; }
  }
  const killed: [number, number] = [0, 0];
  if (victims.length === 0) return killed;
  victims.sort((a, b) => b.k - a.k); // stable
  let budget = Math.floor(p.maxKillShare * people);
  const t = world.terrain;
  let anyDead = false;
  for (const v of victims) {
    if (v.walker) {
      const w = v.walker;
      if (rng() >= lerp(p.walkerHitChance, v.k)) continue;
      const span = p.walkerLoss[1] - p.walkerLoss[0] + 1;
      const loss = Math.min(w.strength, budget, p.walkerLoss[0] + Math.floor(rng() * span));
      if (loss <= 0) continue;
      w.strength -= loss;
      budget -= loss;
      killed[w.tribe as TribeId] += loss;
      if (w.strength <= 0) {
        anyDead = true;
        emitEvent(world, { kind: 'walkerDied', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z, cause: p.cause });
      }
    } else {
      const h = v.house;
      const flat = t.isFlat(Math.floor(h.x), Math.floor(h.z));
      const want = Math.min(budget, Math.round(housePopulation(h) * lerp(p.houseLossShare, v.k)));
      const from = h.level;
      const dead = damageHouse(h, want, flat ? p.houseLevelDrop : 0);
      budget -= dead;
      killed[h.tribe] += dead;
      if (dead > 0) {
        emitEvent(world, { kind: 'houseDamaged', tick: world.tick, id: h.id, tribe: h.tribe, x: h.x, z: h.z, remainingPop: housePopulation(h) });
      }
      if (h.level !== from) {
        emitEvent(world, { kind: 'houseDowngraded', tick: world.tick, id: h.id, tribe: h.tribe, x: h.x, z: h.z, from, to: h.level });
      }
    }
  }
  if (anyDead) {
    let j = 0;
    for (const w of world.walkers) if (w.strength > 0) world.walkers[j++] = w;
    world.walkers.length = j;
  }
  if (killed[0] + killed[1] > 0) {
    emitEvent(world, { kind: 'disasterCasualties', tick: world.tick, cause: p.cause, x: cx, z: cz, killed });
  }
  return killed;
}
