// Pure input decisions. No DOM or three.js, so it runs in Vitest.
import { MAX_HEIGHT, MIN_HEIGHT } from '../sim/terrain';
import type { PlayerAction, PowerId, TribeId } from '../sim/types';
import type { PickResult } from './picking';

export const PLAYER_TRIBE: TribeId = 0;

/** RTS target-click order modes (select order, then click map to place banner + set stance). */
export type OrderTargetMode = 'settle' | 'gather' | 'attack';

export type InputMode =
  | { kind: 'raise' }
  | { kind: 'lower' }
  | { kind: 'power'; power: PowerId }
  | { kind: 'order'; stance: OrderTargetMode };

export interface ButtonState { button: number; shiftKey: boolean; ctrlKey: boolean }

/** Left-click terrain tool chosen in the power bar, or null for the neutral inspect cursor. */
export type TerrainMode = 'raise' | 'lower' | null;

/**
 * What a pointerdown does. Left button only (middle/right belong to the camera).
 * An armed RTS order wins first, then a selected power, then an armed terrain tool
 * (Shift/Ctrl+left inverts raise/lower). When no tool is selected (null), left-click does nothing.
 */
export function decideInputMode(
  e: ButtonState, selected: PowerId | null, terrain: TerrainMode = null, orderTarget: OrderTargetMode | null = null,
): InputMode | null {
  if (e.button !== 0) return null;
  if (orderTarget) return { kind: 'order', stance: orderTarget };
  if (selected) return { kind: 'power', power: selected };
  if (!terrain) return null;
  const invert = e.shiftKey || e.ctrlKey;
  return { kind: (terrain === 'lower') !== invert ? 'lower' : 'raise' };
}

/** Single primary action for raise/lower, powers, or banner placement (tile coords). */
export function actionFor(mode: InputMode, pick: PickResult, tribe: TribeId = PLAYER_TRIBE): PlayerAction {
  const { x, z } = pick.tile;
  if (mode.kind === 'order') return { kind: 'placeBanner', tribe, x, z };
  if (mode.kind === 'power') return { kind: 'power', tribe, power: mode.power, x, z };
  return { kind: mode.kind, tribe, x, z };
}

/** Full list of queued sim actions for a click in `mode` (RTS orders emit both placeBanner + setStance). */
export function actionsFor(mode: InputMode, pick: PickResult, tribe: TribeId = PLAYER_TRIBE): PlayerAction[] {
  if (mode.kind === 'order') {
    const { x, z } = pick.tile;
    return [
      { kind: 'placeBanner', tribe, x, z },
      { kind: 'setStance', tribe, stance: mode.stance },
    ];
  }
  return [actionFor(mode, pick, tribe)];
}

export function canAfford(mana: number, cost: number): boolean {
  return mana >= cost;
}

/** Clicking the selected power again deselects it. */
export function toggleSelection(current: PowerId | null, id: PowerId): PowerId | null {
  return current === id ? null : id;
}

/** Clicking the active Raise/Lower tool again deselects it back to the neutral inspect cursor. */
export function toggleTerrainMode(current: TerrainMode, target: 'raise' | 'lower'): TerrainMode {
  return current === target ? null : target;
}

export interface KeyState { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }

export type HotkeyResult = { kind: 'select'; id: PowerId } | { kind: 'clear' } | null;

/** Map a keydown to a power-bar command. Modified keys are ignored so browser shortcuts still work. */
export function matchHotkey(e: KeyState, powers: readonly { id: PowerId; key: string }[]): HotkeyResult {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'Escape') return { kind: 'clear' };
  const p = powers.find((q) => q.key === e.key);
  return p ? { kind: 'select', id: p.id } : null;
}

/** Tile corner heights in `tileCornerHeights` order: (x,z), (x+1,z), (x,z+1), (x+1,z+1). */
export type TileCorners = readonly number[];

/**
 * Drag-to-level target (#117) from the first tile of a drag: its height if flat, else its highest
 * corner for raise and its lowest corner for lower (the effective op, after Shift/Ctrl inversion).
 */
export function levelTarget(corners: TileCorners, op: 'raise' | 'lower'): number {
  const h = op === 'raise' ? Math.max(...corners) : Math.min(...corners);
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, h)); // never a target the sim can't reach
}

/**
 * One drag-to-level step (#117): raise if any corner is below `target`, else lower if any corner is
 * above it, else null (the tile is level at the target).
 */
export function levelStepOp(corners: TileCorners, target: number): 'raise' | 'lower' | null {
  if (corners.some((h) => h < target)) return 'raise';
  if (corners.some((h) => h > target)) return 'lower';
  return null;
}

/**
 * Corners after one sim tile step (mirrors `raiseTile`/`lowerTile`): raise lifts the lowest corners
 * by one, lower drops the highest, and nothing moves at MAX_HEIGHT/MIN_HEIGHT. Ignores propagation;
 * used only to predict an edit that is still waiting in the action queue.
 */
export function predictTileStep(corners: TileCorners, op: 'raise' | 'lower'): number[] {
  const pick = op === 'raise' ? Math.min(...corners) : Math.max(...corners);
  if (op === 'raise' ? pick >= MAX_HEIGHT : pick <= MIN_HEIGHT) return [...corners];
  const d = op === 'raise' ? 1 : -1;
  return corners.map((h) => (h === pick ? h + d : h));
}
