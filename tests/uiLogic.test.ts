import { describe, expect, it } from 'vitest';
import { barFractions, cooldownView, manaRing } from '../src/ui/hudLogic';
import { heightColor, mapToWorld, mapTransform, terrainPixels, worldToMap } from '../src/ui/minimapLogic';
import { rayToGround } from '../src/ui/cameraMath';
import { decideInputMode } from '../src/ui/inputLogic';
import { createInputController } from '../src/ui/brush';
import type { PlayerAction } from '../src/sim/types';

describe('barFractions', () => {
  it('leader fills, other is proportional, zeros and junk are safe', () => {
    expect(barFractions(10, 5)).toEqual([1, 0.5]);
    expect(barFractions(0, 4)).toEqual([0, 1]);
    expect(barFractions(0, 0)).toEqual([0, 0]);
    expect(barFractions(-3, Number.NaN)).toEqual([0, 0]);
  });
});

describe('manaRing', () => {
  const costs = [25, 60, 300];
  it('tracks progress toward the cheapest unaffordable cost', () => {
    expect(manaRing(10, costs)).toEqual({ fraction: 0.4, nextCost: 25 });
    expect(manaRing(30, costs)).toEqual({ fraction: 0.5, nextCost: 60 });
    expect(manaRing(25, costs).nextCost).toBe(60);
  });
  it('is full once everything is affordable, empty with no costs', () => {
    expect(manaRing(500, costs)).toEqual({ fraction: 1, nextCost: null });
    expect(manaRing(5, [])).toEqual({ fraction: 0, nextCost: null });
    expect(manaRing(Number.NaN, costs)).toEqual({ fraction: 0, nextCost: 25 });
  });
});

describe('minimap transform', () => {
  it('centre maps to centre, and mapToWorld inverts worldToMap at any yaw', () => {
    for (const yaw of [0, Math.PI / 4, 1.3, -2.2]) {
      const t = mapTransform(64, 200, yaw, true);
      const c = worldToMap(32, 32, t);
      expect(c.x).toBeCloseTo(100);
      expect(c.y).toBeCloseTo(100);
      for (const [x, z] of [[0, 0], [64, 10], [5.5, 47.25]] as const) {
        const p = worldToMap(x, z, t);
        const w = mapToWorld(p.x, p.y, t);
        expect(w.x).toBeCloseTo(x);
        expect(w.z).toBeCloseTo(z);
      }
    }
  });
  it('camera forward points up on a rotated map', () => {
    const yaw = 0.7;
    const t = mapTransform(64, 200, yaw, true);
    // Forward (away from camera) is -(sin yaw, cos yaw).
    const p = worldToMap(32 - Math.sin(yaw) * 10, 32 - Math.cos(yaw) * 10, t);
    expect(p.x).toBeCloseTo(100);
    expect(p.y).toBeLessThan(100);
  });
  it('without rotation the map fills the canvas exactly', () => {
    const t = mapTransform(64, 256, 1, false);
    expect(worldToMap(0, 0, t)).toEqual({ x: 0, y: 0 });
    expect(worldToMap(64, 64, t)).toEqual({ x: 256, y: 256 });
  });
});

describe('terrain colours', () => {
  it('water is blue-dominant, land green-dominant, cliffs browner', () => {
    const [wr, , wb] = heightColor(-3);
    expect(wb).toBeGreaterThan(wr);
    const [gr, gg] = heightColor(3);
    expect(gg).toBeGreaterThan(gr);
    const cliff = heightColor(3, 1);
    expect(cliff[0]).toBeGreaterThan(gr);
  });
  it('terrainPixels writes an opaque RGBA image of size*ppt squared', () => {
    const size = 4;
    const h = new Float32Array((size + 1) ** 2).fill(2);
    const px = terrainPixels(h, size, 3);
    expect(px.length).toBe(12 * 12 * 4);
    for (let i = 3; i < px.length; i += 4) expect(px[i]).toBe(255);
  });
});

describe('rayToGround', () => {
  it('hits the plane for downward rays', () => {
    expect(rayToGround({ x: 0, y: 10, z: 0 }, { x: 1, y: -1, z: 0 }, 0, 100)).toEqual({ x: 10, z: 0 });
    expect(rayToGround({ x: 0, y: 10, z: 0 }, { x: 0, y: -2, z: 1 }, 2, 100)).toEqual({ x: 0, z: 4 });
  });
  it('clamps rays at or above the horizon to maxDist', () => {
    const p = rayToGround({ x: 1, y: 10, z: 1 }, { x: 0, y: 0.5, z: 2 }, 0, 50);
    expect(p.x).toBeCloseTo(1);
    expect(p.z).toBeCloseTo(51);
    const far = rayToGround({ x: 0, y: 10, z: 0 }, { x: 1, y: -0.001, z: 0 }, 0, 50);
    expect(far.x).toBeCloseTo(50);
  });
});

describe('terrain mode', () => {
  const btn = (shiftKey = false) => ({ button: 0, shiftKey, ctrlKey: false });
  it('lower mode makes left click lower and shift invert to raise', () => {
    expect(decideInputMode(btn(), null, 'lower')).toEqual({ kind: 'lower' });
    expect(decideInputMode(btn(true), null, 'lower')).toEqual({ kind: 'raise' });
    expect(decideInputMode(btn(), null, 'raise')).toEqual({ kind: 'raise' });
    expect(decideInputMode(btn(), 'tsunami', 'lower')).toEqual({ kind: 'power', power: 'tsunami' });
  });
  it('the input controller reads terrainMode from the power source', () => {
    const out: PlayerAction[] = [];
    const ctl = createInputController({
      pick: () => ({ vertex: { x: 2, z: 3 }, tile: { x: 1, z: 2 }, point: { x: 1.8, z: 2.9 } }),
      emit: (a) => out.push(a),
      powers: { selected: () => null, terrainMode: () => 'lower' },
      timers: { set: () => 1, clear: () => {} },
      now: () => 0,
    });
    ctl.down({ clientX: 0, clientY: 0, button: 0, shiftKey: false, ctrlKey: false, pointerId: 1 });
    expect(out).toEqual([{ kind: 'lower', tribe: 0, x: 1, z: 2 }]);
  });
});

describe('cooldownView', () => {
  it('maps ticks left to a sweep fraction and game seconds', () => {
    expect(cooldownView(600, 600)).toEqual({ fraction: 1, label: '1:00' });
    expect(cooldownView(300, 600)).toEqual({ fraction: 0.5, label: '30' });
    expect(cooldownView(1, 600).label).toBe('1');
    expect(cooldownView(0, 600)).toEqual({ fraction: 0, label: '0' });
    expect(cooldownView(-5, 0)).toEqual({ fraction: 0, label: '0' });
  });
});
