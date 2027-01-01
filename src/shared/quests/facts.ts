/**
 * What the app saw (T904), as the quests need it. Rows of the transcripts, read again as often as one likes (main/quests/rows.ts), and
 * single deeds a running game told us. Only ids of our own in here: no window titles, no names, nothing that was said.
 */
import type { Kind } from '../grow';
import type { FleetDone, FourDone } from './boards';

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
  four?: FourDone;
  fleet?: FleetDone;
}
export interface ChessDone {
  finished: boolean;
  /** null: nobody, or the companion gave up a game that was not won yet. */
  won: boolean | null;
  /** The rules of the game ended it without a winner. That both agreed to stop does not count: one of them is the companion. */
  drawn: boolean;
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
const DRAWN: readonly string[] = ['stalemate', 'draw-material', 'draw-repetition', 'draw-fifty'];
type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

/**
 * What the moves of a finished game say. `moves` are the board's own, so nothing here has to know the rules of chess. `clear`: whether the
 * board was clearly won for the player when the companion gave up (main/quests/chessWon.ts). Giving up is what the companion decides, and it
 * can be talked into it; what it decides proves nothing. null: this is not a game of chess.
 */
export function chessDone(raw: unknown, clear = false): ChessDone | null {
  const g = rec(raw), result = rec(g.result);
  if (!Array.isArray(g.moves) || typeof g.playerColor !== 'string') return null;
  const c = { moves: g.moves.map(rec), playerColor: g.playerColor, aiElo: g.aiElo };
  const winner = typeof result.winner === 'string' ? result.winner : null, reason = typeof result.reason === 'string' ? result.reason : null;
  const black = c.playerColor === 'b' || c.playerColor === 'black';
  const queens = new Set([black ? 'd8' : 'd1']);
  const out: ChessDone = {
    finished: !!reason && reason !== 'abandoned',
    won: !winner || (reason === 'forfeit' && winner === c.playerColor && !clear) ? null : winner === c.playerColor,
    drawn: !winner && DRAWN.includes(reason ?? ''),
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

const turns = (v: unknown): string => (typeof v === 'string' ? v.replace(/[^01-]/g, '').slice(0, 200) : '');
/** How a game of Draw! went, whatever is in its row. null: nothing that could be read. */
export function drawDone(raw: unknown): DrawDone | null {
  const d = rec(raw);
  if (typeof d.shown !== 'string' && typeof d.guess !== 'string') return null;
  return { done: d.done === true, won: d.won === true, shown: turns(d.shown), guess: turns(d.guess), ...(d.fast === true ? { fast: true } : {}), ...(d.line === true ? { line: true } : {}) };
}
