import { describe, expect, it } from 'vitest';
import { actionVerb } from './actionVerb';

describe('actionVerb', () => {
  it('261213: a held DST session reads "game paused", whatever the dashboard says', () => {
    expect(actionVerb({ name: 'world_paused', ts: 0 }, { game: 'dontstarve', activity: 'chopping a tree...' })).toBe('game paused');
    expect(actionVerb({ name: 'world_paused', ts: 0 }, { game: 'dontstarve', activity: null })).toBe('game paused');
  });

  it('other DST actions still use the dashboard line', () => {
    expect(actionVerb({ name: 'chop', ts: 0 }, { game: 'dontstarve', activity: 'chopping a tree...' })).toBe('chopping a tree…');
    expect(actionVerb({ name: null, ts: 0 }, { game: 'dontstarve', activity: 'x...' })).toBeNull();
  });
});
