import { describe, expect, it } from 'vitest';
import { emptyBook, markLetter } from './book';
import { answerProblem, cleanAnswer, inboxOf, readLetter, type LetterRow } from './letters';

const NOW = Date.parse('2027-01-10T12:00:00Z');
const row = (o: Record<string, unknown> = {}): LetterRow =>
  readLetter({ id: 'l1', to_user: null, texts: { en: { title: 'Hello', body: 'Hi {name}, welcome.' }, ja: { title: 'やあ', body: '{name}さん、ようこそ' } }, can_answer: false, starts_at: '2027-01-09T00:00:00Z', ends_at: null, ...o })!;
const opts = { now: NOW, lang: 'en' as const, name: 'Mika', atLeast: (v: string) => v <= '0.8.0' };
const since = (at: number) => ({ letters: {}, card: { ...emptyBook().card, since: at } });

describe('the inbox', () => {
  it('is empty without letters', () => expect(inboxOf([], [], emptyBook(), opts)).toEqual([]));
  it('speaks the language of the app, and English when there is no other', () => {
    expect(inboxOf([row()], [], emptyBook(), { ...opts, lang: 'ja' })[0]).toMatchObject({ lang: 'ja', body: 'Mikaさん、ようこそ' });
    expect(inboxOf([row()], [], emptyBook(), { ...opts, lang: 'ru' })[0]).toMatchObject({ lang: 'en', body: 'Hi Mika, welcome.' });
    expect(inboxOf([row()], [], emptyBook(), { ...opts, name: '' })[0].body).toBe('Hi, welcome.');
    expect(inboxOf([row()], [], emptyBook(), { ...opts, name: '$& $1' })[0].body).toBe('Hi $& $1, welcome.');
  });
  it('leaves out what is over, not yet, for a newer app, or from long before the player came', () => {
    expect(inboxOf([row({ ends_at: '2027-01-10T00:00:00Z' })], [], emptyBook(), opts)).toEqual([]);
    expect(inboxOf([row({ starts_at: '2027-01-11T00:00:00Z' })], [], emptyBook(), opts)).toEqual([]);
    expect(inboxOf([row({ min_version: '0.9.0' })], [], emptyBook(), opts)).toEqual([]);
    expect(inboxOf([row({ min_version: '0.8.0' })], [], emptyBook(), opts)).toHaveLength(1);
    expect(inboxOf([row({ starts_at: '2026-12-01T00:00:00Z' })], [], since(NOW), opts)).toEqual([]);
    expect(inboxOf([row({ starts_at: '2026-12-31T00:00:00Z' })], [], since(NOW), opts)).toHaveLength(1);
    expect(inboxOf([row({ starts_at: '2026-12-01T00:00:00Z', to_user: 'u1' })], [], since(NOW), opts)[0].personal).toBe(true);
  });
  it('knows what was read and taken', () => {
    const book = markLetter(emptyBook(), 'l1', 'read', 5);
    const [l] = inboxOf([row({ gift: 'chess-knight' })], [], book, opts);
    expect([l.read, l.gift]).toEqual([true, { item: 'chess-knight', taken: false }]);
    expect(inboxOf([row({ gift: 'chess-knight' })], [], markLetter(book, 'l1', 'took', 6), opts)[0].gift?.taken).toBe(true);
  });
  it('does not take a letter without English, or an address as a picture', () => {
    expect(readLetter({ id: 'x', texts: { ja: { title: 'a', body: 'b' } }, starts_at: '2027-01-01' })).toBeNull();
    expect(row({ picture: 'https://a.b/c.png' }).picture).toBeUndefined();
  });
  it('reads its own copy from the disk the same way', () => expect(readLetter(JSON.parse(JSON.stringify(row({ to_user: 'u', can_answer: true, gift: 'g', min_version: '1.0.0' }))))).toEqual(row({ to_user: 'u', can_answer: true, gift: 'g', min_version: '1.0.0' })));
});

describe('an answer', () => {
  it('is plain text', () => {
    for (const ok of ['Thank you <3', 'a < b and b > c', 'It was v1.2, at 10:30', 'http is a word', 'ありがとう', 'line\nline']) expect(answerProblem(ok), ok).toBeNull();
    for (const bad of ['https://x.y', 'steam://run/1', 'www.x.y', 'mailto:a@b.c', 'JavaScript:alert(1)']) expect(answerProblem(bad), bad).toBe('link');
    for (const bad of ['<b>x</b>', '<img src=x>', '</p >', '<!doctype html>']) expect(answerProblem(bad), bad).toBe('tag');
    expect(answerProblem('  \n ')).toBe('empty');
    expect(answerProblem('x'.repeat(1001))).toBe('too_long');
    expect(answerProblem('\u{1f600}'.repeat(1000))).toBeNull();
  });
  it('never has half a sign in it: no server takes that', () => {
    const half = '\u{1f600}'.slice(0, 1), other = '\u{1f600}'.slice(1);
    expect(cleanAnswer(`a${half}b${other}c \u{1f600}${half}`)).toBe('abc \u{1f600}');
    expect(answerProblem(cleanAnswer(half))).toBe('empty');
  });
  it('is cleaned of what nobody sees', () => expect(cleanAnswer(' a\r\nb\u202Ec\x1b[31m\n\n\n\n\n\nd ')).toBe('a\nbc[31m\n\n\nd'));
});
