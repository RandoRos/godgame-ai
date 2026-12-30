// House fires (#77): a house that falls to a siege burns down instead of changing owner. Pure TS, deterministic.
// `igniteHouse` (people.ts) turns a house into a fire; `stepFires` (called once per tick from tickWorld) runs each
// fire through its stages, clears ruins, puts out fires that water reaches, and, only with PACING.fireSpread on,
// spreads fire to nearby houses and forest.
import { FOREST_TREE_THRESHOLD, markEcoVisible } from './ecology';
import { emitEvent } from './events';
import { isRiverTile } from './hydrology';
import { PACING } from './pacing';
import { allocId, fireAt, igniteHouse } from './people';
import { isWaterTile } from './terrain';
import type { Fire, FireStage, WorldState } from './types';

/** Display names of the fire stages, indexed by stage. */
export const FIRE_STAGE_NAMES = ['', 'Ignition', 'Engulfed', 'Ruin'] as const;

/** True while `f` is burning (ignition or engulfed); ruins and cleared fires don't spread. */
export const isBurning = (f: Fire): boolean => f.stage < 3;

/** Ticks until fire `f` stops burning (ruin forms), or until its ruin clears when it is already a ruin. */
export function fireTicksLeft(f: Fire): number {
  return f.stage === 1 ? f.ticksLeft + PACING.fireStageTicks[2] : f.ticksLeft;
}

/** Water tile for fire purposes: sea, lake or flowing river. */
const wet = (world: WorldState, tx: number, tz: number): boolean =>
  isWaterTile(world.terrain, tx, tz) || isRiverTile(world, tx, tz);

/**
 * Advance every fire by one tick: stage 1 -> 2 (`houseBurning` stage 2) -> 3 (`houseBurning` stage 3 and
 * `houseBurnedDown`; a forest fire clears the tile's forest) -> cleared (`ruinCleared`). A fire whose tile turns to
 * water goes out at once (house fires emit `ruinCleared`). With `PACING.fireSpread`, burning fires that existed at
 * the start of the tick then spread (`spreadFire`). Forest fires emit no events.
 */
export function stepFires(world: WorldState, rng: () => number): void {
  const fires = world.fires;
  if (!fires || fires.length === 0) return;
  let j = 0;
  for (let i = 0; i < fires.length; i++) {
    const f = fires[i]!;
    const tx = Math.floor(f.x), tz = Math.floor(f.z);
    let gone = wet(world, tx, tz);
    if (!gone && --f.ticksLeft <= 0) {
      if (f.stage === 3) gone = true;
      else enterStage(world, f, (f.stage + 1) as FireStage);
    }
    if (gone) {
      if (f.level > 0) emitEvent(world, { kind: 'ruinCleared', tick: world.tick, id: f.id, tribe: f.tribe, x: f.x, z: f.z, level: f.level });
      continue;
    }
    fires[j++] = f;
  }
  fires.length = j;
  if (!PACING.fireSpread) return;
  const n = fires.length; // fires started by spread this tick begin spreading next tick
  for (let i = 0; i < n; i++) {
    const f = fires[i]!;
    if (isBurning(f)) spreadFire(world, f, rng);
  }
}

function enterStage(world: WorldState, f: Fire, stage: FireStage): void {
  f.stage = stage;
  f.stageTicks = PACING.fireStageTicks[stage];
  f.ticksLeft = f.stageTicks;
  if (f.level > 0) {
    emitEvent(world, { kind: 'houseBurning', tick: world.tick, id: f.id, tribe: f.tribe, x: f.x, z: f.z, level: f.level, stage });
    if (stage === 3) emitEvent(world, { kind: 'houseBurnedDown', tick: world.tick, id: f.id, tribe: f.tribe, x: f.x, z: f.z, level: f.level });
    return;
  }
  const eco = world.ecology;
  if (stage === 3 && eco) {
    const t = Math.floor(f.z) * eco.size + Math.floor(f.x);
    if (eco.forest[t]! > 0) { eco.forest[t] = 0; markEcoVisible(eco); }
  }
}

/**
 * Tiles fire `f` can reach within `PACING.fireSpreadRadius` (Chebyshev), as a (2r+1)^2 mask around it. With
 * `PACING.fireWaterBreak` a tile counts only when an 8-neighbour path over land inside the box joins it to the fire.
 */
function reachMask(world: WorldState, f: Fire): Uint8Array {
  const r = PACING.fireSpreadRadius, side = 2 * r + 1, size = world.terrain.size;
  const cx = Math.floor(f.x), cz = Math.floor(f.z);
  const mask = new Uint8Array(side * side);
  const ok = (x: number, z: number) => x >= 0 && z >= 0 && x < size && z < size;
  if (!PACING.fireWaterBreak) {
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) if (ok(cx + dx, cz + dz)) mask[(dz + r) * side + dx + r] = 1;
    return mask;
  }
  const stack = [r * side + r];
  mask[r * side + r] = 1;
  while (stack.length > 0) {
    const k = stack.pop()!;
    const kx = k % side, kz = (k - kx) / side;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = kx + dx, nz = kz + dz;
        if (nx < 0 || nz < 0 || nx >= side || nz >= side) continue;
        const m = nz * side + nx;
        if (mask[m]) continue;
        const wx = cx + nx - r, wz = cz + nz - r;
        if (!ok(wx, wz) || wet(world, wx, wz)) continue;
        mask[m] = 1;
        stack.push(m);
      }
    }
  }
  return mask;
}

/**
 * With `PACING.fireSpread` on: burning fire `f` ignites each reachable house within the radius with
 * `fireSpreadHouseChance` (`igniteHouse`, byTribe null), then each reachable wooded tile (forest >=
 * FOREST_TREE_THRESHOLD, no fire or house on it) with `fireSpreadForestChance`. Order is fixed (houses in array order,
 * then tiles row-major), so a seed always gives the same spread.
 */
export function spreadFire(world: WorldState, f: Fire, rng: () => number): void {
  const r = PACING.fireSpreadRadius, side = 2 * r + 1;
  const cx = Math.floor(f.x), cz = Math.floor(f.z);
  const mask = reachMask(world, f);
  const near = world.houses.filter((h) => {
    const dx = Math.floor(h.x) - cx, dz = Math.floor(h.z) - cz;
    return Math.max(Math.abs(dx), Math.abs(dz)) <= r && mask[(dz + r) * side + dx + r] === 1;
  });
  for (const h of near) if (rng() < PACING.fireSpreadHouseChance) igniteHouse(world, h, null);
  const eco = world.ecology;
  if (!eco || PACING.fireSpreadForestChance <= 0) return;
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      if ((dx === 0 && dz === 0) || !mask[(dz + r) * side + dx + r]) continue;
      const x = cx + dx, z = cz + dz;
      if (eco.forest[z * eco.size + x]! < FOREST_TREE_THRESHOLD || fireAt(world, x, z)) continue;
      if (world.houses.some((h) => Math.floor(h.x) === x && Math.floor(h.z) === z)) continue;
      if (rng() >= PACING.fireSpreadForestChance) continue;
      const stageTicks = PACING.fireStageTicks[1];
      world.fires!.push({ id: allocId(world), tribe: f.tribe, x: x + 0.5, z: z + 0.5, level: 0, stage: 1, ticksLeft: stageTicks, stageTicks });
    }
  }
}
