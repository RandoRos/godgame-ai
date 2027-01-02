// Tsunami power (#44): a wave from the open sea runs inland over low land, killing people and destroying houses.
// Pure TS, deterministic. The predictor uses no rng, so the UI preview matches the cast exactly.
import { applyDisasterCasualties, type CasualtyParams } from './disasters';
import { emitEvent } from './events';
import { isRiverTile } from './hydrology';
import { PACING } from './pacing';
import { allocId, destroyHouse } from './people';
import { isWaterTile } from './terrain';
import { WATER_LEVEL, type Terrain, type TribeId, type Tsunami, type WorldState } from './types';

/** Tsunami casualties (#44), from PACING. Houses in the path are destroyed afterwards, so they drop no levels. */
export const TSUNAMI_CASUALTIES: CasualtyParams = {
  cause: 'tsunami',
  walkerHitChance: PACING.tsunamiWalkerHitChance,
  walkerLoss: PACING.tsunamiWalkerLoss,
  houseLossShare: PACING.tsunamiHouseLossShare,
  houseLevelDrop: 0,
  maxKillShare: PACING.tsunamiMaxKillShare,
};

/** Where a Tsunami aimed at a point would go. Tiles are land only, sorted by `d`, then row-major. */
export interface TsunamiPlan {
  /** Target point (world coords), as passed in. */
  x: number;
  z: number;
  /** Where the wave rises at sea (world coords): the sea centroid near the target, `tsunamiOffshore` tiles out. */
  originX: number;
  originZ: number;
  /** Unit travel direction, from the sea inland. */
  dirX: number;
  dirZ: number;
  /** Land tiles the wave reaches; `d` = distance run inland in tiles (0 = first land). */
  tiles: Array<{ x: number; z: number; d: number }>;
}

/**
 * Open sea (#44): water tiles (`isWaterTile`) connected to the map border, as a row-major `size * size` mask
 * (1 = sea). Inland basins at sea level are not open sea.
 */
export function openSeaMask(t: Terrain): Uint8Array {
  const n = t.size;
  const mask = new Uint8Array(n * n);
  const queue: number[] = [];
  for (let z = 0; z < n; z++)
    for (let x = 0; x < n; x++) {
      if ((x === 0 || z === 0 || x === n - 1 || z === n - 1) && isWaterTile(t, x, z)) {
        mask[z * n + x] = 1;
        queue.push(z * n + x);
      }
    }
  for (let q = 0; q < queue.length; q++) {
    const i = queue[q]!;
    const x = i % n, z = (i - x) / n;
    for (const [dx, dz] of N4) {
      const nx = x + dx, nz = z + dz;
      if (nx < 0 || nz < 0 || nx >= n || nz >= n) continue;
      const j = nz * n + nx;
      if (mask[j] || !isWaterTile(t, nx, nz)) continue;
      mask[j] = 1;
      queue.push(j);
    }
  }
  return mask;
}

const N4: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const N8: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];

function maxCorner(t: Terrain, x: number, z: number): number {
  const s = t.size + 1, h = t.heights;
  return Math.max(h[z * s + x]!, h[z * s + x + 1]!, h[(z + 1) * s + x]!, h[(z + 1) * s + x + 1]!);
}

/**
 * Predict a Tsunami aimed at (x, z). Pure: no rng, no mutation; `castPower` runs the same function.
 * 1. Direction: within `tsunamiCoastRadius` of the target, the wave runs from the centroid of the open-sea tiles
 *    (`openSeaMask`) toward the centroid of the other tiles. No sea or no land there: null (not a coastal target).
 * 2. Band: tiles whose centre lies within `tsunamiHalfWidth` of the line through the target along that direction
 *    (about 14 tiles wide) and not more than 1 tile behind the sea centroid.
 * 3. Reach: a shortest-path search (8 neighbours, diagonal steps cost sqrt 2, no squeezing between two blocked
 *    orthogonal tiles) starts at the open-sea tiles in the band within `max(tsunamiCoastRadius, tsunamiHalfWidth) + 1`
 *    of the target, so the band's edges start at the coast like its centre. Entering land from the sea costs 0, every
 *    other step costs 1, times `tsunamiRiverCost` when the entered tile carries a river or lake. Only tiles whose highest corner is at most `WATER_LEVEL + tsunamiMaxHeight` are entered, so plateaus stop
 *    the wave. Land tiles with d < `tsunamiReach` are hit.
 * Returns null when no land tile is reached. Pass `sea` (from `openSeaMask`) to reuse it across calls.
 */
