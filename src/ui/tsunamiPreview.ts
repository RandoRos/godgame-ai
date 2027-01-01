// Tsunami brush preview (#44): the sim's own predictor, cached per hovered tile and tick. No DOM, no three.js.
import { predictTsunami, type TsunamiPlan } from '../sim/tsunami';
import type { WorldState } from '../sim/types';
import type { Tile } from './picking';

export interface TsunamiPreviewCache {
  /**
   * The wave a Tsunami cast on `tile` would send, or null when the tile is not a valid coastal target. Aims at the
   * tile centre, like the power click in main.ts, so the preview is exactly what `castPower` will do this tick.
   */
  evaluate(world: WorldState, tile: Tile | null): TsunamiPlan | null;
  /** How many times the predictor has run (tests and perf checks). */
  runs(): number;
}

/** Reruns `predictTsunami` only when the hovered tile or the world tick changes (terrain and rivers change only in ticks). */
export function createTsunamiPreviewCache(predict = predictTsunami): TsunamiPreviewCache {
  let key = '';
  let plan: TsunamiPlan | null = null;
  let count = 0;
  return {
    evaluate(world, tile) {
      if (!tile) return null;
      const k = `${tile.x},${tile.z},${world.tick},${world.terrain.size}`;
      if (k !== key) {
        key = k;
        count++;
        plan = predict(world, tile.x + 0.5, tile.z + 0.5);
      }
      return plan;
    },
    runs: () => count,
  };
}
