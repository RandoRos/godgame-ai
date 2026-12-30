// Terrain repair jobs (#98): damage a terrain power did to a tribe's land, kept in WorldState.repairs for the rival AI
// to restore. Pure TS, deterministic, no rng.
import { PACING } from './pacing';
import type { RepairJob, RepairTile, TribeId, WorldState } from './types';

/** Most open repair jobs per tribe; a new job beyond this replaces the tribe's oldest. */
export const MAX_REPAIR_JOBS = 4;
/** A tribe's land is hit when one of its houses lies within this Chebyshev distance of a damaged tile (its yard). */
export const REPAIR_LAND_RADIUS = 2;

/** Flat tiles (with their height) in the tile rect x0..x1, z0..z1 (clamped to the grid), row-major. */
export function flatTilesIn(world: WorldState, x0: number, z0: number, x1: number, z1: number): RepairTile[] {
  const t = world.terrain;
  const n = t.size + 1;
  const out: RepairTile[] = [];
  for (let z = Math.max(0, z0); z <= Math.min(t.size - 1, z1); z++)
    for (let x = Math.max(0, x0); x <= Math.min(t.size - 1, x1); x++)
      if (t.isFlat(x, z)) out.push({ x, z, h: t.heights[z * n + x]!, plot: false });
  return out;
}

/**
 * After a terrain power: the tiles of `before` (from `flatTilesIn`, taken before the power) that are no longer flat
 * become a repair job for every tribe that has a house within REPAIR_LAND_RADIUS of one of them. Call it before
 * `removeInvalidHouses` runs, so the houses on tilted plots still count: those tiles are marked `plot` and go first.
 * Expired jobs are pruned. Returns the number of jobs added.
 */
export function recordRepairJobs(world: WorldState, before: readonly RepairTile[]): number {
  const t = world.terrain;
  const damaged = before.filter((c) => !t.isFlat(c.x, c.z));
  pruneRepairJobs(world);
  if (damaged.length === 0) return 0;
  let added = 0;
  for (const tribe of [0, 1] as const) {
    const own = world.houses.filter((h) => h.tribe === tribe);
    const near = (c: RepairTile) => own.some((h) =>
      Math.max(Math.abs(Math.floor(h.x) - c.x), Math.abs(Math.floor(h.z) - c.z)) <= REPAIR_LAND_RADIUS);
    if (!damaged.some(near)) continue;
    const isPlot = (c: RepairTile) => own.some((h) => Math.floor(h.x) === c.x && Math.floor(h.z) === c.z);
    const tiles = damaged.map((c) => ({ x: c.x, z: c.z, h: c.h, plot: isPlot(c) }));
    tiles.sort((a, b) => Number(b.plot) - Number(a.plot)); // stable: plots first, then row-major
    const jobs = (world.repairs ??= []);
    let mine = 0;
    for (const j of jobs) if (j.tribe === tribe) mine++;
    if (mine >= MAX_REPAIR_JOBS) jobs.splice(jobs.findIndex((j) => j.tribe === tribe), 1);
    jobs.push({ tribe, until: world.tick + PACING.aiRepairJobTicks, tiles });
    added++;
  }
  return added;
}

/**
 * Drop expired jobs and jobs whose tiles are all flat again (at any height: buildable). A job keeps its restored
 * tiles while others remain, so a tile that a later edit tilts again is still repaired.
 */
export function pruneRepairJobs(world: WorldState): void {
  const jobs = world.repairs;
  if (!jobs || jobs.length === 0) return;
  const t = world.terrain;
  let k = 0;
  for (const j of jobs) {
    if (j.until <= world.tick) continue;
    if (j.tiles.some((c) => !t.isFlat(c.x, c.z))) jobs[k++] = j;
  }
  jobs.length = k;
}

/** Open repair jobs of `tribe` (after pruning), oldest first. */
export function repairJobsOf(world: WorldState, tribe: TribeId): RepairJob[] {
  pruneRepairJobs(world);
  return (world.repairs ?? []).filter((j) => j.tribe === tribe);
}
