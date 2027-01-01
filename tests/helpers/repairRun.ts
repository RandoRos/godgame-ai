// Headless repair-speed scenario (#98): the player quakes the rival's town, then we watch the rival fix it.
// Uses only APIs that exist on main too, so the same file can measure the old behaviour.
import {
  GRID_SIZE, createTerrain, createWorld, densestSpot, drainEvents, isEnemyTerritory, mulberry32, queueAction, tickWorld,
} from '../../src/sim';
import type { WorldState } from '../../src/sim';

export interface RepairRun {
  seed: readonly [number, number];
  /** Rival mana right before the quake. */
  mana: number;
  /** Tiles in the quake area that were flat before and are not after the quake. */
  damaged: number;
  /** Share of `damaged` that is flat again, sampled every 30 s for 5 min (index 0 = 30 s). */
  flatShare: number[];
  /**
   * At 3 min: damaged tiles still not flat that the rival may not fix, because a corner is a house corner (any tribe)
   * or the tile is the player's territory.
   */
  pinned: number;
  /** Rival houses destroyed by the quake (plots). */
  plots: number;
  /** Ticks from the quake until the rival builds a house on one of those plots again, or null within 5 min. */
  rebuildTicks: number | null;
}

/**
 * Play `seed` passively until `atTick`, then queue a player Earthquake on the rival's densest spot and run 5 game
 * minutes. `extraMana` is added to the rival's mana at the quake; `noRepair` drops `world.repairs` every tick (the
 * flattening without repair jobs, as on main).
 */
export function runRepairScenario(
  seed: readonly [number, number], atTick = 12 * 600, extraMana = 0, noRepair = false,
): RepairRun {
  const w: WorldState = createWorld(createTerrain(GRID_SIZE, seed[0]), seed[1]);
  const rng = mulberry32(12345);
  while (w.tick < atTick) { tickWorld(w, rng); drainEvents(w); }
  const spot = densestSpot(w, 1)!;
  const t = w.terrain;
  const r = 6;
  const flatBefore: number[] = [];
  for (let z = Math.max(0, Math.floor(spot[1]) - r); z <= Math.min(t.size - 1, Math.floor(spot[1]) + r); z++)
    for (let x = Math.max(0, Math.floor(spot[0]) - r); x <= Math.min(t.size - 1, Math.floor(spot[0]) + r); x++)
      if (t.isFlat(x, z)) flatBefore.push(z * t.size + x);
  w.mana[1] += extraMana;
  const mana = w.mana[1];
  w.mana[0] = Math.max(w.mana[0], 60);
  queueAction(w, { kind: 'power', tribe: 0, power: 'earthquake', x: spot[0], z: spot[1] });
  tickWorld(w, rng);
  const quakeTick = w.tick;
  const damaged = flatBefore.filter((i) => !t.isFlat(i % t.size, Math.floor(i / t.size)));
  const plots = new Set<number>();
  let rebuildTicks: number | null = null;
  const flatShare: number[] = [];
  let pinned = 0;
  const scan = () => {
    for (const e of drainEvents(w)) {
      if ((e.kind !== 'houseDestroyed' && e.kind !== 'houseBuilt') || e.tribe !== 1) continue;
      const i = Math.floor(e.z) * t.size + Math.floor(e.x);
      if (e.kind === 'houseDestroyed' && e.tick <= quakeTick + 1) plots.add(i);
      else if (e.kind === 'houseBuilt' && plots.has(i) && rebuildTicks === null) rebuildTicks = e.tick - quakeTick;
    }
  };
  scan();
  for (let s = 1; s <= 10; s++) {
    while (w.tick < quakeTick + s * 300) {
      if (noRepair) delete (w as { repairs?: unknown }).repairs;
      tickWorld(w, rng);
      scan();
    }
    const fixed = damaged.filter((i) => t.isFlat(i % t.size, Math.floor(i / t.size))).length;
    flatShare.push(damaged.length > 0 ? fixed / damaged.length : 1);
    if (s === 6) pinned = damaged.filter((i) => isPinned(w, i % t.size, Math.floor(i / t.size))).length;
  }
  return { seed, mana, damaged: damaged.length, flatShare, pinned, plots: plots.size, rebuildTicks };
}

/** A non-flat tile the rival may not edit: a corner is a house corner, or it is the player's territory. */
function isPinned(w: WorldState, x: number, z: number): boolean {
  if (w.terrain.isFlat(x, z)) return false;
  if (isEnemyTerritory(w, 1, x, z)) return true;
  return w.houses.some((h) => {
    const hx = Math.floor(h.x), hz = Math.floor(h.z);
    return hx >= x - 1 && hx <= x + 1 && hz >= z - 1 && hz <= z + 1;
  });
}

/** Share of the damaged tiles the rival may edit that are flat at 3 min. */
export function unpinnedShare(r: RepairRun): number {
  const free = r.damaged - r.pinned;
  return free > 0 ? (r.flatShare[5]! * r.damaged) / free : 1;
}

/** Markdown table of repair runs. */
export function formatRepairTable(rows: readonly RepairRun[]): string {
  const head = '| Seed | Rival mana | Damaged tiles | Flat at 1 / 2 / 3 / 5 min | Pinned at 3 min | Flat at 3 min, unpinned | Plots lost | Rebuilt on a plot after |';
  const sep = '|---|---|---|---|---|---|---|---|';
  const pct = (v: number | undefined) => `${Math.round((v ?? 0) * 100)}%`;
  const body = rows.map((r) => `| (${r.seed[0]},${r.seed[1]}) | ${r.mana.toFixed(0)} | ${r.damaged} | ` +
    `${pct(r.flatShare[1])} / ${pct(r.flatShare[3])} / ${pct(r.flatShare[5])} / ${pct(r.flatShare[9])} | ${r.pinned} | ` +
    `${pct(unpinnedShare(r))} | ${r.plots} | ` +
    `${r.rebuildTicks === null ? 'not in 5 min' : `${(r.rebuildTicks / 600).toFixed(1)} min`} |`);
  return [head, sep, ...body].join('\n');
}
