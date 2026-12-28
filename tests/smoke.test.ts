import { describe, it, expect } from 'vitest';
import { GRID_SIZE } from '../src/sim';
describe('sim contracts', () => {
  it('has a positive grid size', () => expect(GRID_SIZE).toBeGreaterThan(0));
});
