import { describe, expect, it } from 'vitest';
import { newGrowth, readGrowth, type Growth } from '../grow';
import { emptyGrowth } from '../grow/state';
import {
  BOOK_VERSION, daysHere, doInBook, emptyBook, isFinished, markLetter, mergeBooks, playerActionSchema, pointsWith, readBook, stable, TALK_A_DAY, TODAY_A_DAY, asOldest,
  type Book, type GameAction, type PlayerAction,
} from '.';
import { joinGrowth, savedGrowth } from './growth';

/** The same numbers every time. */
function dice(seed: number): (n: number) => number {
  let s = seed;
  return (n) => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) | 0;
    return (((s ^ (s >>> 12)) >>> 0) % 100_003) % n;
  };
}
const T0 = 1_798_000_000_000;
const WHO = ['a', 'b', 'c'], DAYS = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-02-28'];
function step(r: (n: number) => number): PlayerAction | GameAction {
  const who = WHO[r(3)], day = DAYS[r(4)], id = `x${r(4)}`;
  const all: (PlayerAction | GameAction)[] = [
    { do: 'finish', quest: id, who: WHO.slice(0, r(4)), points: [10, 20, 40][r(3)], day }, { do: 'finish', quest: id, who: [who], points: 10, day }, { do: 'reset', quest: id }, { do: 'also', quest: id, who: [who], points: 10 }, { do: 'title', title: id },
    { do: 'wear', title: r(3) ? id : null }, { do: 'theme', theme: r(3) ? `t${r(3)}` : null }, { do: 'show', show: r(2) ? 'pixel' : 'picture' }, { do: 'talk', who, day, points: r(12) },
    { do: 'today', who, day, points: 5 }, { do: 'past', who, day, points: r(30) }, { do: 'here', day }, { do: 'count', what: id, to: 1 + r(9) }, { do: 'keep', keep: id, item: id, who },
    { do: 'take', keep: id }, { do: 'put', keep: id, place: r(2) ? `p${r(3)}` : null }, { do: 'since', at: T0 - r(1000) },
  ];
  return all[r(all.length)];
}
const play = (b: Book, r: (n: number) => number, n: number, from = T0): Book => Array.from({ length: n }).reduce<Book>((x) => {
  const at = from + r(5000);
  return r(12) ? doInBook(x, step(r), at).book : markLetter(x, `l${r(3)}`, r(2) ? 'read' : 'took', at);
}, b);
const same = (a: Book, b: Book): void => expect(stable(a)).toBe(stable(b));

/** Many books by chance: seconds on a machine that has other things to do. */
const LONG = 60_000;

describe('two computers', () => {
  it('come to the same book in whatever order, and however often', () => {
    for (let i = 0; i < 400; i++) {
      const r = dice(i + 1);
      const start = play(emptyBook(), r, r(20));
      const [a, b, c] = [play(start, r, r(25)), play(start, r, r(25)), play(emptyBook(), r, r(25))];
      const ab = mergeBooks(a, b);
      same(ab, mergeBooks(b, a));
      same(mergeBooks(ab, c), mergeBooks(a, mergeBooks(b, c)));
      same(mergeBooks(a, a), a);
      same(mergeBooks(ab, b), ab);
      // and it survives the way over the server
      same(readBook(JSON.parse(JSON.stringify(ab)))!, ab);
      for (const who of WHO) expect(pointsWith(ab, who)).toBeGreaterThanOrEqual(Math.max(pointsWith(a, who), pointsWith(b, who)));
      for (const id of [...Object.keys(a.titles), ...Object.keys(b.titles)]) expect(ab.titles[id]).toBeGreaterThan(0);
    }
  }, LONG);
  it('never make a point or a title less by playing on', () => {
    const r = dice(7);
    let b = emptyBook();
    for (let i = 0; i < 2000; i++) {
      const next = play(b, r, 1);
      for (const who of WHO) expect(pointsWith(next, who)).toBeGreaterThanOrEqual(pointsWith(b, who));
      b = next;
    }
  }, LONG);
  it('finish the same quest offline: once, with everybody who was there on either', () => {
    const a = doInBook(emptyBook(), { do: 'finish', quest: 'q', who: ['a', 'b'], points: 20, day: DAYS[0] }, T0).book;
    const b = doInBook(emptyBook(), { do: 'finish', quest: 'q', who: ['b', 'c'], points: 20, day: DAYS[1] }, T0 + 5).book;
    const m = mergeBooks(a, b);
    expect(WHO.map((w) => pointsWith(m, w))).toEqual([20, 20, 20]);
    expect(m.quests.q).toMatchObject({ first: T0, last: T0 + 5, done: 1, resets: 0 });
    expect(daysHere(m)).toBe(2);
  });
  it('play on the same day: the better day counts, not both', () => {
    const on = (points: number): Book => doInBook(emptyBook(), { do: 'talk', who: 'a', day: DAYS[0], points }, T0).book;
    expect(pointsWith(mergeBooks(on(12), on(15)), 'a')).toBe(15);
  });
  it('choose something else: the last choice holds, also from a computer whose clock is behind', () => {
    const own = doInBook(doInBook(emptyBook(), { do: 'title', title: 'x' }, T0).book, { do: 'title', title: 'y' }, T0).book;
    const ahead = doInBook(own, { do: 'wear', title: 'x' }, T0 + 1e9).book;
    const behind = doInBook(ahead, { do: 'wear', title: 'y' }, T0).book;
    expect(mergeBooks(ahead, behind).worn.is).toBe('y');
  });
});

