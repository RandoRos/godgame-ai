// Pure hover-inspection logic for buildings and walkers. No DOM or three.js, runs in Vitest.
import { FIRE_STAGE_NAMES, fireTicksLeft } from '../sim/fire';
import { bridgeAxisAt } from '../sim/hydrology';
import {
  houseUpgradeInfo, isRaider, isSoldier, walkerCombatStrength, walkerVeteranBonus, type HouseUpgradeInfo,
} from '../sim/people';
import type { Fire, FireStage, House, TribeId, Walker, WorldState } from '../sim/types';

export const HOUSE_NAMES = ['', 'Tent', 'Hut', 'Cottage', 'Manor', 'Castle'] as const;

export interface HouseInspect {
  kind: 'house';
  house: House;
  tribe: TribeId;
  name: string;
  nextName: string | null;
  info: HouseUpgradeInfo;
  /** Short primary upgrade line (e.g. "Upgrading to Hut · 0:32 left" or "Max level"). */
  upgradeLabel: string;
  /** Secondary hint (e.g. "5 / 7 flat tiles in 3×3" when blocked by terrain). */
  requirementLabel: string | null;
  /** Veteran strength training line (e.g. "Strength +2/5 · +1 in 1:18"). */
  trainingLabel: string | null;
  /** Optional ecology summary (fertility / timber bonuses when notable). */
  bonusLabel: string | null;
}

export interface WalkerInspect {
  kind: 'walker';
  walker: Walker;
  tribe: TribeId;
  /** People in the walker. */
  strength: number;
  /** Combat-only veteran bonus on top of `strength` (#58); 0 when none. */
  veteran: number;
  raider: boolean;
  soldier: boolean;
}

export interface BridgeInspect {
  kind: 'bridge';
  x: number;
  z: number;
  axis: 1 | 2;
}

/** A burning house, ruin or forest fire (#77). */
export interface FireInspect {
  kind: 'fire';
  fire: Fire;
  tribe: TribeId;
  /** e.g. "Burning Cottage", "Cottage ruin", "Forest fire". */
  name: string;
  stage: FireStage;
  /** e.g. "Ignition", "Engulfed", "Ruin". */
  stageName: string;
  /** e.g. "Collapses in 0:24" while burning, "Clears in 1:52" for a ruin. */
  timeLabel: string;
  /** Progress through the current stage, 0..1. */
  progress: number;
}

export type TileInspect = HouseInspect | WalkerInspect | BridgeInspect | FireInspect | null;

/** Hover card data for fire `f`: stage and time left (until it burns down, or until the ruin clears). */
export function inspectFire(f: Fire): FireInspect {
  const tier = HOUSE_NAMES[f.level] ?? 'House';
  const name = f.level < 1 ? 'Forest fire' : f.stage === 3 ? `${tier} ruin` : `Burning ${tier}`;
  const left = formatSimCountdown(fireTicksLeft(f));
  const timeLabel = f.stage === 3 ? `Clears in ${left}` : f.level < 1 ? `Burns out in ${left}` : `Burns down in ${left}`;
  const progress = f.stageTicks > 0 ? Math.min(1, Math.max(0, 1 - f.ticksLeft / f.stageTicks)) : 1;
  return { kind: 'fire', fire: f, tribe: f.tribe, name, stage: f.stage, stageName: FIRE_STAGE_NAMES[f.stage], timeLabel, progress };
}

