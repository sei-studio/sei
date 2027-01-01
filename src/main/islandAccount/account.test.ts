/**
 * The island and the account with real files and a server that keeps rows like the tables do (rev, older app, one letter for one player).
 * Two computers are two folders. The rules of the database itself are tested where they are (sei-proxy, supabase/tests).
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Growth } from '../../shared/grow';
import { emptyGrowth } from '../../shared/grow/state';
import { stable } from '../../shared/islandAccount';
import { AGAIN_MS, EVERY_MS, IslandAccount, LOCAL, PUSH_AFTER_MS, PUSH_EVERY_MS, type AccountWorld, type CardSettings } from './account';
import { CloudError, type IslandCloud, type Part, type SaveRow } from './cloud';

// Real files, on a machine that may have other things to do.
vi.setConfig({ testTimeout: 60_000 });
/** A file that something else holds right now. */
const disk = vi.hoisted(() => ({ held: '' }));
vi.mock('node:fs/promises', async (real) => {
  const fs = await real<typeof import('node:fs/promises')>();
  const readFile = ((f: string, ...o: []) => (f === disk.held ? Promise.reject(Object.assign(new Error('EBUSY'), { code: 'EBUSY' })) : fs.readFile(f, ...o))) as typeof fs.readFile;
  return { ...fs, readFile, default: { ...fs, readFile } };
});
vi.mock('../paths', () => ({ getActiveScope: () => 'local', paths: {} }));

const T0 = Date.parse('2027-01-10T12:00:00Z');
const DAY = '2027-01-10';
const A = '00000000-0000-4000-8000-00000000000a', B = '00000000-0000-4000-8000-00000000000b', C = '00000000-0000-4000-8000-00000000000c';
const id = (n: number): string => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;

class Server {
  rows = new Map<string, SaveRow>();
  letters: { row: Record<string, unknown>; to: string | null }[] = [];
  replies: { id: string; letter: string; user: string; body: string }[] = [];
  calls: string[] = [];
  down = false;
  revs = 1000;
  /** What fails every time it is asked, with this error. */
  bad = new Map<string, string>();
  /** Called before each write, for what another computer does meanwhile. */
  before: (() => void) | null = null;
  hold: Promise<void> | null = null;
  /** Only this waits. */
  holdAt: string | null = null;

  letter(n: number, to: string | null, o: Record<string, unknown> = {}): void {
    this.letters.push({ to, row: { id: id(n), to_user: to, texts: { en: { title: `t${n}`, body: 'Hi {name}' } }, can_answer: to !== null, starts_at: new Date(T0 - n * 1000).toISOString(), ends_at: null, ...o } });
  }
  for(user: string): IslandCloud {
    const ask = async (what: string): Promise<void> => {
      this.calls.push(what);
      if (!this.holdAt || this.holdAt === what) await this.hold;
      if (this.down) throw new CloudError('network');
      const why = this.bad.get(what) ?? this.bad.get('all');
      if (why) throw new CloudError(why);
    };
    const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
    return {
      heads: async () => {
        await ask('heads');
        return [...this.rows].flatMap(([key, r]) => (key.startsWith(`${user} `) ? [{ part: r.part, rev: r.rev }] : []));
      },
      one: async (p) => (await ask(`one ${p}`), copy(this.rows.get(`${user} ${p}`) ?? null)),
      put: async (part, v, doc, from) => {
        await ask(`put ${part}`);
        const b = this.before;
        this.before = null;
        b?.();
        const key = `${user} ${part}`, was = this.rows.get(key);
        if ((was?.rev ?? 0) !== from) return null;
        if (was && was.v > v) throw new CloudError('island_save_older_app');
        // As in the table: higher each time, and never the same number twice.
        const rev = (this.revs += 7);
        this.rows.set(key, { part, v, rev, doc: copy(doc) });
        return rev;
      },
      letters: async () => {
        await ask('letters');
        return copy(this.letters.filter((l) => l.to === null || l.to === user).map((l) => ({ ...l.row, island_letter_replies: this.replies.filter((r) => r.user === user && r.letter === l.row.id).map((r) => ({ id: r.id, body: r.body, created_at: new Date(T0).toISOString() })) })));
      },
      answer: async (a) => {
        await ask('answer');
        if (this.replies.some((r) => r.id === a.id)) return 'sent';
        if (!this.letters.some((l) => l.row.id === a.letter && l.to === user)) return 'closed';
        this.replies.push({ id: a.id, letter: a.letter, user, body: a.body });
        return 'sent';
      },
    };
  }
}

