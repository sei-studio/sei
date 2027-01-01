/**
 * What the app says happened (T845). Every fact is a row the app writes for its own reasons (a call, a game, a shared screen) or the
 * number of lines the player typed on a day; main/town/growFacts.ts reads them. The island decides here what counts, so that opening and
 * closing something, or leaving it open, brings nothing.
 */
import type { Kind } from './parts';

export interface Person {
  id: string;
  /** Has a house here. Without one they are around, but there is nothing of theirs to change. */
  housed: boolean;
  /** Which one: not every house may get another roof. */
  house?: string;
  look?: Record<string, unknown> | null;
  about?: string | null;
}

export interface Fact {
  /** Always the same for the same row. For typed lines: companion and date. */
  id: string;
  who: string;
  kind: Kind;
  /** When it ended, and how long it was. */
  at: number;
  ms: number;
  /** Lines the player typed or said in it. For kind `chat`: on that date so far. undefined: not known. */
  lines?: number;
  /** Our board games: played to an end (not left), and won by the player. */
  finished?: boolean;
  won?: boolean;
  /** Moves of the player in it. */
  moves?: number;
  /** Four in a Row, Fleet Battle: the end was that the player gave up. */
  gaveUp?: boolean;
}

/** What is left of a fact once it is judged. */
export interface Sitting {
  who: string;
  kind: Kind;
  minutes: number;
  lines: number;
  won: boolean;
  /** Real enough for the rest: a first time, a day together, something to bring home. */
  counts: boolean;
  /** Minutes somebody else was there too. */
  beside: number;
}

/** Everything that is done for its own sake; chat stands apart, because it has no length. */
export const DAY_KINDS: readonly Kind[] = ['call', 'watch', 'world', 'farm', 'wild', 'chess', 'draw', 'four', 'fleet'];

/** Longer than anybody plays in one go: a game left open over night. */
export const MOST_MINUTES = 240;
const LEAST: Record<Kind, number> = { chat: 0, call: 2, watch: 5, world: 5, farm: 5, wild: 5, chess: 0, draw: 2, four: 0, fleet: 0 };
const LEAST_LINES = 3;
/** Of the player, in a game of chess that is not won, and in another board game that was given up. */
export const LEAST_MOVES = 10;

export function judge(f: Fact): Omit<Sitting, 'beside'> {
  const minutes = f.kind === 'chat' ? 0 : Math.max(0, Math.min(MOST_MINUTES, (Number.isFinite(f.ms) ? f.ms : 0) / 60_000));
  const lines = Math.max(0, Math.min(500, Math.floor(f.lines ?? 0)));
  const won = f.won === true && f.finished === true;
  const long = minutes >= LEAST[f.kind];
  const counts =
    f.kind === 'chat' ? lines >= LEAST_LINES
    // A call nobody spoke in is a call somebody forgot.
    : f.kind === 'call' ? long && (f.lines === undefined || lines >= 2)
    : f.kind === 'chess' ? f.finished === true && (won || (f.moves ?? 0) >= LEAST_MOVES)
    : f.kind === 'four' || f.kind === 'fleet' ? f.finished === true && (!f.gaveUp || (f.moves ?? 0) >= LEAST_MOVES)
    : long;
  return { who: f.who, kind: f.kind, minutes: counts ? minutes : 0, lines, won, counts };
}
