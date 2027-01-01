/** The island and the account (T845): what is saved, the inbox, and what the window may ask for. docs/agents/island-account.md. */
import type { Book, BookCode, PlayerAction } from './book';
import type { Answer, AnswerProblem, Letter } from './letters';

export * from './book';
export * from './letters';
export * from './levels';

/**
 * `local`: nobody is signed in, it stays on this computer. `waiting`: the account was not asked yet, so a new computer may still be about
 * to get everything. `offline`: it could not be reached lately; nothing is lost. `newer`: a newer Sei saved it, update the app.
 */
export type AccountSync = 'local' | 'waiting' | 'saved' | 'offline' | 'newer';
export interface IslandAccountView {
  book: Book;
  /** Of every companion with any. */
  points: Record<string, number>;
  finished: string[];
  /** Days visited. */
  days: number;
  sync: AccountSync;
  /** Letters not read yet. */
  unread: number;
  /** Answers that could not be sent and never will be, with their text; also those to letters that are gone. The newest last. */
  unsent: Answer[];
}
export interface IslandAccountChanged {
  /** The island has grown into another one: ask town.growLook() again. */
  growth: boolean;
  /** Name, figure or picture came from the account: read the config again. */
  card: boolean;
}
export type AnswerResult = { ok: true; state: 'sent' | 'waiting' } | { ok: false; why: AnswerProblem };

/** window.sei.islandAccount. Everything is null while the island is not the home. */
export interface IslandAccountApi {
  look(): Promise<IslandAccountView | null>;
  act(a: PlayerAction): Promise<{ code: BookCode; view: IslandAccountView } | null>;
  letters(): Promise<Letter[] | null>;
  read(letter: string): Promise<void>;
  /** Takes the present out of a letter. */
  take(letter: string): Promise<boolean>;
  answer(letter: string, body: string): Promise<AnswerResult | null>;
  onChanged(cb: (c: IslandAccountChanged) => void): () => void;
}