/** Format sim ticks (10 ticks = 1 s at 1x speed) as m:ss. */
export function formatSimCountdown(ticks: number): string {
  const secs = Math.max(0, Math.ceil(ticks / 10));
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Inspect whatever occupies tile (tx, tz): houses, then fires and ruins (#77), then walkers.
 * Returns null on empty ground.
 */
export function inspectTile(world: WorldState, tx: number, tz: number): TileInspect {
  const fire = world.houses.some((h) => Math.floor(h.x) === tx && Math.floor(h.z) === tz)
    ? undefined
    : world.fires?.find((f) => Math.floor(f.x) === tx && Math.floor(f.z) === tz);
  if (fire) return inspectFire(fire);
  for (const h of world.houses) {
    if (Math.floor(h.x) === tx && Math.floor(h.z) === tz) {
      const info = houseUpgradeInfo(world, h);
      const name = HOUSE_NAMES[info.level] ?? `Level ${info.level}`;
      const nextName = info.level < info.maxLevel ? (HOUSE_NAMES[info.level + 1] ?? `Level ${info.level + 1}`) : null;
      let upgradeLabel: string;
      let requirementLabel: string | null = null;
      if (info.downgrading) {
        upgradeLabel = 'Unstable land — downgrading';
        requirementLabel = 'Flatten surrounding tiles to keep this tier';
      } else if (info.level >= info.maxLevel) {
        upgradeLabel = 'Max level reached';
      } else if (info.remainingTicks !== null && nextName) {
        upgradeLabel = `Upgrading to ${nextName} · ${formatSimCountdown(info.remainingTicks)}`;
      } else if (nextName && info.nextNeedGrid) {
        const have = info.nextNeedGrid === 3 ? info.free3x3 : info.free5x5;
        upgradeLabel = `Needs flat land for ${nextName}`;
        requirementLabel = `${have} / ${info.nextNeedTiles} free flat tiles in ${info.nextNeedGrid}×${info.nextNeedGrid}`;
      } else {
        upgradeLabel = 'Stable';
      }
      let trainingLabel: string | null = null;
      if (info.maxVeteranBonus > 0) {
        if (info.veteranBonus >= info.maxVeteranBonus) {
          trainingLabel = `Veteran +${info.veteranBonus} Str (Max)`;
        } else if (info.nextVeteranTicks !== null) {
          trainingLabel = `Training +${info.veteranBonus}/${info.maxVeteranBonus} Str · +1 in ${formatSimCountdown(info.nextVeteranTicks)}`;
        }
      }
      const bonuses: string[] = [];
      if (info.fertilityBonus >= 1.05) bonuses.push(`Fertility ×${info.fertilityBonus.toFixed(2)}`);
      else if (info.fertilityBonus <= 0.92) bonuses.push(`Dry soil ×${info.fertilityBonus.toFixed(2)}`);
      if (info.timberBonus >= 1.05) bonuses.push(`Timber ×${info.timberBonus.toFixed(2)}`);
      return {
        kind: 'house',
        house: h,
        tribe: h.tribe,
        name,
        nextName,
        info,
        upgradeLabel,
        requirementLabel,
        trainingLabel,
        bonusLabel: bonuses.length > 0 ? bonuses.join(' · ') : null,
      };
    }
  }
  // No house on tile: show the walker with the highest fighting strength (people + veteran bonus) standing on it.
  let best: Walker | null = null;
  for (const w of world.walkers) {
    if (Math.floor(w.x) === tx && Math.floor(w.z) === tz) {
      if (!best || walkerCombatStrength(w) > walkerCombatStrength(best)) best = w;
    }
  }
  if (best) {
    return {
      kind: 'walker', walker: best, tribe: best.tribe, strength: best.strength, veteran: walkerVeteranBonus(best),
      raider: isRaider(best), soldier: isSoldier(best),
    };
  }
  const axis = bridgeAxisAt(world, tx, tz);
  if (axis === 1 || axis === 2) {
    return { kind: 'bridge', x: tx, z: tz, axis };
  }
  return null;
}

/** Strength label for a walker card: people, plus the veteran bonus when it has one, e.g. `Str 3 (+2)`. */
export function walkerStrengthLabel(w: Pick<WalkerInspect, 'strength' | 'veteran'>): string {
  return w.veteran > 0 ? `Str ${w.strength} (+${w.veteran})` : `Str ${w.strength}`;
}
