import { describe, expect, it } from 'vitest';
import { splitTrailingSilence } from './silenceTail';

describe('splitTrailingSilence (261214, QA6 fix-next 4)', () => {
  it('finds the silence marker at the end of a reply that said something first', () => {
    expect(splitTrailingSilence('Their health is at the same spot. Nothing new that I can make out. (silence)')).toEqual({
      words: 'Their health is at the same spot. Nothing new that I can make out.',
      marker: '(silence)',
    });
    expect(splitTrailingSilence('Nice one.\n(silence)')).toEqual({ words: 'Nice one.', marker: '(silence)' });
    expect(splitTrailingSilence('hmm *stays silent*')).toEqual({ words: 'hmm', marker: '*stays silent*' });
  });

  it('leaves alone a reply that is only the marker, has none, or has words after it', () => {
    expect(splitTrailingSilence('(silence)')).toBeNull();
    expect(splitTrailingSilence('Nice kill (no really)')).toBeNull();
    expect(splitTrailingSilence('Wow (silence) wow')).toBeNull();
    expect(splitTrailingSilence('')).toBeNull();
  });
});