export function predictTsunami(world: WorldState, x: number, z: number, sea?: Uint8Array): TsunamiPlan | null {
  const t = world.terrain;
  const n = t.size;
  if (!Number.isFinite(x) || !Number.isFinite(z) || x < 0 || z < 0 || x > n || z > n) return null;
  const mask = sea ?? openSeaMask(t);
  const R = PACING.tsunamiCoastRadius;
  let sx = 0, sz = 0, sc = 0, lx = 0, lz = 0, lc = 0;
  for (let tz = Math.floor(z - R); tz <= Math.floor(z + R); tz++)
    for (let tx = Math.floor(x - R); tx <= Math.floor(x + R); tx++) {
      if (tx < 0 || tz < 0 || tx >= n || tz >= n) continue;
      const cx = tx + 0.5, cz = tz + 0.5;
      if ((cx - x) ** 2 + (cz - z) ** 2 > R * R) continue;
      if (mask[tz * n + tx]) { sx += cx; sz += cz; sc++; } else { lx += cx; lz += cz; lc++; }
    }
  if (sc === 0 || lc === 0) return null;
  sx /= sc; sz /= sc; lx /= lc; lz /= lc;
  const len = Math.hypot(lx - sx, lz - sz);
  if (len < 1e-6) return null;
  const dirX = (lx - sx) / len, dirZ = (lz - sz) / len;
  const hw = PACING.tsunamiHalfWidth;
  const reach = PACING.tsunamiReach;
  const maxH = WATER_LEVEL + PACING.tsunamiMaxHeight;
  const inBand = (tx: number, tz: number): boolean => {
    const cx = tx + 0.5, cz = tz + 0.5;
    const across = (cx - x) * -dirZ + (cz - z) * dirX;
    const along = (cx - sx) * dirX + (cz - sz) * dirZ;
    return Math.abs(across) <= hw && along >= -1;
  };
  const passable = (tx: number, tz: number): boolean =>
    tx >= 0 && tz >= 0 && tx < n && tz < n && inBand(tx, tz) &&
    (mask[tz * n + tx] === 1 || maxCorner(t, tx, tz) <= maxH);
  // Dijkstra over a sparse set of tiles (a few hundred at most): linear scan for the minimum, ties by tile index.
  const dist = new Map<number, number>();
  const done = new Set<number>();
  const S = Math.max(R, hw) + 1;
  for (let tz = Math.floor(z - S); tz <= Math.floor(z + S); tz++)
    for (let tx = Math.floor(x - S); tx <= Math.floor(x + S); tx++) {
      if (tx < 0 || tz < 0 || tx >= n || tz >= n || !mask[tz * n + tx]) continue;
      if ((tx + 0.5 - x) ** 2 + (tz + 0.5 - z) ** 2 > S * S || !inBand(tx, tz)) continue;
      dist.set(tz * n + tx, 0);
    }
  const tiles: TsunamiPlan['tiles'] = [];
  for (;;) {
    let best = -1, bd = Infinity;
    for (const [i, d] of dist) if (!done.has(i) && (d < bd || (d === bd && i < best))) { best = i; bd = d; }
    if (best < 0) break;
    done.add(best);
    const bx = best % n, bz = (best - bx) / n;
    const fromSea = mask[best] === 1;
    if (!fromSea) tiles.push({ x: bx, z: bz, d: bd });
    for (const [dx, dz] of N8) {
      const nx = bx + dx, nz = bz + dz;
      if (!passable(nx, nz)) continue;
      const diag = dx !== 0 && dz !== 0;
      if (diag && !passable(bx + dx, bz) && !passable(bx, bz + dz)) continue;
      const j = nz * n + nx;
      if (done.has(j)) continue;
      const toSea = mask[j] === 1;
      let step = diag ? Math.SQRT2 : 1;
      if (!toSea && fromSea) step = 0;
      else if (!toSea && isRiverTile(world, nx, nz)) step *= PACING.tsunamiRiverCost;
      const nd = bd + step;
      if (nd >= reach) continue;
      const old = dist.get(j);
      if (old === undefined || nd < old) dist.set(j, nd);
    }
  }
  if (tiles.length === 0) return null;
  tiles.sort((a, b) => a.d - b.d || a.z - b.z || a.x - b.x);
  const off = PACING.tsunamiOffshore;
  return { x, z, originX: sx - dirX * off, originZ: sz - dirZ * off, dirX, dirZ, tiles };
}

/**
 * Cast a Tsunami for `tribe` at (x, z) (called by `castPower` after the mana check). Returns false, changing
 * nothing, when `predictTsunami` has no plan. Otherwise adds a wave to `world.tsunamis`: it lands
 * `tsunamiTravelTicks` after the cast and then reaches each tile `tsunamiTicksPerTile` x d ticks later. Emits
 * `tsunamiIncoming`. No rng is used at cast time.
 */
