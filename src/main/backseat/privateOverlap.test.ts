import { describe, expect, it } from 'vitest';
import { privateOverlap } from './privateOverlap';

describe('privateOverlap (261220, T742 R2b)', () => {
  const priv = 'Ilka sent a message saying her biopsy came back benign and to call after the game.';

  it('finds the sender and the message\'s own words in a line', () => {
    expect(privateOverlap('Good news from Ilka, go call her.', priv)).toEqual(['ilka']);
    expect(privateOverlap('The biopsy came back benign!', priv).sort()).toEqual(['benign', 'biopsy']);
  });

  it('lets a line about the game, or one that only says a message came in, through', () => {
    expect(privateOverlap('A message just came in. Watch the archers.', priv)).toEqual([]);
    expect(privateOverlap('Nice pistols, and that sign behind you is huge.', priv)).toEqual([]);
  });

  it('counts short words only when written with a capital or a digit', () => {
    expect(privateOverlap('Go call your Mom back.', 'Mom: call me')).toEqual(['mom']);
    expect(privateOverlap('You owe 300, huh.', 'Grey says you owe 300 for tickets')).toEqual(['300']);
    expect(privateOverlap('the ex files', 'your ex joined')).toEqual([]);
  });

  it('never counts the player\'s name, her own name or the window title', () => {
    const p = 'Grey asks Tavi to pay back the money for Valheim tickets';
    expect(privateOverlap('Tavi, that troll in Valheim is huge.', p, { names: ['Tavi', 'Sui'], label: 'Valheim' })).toEqual([]);
  });

  it('has nothing to compare without a private part', () => {
    expect(privateOverlap('Corwin wants money', null)).toEqual([]);
    expect(privateOverlap('', priv)).toEqual([]);
  });
});
