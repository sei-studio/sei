import { describe, expect, it } from 'vitest';
import { levelOf, LEVELS } from './levels';

describe('levelOf', () => {
  it('starts each level at its points and fills up to the next', () => {
    expect([0, 24, 25, 52.5, 79, 80].map((p) => levelOf(p).level)).toEqual([1, 1, 2, 2, 2, 3]);
    expect(levelOf(52.5).part).toBe(0.5);
    expect(LEVELS.map((l) => levelOf(l.from))).toEqual(LEVELS.map((l, i) => ({ level: i + 1, name: l.name, part: i === 9 ? 1 : 0 })));
  });
  it('stays full after the last one, and takes anything', () => {
    expect(levelOf(99_999)).toMatchObject({ level: 10, part: 1 });
    expect([levelOf(-5).level, levelOf(NaN).level]).toEqual([1, 1]);
  });
});
