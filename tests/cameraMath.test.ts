import { describe, expect, it } from 'vitest';
import { angleDelta, clamp, damp, dampAngle, orbitOffset, panDelta, zoomDist } from '../src/ui/cameraMath';

describe('cameraMath', () => {
  it('clamps', () => {
    expect(clamp(5, 0, 3)).toBe(3);
    expect(clamp(-1, 0, 3)).toBe(0);
  });
  it('damp converges and is dt-consistent', () => {
    expect(damp(0, 10, 10, 0)).toBe(0);
    expect(damp(0, 10, 10, 10)).toBeCloseTo(10, 4);
    const once = damp(0, 10, 5, 0.2);
    const twice = damp(damp(0, 10, 5, 0.1), 10, 5, 0.1);
    expect(twice).toBeCloseTo(once, 9);
  });
  it('angleDelta takes shortest path', () => {
    expect(angleDelta(0.1, Math.PI * 2 - 0.1)).toBeCloseTo(-0.2, 9);
    expect(angleDelta(Math.PI * 2 - 0.1, 0.1)).toBeCloseTo(0.2, 9);
  });
  it('dampAngle wraps', () => {
    expect(dampAngle(-3, 3, 100, 1)).toBeCloseTo(3 - 2 * Math.PI, 3);
  });
  it('panDelta at yaw 0: forward is -z, right is +x', () => {
    const f = panDelta(0, 0, 1, 10, 1);
    expect(f.dx).toBeCloseTo(0); expect(f.dz).toBeCloseTo(-10);
    const r = panDelta(0, 1, 0, 10, 1);
    expect(r.dx).toBeCloseTo(10); expect(r.dz).toBeCloseTo(0);
  });
  it('panDelta rotates with yaw and normalises diagonals', () => {
    const f = panDelta(Math.PI / 2, 0, 1, 10, 1); // camera on +x, looks toward -x
    expect(f.dx).toBeCloseTo(-10); expect(f.dz).toBeCloseTo(0);
    const d = panDelta(0, 1, 1, 10, 1);
    expect(Math.hypot(d.dx, d.dz)).toBeCloseTo(10);
    expect(panDelta(0, 0, 0, 10, 1)).toEqual({ dx: 0, dz: 0 });
  });
  it('zoomDist clamps and direction is right', () => {
    expect(zoomDist(50, 100, 10, 100)).toBeGreaterThan(50);
    expect(zoomDist(50, -100, 10, 100)).toBeLessThan(50);
    expect(zoomDist(50, 1e6, 10, 100)).toBe(100);
    expect(zoomDist(50, -1e6, 10, 100)).toBe(10);
  });
  it('orbitOffset has correct length and height', () => {
    const o = orbitOffset(0.7, Math.PI / 6, 20);
    expect(Math.hypot(o.x, o.y, o.z)).toBeCloseTo(20);
    expect(o.y).toBeCloseTo(10);
  });
});