/** One computer: the profiles on its disk, and who is signed in. */
class Computer {
  scope = LOCAL;
  session: string | null = null;
  turns = 0;
  switching = false;
  clock = 0;
  random = 0;
  /** Something else has the town's files open. */
  held = false;
  growths = new Map<string, Growth>();
  cards = new Map<string, CardSettings>();
  /** The growth that was put aside. */
  aside: Growth | null = null;
  changed: unknown[] = [];
  reports: string[] = [];
  account: IslandAccount;
  world: AccountWorld;
  constructor(readonly root: string, readonly server: Server) {
    const w: AccountWorld = {
      scope: () => (steps++, this.scope), turn: () => this.turns, switching: () => this.switching, dir: (s) => path.join(root, s, 'island'),
      session: async () => (this.session ? { userId: this.session, since: T0 - 9e9, cloud: server.for(this.session) } : null),
      growth: async (fn) => {
        const was = this.growths.get(this.scope) ?? null, g = fn(was, this.now(), 0);
        if (g && g !== was) this.growths.set(this.scope, g);
        return { growth: g };
      },
      town: (s) => ({
        read: async () => { if (this.held) throw new Error('EBUSY'); return this.growths.get(s) ?? null; },
        remove: async () => { if (this.held) return false; this.growths.delete(s); return true; },
        aside: async () => { if (this.held) return false; this.aside = this.growths.get(s) ?? null; this.growths.delete(s); return true; },
      }),
      card: async () => this.card,
      setCard: async (_was, to) => { this.cards.set(this.scope, { ...this.card, ...to }); return true; },
      shrink: (p) => (p.toString() === 'unreadable' ? null : { mime: 'image/png', data: Buffer.from(`small ${p.toString().replace(/^small /, '')}`) }),
      lang: async () => 'en', atLeast: () => true,
      changed: (c) => this.changed.push(c), report: (e) => this.reports.push(e), now: () => this.now(), random: () => this.random,
    };
    this.account = new IslandAccount((this.world = w));
  }
  now(): number { return Date.now() + this.clock; }
  get card(): CardSettings { return this.cards.get(this.scope) ?? { name: '', look: null, picture: null }; }
  set card(c: Partial<CardSettings>) { this.cards.set(this.scope, { ...(this.cards.get(this.scope) ?? { name: '', look: null, picture: null }), ...c }); }
  to(scope: string): void {
    this.scope = scope;
    this.session = scope === LOCAL ? null : scope;
    this.turns++;
  }
  /** As the app does it: planned work ends, then the profile moves. */
  async sign(scope: string): Promise<void> {
    this.switching = true;
    let settled = (): void => {};
    this.account.switched(new Promise<void>((r) => (settled = r)));
    this.to(scope);
    this.switching = false;
    settled();
    await vi.advanceTimersByTimeAsync(0);
  }
}

