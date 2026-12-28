import type { Picker, Tile } from './picking';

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

export interface BrushHandle { dispose(): void }

export function attachBrush(
  dom: HTMLElement,
  picker: Picker,
  actions: BrushActions,
  onHover?: (tile: Tile | null) => void,
  intervalMs = 90,
): BrushHandle {
  const throttle = createThrottle(intervalMs);
  let mode: 'raise' | 'lower' | null = null;
  let tile: Tile | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const apply = (): void => {
    if (!mode || !tile) return;
    if (!throttle.tryFire(performance.now())) return;
    actions[mode](tile.x, tile.z);
  };
  const stop = (): void => {
    mode = null;
    throttle.reset();
    if (timer !== null) { clearInterval(timer); timer = null; }
  };

  const onDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    mode = e.shiftKey || e.ctrlKey ? 'lower' : 'raise';
    tile = picker.pickTile(e);
    onHover?.(tile);
    apply();
    // Re-apply while held even if the pointer is still.
    timer = setInterval(apply, Math.max(16, intervalMs / 2));
  };
  const onMove = (e: PointerEvent): void => {
    tile = picker.pickTile(e);
    onHover?.(tile);
    if (mode) apply();
  };
  const onLeave = (): void => { tile = null; onHover?.(null); };

  dom.addEventListener('pointerdown', onDown);
  dom.addEventListener('pointermove', onMove);
  dom.addEventListener('pointerleave', onLeave);
  window.addEventListener('pointerup', stop);
  window.addEventListener('blur', stop);

  return {
    dispose(): void {
      stop();
      dom.removeEventListener('pointerdown', onDown);
      dom.removeEventListener('pointermove', onMove);
      dom.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('blur', stop);
    },
  };
}
