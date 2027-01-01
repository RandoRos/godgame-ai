// Pure logic for the raise/lower house-loss warning (#115). No DOM or three.js, runs in Vitest.
import type { TileEditOp } from '../sim/actions';
import { editDestroysHouses, editFloodsHouses } from '../sim/editRisk';
import { housePopulation } from '../sim/people';
import type { TribeId, WorldState } from '../sim/types';
import type { TerrainMode } from './inputLogic';
import type { Tile } from './picking';

/** The op a left click fires: the selected tool, inverted while Shift/Ctrl is held (as in `decideInputMode`). */
export function effectiveTerrainOp(mode: TerrainMode, invert: boolean): TileEditOp | null {
  if (!mode) return null;
  return (mode === 'lower') !== invert ? 'lower' : 'raise';
}

export interface HouseLoss {
  houses: number;
  /** People who leave (at least one per house, as in `removeInvalidHouses`). */
  people: number;
}

/** Count the houses in `ids` that exist in `world` and the people who would leave them. */
export function houseLoss(world: WorldState, ids: readonly number[]): HouseLoss {
  let houses = 0, people = 0;
  for (const h of world.houses) {
    if (!ids.includes(h.id)) continue;
    houses++;
    people += Math.max(1, housePopulation(h));
  }
  return { houses, people };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/**
 * Tooltip text for an edit that destroys (tilts/sinks) or floods the player's houses, or null when none.
 * e.g. "Lowering here destroys 1 house (3 people leave)", "Raising here may flood 2 houses (5 people leave)".
 */
export function editWarningText(op: TileEditOp, destroyed: HouseLoss, flooded: HouseLoss): string | null {
  const verb = op === 'raise' ? 'Raising' : 'Lowering';
  const people = (p: number) => `${plural(p, 'person', 'people')} ${p === 1 ? 'leaves' : 'leave'}`;
  const d = destroyed.houses > 0 ? `destroys ${plural(destroyed.houses, 'house', 'houses')} (${people(destroyed.people)})` : null;
  if (flooded.houses === 0) return d ? `${verb} here ${d}` : null;
  if (!d) return `${verb} here may flood ${plural(flooded.houses, 'house', 'houses')} (${people(flooded.people)})`;
  return `${verb} here ${d} and may flood ${flooded.houses} more (${people(flooded.people)})`;
}

export interface EditWarning {
  text: string;
  /** Tiles of every house at risk (destroyed or flooded), for the amber markers. */
  tiles: Tile[];
  destroyed: number[];
  flooded: number[];
}

export type FloodPredictor = (world: WorldState, tribe: TribeId, x: number, z: number, op: TileEditOp) => number[];

export interface EditWarningCache {
  /** Warning for `tribe` editing tile (x, z) with `op`, or null when no house is at risk. Call per frame. */
  evaluate(world: WorldState, tribe: TribeId, x: number, z: number, op: TileEditOp): EditWarning | null;
  /** How many times the expensive flood predictor has run (for tests and perf checks). */
  floodRuns(): number;
}

/**
 * Per-frame house-loss warning. The tilt check (`editDestroysHouses`) is cheap and runs every call. The flood check
 * (`editFloodsHouses`, a full-map routing pass) is cached and reruns only when the tile, op, tribe,
 * `world.ecology.hydroVersion` (bumped by every terrain-changing action or power) or the set of the tribe's houses changes.
 */
export function createEditWarningCache(floods: FloodPredictor = (w, t, x, z, op) => editFloodsHouses(w, t, x, z, op)): EditWarningCache {
  let key = '';
  let flooded: number[] = [];
  let runs = 0;
  const destroyed: number[] = [];
  return {
    evaluate(world, tribe, x, z, op) {
      let sig = 0, count = 0;
      for (const h of world.houses) {
        if (h.tribe !== tribe) continue;
        count++;
        sig = (Math.imul(sig, 31) + h.id * 4099 + Math.floor(h.z) * 257 + Math.floor(h.x)) | 0;
      }
      const k = `${tribe}|${x}|${z}|${op}|${world.ecology?.hydroVersion ?? -1}|${count}|${sig}`;
      if (k !== key) {
        key = k;
        if (count > 0) { runs++; flooded = floods(world, tribe, x, z, op).slice(); }
        else flooded = [];
      }
      editDestroysHouses(world, tribe, x, z, op, destroyed);
      const floodOnly = flooded.filter((id) => !destroyed.includes(id));
      const text = editWarningText(op, houseLoss(world, destroyed), houseLoss(world, floodOnly));
      if (text === null) return null;
      const tiles: Tile[] = [];
      for (const h of world.houses)
        if (destroyed.includes(h.id) || floodOnly.includes(h.id)) tiles.push({ x: Math.floor(h.x), z: Math.floor(h.z) });
      return { text, tiles, destroyed: destroyed.slice(), flooded: floodOnly };
    },
    floodRuns: () => runs,
  };
}