describe('the book', () => {
  it('pays a quest that was opened again only to who has not had it', () => {
    let b = doInBook(emptyBook(), { do: 'finish', quest: 'q', who: ['a'], points: 20, day: DAYS[0] }, T0).book;
    expect(doInBook(b, { do: 'finish', quest: 'q', who: ['a', 'b'], points: 20, day: DAYS[0] }, T0).code).toBe('same');
    b = doInBook(b, { do: 'reset', quest: 'q' }, T0).book;
    expect(isFinished(b, 'q')).toBe(false);
    expect(doInBook(b, { do: 'reset', quest: 'q' }, T0).code).toBe('not_finished');
    b = doInBook(b, { do: 'finish', quest: 'q', who: ['a', 'b'], points: 20, day: DAYS[1] }, T0 + 9).book;
    expect([isFinished(b, 'q'), pointsWith(b, 'a'), pointsWith(b, 'b'), b.quests.q.resets, b.quests.q.first, b.quests.q.last]).toEqual([true, 20, 20, 1, T0, T0 + 9]);
  });
  it('has a most for a day', () => {
    let b = emptyBook();
    for (let i = 0; i < 9; i++) b = doInBook(doInBook(b, { do: 'talk', who: 'a', day: DAYS[0], points: 7 }, T0).book, { do: 'today', who: 'a', day: DAYS[0], points: 10 }, T0).book;
    expect(pointsWith(b, 'a')).toBe(TALK_A_DAY + TODAY_A_DAY);
    expect(pointsWith(doInBook(b, { do: 'past', who: 'a', day: DAYS[0], points: 90 }, T0).book, 'a')).toBe(TALK_A_DAY + TODAY_A_DAY);
  });
  it('lets nobody wear or place what they do not have', () => {
    expect(doInBook(emptyBook(), { do: 'wear', title: 'x' }, T0).code).toBe('not_owned');
    expect(doInBook(emptyBook(), { do: 'put', keep: 'x', place: 'p' }, T0).code).toBe('not_owned');
    expect(doInBook(emptyBook(), { do: 'take', keep: 'x' }, T0).code).toBe('not_owned');
  });
  it('is not asked by the window for quests, points or titles', () => {
    for (const a of [{ do: 'finish', quest: 'q', who: [], points: 1, day: DAYS[0] }, { do: 'talk', who: 'a', day: DAYS[0], points: 1 }, { do: 'title', title: 'x' }, { do: 'keep', keep: 'k', item: 'i' }])
      expect(playerActionSchema.safeParse(a).success).toBe(false);
    expect(playerActionSchema.safeParse({ do: 'wear', title: '__proto__' }).success).toBe(false);
  });
  it('gives way to the account in every choice that was made before signing in, and loses nothing', () => {
    const local = play(emptyBook(), dice(3), 200, T0 + 1e8);
    const account = doInBook(emptyBook(), { do: 'theme', theme: 'mine' }, T0).book;
    const m = mergeBooks(account, asOldest(local));
    expect(m.theme.is).toBe('mine');
    expect(pointsWith(m, 'a')).toBe(pointsWith(local, 'a'));
  });
  it('reads whatever is in the file without falling over', () => {
    expect(readBook(null)).toBeNull();
    expect(readBook({ v: BOOK_VERSION + 1 })).toBeNull();
    const b = readBook(JSON.parse(
      `{"v":1,"quests":{"__proto__":{"done":1,"first":1},"constructor":{"done":1,"first":5},"ok":{"done":1,"first":5,"who":{"a":1e9,"b":-3}},"no":7},"talk":{"a":{"2027-01":"zz9","2027-13":"5","x":"5"}},"worn":{"is":{"a":1},"at":9},"card":{"name":{"is":5,"at":3},"since":"x"}}`,
    ))!;
    expect(Object.keys(b.quests)).toEqual(['ok']);
    expect(b.quests.ok.who).toEqual({ a: 100, b: 0 });
    expect(b.talk).toEqual({ a: { '2027-01': 'zz9' } });
    expect([b.worn, b.card.name, b.card.since]).toEqual([{ is: null, at: 0 }, { is: '', at: 0 }, 0]);
  });
});

describe('how the island has grown', () => {
  const grown = (seed: string, f: (g: Growth) => void): Growth => {
    const g = { ...emptyGrowth(seed, T0, 0), welcomed: true };
    f(g);
    return readGrowth(JSON.parse(JSON.stringify(g)), T0, 0)!;
  };
  const a = grown('a', (g) => Object.assign(g, { earned: 90, coins: 5, lands: 1, seen: ['s1'], together: 3 }));
  const b = grown('b', (g) => Object.assign(g, { earned: 40, coins: 40, lands: 2, seen: ['s2'], together: 9 }));
  it('goes on from the farther one, with what the other has more of, and adds no coins', () => {
    const m = joinGrowth(a, b);
    expect([m.seed, m.earned, m.coins, m.lands, m.together, m.seen]).toEqual(['a', 90, 5, 2, 9, ['s1']]);
    // The other computer comes to the same island, and keeps its own marks of what it has read.
    const n = joinGrowth(b, a);
    expect(n.seen).toEqual(['s2']);
    expect(stable(savedGrowth(n))).toBe(stable(savedGrowth(m)));
    expect(stable(joinGrowth(m, b))).toBe(stable(m));
    expect(stable(joinGrowth(m, m))).toBe(stable(m));
  });
  it('keeps both sets of marks when both were counted on this computer', () => {
    expect(joinGrowth(a, b, true).seen.sort()).toEqual(['s1', 's2']);
  });
  it('is read again after the way over the server, without what is about one computer', () => {
    const g = newGrowth('x', T0, 0);
    const back = readGrowth(JSON.parse(JSON.stringify(savedGrowth(g))), T0, 0)!;
    expect(stable(savedGrowth(back))).toBe(stable(savedGrowth(g)));
    expect(savedGrowth(g)).not.toHaveProperty('lines');
  });
});
