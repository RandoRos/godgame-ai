import type { PlayerAction, PowerId } from '../sim/types';
import {
  actionFor, actionsFor, decideInputMode, levelStepOp, levelTarget,
  type ButtonState, type InputMode, type OrderTargetMode, type TerrainMode, type TileCorners,
} from './inputLogic';
import type { PickResult, Picker, ScreenPos, Tile } from './picking';

export interface BrushActions {
  raise(x: number, z: number): void;
  lower(x: number, z: number): void;
}

export interface Throttle {
  /** True (and records the time) if at least intervalMs elapsed since the last accepted call. */
  tryFire(nowMs: number): boolean;
  reset(): void;
}

export function createThrottle(intervalMs: number): Throttle {
  let last = -Infinity;
  return {
    tryFire(nowMs: number): boolean {
      if (nowMs - last >= intervalMs) {
        last = nowMs;
        return true;
      }
      return false;
    },
    reset(): void {
      last = -Infinity;
    },
  };
}

/** The part of the power bar the input layer needs. `createPowerBar` returns a superset. */
export interface PowerSource {
  selected(): PowerId | null;
  /** False blocks the cast (e.g. not enough mana). Missing means always allowed. */
  affordable?(id: PowerId): boolean;
  /** Left-click terrain tool when no power is selected, or null for the neutral inspect cursor. */
  terrainMode?(): TerrainMode;
  /** False blocks the `op` edit on tile (x, z) (e.g. enemy territory or not enough mana). Missing means allowed. */
  canEdit?(x: number, z: number, op: 'raise' | 'lower'): boolean;
  /** Non-null while the player is aiming an RTS Gather or Attack target click. */
  orderTarget?(): OrderTargetMode | null;
  /** Called after an RTS order click is emitted so the UI can disarm targeting. */
  onOrderIssued?(stance: OrderTargetMode): void;
  /** Called on a quick right-click (no drag) to deselect active tools back to the neutral cursor. */
  onRightCancel?(): void;
}