let root: string, server: Server, computers: Computer[] = [], steps = 0;
const computer = (name: string, scope = A): Computer => {
  const c = new Computer(path.join(root, name), server);
  c.to(scope);
  computers.push(c);
  return c;
};
const finish = (c: Computer, quest: string, who = ['x'], points = 20): Promise<unknown> => c.account.act({ do: 'finish', quest, who, points, day: DAY });
const book = async (c: Computer): Promise<string> => stable((await c.account.look())!.book);
const all = async (dir: string): Promise<string> => {
  const files = await readdir(dir, { recursive: true, withFileTypes: true }).catch(() => []);
  return (await Promise.all(files.filter((f) => f.isFile()).map((f) => readFile(path.join(f.parentPath, f.name), 'utf8')))).join('\n');
};
const until = async (is: () => boolean): Promise<void> => {
  for (let i = 0; i < 2000 && !is(); i++) await sleep(2);
  expect(is()).toBe(true);
};
/** Until every account here has nothing left to do: real files take their time. */
const settle = async (): Promise<void> => {
  for (let quiet = 0, last = ''; quiet < 4; ) {
    await vi.advanceTimersByTimeAsync(0);
    for (const c of computers) {
      const a = c.account as unknown as { line: Promise<unknown>; syncing: Promise<void> | null };
      await a.syncing;
      await a.line;
    }
    await sleep(1);
    const now = `${server.calls.length} ${steps}`;
    quiet = now === last ? quiet + 1 : 0;
    last = now;
  }
};

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: T0 });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  root = await mkdtemp(path.join(os.tmpdir(), 'island-account-'));
  server = new Server();
  computers = [];
  disk.held = '';
});
afterEach(async () => {
  for (const c of computers) c.account.show(false);
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

describe('two computers of one player', () => {
  it('have the same after both were used offline', async () => {
    const [one, two] = [computer('1'), computer('2')];
    await finish(one, 'q1', ['x', 'y']);
    await finish(two, 'q1', ['y', 'z']);
    await finish(two, 'q2');
    await two.account.act([{ do: 'title', title: 'gardener' }, { do: 'keep', keep: 'level:x:2', item: 'shell', who: 'x' }]);
    await two.account.act({ do: 'wear', title: 'gardener' });
    for (const c of [one, two, one]) await c.account.sync();
    expect(await book(one)).toBe(await book(two));
    const v = (await one.account.look())!;
    expect(v.points).toEqual({ x: 40, y: 20, z: 20 });
    expect([v.finished.sort(), v.book.worn.is, v.sync, v.book.card.since]).toEqual([['q1', 'q2'], 'gardener', 'saved', T0 - 9e9]);
  });
  it('do not write over each other when both write at once', async () => {
    const [one, two] = [computer('1'), computer('2')];
    await one.account.sync();
    await two.account.sync();
    await finish(one, 'q1');
    await finish(two, 'q2');
    const other = structuredClone(server.rows.get(`${A} book`)!);
    server.before = () => { server.rows.set(`${A} book`, { ...other, rev: other.rev + 1, doc: { ...(other.doc as object), titles: { fast: T0 } } }); };
    await one.account.sync();
    await two.account.sync();
    await one.account.sync();
    expect(await book(one)).toBe(await book(two));
    const v = (await one.account.look())!;
    expect([v.finished.sort(), Object.keys(v.book.titles)]).toEqual([['q1', 'q2'], ['fast']]);
  });
  it('send nothing again when nothing is new', async () => {
    const one = computer('1');
    one.growths.set(A, { ...emptyGrowth('s', T0, 0), welcomed: true });
    await finish(one, 'q1');
    await one.account.sync();
    server.calls = [];
    await one.account.sync();
    expect(server.calls).toEqual(['heads', 'letters']);
  });
  it('keep playing on the farther island, on a new computer too', async () => {
    const [one, two] = [computer('1'), computer('2')];
    one.growths.set(A, { ...emptyGrowth('s', T0, 0), welcomed: true, earned: 50, coins: 9, seen: ['m'] });
    await one.account.sync();
    await two.account.sync();
    expect(two.growths.get(A)).toMatchObject({ seed: 's', earned: 50, coins: 9, seen: [] });
    expect(two.changed).toContainEqual({ growth: true, card: false });
    expect(JSON.stringify(server.rows.get(`${A} growth`))).not.toContain('"seen"');
  });
  it('share the name, the figure and the picture, and the last choice holds', async () => {
    const [one, two] = [computer('1'), computer('2')];
    one.card = { name: 'Mika', look: { hair: 1 }, picture: Buffer.from('cat') };
    await one.account.sync();
    await two.account.sync();
    expect(two.card).toEqual({ name: 'Mika', look: { hair: 1 }, picture: Buffer.from('small cat') });
    vi.setSystemTime(T0 + 1000);
    two.card = { name: 'Mi', picture: Buffer.from('dog') };
    await two.account.sync();
    await one.account.sync();
    expect(one.card).toEqual({ name: 'Mi', look: { hair: 1 }, picture: Buffer.from('small dog') });
    // It does not go round in circles, and the one who chose it keeps the original.
    server.calls = [];
    for (const c of [two, one, two]) await c.account.sync();
    expect(server.calls.filter((x) => x.startsWith('put') || x.startsWith('one'))).toEqual([]);
    expect(two.card.picture!.toString()).toBe('dog');
    one.card = { picture: null };
    vi.setSystemTime(T0 + 2000);
    await one.account.sync();
    await two.account.sync();
    expect(two.card.picture).toBeNull();
  });
  it('share a long name as far as it fits, without half an emoji, and leave the long one in the settings', async () => {
    const [one, two] = [computer('1'), computer('2')];
    const family = '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', long = 'x'.repeat(60) + family + 'yyy';
    one.card = { name: long };
    for (const c of [one, two, one]) await c.account.sync();
    expect([one.card.name, two.card.name]).toEqual([long, 'x'.repeat(60)]);
    one.card = { name: `Mika\ud83d`, look: { note: 'a\ud83d' } };
    for (const c of [one, two, one]) await c.account.sync();
    expect([two.card.name, two.card.look, one.card.name]).toEqual(['Mika', { note: 'a' }, 'Mika\ud83d']);
  });
  it('keep a picture that cannot be read for the account, instead of the older one', async () => {
    const one = computer('1');
    one.card = { picture: Buffer.from('cat') };
    await one.account.sync();
    one.card = { picture: Buffer.from('unreadable') };
    await one.account.sync();
    await one.account.sync();
    expect(one.card.picture!.toString()).toBe('unreadable');
  });
  it('leave what a newer Sei saved alone', async () => {
    const one = computer('1');
    await finish(one, 'q1');
    const newer = { part: 'book' as Part, v: 99, rev: 4, doc: { v: 99, magic: true } };
    server.rows.set(`${A} book`, newer);
    await one.account.sync();
    expect(server.rows.get(`${A} book`)).toEqual(newer);
    expect(await one.account.look()).toMatchObject({ sync: 'newer', finished: ['q1'] });
    const file = path.join(root, '1', A, 'island', 'account.json');
    await writeFile(file, '{"book":{"v":99}}');
    expect(await one.account.look()).toBeNull();
    expect(await finish(one, 'q2')).toBeNull();
    expect(await readFile(file, 'utf8')).toBe('{"book":{"v":99}}');
  });
  it('get everything again after the row was gone from the server', async () => {
    const one = computer('1');
    await finish(one, 'q1');
    await one.account.sync();
    server.rows.clear();
    await finish(one, 'q2');
    await one.account.sync();
    expect(Object.keys((server.rows.get(`${A} book`)!.doc as { quests: object }).quests)).toEqual(['q1', 'q2']);
  });
});

describe('the account after a copy from before was put back', () => {
  it('gets everything again when it is empty, although nothing changed here', async () => {
    const one = computer('1');
    one.card = { name: 'Mika', picture: Buffer.from('cat') };
    one.growths.set(A, { ...emptyGrowth('s', T0, 0), welcomed: true });
    await finish(one, 'q1');
    await one.account.sync();
    const was = [...server.rows.keys()].sort();
    expect(was).toHaveLength(3);
    server.rows.clear();
    await one.account.sync();
    expect([...server.rows.keys()].sort()).toEqual(was);
  });
  it('joins what the other computer wrote meanwhile', async () => {
    const [one, two] = [computer('1'), computer('2')];
    await finish(one, 'q1');
    await one.account.sync();
    const old = structuredClone(server.rows);
    await finish(one, 'q2');
    await one.account.sync();
    server.rows = old;
    await finish(two, 'q3');
    await two.account.sync();
    await finish(one, 'q4');
    await one.account.sync();
    expect(Object.keys((server.rows.get(`${A} book`)!.doc as { quests: object }).quests).sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
  });
});

describe('a picture both computers have already', () => {
  const ROUNDS = 8;
  /** Both look again and again: how often each round sends or gets a picture. */
  const rounds = async (cs: Computer[]): Promise<{ sent: number[]; got: number[] }> => {
    const out = { sent: [] as number[], got: [] as number[] };
    for (let i = 0; i < ROUNDS; i++) {
      server.calls = [];
      for (const c of cs) await c.account.sync();
      out.sent.push(server.calls.filter((x) => x === 'put picture').length);
      out.got.push(server.calls.filter((x) => x === 'one picture').length);
    }
    return out;
  };
  const quiet = (most: number[]): unknown => [...most, ...Array<number>(ROUNDS - most.length).fill(0)];
  const cat = (): Computer[] => ['1', '2'].map((name) => {
    const c = computer(name);
    c.card = { picture: Buffer.from('cat') };
    return c;
  });
  it('is sent once when they had it before they first asked', async () => {
    expect(await rounds(cat())).toEqual({ sent: quiet([1]), got: quiet([1]) });
  });
  it('is not sent again when it arrived and only the answer to that was lost', async () => {
    const [one, two] = cat();
    const { session } = one.world;
    let lost = 0;
    one.world.session = async () => {
      const got = await session();
      return got && { ...got, cloud: { ...got.cloud, put: async (part, ...o) => {
        const rev = await got.cloud.put(part, ...o);
        if (part === 'picture' && !lost++) throw new CloudError('timeout');
        return rev;
      } } };
    };
    expect(await rounds([one, two])).toEqual({ sent: quiet([1]), got: quiet([1, 1]) });
    expect(lost).toBe(1);
  });
  it('is not sent again when the table was put back with other numbers', async () => {
    const [one, two] = cat();
    await rounds([one, two]);
    for (const r of server.rows.values()) r.rev = server.revs += 7;
    expect(await rounds([one, two])).toEqual({ sent: quiet([]), got: quiet([2]) });
  });
  it('is sent once when the table was made anew', async () => {
    const [one, two] = cat();
    await rounds([one, two]);
    server.rows.clear();
    expect(await rounds([one, two])).toEqual({ sent: quiet([1]), got: quiet([1]) });
  });
  it('is not sent as long as nobody can say which one the account has', async () => {
    server.bad.set('one picture', 'timeout');
    expect((await rounds(cat())).sent).toEqual(quiet([1]));
  });
  it('is sent once in the place of something that is no picture', async () => {
    server.rows.set(`${A} picture`, { part: 'picture', v: 1, rev: 5, doc: { odd: true } });
    expect(await rounds(cat())).toEqual({ sent: quiet([1]), got: quiet([2]) });
  });
  it('is sent when the account has another one than the book names, and that one is looked at once', async () => {
    const [one, two] = cat();
    await rounds([one, two]);
    const old = structuredClone(server.rows.get(`${A} picture`)!);
    vi.setSystemTime(T0 + 1000);
    server.bad.set('put picture', 'http_413');
    one.card = { picture: Buffer.from('dog') };
    // The book names the dog, and the account still has the cat.
    expect((await rounds([one, two])).got).toEqual(quiet([]));
    server.bad.clear();
    server.rows.set(`${A} picture`, { ...old, rev: (server.revs += 7) });
    expect((await rounds([one, two])).sent).toEqual(quiet([1]));
    expect(two.card.picture!.toString()).toBe('small dog');
  });
});

describe('without a connection or an account', () => {
  it('everything stays on this computer, and goes up when the server is there again', async () => {
    const one = computer('1');
    server.down = true;
    await finish(one, 'q1');
    await one.account.sync();
    expect((await one.account.look())).toMatchObject({ sync: 'offline', finished: ['q1'] });
    server.down = false;
    await one.account.sync();
    expect((await one.account.look())!.sync).toBe('saved');
    expect(server.rows.size).toBe(1);
    expect(one.reports.filter((r) => r === 'island_account_error')).toHaveLength(1);
  });
  it('asks nobody while signed out, and brings it along once after signing in', async () => {
    const one = computer('1', LOCAL);
    one.card = { name: 'Mika', look: { hair: 1 }, picture: Buffer.from('cat') };
    one.growths.set(LOCAL, { ...emptyGrowth('s', T0, 0), welcomed: true, earned: 5 });
    await finish(one, 'q1');
    await one.account.act([{ do: 'title', title: 'gardener' }]);
    await one.account.sync();
    expect(server.calls).toEqual([]);
    expect((await one.account.look())!.sync).toBe('local');

    one.to(A);
    await finish(one, 'q1', ['x']);
    expect((await one.account.look())!.points).toEqual({ x: 20 });
    expect(await one.account.bringLocal(A)).toBe(true);
    await one.account.sync();
    const v = (await one.account.look())!;
    expect([v.points, Object.keys(v.book.titles), one.growths.has(LOCAL), one.growths.get(A)?.seed]).toEqual([{ x: 20 }, ['gardener'], false, 's']);
    expect(one.card).toMatchObject({ name: 'Mika', look: { hair: 1 }, picture: Buffer.from('small cat') });
    expect([...server.rows.keys()].sort()).toEqual([`${A} book`, `${A} growth`, `${A} picture`]);
    // Nothing is left for the next account.
    expect(await all(path.join(root, '1', LOCAL))).toBe('');
    expect(await one.account.bringLocal(A)).toBe(true);
    expect((await one.account.look())!.points).toEqual({ x: 20 });
  });
  it('says whether there is something to ask about, and never about the island of an account', async () => {
    const one = computer('1', LOCAL);
    expect(await one.account.hasLocal()).toBe(false);
    await one.account.look();
    expect(await one.account.hasLocal()).toBe(false);
    await finish(one, 'q1');
    expect(await one.account.hasLocal()).toBe(true);
    one.to(A);
    expect(await one.account.hasLocal()).toBe(true);
    await one.account.bringLocal(A);
    expect(await one.account.hasLocal()).toBe(false);
  });
  it('never brings one account into another', async () => {
    const one = computer('1');
    await finish(one, 'q1');
    expect(await one.account.bringLocal(B)).toBe(false);
    expect(await one.account.bringLocal(LOCAL)).toBe(false);
  });
  it('brings along what the quest book keeps on this computer: the question, the names, the winters (T904 review)', async () => {
    const one = computer('1', LOCAL);
    const ask = { names: ['Kai', 'Tom'], deeds: [{ by: 'Kai', id: 'minecraft.diamond', who: 'x', at: T0 }] };
    await one.account.quests(one.account.moment()!, (s) => void (s.quests = { ...s.quests, read: { x: T0 }, ask, names: { me: [], alone: ['Kai'], others: ['Ben'] }, winters: { w: { at: T0, day: 23, next: 36, winter: { at: T0, missed: 1, died: false } } } }));
    one.to(A);
    await one.account.quests(one.account.moment()!, (s) => void (s.quests = { ...s.quests, read: { y: T0 } }));
    expect(await one.account.bringLocal(A)).toBe(true);
    expect((await one.account.quests(one.account.moment()!, () => null))!.local).toMatchObject({ read: { y: T0 }, ask, names: { me: [], alone: ['Kai'], others: ['Ben'] }, winters: { w: { at: T0, day: 23, next: 36, winter: { at: T0, missed: 1, died: false } } } });
  });
  it('puts a broken file aside and starts from the account', async () => {
    const one = computer('1');
    await finish(one, 'q1');
    await one.account.sync();
    const dir = path.join(root, '1', A, 'island');
    await writeFile(path.join(dir, 'account.json'), '{"book":{"v":1,');
    await one.account.sync();
    expect((await one.account.look())!.finished).toEqual(['q1']);
    expect(await readdir(dir)).toContain('account.broken.json');
  });
});

describe('two accounts on one computer', () => {
  it('see nothing of each other', async () => {
    server.letter(1, A, { texts: { en: { title: 'secret A', body: 'x' } } });
    server.letter(2, null);
    const one = computer('1');
    await finish(one, 'quest-of-a');
    await one.account.sync();
    await one.account.answer(id(1), 'answer of A');
    await one.sign(B);
    expect((await one.account.look())!.finished).toEqual([]);
    expect(await one.account.letters()).toEqual([]);
    await one.account.sync();
    expect((await one.account.letters())!.map((l) => l.title)).toEqual(['t2']);
    expect(await one.account.answer(id(1), 'to a letter of A')).toEqual({ ok: false, why: 'closed' });
    const ofB = (await all(path.join(root, '1', B))) + stable(server.rows.get(`${B} book`));
    expect(ofB).not.toMatch(/secret A|quest-of-a|answer of A/);
    await one.sign(A);
    expect((await one.account.look())!.finished).toEqual(['quest-of-a']);
  });
  it('drop what comes back for the one who left', async () => {
    const [one, two] = [computer('1'), computer('2')];
    await finish(two, 'quest-of-a');
    await two.account.sync();
    server.letter(1, A);
    let go = (): void => {};
    server.hold = new Promise<void>((r) => (go = r));
    server.holdAt = 'one book';
    const late = one.account.sync();
    await until(() => server.calls.at(-1) === 'one book');
    one.to(B);
    server.hold = null;
    go();
    await late;
    expect((await one.account.look())!.finished).toEqual([]);
    expect(await all(path.join(root, '1'))).not.toContain('quest-of-a');
    expect(server.rows.has(`${B} book`)).toBe(false);
  });
  it('never use the session of the one for the folder of the other', async () => {
    const one = computer('1');
    await finish(one, 'quest-of-a');
    // The sign-in event was there, the profile did not move yet.
    one.session = B;
    await one.account.sync();
    expect(server.calls).toEqual([]);
    one.session = A;
    one.switching = true;
    await one.account.sync();
    expect(server.calls).toEqual([]);
  });
  it('sends what is left before signing out, but does not wait for ever', async () => {
    const one = computer('1');
    one.account.show(true);
    await settle();
    await finish(one, 'q1');
    await one.account.flush();
    expect(stable(server.rows.get(`${A} book`))).toContain('q1');
    await finish(one, 'q2');
    server.hold = new Promise<void>(() => {});
    server.calls = [];
    let done = false;
    void one.account.flush().then(() => (done = true));
    await until(() => server.calls.length > 0);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect(done).toBe(true);
    one.account.show(false);
  });
  it('leave nothing here when the account is deleted, also when something was on its way', async () => {
    server.letter(1, A);
    const one = computer('1');
    one.card = { picture: Buffer.from('cat') };
    await finish(one, 'q1');
    await one.account.sync();
    await one.account.answer(id(1), 'private words');
    let go = (): void => {};
    server.hold = new Promise<void>((r) => (go = r));
    server.calls = [];
    const late = one.account.sync();
    await until(() => server.calls.length > 0);
    await one.account.forget(A);
    server.hold = null;
    go();
    await late;
    expect(await finish(one, 'q2')).toBeNull();
    expect(await all(path.join(root, '1', A))).toBe('');
  });
  it('take the town of a deleted account along, and what was held then as soon as somebody else is there', async () => {
    const one = computer('1');
    one.growths.set(A, emptyGrowth('a', T0, 0));
    one.growths.set(B, emptyGrowth('b', T0, 0));
    await finish(one, 'q1');
    one.held = true;
    await one.account.forget(A);
    expect([one.growths.has(A), one.reports.length]).toEqual([true, 1]);
    one.held = false;
    await one.sign(LOCAL);
    await settle();
    expect([...one.growths.keys()]).toEqual([B]);
  });
  it('do not get the island from before signing in one after the other, also when its files could not be deleted', async () => {
    const one = computer('1', LOCAL);
    one.growths.set(LOCAL, { ...emptyGrowth('s', T0, 0), welcomed: true });
    await finish(one, 'before-a');
    one.to(A);
    one.held = true;
    one.world.town = ((town) => (scope) => ({ ...town(scope), read: async () => one.growths.get(scope) ?? null }))(one.world.town);
    expect(await one.account.bringLocal(A)).toBe(true);
    expect((await one.account.look())!.finished).toEqual(['before-a']);
    // The files are still there. They belong to A now.
    expect(one.growths.has(LOCAL)).toBe(true);
    one.to(B);
    expect(await one.account.bringLocal(B)).toBe(false);
    expect([(await one.account.look())!.finished, one.growths.has(B)]).toEqual([[], false]);
    // Nobody signed in: not shown either, and gone as soon as it can be.
    one.to(LOCAL);
    expect(await one.account.look()).toBeNull();
    one.held = false;
    expect((await one.account.look())!.finished).toEqual([]);
    expect(one.growths.has(LOCAL)).toBe(false);
    // What is done from now on is nobody's again.
    await finish(one, 'after-a');
    one.to(B);
    expect(await one.account.bringLocal(B)).toBe(true);
    expect((await one.account.look())!.finished).toEqual(['after-a']);
  });
  it('and what grows signed out afterwards is not deleted with the rest of it', async () => {
    const one = computer('1', LOCAL);
    one.growths.set(LOCAL, { ...emptyGrowth('old', T0, 0), welcomed: true });
    await finish(one, 'q1');
    one.to(A);
    // Only the book cannot be deleted: a folder with something in it stands in its place.
    const file = path.join(root, '1', LOCAL, 'island', 'account.broken.json');
    await mkdir(path.join(file, 'x'), { recursive: true });
    expect(await one.account.bringLocal(A)).toBe(true);
    expect(one.growths.has(LOCAL)).toBe(false);
    one.to(LOCAL);
    one.growths.set(LOCAL, emptyGrowth('new', T0, 0));
    expect(await one.account.look()).toBeNull();
    await rm(file, { recursive: true });
    expect((await one.account.look())!.finished).toEqual([]);
    expect(one.growths.get(LOCAL)?.seed).toBe('new');
  });
  it('and half a way into one account goes on into the same', async () => {
    const one = computer('1', LOCAL);
    one.growths.set(LOCAL, { ...emptyGrowth('s', T0, 0), welcomed: true });
    await finish(one, 'q1');
    one.to(A);
    const { growth } = one.world;
    one.world.growth = async () => null;
    expect(await one.account.bringLocal(A)).toBe(false);
    one.world.growth = growth;
    one.to(B);
    expect(await one.account.bringLocal(B)).toBe(false);
    expect((await one.account.look())!.finished).toEqual([]);
    one.to(A);
    await one.account.sync();
    expect([(await one.account.look())!.finished, one.growths.get(A)?.seed, one.growths.has(LOCAL)]).toEqual([['q1'], 's', false]);
    expect(await all(path.join(root, '1', LOCAL))).toBe('');
  });
  it('and half a way into an account that is deleted then, is nobody\'s again', async () => {
    const one = computer('1', LOCAL);
    one.growths.set(LOCAL, { ...emptyGrowth('s', T0, 0), welcomed: true });
    await finish(one, 'q1');
    one.to(A);
    const { growth } = one.world;
    one.world.growth = async () => null;
    expect(await one.account.bringLocal(A)).toBe(false);
    one.world.growth = growth;
    // Another account that is deleted has nothing to do with it.
    await one.account.forget(B);
    one.to(LOCAL);
    one.to(C);
    expect(await one.account.bringLocal(C)).toBe(false);
    one.to(A);
    await one.account.forget(A);
    await one.sign(LOCAL);
    await settle();
    expect((await one.account.look())!.finished).toEqual(['q1']);
    one.to(C);
    expect(await one.account.bringLocal(C)).toBe(true);
    expect([(await one.account.look())!.finished, one.growths.get(C)?.seed]).toEqual([['q1'], 's']);
  });
  it('and what was all in an account that is deleted goes with it', async () => {
    const one = computer('1', LOCAL);
    await finish(one, 'q1');
    one.to(A);
    const file = path.join(root, '1', LOCAL, 'island', 'account.broken.json');
    await mkdir(path.join(file, 'x'), { recursive: true });
    expect(await one.account.bringLocal(A)).toBe(true);
    // Still held: it stays A's, and does not come back as somebody else's.
    await one.account.forget(A);
    one.to(C);
    expect(await one.account.bringLocal(C)).toBe(false);
    expect((await one.account.look())!.finished).toEqual([]);
    one.to(A);
    await rm(file, { recursive: true });
    await one.account.forget(A);
    expect(await all(path.join(root, '1', LOCAL))).toBe('');
  });
  it.each([['half', false], ['all', true]])('and when nobody can say any more whose it is (%s of it was brought), it is put aside, and a new one starts', async (_what, done) => {
    const one = computer('1', LOCAL);
    one.growths.set(LOCAL, { ...emptyGrowth('s', T0, 0), welcomed: true });
    await finish(one, 'q1');
    const dir = path.join(root, '1', LOCAL, 'island');
    await writeFile(path.join(dir, 'owner.json'), JSON.stringify({ to: A, done }).slice(0, -3));
    one.to(B);
    one.held = true;
    expect(await one.account.bringLocal(B)).toBe(false);
    one.to(LOCAL);
    expect(await one.account.look()).toBeNull();
    one.held = false;
    expect((await one.account.look())!.finished).toEqual([]);
    expect([one.growths.has(LOCAL), one.aside?.seed]).toEqual([false, 's']);
    expect(await readFile(path.join(dir, 'account.broken.json'), 'utf8')).toContain('q1');
    // Not B's either, and what is done from now on can be brought.
    await finish(one, 'q2');
    one.to(B);
    expect(await one.account.bringLocal(B)).toBe(true);
    expect([(await one.account.look())!.finished, one.growths.has(B)]).toEqual([['q2'], false]);
  });
  it('and while it only cannot be seen now whose it is, nothing is done with it', async () => {
    const one = computer('1', LOCAL);
    await finish(one, 'q1');
    const owner = path.join(root, '1', LOCAL, 'island', 'owner.json');
    await writeFile(owner, JSON.stringify({ to: A, done: false }));
    disk.held = owner;
    expect(await one.account.look()).toBeNull();
    one.to(B);
    expect(await one.account.bringLocal(B)).toBe(false);
    one.to(A);
    await one.account.sync();
    expect((await one.account.look())!.finished).toEqual([]);
    disk.held = '';
    await one.account.sync();
    expect((await one.account.look())!.finished).toEqual(['q1']);
  });
});
describe('the inbox', () => {
  it('is read once, on every computer', async () => {
    server.letter(1, null);
    server.letter(2, A, { gift: 'chess-knight' });
    const [one, two] = [computer('1'), computer('2')];
    one.card = { name: 'Mika' };
    await one.account.sync();
    expect((await one.account.look())!.unread).toBe(2);
    expect((await one.account.letters())!.map((l) => [l.title, l.body, l.personal, l.read])).toEqual([['t1', 'Hi Mika', false, false], ['t2', 'Hi Mika', true, false]]);
    await one.account.read(id(1));
    expect([await one.account.take(id(2)), await one.account.take(id(2)), await one.account.take(id(1))]).toEqual([true, false, false]);
    await one.account.sync();
    await two.account.sync();
    expect((await two.account.letters())!.map((l) => [l.read, l.gift?.taken])).toEqual([[true, undefined], [false, true]]);
    expect(await two.account.take(id(2))).toBe(false);
    expect((await two.account.look())!.book.keeps).toMatchObject({ [`letter:${id(2)}`]: { item: 'chess-knight' } });
  });
  it('keeps an answer until it is sent, and sends it once', async () => {
    server.letter(1, A);
    const one = computer('1');
    await one.account.sync();
    server.down = true;
    expect(await one.account.answer(id(1), 'It works now')).toEqual({ ok: true, state: 'waiting' });
    expect((await one.account.letters())![0].answers).toMatchObject([{ body: 'It works now', state: 'waiting' }]);
    server.down = false;
    await one.account.sync();
    await one.account.sync();
    expect(server.replies).toHaveLength(1);
    expect((await one.account.letters())![0].answers).toMatchObject([{ body: 'It works now', state: 'sent' }]);
  });
  it('takes no answer to a letter for everybody, with a link, or without an end', async () => {
    server.letter(1, null);
    server.letter(2, A);
    const one = computer('1');
    await one.account.sync();
    expect(await one.account.answer(id(1), 'hello')).toEqual({ ok: false, why: 'closed' });
    expect(await one.account.answer(id(9), 'hello')).toEqual({ ok: false, why: 'closed' });
    expect(await one.account.answer(id(2), 'see https://x.y')).toEqual({ ok: false, why: 'link' });
    for (let i = 0; i < 10; i++) expect(await one.account.answer(id(2), `n${i}`)).toMatchObject({ ok: true });
    expect(await one.account.answer(id(2), 'n10')).toEqual({ ok: false, why: 'too_many' });
    one.to(LOCAL);
    expect(await one.account.answer(id(2), 'hello')).toEqual({ ok: false, why: 'signed_out' });
  });
  it('says so when the letter was taken back meanwhile', async () => {
    server.letter(1, A);
    const one = computer('1');
    await one.account.sync();
    server.letters = [];
    expect(await one.account.answer(id(1), 'hello')).toEqual({ ok: false, why: 'closed' });
    await one.account.sync();
    expect(await one.account.letters()).toEqual([]);
  });
});

describe('when something goes wrong', () => {
  const grown = (n: number): Growth => ({ ...emptyGrowth('s', T0, 0), welcomed: true, earned: n });
  const earned = (): unknown => (server.rows.get(`${A} growth`)?.doc as { earned?: number } | undefined)?.earned;

  it('an answer that never gets through does not keep the island from the account (M1)', async () => {
    server.letter(1, A);
    const one = computer('1');
    one.growths.set(A, grown(1));
    await one.account.sync();
    server.bad.set('answer', 'PGRST102');
    await one.account.answer(id(1), 'hello');
    one.growths.set(A, grown(7));
    await one.account.sync();
    expect(earned()).toBe(7);
    await finish(one, 'q1');
    await one.account.sync();
    expect(stable(server.rows.get(`${A} book`))).toContain('q1');
    expect((await one.account.look())!.sync).toBe('saved');
    expect(one.reports).toContain('island_account_error');
  });
  it('nor do settings that cannot be written, letters, or a picture that cannot be sent (M1)', async () => {
    const [one, two] = [computer('1'), computer('2')];
    two.card = { name: 'Mika', picture: Buffer.from('cat') };
    await two.account.sync();
    one.world.setCard = async () => { throw new Error('EPERM'); };
    server.bad.set('letters', '57014').set('put picture', 'http_413');
    one.growths.set(A, grown(3));
    await finish(one, 'q1');
    await one.account.sync();
    expect([earned(), stable(server.rows.get(`${A} book`)).includes('q1')]).toEqual([3, true]);
    two.card = { picture: Buffer.from('dog') };
    await finish(two, 'q2');
    await two.account.sync();
    expect(stable(server.rows.get(`${A} book`))).toContain('q2');
  });
  it('gives an answer up that never gets through, keeps its text, and sends the others (M1)', async () => {
    server.letter(1, A);
    server.letter(2, A);
    const one = computer('1');
    await one.account.sync();
    server.bad.set('answer', 'http_403');
    expect(await one.account.answer(id(1), 'the bad one')).toEqual({ ok: true, state: 'waiting' });
    const { session } = one.world;
    one.world.session = async () => {
      const got = await session();
      return got && { ...got, cloud: { ...got.cloud, answer: async (a) => { if (a.body === 'the bad one') { server.calls.push('bad'); throw new CloudError('http_403'); } return got.cloud.answer(a); } } };
    };
    server.bad.clear();
    expect(await one.account.answer(id(2), 'the good one')).toEqual({ ok: true, state: 'sent' });
    server.calls = [];
    for (let i = 0; i < 9; i++) await one.account.sync();
    expect(server.calls.filter((c) => c === 'bad')).toHaveLength(5);
    expect((await one.account.look())!.unsent).toMatchObject([{ body: 'the bad one', letter: id(1), state: 'refused' }]);
    expect((await one.account.letters())!.flatMap((l) => l.answers.map((a) => `${a.body}: ${a.state}`)).sort()).toEqual(['the bad one: refused', 'the good one: sent']);
    // The letter is taken back: the text is still here.
    server.letters = [];
    await one.account.sync();
    expect((await one.account.look())!.unsent.map((a) => a.body)).toEqual(['the bad one']);
  });
  it('a server that is down is no reason to give an answer up (M1)', async () => {
    server.letter(1, A);
    const one = computer('1');
    await one.account.sync();
    for (const why of ['network', 'timeout', 'http_503', 'http_429', 'PGRST301', 'PGRST205']) {
      server.bad.set('answer', why);
      if (why === 'network') await one.account.answer(id(1), 'wait for me');
      for (let i = 0; i < 6; i++) await one.account.sync();
    }
    server.bad.clear();
    await one.account.sync();
    expect(server.replies.map((x) => x.body)).toEqual(['wait for me']);
  });
  it('nor is somebody between who refuses everything', async () => {
    server.letter(1, A);
    const one = computer('1');
    await one.account.sync();
    server.bad.set('all', 'http_403');
    await one.account.answer(id(1), 'wait for me');
    for (let i = 0; i < 12; i++) await one.account.sync();
    expect((await one.account.look())!.unsent).toEqual([]);
    server.bad.clear();
    await one.account.sync();
    expect(server.replies.map((x) => x.body)).toEqual(['wait for me']);
  });
  it('sends a change of the growth alone when signing out (M1)', async () => {
    const one = computer('1');
    one.growths.set(A, grown(1));
    one.account.show(true);
    await settle();
    one.growths.set(A, grown(9));
    await one.account.flush();
    expect(earned()).toBe(9);
  });
  it('comes back at its own second (M2)', async () => {
    const tries = async (random: number): Promise<number[]> => {
      const one = computer(`r${random}`);
      one.random = random;
      server.down = true;
      const from = Date.now(), at: number[] = [];
      one.account.show(true);
      for (let i = 0; i < 40; i++) {
        await settle();
        if (server.calls.length) at.push((Date.now() - from) / 1000);
        server.calls = [];
        await vi.advanceTimersByTimeAsync(30_000);
      }
      one.account.show(false);
      return at;
    };
    expect([await tries(0), await tries(1)]).toEqual([[0, 60, 360], [0, 90, 540]]);
  });
  /** One action a minute for an hour; how often the server was asked. */
  const hour = async (one: Computer, what: string): Promise<number> => {
    server.calls = [];
    one.account.show(true);
    await settle();
    for (let i = 0; i < 60; i++) {
      await one.account.act({ do: 'count', what, to: i + 1 });
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();
    }
    one.account.show(false);
    return server.calls.length;
  };
  it('asks a server that is down no more often than one that works (M2)', async () => {
    const works = await hour(computer('1'), 'g1');
    server.down = true;
    const down = await hour(computer('2'), 'g2');
    server.down = false;
    server.bad.set('all', 'PGRST205');
    const empty = await hour(computer('3'), 'g3');
    server.bad.clear();
    server.bad.set('put book', '23514');
    const full = await hour(computer('4'), 'g4');
    // Now, and after 1, 5 and 15 minutes. It was 64, 64 and 72 of 12.
    expect({ down, empty }).toEqual({ down: 4, empty: 4 });
    expect(works).toBeLessThanOrEqual(12);
    expect(full).toBeLessThanOrEqual(works + 5);
  });
});

describe('how often', () => {
  const count = (): Record<string, number> => server.calls.reduce<Record<string, number>>((n, c) => ({ ...n, [c]: (n[c] ?? 0) + 1 }), {});
  it('does nothing until the island is shown, and nothing after it is hidden', async () => {
    const one = computer('1');
    await vi.advanceTimersByTimeAsync(3 * EVERY_MS);
    await settle();
    expect(server.calls).toEqual([]);
    expect(await all(root)).toBe('');
    one.account.show(true);
    await settle();
    expect(server.calls).toContain('heads');
    one.account.show(false);
    server.calls = [];
    await vi.advanceTimersByTimeAsync(3 * EVERY_MS);
    await settle();
    expect(server.calls).toEqual([]);
  });
  it('asks once when it opens and once an hour, also when it is opened again and again', async () => {
    const one = computer('1');
    for (let i = 0; i < 5; i++) {
      one.account.show(true);
      await settle();
      one.account.show(false);
      await settle();
    }
    expect([count().heads, count().letters]).toEqual([1, 1]);
    one.account.show(true);
    await settle();
    for (let i = 0; i < 37; i++) {
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      await settle();
    }
    expect([count().heads, count().letters]).toEqual([4, 4]);
    one.account.show(false);
  });
  it('writes a minute after the first change, then every ten minutes at most', async () => {
    const one = computer('1');
    one.account.show(true);
    await settle();
    server.calls = [];
    vi.setSystemTime(T0 + PUSH_EVERY_MS);
    for (let i = 0; i < 25; i++) {
      await one.account.act({ do: 'count', what: 'games', to: i + 1 });
      await vi.advanceTimersByTimeAsync(PUSH_AFTER_MS);
      await settle();
    }
    expect(count()).toEqual({ 'put book': 3 });
    one.account.show(false);
  });
  it('sends several actions of which only the first was new', async () => {
    const one = computer('1');
    one.account.show(true);
    await settle();
    server.calls = [];
    await one.account.act([{ do: 'title', title: 'gardener' }, { do: 'here', day: DAY }]);
    await vi.advanceTimersByTimeAsync(PUSH_EVERY_MS);
    await settle();
    expect(stable(server.rows.get(`${A} book`))).toContain('gardener');
    one.account.show(false);
  });
  it('tries again soon when the server was not there', async () => {
    const one = computer('1');
    server.down = true;
    one.account.show(true);
    await settle();
    server.down = false;
    await vi.advanceTimersByTimeAsync(AGAIN_MS[0]);
    await settle();
    expect((await one.account.look())!.sync).toBe('saved');
    one.account.show(false);
  });
  it('starts over for the next account while the island stays open', async () => {
    const one = computer('1');
    one.account.show(true);
    await settle();
    await one.sign(B);
    await settle();
    expect(count().heads).toBe(2);
    expect(server.rows.has(`${B} book`)).toBe(true);
    one.account.show(false);
  });
});
