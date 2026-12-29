// Pure input decisions. No DOM or three.js, so it runs in Vitest.
import type { PlayerAction, PowerId, TribeId } from '../sim/types';
import type { PickResult } from './picking';

export const PLAYER_TRIBE: TribeId = 0;

/** RTS target-click order modes (select order, then click map to place banner + set stance). */
export type OrderTargetMode = 'gather' | 'attack';

export type InputMode =
  | { kind: 'raise' }
  | { kind: 'lower' }
  | { kind: 'power'; power: PowerId }
  | { kind: 'order'; stance: OrderTargetMode };

export interface ButtonState { button: number; shiftKey: boolean; ctrlKey: boolean }

/** Left-click terrain tool chosen in the power bar. */
export type TerrainMode = 'raise' | 'lower';

/**
 * What a pointerdown does. Left button only (middle/right belong to the camera).
 * An armed RTS order wins first, then a selected power, otherwise plain left applies `terrain`
 * (default 'raise') and Shift/Ctrl+left applies the opposite.
 */
export function decideInputMode(
  e: ButtonState, selected: PowerId | null, terrain: TerrainMode = 'raise', orderTarget: OrderTargetMode | null = null,
): InputMode | null {
  if (e.button !== 0) return null;
  if (orderTarget) return { kind: 'order', stance: orderTarget };
  if (selected) return { kind: 'power', power: selected };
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

export interface KeyState { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }

export type HotkeyResult = { kind: 'select'; id: PowerId } | { kind: 'clear' } | null;

/** Map a keydown to a power-bar command. Modified keys are ignored so browser shortcuts still work. */
export function matchHotkey(e: KeyState, powers: readonly { id: PowerId; key: string }[]): HotkeyResult {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'Escape') return { kind: 'clear' };
  const p = powers.find((q) => q.key === e.key);
  return p ? { kind: 'select', id: p.id } : null;
}
