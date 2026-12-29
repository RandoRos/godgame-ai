// Pure input decisions. No DOM or three.js, so it runs in Vitest.
import type { PlayerAction, PowerId, TribeId } from '../sim/types';
import type { PickResult } from './picking';

export const PLAYER_TRIBE: TribeId = 0;

export type InputMode =
  | { kind: 'raise' }
  | { kind: 'lower' }
  | { kind: 'power'; power: PowerId }
  | { kind: 'banner' };

export interface ButtonState { button: number; shiftKey: boolean; ctrlKey: boolean }

/** Left-click terrain tool chosen in the power bar. */
export type TerrainMode = 'raise' | 'lower';

/**
 * What a pointerdown does. Left button only (middle/right belong to the camera).
 * A selected power wins over terrain editing. Otherwise plain left applies `terrain`
 * (default 'raise') and Shift/Ctrl+left applies the opposite.
 */
export function decideInputMode(
  e: ButtonState, selected: PowerId | null, terrain: TerrainMode = 'raise', bannerArmed = false,
): InputMode | null {
  if (e.button !== 0) return null;
  if (bannerArmed) return { kind: 'banner' };
  if (selected) return { kind: 'power', power: selected };
  const invert = e.shiftKey || e.ctrlKey;
  return { kind: (terrain === 'lower') !== invert ? 'lower' : 'raise' };
}

/** Raise/lower, banners and powers all target the tile under the cursor (integer tile coords). */
export function actionFor(mode: InputMode, pick: PickResult, tribe: TribeId = PLAYER_TRIBE): PlayerAction {
  const { x, z } = pick.tile;
  if (mode.kind === 'banner') return { kind: 'placeBanner', tribe, x, z };
  if (mode.kind === 'power') return { kind: 'power', tribe, power: mode.power, x, z };
  return { kind: mode.kind, tribe, x, z };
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
