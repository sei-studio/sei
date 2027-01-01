import { describe, expect, it, vi } from 'vitest';
import { newcomersOf } from './useNewcomers';

// The store behind it wants the bridge of a window.
vi.mock('../../lib/ipcClient', () => ({ sei: {} }));

const party = (...ids: string[]): { id: string; name: string }[] => ids.map((id) => ({ id, name: id }));

describe('who is new on the island', () => {
  it('nobody on the first look, and everybody is remembered', () => {
    expect(newcomersOf(party('a', 'b'), undefined)).toEqual({ fresh: [], keep: ['a', 'b'] });
  });
  it('waits for the party before it remembers anything', () => {
    expect(newcomersOf([], undefined)).toEqual({ fresh: [], keep: null });
  });
  it('the one who came since', () => {
    expect(newcomersOf(party('b', 'a', 'c'), ['a', 'b'])).toEqual({ fresh: ['c'], keep: null });
  });
  it('not a whole party from another computer', () => {
    expect(newcomersOf(party('a', 'b', 'c', 'd'), ['a'])).toEqual({ fresh: [], keep: ['a', 'b', 'c', 'd'] });
  });
});
