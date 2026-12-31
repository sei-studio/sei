/**
 * The real client against a real PostgREST with the real tables, when there is one: ISLAND_REST_URL (what supabase-js calls the project
 * url) and ISLAND_JWT_SECRET. docs/agents/island-account.md says how. Skipped everywhere else.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { answerProblem } from '../../shared/islandAccount';
import { readAnswer, readLetter } from '../../shared/islandAccount/letters';
import { supabaseCloud, type IslandCloud } from './cloud';

const url = process.env.ISLAND_REST_URL, secret = process.env.ISLAND_JWT_SECRET;
const A = '00000000-0000-0000-0000-00000000000a', B = '00000000-0000-0000-0000-00000000000b';

function client(claims: Record<string, unknown>): ReturnType<typeof createClient> {
  const part = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url');
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part(claims)}`;
  const jwt = `${body}.${createHmac('sha256', secret!).update(body).digest('base64url')}`;
  return createClient(url!, 'anon', { global: { headers: { Authorization: `Bearer ${jwt}` } }, auth: { persistSession: false, autoRefreshToken: false } });
}
const player = (sub: string, exp = Math.floor(Date.now() / 1000) + 600): IslandCloud => supabaseCloud(client({ sub, role: 'authenticated', exp }), sub);

describe.skipIf(!url || !secret)('the tables, through the client of the app', () => {
  it('keep one row for each part, and say when somebody else was faster', async () => {
    const [a, b] = [player(A), player(B)];
    expect(await a.changed({ book: 0, growth: 0 })).toEqual([]);
    expect(await a.one('book')).toBeNull();
    expect(await a.put('book', 1, { v: 1, n: 1 }, 0)).toBe(1);
    expect(await a.put('book', 1, { v: 1, n: 'late' }, 0)).toBeNull();
    expect(await a.put('book', 1, { v: 1, n: 2 }, 1)).toBe(2);
    expect(await a.put('book', 1, { v: 1, n: 'late' }, 1)).toBeNull();
    expect(await a.changed({ book: 1, growth: 0 })).toEqual([{ part: 'book', v: 1, rev: 2, doc: { v: 1, n: 2 } }]);
    expect(await a.changed({ book: 2, growth: 0 })).toEqual([]);
    expect(await a.put('growth', 1, { v: 1 }, 0)).toBe(1);
    expect((await a.changed({ book: 2, growth: 0 })).map((r) => r.part)).toEqual(['growth']);
    expect(await b.changed({ book: 0, growth: 0 })).toEqual([]);
    expect(await b.put('book', 1, { v: 1, b: 1 }, 2)).toBeNull();
    // With the session of the one and the id of the other nothing is found either.
    const mixed = supabaseCloud(client({ sub: B, role: 'authenticated' }), A);
    expect(await mixed.changed({ book: 0, growth: 0 })).toEqual([]);
    expect(await mixed.put('book', 1, { stolen: true }, 2)).toBeNull();
    expect(await a.put('book', 2, { v: 2 }, 2)).toBe(3);
    await expect(a.put('book', 1, { v: 1 }, 3)).rejects.toThrow('island_save_older_app');
    await expect(a.put('growth', 1, { x: 'x'.repeat(262_144) }, 1)).rejects.toThrow('23514');
  });
  it('bring letters with their answers, and take answers once', async () => {
    const [a, b] = [player(A), player(B)];
    const letters = (await a.letters()).map((l) => readLetter(l)!);
    const mine = letters.find((l) => l.personal)!, all = letters.find((l) => !l.personal)!;
    expect([mine.canAnswer, all.canAnswer]).toEqual([true, false]);
    expect((await b.letters()).map((l) => readLetter(l)!.id)).toEqual([all.id]);
    const answer = { id: randomUUID(), letter: mine.id, body: 'It works now <3\nthank you' };
    expect([await a.answer(answer), await a.answer(answer)]).toEqual(['sent', 'sent']);
    const [raw] = (await a.letters()).filter((l) => (l as { id: string }).id === mine.id) as { island_letter_replies: unknown[] }[];
    expect(raw.island_letter_replies.map((r) => readAnswer(r, mine.id))).toMatchObject([{ id: answer.id, body: answer.body, state: 'sent' }]);
    expect(await b.answer({ ...answer, id: randomUUID() })).toBe('refused');
    expect(await a.answer({ ...answer, id: randomUUID(), letter: all.id })).toBe('refused');
  });
  it('agree with the app about what an answer may be', async () => {
    const c = client({ sub: A, role: 'authenticated' });
    const texts = ['a < b and b > c', 'v1.2 at 10:30', 'steam://x', 'WWW.x.y', 'awww.nice', 'mailto: me', 'javascript:x', '<b>', '</b >', '< b >', '<3 you > me', '<!-- x -->', 'http:/x', 'ありがとう', '\u{1f600}'.repeat(1000), 'x'.repeat(1001), 'émailto:x'];
    for (const body of texts) {
      const { data, error } = await c.rpc('island_reply_text_ok' as never, { p: body } as never);
      expect(error).toBeNull();
      expect(data, body.slice(0, 30)).toBe(answerProblem(body) === null);
    }
  });
  it('are shut without a session, and with one that is over', async () => {
    const anon = supabaseCloud(client({ role: 'anon' }), A);
    await expect(anon.changed({ book: 0, growth: 0 })).rejects.toThrow('42501');
    await expect(anon.letters()).rejects.toThrow('42501');
    await expect(player(A, 1).letters()).rejects.toThrow('PGRST');
  });
});
