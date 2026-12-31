/**
 * What the app saw (T904), as the quests need it. Rows of the transcripts, read again as often as one likes (main/quests/rows.ts), and
 * single deeds a running game told us. Only ids of our own in here: no window titles, no names, nothing that was said.
 */
import type { Kind } from '../grow';

/** One call, game or shared screen with one companion. Two companions in the same world are two of these. */
export interface Sit {
  who: string;
  kind: Exclude<Kind, 'chat'>;
  from: number;
  /** When it ended. */
  at: number;
  /** Real enough: long enough, spoken in, played to an end (grow's `judge`). */
  counts: boolean;
  /** Backseat: a game we know by an id of our own, or what else it was. */
  game?: string;
  video?: boolean;
  /** Backseat: a clip was saved. */
  clip?: boolean;
  chess?: ChessDone;
  draw?: DrawDone;
}
export interface ChessDone {
  finished: boolean;
  /** null: nobody. */
  won: boolean | null;
  moves: number;
  black: boolean;
  castled: boolean;
  promoted: boolean;
  /** Lost a queen on the way. */
  queenLost: boolean;
  /** How strong the companion played. */
  elo: number;
}
/** How a game of Draw! went, kept in its row (`event.draw`) without any word or picture. */
export interface DrawDone {
  /** The last round was over. */
  done: boolean;
  won: boolean;
  /** Turn by turn, 1 guessed, 0 not, - nothing was drawn: what the player drew, and what they had to guess. A turn that was broken off is not in here. */
  shown: string;
  guess: string;
  /** Guessed one in under ten seconds. */
  fast?: boolean;
  /** One line of the player's was enough. */
  line?: boolean;
}
/** When the player typed to one companion on one day. */
export interface Typed {
  who: string;
  date: string;
  times: number[];
}
export interface Facts {
  sits: Sit[];
  typed: Typed[];
}

/** Something is proven: by whom it was done together, and from when to when. `id`: a quest, or a rare deed (`star.`). */
export interface Proven {
  id: string;
  who: string[];
  from: number;
  at: number;
}

const SQUARES = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/;
/** What the moves of a finished game say. `moves` are the board's own, so nothing here has to know the rules of chess. */
export function chessDone(c: { moves: readonly { san: string; uci: string }[]; playerColor: string; result?: { winner: string | null; reason: string } | null; aiElo?: number }): ChessDone {
  const black = c.playerColor === 'b' || c.playerColor === 'black';
  const queens = new Set([black ? 'd8' : 'd1']);
  const out: ChessDone = {
    finished: !!c.result && c.result.reason !== 'abandoned',
    won: c.result?.winner ? c.result.winner === c.playerColor : null,
    moves: 0, black, castled: false, promoted: false, queenLost: false, elo: typeof c.aiElo === 'number' && Number.isFinite(c.aiElo) ? c.aiElo : 0,
  };
  c.moves.forEach((m, i) => {
    const [, from, to, into] = SQUARES.exec(String(m.uci)) ?? [];
    if (!from) return;
    if ((i % 2 === 1) !== black) {
      if (queens.delete(to)) out.queenLost = true;
      return;
    }
    out.moves += 1;
    if (String(m.san).startsWith('O-O')) out.castled = true;
    if (into === 'q') out.promoted = true;
    if (queens.delete(from) || into === 'q') queens.add(to);
  });
  return out;
}
