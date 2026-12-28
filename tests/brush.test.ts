import { describe, expect, it } from 'vitest';
import { createThrottle } from '../src/ui/brush';
import { worldToTile } from '../src/ui/picking';

describe('createThrottle', () => {
  it('fires first call, then blocks until interval elapses', () => {
    const t = createThrottle(100);
    expect(t.tryFire(1000)).toBe(true);
    expect(t.tryFire(1050)).toBe(false);
    expect(t.tryFire(1100)).toBe(true);
    expect(t.tryFire(1199)).toBe(false);
  });
  it('reset allows immediate fire', () => {
    const t = createThrottle(100);
    t.tryFire(0);
    t.reset();
    expect(t.tryFire(1)).toBe(true);
  });
});

describe('worldToTile', () => {
  it('rounds to nearest vertex and clamps', () => {
    expect(worldToTile(3.4, 7.6, 64)).toEqual({ x: 3, z: 8 });
    expect(worldToTile(-5, 100, 64)).toEqual({ x: 0, z: 64 });
  });
});