export interface RepeatTimers {
  set(fn: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export type PointerLike = ScreenPos & ButtonState & { pointerId: number };

/** Delay after the first raise/lower step on a tile before auto-repeat starts (#116). */
export const HOLD_DELAY_MS = 330;
/** Time between repeated raise/lower steps once auto-repeat has started (#116). */
export const HOLD_REPEAT_MS = 200;
/**
 * A pointer move only counts as entering a new tile once the pointer is at least this many px from
 * where the current tile was last targeted. Raising a tile moves its surface under a still cursor, so
 * 1-2 px of hand jitter on a tile edge would otherwise flip the pick back and forth and double-step.
 */
export const DRAG_DEADZONE_PX = 3;
/** How often the hold timer checks whether a repeat is due. Not the repeat rate. */
const HOLD_POLL_MS = 20;

export interface InputControllerDeps {
  pick(pos: ScreenPos): PickResult | null;
  emit(action: PlayerAction): void;
  powers?: PowerSource | null;
  onHover?: (pick: PickResult | null, screen?: ScreenPos | null) => void;
  /** Milliseconds between repeated raise/lower once auto-repeat has started. Default HOLD_REPEAT_MS. */
  intervalMs?: number;
  /** Milliseconds a raise/lower must be held on one tile before auto-repeat starts. Default HOLD_DELAY_MS. */
  holdDelayMs?: number;
  /**
   * Read-only corner heights of tile (x, z), in `tileCornerHeights` order. Enables drag-to-level (#117);
   * without it every tile in a drag gets the armed op. Edits are queued and apply on a later sim tick, so this
   * should return the heights after the queued edits (`createQueuedHeights().cornerHeights` in the sim), or
   * a fast drag or a paused hold overshoots the target.
   */
  cornerHeights?: (x: number, z: number) => TileCorners;
  now?: () => number;
  timers?: RepeatTimers;
}

export interface InputController {
  /** Returns true if a held raise/lower gesture started (caller should capture the pointer). */
  down(e: PointerLike): boolean;
  move(e: ScreenPos): void;
  /** Ends the gesture if it belongs to pointerId. Use for pointerup, pointercancel, lostpointercapture. */
  end(pointerId: number): void;
  leave(): void;
  /** Ends any gesture unconditionally (blur, dispose). */
  cancel(): void;
  isActive(): boolean;
  /**
   * During a drag-to-level (after the target is captured): the op the next step on the last picked tile
   * would fire, or 'level' when that tile already sits at the target. Null otherwise (no gesture, first tile
   * of the drag, or no `cornerHeights`), when the armed op applies. Does not consult `canEdit`.
   */
  levelOp(): LevelOp | null;
}

/** What the next drag-to-level step on the hovered tile does: an edit, or nothing because it is already level. */
export type LevelOp = 'raise' | 'lower' | 'level';

const defaultTimers: RepeatTimers = {
  set: (fn, ms) => setInterval(fn, ms),
  clear: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/** Outcome of one edit attempt: emitted, skipped because the tile is level at the target, or refused by canEdit. */
type EditResult = 'fired' | 'level' | 'refused';

const sameTile = (a: Tile | null, b: Tile): boolean => a !== null && a.x === b.x && a.z === b.z;

/**
 * DOM-free pointer state machine. Powers and orders fire once per click.
 *
 * Raise/lower (#116): pointerdown edits the tile under the cursor at once. Holding on that tile waits
 * `holdDelayMs`, then repeats every `intervalMs`. A pointer move onto a different tile (beyond the
 * DRAG_DEADZONE_PX dead-zone) edits that tile at once and restarts the hold delay; moves within the
 * same tile edit nothing. Only `move()` can start a new tile. Repeat ticks re-pick under the last
 * pointer position (so a camera panning under a held pointer keeps working), but a re-pick that lands
 * on a neighbour, e.g. because the raised surface shifted under the cursor, keeps the current cadence.
 * An edit refused by `canEdit` (territory, mana) uses up no timing: the same step is retried on the
 * next poll and fires as soon as it is allowed.
 *
 * Drag-to-level (#117, needs `cornerHeights`): the first tile gets the armed op (click = 1 step, hold
 * repeats it). When the pointer first moves onto a different tile, `targetH` is captured from the
 * first tile (see `levelTarget`). From then on every tile entered, and every repeat while holding,
 * steps 1 level toward `targetH` in either direction (`levelStepOp`) and does nothing once the tile's
 * corners all equal it, so a sweep terraces a slope without spikes or pits. canEdit is asked about the
 * op that actually fires. A step can disturb corners of tiles already passed (they are shared and the
 * sim propagates the step rule); that is accepted, and re-entering a tile corrects it.
 * Actions are queued and apply on a later sim tick, so `cornerHeights` must include queued edits (see
 * InputControllerDeps.cornerHeights); the controller itself keeps no prediction. A tile that is already level
 * waits `intervalMs` before it is checked again (it only changes when a queued edit lands or the drag moves).
 */
export function createInputController(deps: InputControllerDeps): InputController {
  const repeatMs = deps.intervalMs ?? HOLD_REPEAT_MS;
  const holdDelayMs = deps.holdDelayMs ?? HOLD_DELAY_MS;
  const now = deps.now ?? (() => performance.now());
  const timers = deps.timers ?? defaultTimers;

  let active: { pointerId: number; mode: InputMode } | null = null;
  let pos: ScreenPos | null = null;
  let timer: unknown = null;
  /** Tile last targeted by an edit attempt in this gesture, and the pointer position at that moment. */
  let holdTile: Tile | null = null;
  let anchor: ScreenPos | null = null;
  /** Time the next step on the held tile is due, and whether the tile has had its first step yet. */
  let dueAt = 0;
  let stepped = false;
  /** Drag-to-level state: the first tile and the captured target. */
  let firstTile: Tile | null = null;
  let targetH: number | null = null;
  /** Tile of the last pick (what onHover last reported), for levelOp. */
  let hoverTile: Tile | null = null;

  const pickAt = (p: ScreenPos): PickResult | null => {
    const r = deps.pick(p);
    hoverTile = r?.tile ?? null;
    deps.onHover?.(r, p);
    return r;
  };
  /** The terrain op for tile (x, z): the armed op, or a step toward targetH once captured (null = level). */
  const opFor = (x: number, z: number, armed: 'raise' | 'lower'): 'raise' | 'lower' | null =>
    targetH !== null && deps.cornerHeights ? levelStepOp(deps.cornerHeights(x, z), targetH) : armed;
  /** Emits the edit on r's tile unless the tile is already level at targetH or canEdit refuses it. */
  const tryEdit = (r: PickResult): EditResult => {
    if (!active) return 'refused';
    const armed = active.mode.kind;
    if (armed !== 'raise' && armed !== 'lower') return 'refused';
    const { x, z } = r.tile;
    const op = opFor(x, z, armed);
    if (op === null) return 'level';
    if (deps.powers?.canEdit && !deps.powers.canEdit(x, z, op)) return 'refused';
    deps.emit(actionFor({ kind: op }, r));
    return 'fired';
  };
  /** Capture targetH from the first tile as the drag leaves it (#117). */
  const captureTarget = (): void => {
    if (targetH !== null || !firstTile || !deps.cornerHeights || !active) return;
    const armed = active.mode.kind;
    if (armed !== 'raise' && armed !== 'lower') return;
    targetH = levelTarget(deps.cornerHeights(firstTile.x, firstTile.z), armed);
  };
  /**
   * Advance the schedule after an attempt at time t. Refused attempts leave it due now (retry next poll);
   * an already-level tile is re-checked after repeatMs, without counting as a step.
   */
  const schedule = (res: EditResult, t: number): void => {
    if (res === 'refused') { dueAt = t; return; }
    if (res === 'level') { dueAt = t + repeatMs; return; }
    if (!stepped) { stepped = true; dueAt = t + holdDelayMs; return; }
    dueAt += repeatMs;
    if (dueAt <= t) dueAt = t + repeatMs; // stalled timer: don't burst to catch up
  };
  /** Start holding on a newly entered tile: edit it now and restart the hold delay. */
  const enterTile = (r: PickResult, p: ScreenPos): void => {
    firstTile ??= r.tile;
    holdTile = r.tile;
    anchor = p;
    stepped = false;
    schedule(tryEdit(r), now());
  };
  const tick = (): void => {
    if (!active || !pos) return;
    const t = now();
    if (t < dueAt) return;
    const r = pickAt(pos);
    if (!r) return;
    firstTile ??= r.tile;
    holdTile = r.tile; // a neighbour re-pick is not a new tile: no reset, no extra step
    anchor = pos;
    schedule(tryEdit(r), t);
  };
  const cancel = (): void => {
    active = null;
    holdTile = null;
    anchor = null;
    stepped = false;
    firstTile = null;
    targetH = null;
    if (timer !== null) { timers.clear(timer); timer = null; }
  };

  return {
    down(e) {
      cancel(); // a second pointerdown must never leave an old repeat timer running
      const mode = decideInputMode(
        e, deps.powers?.selected() ?? null, deps.powers?.terrainMode?.() ?? null, deps.powers?.orderTarget?.() ?? null,
      );
      if (!mode) return false;
      pos = { clientX: e.clientX, clientY: e.clientY };
      if (mode.kind === 'order') {
        const r = pickAt(pos);
        if (r) {
          for (const act of actionsFor(mode, r)) deps.emit(act);
          deps.powers?.onOrderIssued?.(mode.stance);
        }
        return false;
      }
      if (mode.kind === 'power') {
        const r = pickAt(pos);
        if (r && (deps.powers?.affordable?.(mode.power) ?? true)) deps.emit(actionFor(mode, r));
        return false;
      }
      active = { pointerId: e.pointerId, mode };
      const r = pickAt(pos);
      if (r) enterTile(r, pos);
      else dueAt = now(); // nothing under the pointer yet: first step fires on the first tick with a hit
      timer = timers.set(tick, HOLD_POLL_MS);
      return true;
    },
    move(e) {
      pos = { clientX: e.clientX, clientY: e.clientY };
      const r = pickAt(pos);
      if (!active || !r || sameTile(holdTile, r.tile)) return;
      if (anchor && Math.hypot(pos.clientX - anchor.clientX, pos.clientY - anchor.clientY) < DRAG_DEADZONE_PX) return;
      captureTarget();
      enterTile(r, pos);
    },
    end(pointerId) {
      if (active && active.pointerId === pointerId) cancel();
    },
    leave() {
      if (active) return; // captured gesture: keep the last position for repeats
      pos = null;
      deps.onHover?.(null, null);
    },
    cancel,
    isActive: () => active !== null,
    levelOp() {
      if (!active || targetH === null || !hoverTile || !deps.cornerHeights) return null;
      return levelStepOp(deps.cornerHeights(hoverTile.x, hoverTile.z), targetH) ?? 'level';
    },
  };
}

export interface InputOptions {
  onHover?: (pick: PickResult | null, screen?: ScreenPos | null) => void;
  /** Milliseconds between repeated raise/lower once auto-repeat has started. Default HOLD_REPEAT_MS. */
  intervalMs?: number;
  /** Milliseconds a raise/lower must be held on one tile before auto-repeat starts. Default HOLD_DELAY_MS. */
  holdDelayMs?: number;
  /** Tile corner heights for drag-to-level (#117). See `InputControllerDeps.cornerHeights`. */
  cornerHeights?: (x: number, z: number) => TileCorners;
}

export interface BrushHandle { dispose(): void }

export interface InputHandle extends BrushHandle {
  /** The controller's drag-to-level op for the hovered tile; see `InputController.levelOp`. Cheap. */
  levelOp(): LevelOp | null;
}

/**
 * Wire pointer input on `dom` to player actions for tribe 0.
 * Left drag applies the power bar's terrain mode (raise by default), Shift/Ctrl+left the opposite;
 * with a power selected, left click casts it.
 * Actions go to `emit`, which should push onto `world.actions` so they apply inside tickWorld.
 */
export function attachInput(
  dom: HTMLElement,
  picker: Picker,
  powers: PowerSource | null,
  emit: (a: PlayerAction) => void,
  opts: InputOptions = {},
): InputHandle {
  const ctl = createInputController({
    pick: (p) => picker.pick(p),
    emit,
    powers,
    onHover: opts.onHover,
    intervalMs: opts.intervalMs,
    holdDelayMs: opts.holdDelayMs,
    cornerHeights: opts.cornerHeights,
  });

  let rightDown: ScreenPos | null = null;
  const onDown = (e: PointerEvent): void => {
    if (e.button === 2) {
      rightDown = { clientX: e.clientX, clientY: e.clientY };
      return;
    }
    if (ctl.down(e)) {
      try { dom.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
  };
  const onMove = (e: PointerEvent): void => ctl.move(e);
  const onEnd = (e: PointerEvent): void => {
    if (e.button === 2 && rightDown) {
      const dist = Math.hypot(e.clientX - rightDown.clientX, e.clientY - rightDown.clientY);
      rightDown = null;
      if (dist < 5) powers?.onRightCancel?.();
      return;
    }
    ctl.end(e.pointerId);
  };
  const onLeave = (): void => ctl.leave();
  const onBlur = (): void => { rightDown = null; ctl.cancel(); };

  dom.addEventListener('pointerdown', onDown);
  dom.addEventListener('pointermove', onMove);
  dom.addEventListener('pointerup', onEnd);
  dom.addEventListener('pointercancel', onEnd);
  dom.addEventListener('lostpointercapture', onEnd);
  dom.addEventListener('pointerleave', onLeave);
  window.addEventListener('pointerup', onEnd); // fallback if capture failed
  window.addEventListener('blur', onBlur);

  return {
    levelOp: () => ctl.levelOp(),
    dispose(): void {
      ctl.cancel();
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerup', onEnd);
      dom.removeEventListener('pointercancel', onEnd);
      dom.removeEventListener('lostpointercapture', onEnd);
      dom.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('blur', onBlur);
    },
  };
}

/**
 * @deprecated Use `attachInput`, which emits queued PlayerActions. Kept so existing wiring compiles;
 * it now shares attachInput's fixed pointer handling. `onHover` receives the nearest vertex as before.
 */
export function attachBrush(
  dom: HTMLElement,
  picker: Picker,
  actions: BrushActions,
  onHover?: (tile: Tile | null) => void,
  intervalMs?: number,
): BrushHandle {
  return attachInput(dom, picker, null, (a) => {
    if (a.kind === 'raise') actions.raise(a.x, a.z);
    else if (a.kind === 'lower') actions.lower(a.x, a.z);
  }, { intervalMs, onHover: onHover && ((p) => onHover(p?.vertex ?? null)) });
}
