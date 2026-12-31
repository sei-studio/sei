/**
 * Letters from the Sei team in the island's inbox (T845): what the app makes of the rows of the account's inbox, and what a player may
 * write back. Pure. Plain text both ways: a letter is never drawn as HTML, and an answer is only ever read by the team.
 */
import { UI_LANGUAGES, type UiLanguage } from '../uiLanguage';
import { isId, whole, type Book } from './book';

const DAY = 86_400_000;

export interface LetterRow {
  id: string;
  /** Written to this player, not to everybody. */
  personal: boolean;
  texts: { en: LetterText } & Partial<Record<UiLanguage, LetterText>>;
  /** A picture and a present the app has, by name. An app that does not know the name leaves it out. */
  picture?: string;
  gift?: string;
  canAnswer: boolean;
  minVersion?: string;
  from: number;
  until?: number;
}
export interface LetterText {
  title: string;
  body: string;
}
export interface Answer {
  id: string;
  letter: string;
  body: string;
  at: number;
  /** `waiting`: goes out with the next connection. `refused`: it was not sent and will not be; the text stays here. */
  state: 'sent' | 'waiting' | 'refused';
  /** How often the server said something to it that is neither yes nor no. */
  tries?: number;
}
/** A letter as the inbox shows it. */
export interface Letter extends LetterText {
  id: string;
  personal: boolean;
  /** The language the text is in. */
  lang: UiLanguage;
  picture?: string;
  /** `taken` false: still in the letter. */
  gift?: { item: string; taken: boolean };
  at: number;
  read: boolean;
  canAnswer: boolean;
  answers: Answer[];
}

const text = (v: unknown, most: number): string => (typeof v === 'string' ? v.slice(0, most) : '');
const time = (v: unknown): number => (typeof v === 'string' ? Date.parse(v) || 0 : typeof v === 'number' && v > 0 ? v : 0);

/** A row of `island_letters` with its answers, or of the copy on this computer. Null: not one this app can show. */
export function readLetter(raw: unknown): LetterRow | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const given = (r.texts ?? {}) as Record<string, unknown>;
  const texts: Partial<Record<UiLanguage, LetterText>> = {};
  for (const lang of UI_LANGUAGES) {
    const t = given[lang] as Record<string, unknown> | undefined;
    const title = text(t?.title, 80), body = text(t?.body, 4000);
    if (title && body) texts[lang] = { title, body };
  }
  const from = time(r.starts_at ?? r.from), until = time(r.ends_at ?? r.until);
  const minVersion = text(r.min_version ?? r.minVersion, 40);
  if (!isId(r.id) || !texts.en || !from) return null;
  return {
    id: r.id, personal: r.personal === true || typeof r.to_user === 'string', texts: texts as LetterRow['texts'],
    ...(isId(r.picture) ? { picture: r.picture } : {}), ...(isId(r.gift) ? { gift: r.gift } : {}),
    canAnswer: (r.can_answer ?? r.canAnswer) === true, ...(minVersion ? { minVersion } : {}), from, ...(until ? { until } : {}),
  };
}
export function readAnswer(raw: unknown, letter?: string): Answer | null {
  const r = (raw ?? {}) as Record<string, unknown>;
  const to = letter ?? r.letter, at = time(r.created_at ?? r.at), body = text(r.body, 1000);
  if (!isId(r.id) || !isId(to) || !at || !body) return null;
  const tries = typeof r.tries === 'number' && r.tries > 0 ? Math.floor(r.tries) : 0;
  return { id: r.id, letter: to, body, at, state: r.state === 'waiting' || r.state === 'refused' ? r.state : 'sent', ...(tries ? { tries } : {}) };
}

/** "Hi {name}," with the name, or "Hi," for somebody without one. */
const named = (s: string, name: string): string => (name ? s.replaceAll('{name}', () => name) : s.replace(/[ \u3000]?\{name\}/g, ''));

/**
 * The inbox, newest first. Letters to everybody from before a player came are left out, but for the last two weeks before.
 * `since`: their first day, 0 when it is not known. `atLeast`: whether this app is that version or newer.
 */
export function inboxOf(
  rows: readonly LetterRow[],
  answers: readonly Answer[],
  book: Pick<Book, 'letters' | 'card'>,
  o: { now: number; lang: UiLanguage; name: string; atLeast(version: string): boolean },
): Letter[] {
  const { since } = book.card;
  return rows
    .filter((r) => r.from <= o.now && (!r.until || r.until > o.now) && (r.personal || r.from > since - 14 * DAY) && (!r.minVersion || o.atLeast(r.minVersion)))
    .sort((a, b) => b.from - a.from || (a.id < b.id ? -1 : 1))
    .map((r) => {
      const lang = r.texts[o.lang] ? o.lang : 'en';
      const mark = book.letters[r.id] ?? {};
      return {
        id: r.id, personal: r.personal, lang, title: named(r.texts[lang]!.title, o.name), body: named(r.texts[lang]!.body, o.name),
        ...(r.picture ? { picture: r.picture } : {}), ...(r.gift ? { gift: { item: r.gift, taken: mark.took !== undefined } } : {}),
        at: r.from, read: mark.read !== undefined, canAnswer: r.canAnswer,
        answers: answers.filter((a) => a.letter === r.id).sort((a, b) => a.at - b.at),
      };
    });
}
export const giftKeep = (letter: string): string => `letter:${letter}`;

// ── writing back ────────────────────────────────────────────────────────

export const MOST_ANSWER = 1000;
/** The server's limits (island_letter_replies_guard). */
export const ANSWERS_A_DAY = 10;
export const ANSWERS_A_LETTER = 20;
/** `closed`: the letter is gone or takes no answers. `not_taken`: the server does not take this text. In both cases it was not sent, and stays in `unsent`. */
export type AnswerProblem = 'empty' | 'too_long' | 'link' | 'tag' | 'too_many' | 'closed' | 'not_taken' | 'signed_out';

/** What is written, without what nobody sees: control signs, those that turn the direction of the text, and half signs. */
export const cleanAnswer = (raw: string): string =>
  whole(raw).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\n{4,}/g, '\n\n\n').trim();

/** The same rules as `island_reply_text_ok` on the server. */
export function answerProblem(body: string): AnswerProblem | null {
  if (!body.trim()) return 'empty';
  if ([...body].length > MOST_ANSWER) return 'too_long';
  if (/[a-z][a-z0-9+.-]*:\/\/|\bwww\.|\b(mailto|javascript):/i.test(body)) return 'link';
  if (/<\/?[a-z!][^<>]*>/i.test(body)) return 'tag';
  return null;
}
