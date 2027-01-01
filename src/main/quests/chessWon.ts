/**
 * Whether the board was clearly won for the player (T904). A companion may give up whenever it likes, and a player can talk it into that; so
 * the app looks at the pieces itself, not at who said what. In pawns (3, 3, 5, 9): a rook ahead, and still a minor piece ahead after the
 * best the companion, whose move it is, could do right now.
 */
import { Chess, type Color } from 'chess.js';

const WORTH: Readonly<Record<string, number>> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };
const AHEAD = 5, STILL = 3;

function lead(c: Chess, of: Color): number {
  let n = 0;
  for (const row of c.board()) for (const x of row) if (x) n += x.color === of ? WORTH[x.type] : -WORTH[x.type];
  return n;
}
/** `moves` as the row keeps them ({uci}). Anything that is no game says no. */
export function clearlyWon(moves: readonly unknown[], player: string): boolean {
  if (player !== 'w' && player !== 'b') return false;
  const c = new Chess();
  try {
    for (const m of moves) {
      const uci = String((m as { uci?: unknown } | null)?.uci);
      c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci[4] ? { promotion: uci[4] } : {}) });
    }
    if (lead(c, player) < AHEAD) return false;
    if (c.turn() === player) return true;
    return c.moves().every((san) => {
      c.move(san);
      const fine = !c.isCheckmate() && lead(c, player) >= STILL;
      c.undo();
      return fine;
    });
  } catch {
    return false;
  }
}
