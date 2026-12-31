/**
 * The real client against a real PostgREST with the real tables, when there is one: ISLAND_REST_URL (what supabase-js calls the project
 * url) and ISLAND_JWT_SECRET. docs/agents/island-account.md says how. Skipped everywhere else.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { answerProblem, cleanAnswer } from '../../shared/islandAccount';
import { readAnswer, readLetter } from '../../shared/islandAccount/letters';
import { emptyGrowth } from '../../shared/grow/state';
import type { Growth } from '../../shared/grow';
import { stable } from '../../shared/islandAccount';
import { IslandAccount, type CardSettings } from './account';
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
    expect(await a.heads()).toEqual([]);
    expect(await a.one('book')).toBeNull();
    const first = (await a.put('book', 1, { v: 1, n: 1 }, 0))!;
    expect(Math.abs(first / 1000 - Date.now())).toBeLessThan(60_000);
    expect(await a.put('book', 1, { v: 1, n: 'late' }, 0)).toBeNull();
    const second = (await a.put('book', 1, { v: 1, n: 2 }, first))!;
    expect(second).toBeGreaterThan(first);
    expect(await a.put('book', 1, { v: 1, n: 'late' }, first)).toBeNull();
    expect(await a.heads()).toEqual([{ part: 'book', rev: second }]);
    expect(await a.one('book')).toEqual({ part: 'book', v: 1, rev: second, doc: { v: 1, n: 2 } });
    const growth = (await a.put('growth', 1, { v: 1 }, 0))!;
    expect((await a.heads()).map((r) => r.part).sort()).toEqual(['book', 'growth']);
    expect(await b.heads()).toEqual([]);
    expect(await b.put('book', 1, { v: 1, b: 1 }, second)).toBeNull();
    // With the session of the one and the id of the other nothing is found either.
    const mixed = supabaseCloud(client({ sub: B, role: 'authenticated' }), A);
    expect(await mixed.heads()).toEqual([]);
    expect(await mixed.put('book', 1, { stolen: true }, second)).toBeNull();
    const third = (await a.put('book', 2, { v: 2 }, second))!;
    await expect(a.put('book', 1, { v: 1 }, third)).rejects.toThrow('island_save_older_app');
    await expect(a.put('growth', 1, { x: 'x'.repeat(262_144) }, growth)).rejects.toThrow('23514');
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
    expect(await b.answer({ ...answer, id: randomUUID() })).toBe('closed');
    expect(await a.answer({ ...answer, id: randomUUID(), letter: all.id })).toBe('closed');
    // What no server takes is given up at once, and what the app cleans gets through.
    const half = 'half a sign \u{1f600}'.slice(0, -1);
    expect(await a.answer({ ...answer, id: randomUUID(), body: half })).toBe('refused');
    expect(await a.answer({ ...answer, id: randomUUID(), body: 'www.x.y' })).toBe('refused');
    expect(await a.answer({ ...answer, id: randomUUID(), body: cleanAnswer(half) })).toBe('sent');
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
  it('bring two computers together, and nothing is sent when nothing is new', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'island-rest-'));
    const puts: string[] = [];
    const computer = (name: string, card: CardSettings, growth: Growth | null): { a: IslandAccount; card: () => CardSettings } => {
      const real = player(B);
      const cloud: IslandCloud = { ...real, put: (part, ...rest) => (puts.push(`${name} ${part}`), real.put(part, ...rest)) };
      const a = new IslandAccount({
        scope: () => B, turn: () => 1, switching: () => false, dir: (s) => path.join(root, name, s), session: async () => ({ userId: B, since: 5, cloud }),
        growth: async (fn) => ({ growth: (growth = fn(growth, Date.now(), 0)) }), card: async () => card, setCard: async (_was, to) => ((card = { ...card, ...to }), true),
        shrink: (p) => ({ mime: 'image/png', data: p }), lang: async () => 'en', atLeast: () => true, changed: () => {}, report: (e, p) => { throw new Error(`${e} ${JSON.stringify(p)}`); }, now: Date.now, random: Math.random,
        town: () => ({ read: async () => null, remove: async () => true, aside: async () => true }),
      });
      return { a, card: () => card };
    };
    const one = computer('1', { name: 'Mika \u{1f33f}', look: { hair: '#fff', extras: ['Cloak'] }, picture: Buffer.from('cat') }, { ...emptyGrowth('s', Date.now(), 0), rest: 0.123456789012345, welcomed: true });
    const two = computer('2', { name: '', look: null, picture: null }, null);
    await one.a.act([{ do: 'finish', quest: 'q1', who: ['x'], points: 20, day: '2027-01-01' }, { do: 'talk', who: 'x', day: '2027-01-01', points: 7 }]);
    await two.a.act({ do: 'finish', quest: 'q1', who: ['x', 'y'], points: 20, day: '2027-01-02' });
    for (const c of [one, two, one]) await c.a.sync();
    expect(stable((await one.a.look())!.book)).toBe(stable((await two.a.look())!.book));
    expect((await two.a.look())!.points).toEqual({ x: 27, y: 20 });
    expect(two.card()).toEqual(one.card());
    puts.length = 0;
    for (const c of [two, one, two]) await c.a.sync();
    expect(puts).toEqual([]);
    await rm(root, { recursive: true, force: true });
  });
  it('are shut without a session, and with one that is over', async () => {
    const anon = supabaseCloud(client({ role: 'anon' }), A);
    await expect(anon.heads()).rejects.toThrow('42501');
    await expect(anon.letters()).rejects.toThrow('42501');
    await expect(player(A, 1).letters()).rejects.toThrow('PGRST');
  });
});
