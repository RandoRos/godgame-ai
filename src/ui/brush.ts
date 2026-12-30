import type { PlayerAction, PowerId } from '../sim/types';
import {
  actionFor, actionsFor, decideInputMode, type ButtonState, type InputMode, type OrderTargetMode, type TerrainMode,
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

export interface InputControllerDeps {
  pick(pos: ScreenPos): PickResult | null;
  emit(action: PlayerAction): void;
  powers?: PowerSource | null;
  onHover?: (pick: PickResult | null, screen?: ScreenPos | null) => void;
  /** Milliseconds between repeated raise/lower while held. Default 90. */
  intervalMs?: number;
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
}

const defaultTimers: RepeatTimers = {
  set: (fn, ms) => setInterval(fn, ms),
  clear: (h) => clearInterval(h as ReturnType<typeof setInterval>),
};

/**
 * DOM-free pointer state machine. Raise/lower repeat while held, re-picking under the last
 * pointer position each time so a moving camera or a still pointer always targets the current tile.
 * Powers fire once per click.
 */
export function createInputController(deps: InputControllerDeps): InputController {
  const intervalMs = deps.intervalMs ?? 90;
  const now = deps.now ?? (() => performance.now());
  const timers = deps.timers ?? defaultTimers;
  const throttle = createThrottle(intervalMs);

  let active: { pointerId: number; mode: InputMode } | null = null;
  let pos: ScreenPos | null = null;
  let timer: unknown = null;

  const pickAt = (p: ScreenPos): PickResult | null => {
    const r = deps.pick(p);
    deps.onHover?.(r, p);
    return r;
  };
  const apply = (): void => {
    if (!active || !pos) return;
    const r = pickAt(pos);
    if (!r || !throttle.tryFire(now())) return;
    if ((active.mode.kind === 'raise' || active.mode.kind === 'lower') && deps.powers?.canEdit && !deps.powers.canEdit(r.tile.x, r.tile.z, active.mode.kind)) {
      return;
    }
    deps.emit(actionFor(active.mode, r));
  };
  const cancel = (): void => {
    active = null;
    throttle.reset();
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
      apply();
      timer = timers.set(apply, Math.max(16, intervalMs / 2));
      return true;
    },
    move(e) {
      pos = { clientX: e.clientX, clientY: e.clientY };
      if (active) apply();
      else pickAt(pos);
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
  };
}

export interface InputOptions {
  onHover?: (pick: PickResult | null, screen?: ScreenPos | null) => void;
  intervalMs?: number;
}

export interface BrushHandle { dispose(): void }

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
): BrushHandle {
  const ctl = createInputController({
    pick: (p) => picker.pick(p),
    emit,
    powers,
    onHover: opts.onHover,
    intervalMs: opts.intervalMs,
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
  intervalMs = 90,
): BrushHandle {
  return attachInput(dom, picker, null, (a) => {
    if (a.kind === 'raise') actions.raise(a.x, a.z);
    else if (a.kind === 'lower') actions.lower(a.x, a.z);
  }, { intervalMs, onHover: onHover && ((p) => onHover(p?.vertex ?? null)) });
}
