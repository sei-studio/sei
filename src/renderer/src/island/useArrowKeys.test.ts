import { describe, expect, it } from 'vitest';
import { heading } from './useArrowKeys';

describe('the arrow keys', () => {
  it('point to a side of the screen, two at once to a corner, opposite ones nowhere', () => {
    expect(heading(['ArrowUp'])).toEqual([0, -1]);
    expect(heading(['ArrowRight', 'ArrowDown'])).toEqual([1, 1]);
    expect(heading(['ArrowLeft', 'ArrowRight'])).toBeNull();
    expect(heading(['ArrowLeft', 'ArrowRight', 'ArrowUp'])).toEqual([0, -1]);
    expect(heading([])).toBeNull();
  });
});