export function castTsunami(world: WorldState, tribe: TribeId, x: number, z: number): boolean {
  const plan = predictTsunami(world, x, z);
  if (!plan) return false;
  const landfallTick = world.tick + PACING.tsunamiTravelTicks;
  const tiles = plan.tiles.map((c) => ({ ...c, tick: landfallTick + Math.round(c.d * PACING.tsunamiTicksPerTile) }));
  tiles.sort((a, b) => a.tick - b.tick || a.d - b.d || a.z - b.z || a.x - b.x);
  const endTick = tiles[tiles.length - 1]!.tick;
  const wave: Tsunami = {
    id: allocId(world), tribe, x, z, originX: plan.originX, originZ: plan.originZ, dirX: plan.dirX, dirZ: plan.dirZ,
    castTick: world.tick, landfallTick, endTick, recedeTick: endTick + PACING.tsunamiRecedeTicks, phase: 'incoming',
    tiles, next: 0, hitWalkers: [], killed: [0, 0], housesDestroyed: [0, 0],
  };
  (world.tsunamis ??= []).push(wave);
  emitEvent(world, { kind: 'tsunamiIncoming', tick: world.tick, id: wave.id, tribe, x, z, landfallTick });
  return true;
}

/**
 * Advance every Tsunami in flight (tickWorld, after the action queue). At landfall: `tsunamiHit`. Each tick, the tiles
 * whose tick has come are hit together: people on them die (`applyDisasterCasualties` with TSUNAMI_CASUALTIES,
 * intensity 1 at the coast down to 0 at `tsunamiReach`, each walker at most once per wave), then the houses on them are
 * destroyed and their survivors released as walkers (`destroyHouse`). After the last tile: `tsunamiEnded`, then the
 * wave recedes and is removed at `recedeTick`.
 */
export function stepTsunamis(world: WorldState, rng: () => number): void {
  const waves = world.tsunamis;
  if (!waves || waves.length === 0) return;
  for (const w of waves) {
    if (w.phase === 'incoming' && world.tick >= w.landfallTick) {
      w.phase = 'landed';
      emitEvent(world, { kind: 'tsunamiHit', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z });
    }
    if (w.phase !== 'landed') continue;
    const from = w.next;
    while (w.next < w.tiles.length && w.tiles[w.next]!.tick <= world.tick) w.next++;
    if (w.next > from) hitTiles(world, w, from, w.next, rng);
    if (w.next >= w.tiles.length) {
      w.phase = 'receding';
      emitEvent(world, {
        kind: 'tsunamiEnded', tick: world.tick, id: w.id, tribe: w.tribe, x: w.x, z: w.z,
        killed: [w.killed[0], w.killed[1]], housesDestroyed: [w.housesDestroyed[0], w.housesDestroyed[1]],
      });
    }
  }
  let j = 0;
  for (const w of waves) if (!(w.phase === 'receding' && world.tick >= w.recedeTick)) waves[j++] = w;
  waves.length = j;
}

function hitTiles(world: WorldState, w: Tsunami, from: number, to: number, rng: () => number): void {
  const n = world.terrain.size;
  const k = new Map<number, number>();
  for (let i = from; i < to; i++) {
    const c = w.tiles[i]!;
    k.set(c.z * n + c.x, Math.max(0, 1 - c.d / PACING.tsunamiReach));
  }
  const tileOf = (px: number, pz: number): number => {
    const tx = Math.floor(px), tz = Math.floor(pz);
    return tx < 0 || tz < 0 || tx >= n || tz >= n ? -1 : tz * n + tx;
  };
  const spare = new Set(w.hitWalkers);
  const struck: number[] = [];
  for (const p of world.walkers) if (!spare.has(p.id) && k.has(tileOf(p.x, p.z))) struck.push(p.id);
  const first = w.tiles[from]!;
  const killed = applyDisasterCasualties(world, first.x + 0.5, first.z + 0.5, (px, pz) => k.get(tileOf(px, pz)) ?? -1,
    TSUNAMI_CASUALTIES, rng, spare);
  w.killed[0] += killed[0];
  w.killed[1] += killed[1];
  for (const id of struck) w.hitWalkers.push(id);
  const doomed = world.houses.filter((h) => k.has(tileOf(h.x, h.z)));
  for (const h of doomed) {
    w.housesDestroyed[h.tribe]++;
    for (const s of destroyHouse(world, h)) w.hitWalkers.push(s.id);
  }
  // Extinguish house and forest fires on tiles hit by the wave (mirrors stepFires water extinguish).
  const fires = world.fires;
  if (fires && fires.length > 0) {
    let j = 0;
    for (let i = 0; i < fires.length; i++) {
      const f = fires[i]!;
      if (k.has(tileOf(f.x, f.z))) {
        if (f.level > 0) emitEvent(world, { kind: 'ruinCleared', tick: world.tick, id: f.id, tribe: f.tribe, x: f.x, z: f.z, level: f.level });
      } else {
        fires[j++] = f;
      }
    }
    fires.length = j;
  }
}
