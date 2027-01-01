// Pure predictions of what a player's tile edit would do to houses (#115). Nothing here mutates the world.
import type { TileEditOp } from './actions';
import { wouldFloodTiles } from './hydrology';
import { tileEditFootprint } from './terrain';
import { WATER_LEVEL } from './types';
import type { TribeId, WorldState } from './types';

const fpVerts: number[] = [];
const fpHeights: number[] = [];
const moved = new Map<number, number>();

/**
 * Ids of `tribe`'s houses that `removeInvalidHouses` would destroy because raising or lowering tile (x, z) leaves
 * their tile tilted or at/below water, counting corners moved by the step-rule propagation (`tileEditFootprint`).
 * A house whose four corners all move by the same amount and stay above water survives (e.g. raising its own flat
 * tile). Only houses with at least one moved corner are reported; river reroutes are `editFloodsHouses`' job.
 * Bounds, territory and mana (`canEditTile`) are not checked here. Order follows `world.houses`; `out` is cleared.
 */
export function editDestroysHouses(
  world: WorldState, tribe: TribeId, x: number, z: number, op: TileEditOp, out: number[] = [],
): number[] {
  out.length = 0;
  const t = world.terrain;
  const n = t.size + 1;
  tileEditFootprint(t, x, z, op === 'raise' ? 1 : -1, fpVerts, fpHeights);
  if (fpVerts.length === 0) return out;
  moved.clear();
  for (let k = 0; k < fpVerts.length; k++) moved.set(fpVerts[k]!, fpHeights[k]!);
  const h = t.heights;
  for (const house of world.houses) {
    if (house.tribe !== tribe) continue;
    const hx = Math.floor(house.x), hz = Math.floor(house.z);
    if (hx < 0 || hz < 0 || hx >= t.size || hz >= t.size) continue;
    const i = hz * n + hx;
    const c0 = moved.get(i), c1 = moved.get(i + 1), c2 = moved.get(i + n), c3 = moved.get(i + n + 1);
    if (c0 === undefined && c1 === undefined && c2 === undefined && c3 === undefined) continue;
    const a = c0 ?? h[i]!;
    const flat = a > WATER_LEVEL && (c1 ?? h[i + 1]!) === a && (c2 ?? h[i + n]!) === a && (c3 ?? h[i + n + 1]!) === a;
    if (!flat) out.push(house.id);
  }
  return out;
}

const protectedTiles: number[] = [];
const protectedIds: number[] = [];
const floodedTiles: number[] = [];

/**
 * Ids of `tribe`'s currently dry houses onto which raising or lowering tile (x, z) would route a river or lake
 * (`removeInvalidHouses` destroys houses on river tiles). Runs a full trial water-routing pass via `wouldFloodTiles`,
 * so it is expensive: callers should cache the result per tile, op and `world.ecology.hydroVersion`. Houses destroyed
 * by tilting may also be listed. Empty without ecology or springs. Order follows `world.houses`; `out` is cleared.
 */
export function editFloodsHouses(
  world: WorldState, tribe: TribeId, x: number, z: number, op: TileEditOp, out: number[] = [],
): number[] {
  out.length = 0;
  const eco = world.ecology;
  if (!eco || eco.springs.length === 0) return out;
  const t = world.terrain;
  tileEditFootprint(t, x, z, op === 'raise' ? 1 : -1, fpVerts, fpHeights);
  if (fpVerts.length === 0) return out;
  protectedTiles.length = 0;
  protectedIds.length = 0;
  for (const house of world.houses) {
    if (house.tribe !== tribe) continue;
    const hx = Math.floor(house.x), hz = Math.floor(house.z);
    if (hx < 0 || hz < 0 || hx >= t.size || hz >= t.size) continue; // same guard as editDestroysHouses
    protectedTiles.push(hz * t.size + hx);
    protectedIds.push(house.id);
  }
  if (protectedTiles.length === 0) return out;
  wouldFloodTiles(world, fpVerts, fpHeights, protectedTiles, floodedTiles);
  if (floodedTiles.length === 0) return out;
  for (let k = 0; k < protectedTiles.length; k++) if (floodedTiles.includes(protectedTiles[k]!)) out.push(protectedIds[k]!);
  return out;
}
