import { describe, expect, it } from 'vitest';
import { clearlyWon } from './chessWon';

const game = (list: string): { uci: string }[] => list.split(' ').map((uci) => ({ uci }));

describe('a board that is clearly won', () => {
  it('is one with a queen more that nothing takes back', () => {
    expect(clearlyWon(game('e2e4 e7e5 g1f3 d8g5 f3g5'), 'w')).toBe(true);
    expect(clearlyWon(game('e2e4 e7e5 g1f3 d8g5 f3g5'), 'b')).toBe(false);
  });
  it('is not one at the beginning, in the middle of an exchange, or with mate in one for the other', () => {
    expect(clearlyWon(game('e2e4'), 'w')).toBe(false);
    expect(clearlyWon([], 'w')).toBe(false);
    expect(clearlyWon(game('e2e4 d7d5 e4d5 d8d5 d1f3 g8f6 f3d5'), 'w')).toBe(false);
    expect(clearlyWon(game('b2b3 g7g6 c1b2 h7h6 b2h8 a7a6'), 'w')).toBe(true);
    expect(clearlyWon(game('b2b3 g7g6 c1b2 h7h6 b2h8 e7e5 f2f3 a7a6 g2g4'), 'w')).toBe(false);
  });
  it('is not one that cannot be read', () => {
    for (const moves of [[null], [3], [{ uci: 'e2e5' }], [{ uci: 'zz' }]]) expect(clearlyWon(moves, 'w')).toBe(false);
    expect(clearlyWon(game('e2e4'), 'white')).toBe(false);
  });
});
