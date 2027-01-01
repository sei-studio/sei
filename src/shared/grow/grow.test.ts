/** The island's growth (T845): coins, requests, learning, houses, land, and what a clock can and cannot do. */
import { describe, expect, it } from 'vitest';
import {
  act, advance, COIN_PARTS, dateOf, DAY, DID_PARTS, EASY, factsSince, FIND_OF, fitOf, hash, HOUR, isPlanted, judge, KINDS, LAND_PARTS, landAt, landLeft, madeId, newGrowth, nextThings, PARTS, priceOf, readGrowth, SLOTS,
  spotsOf, tasteOf, TUNING, paintOn, tonesFor, tonesOf, twins, type Action, type Fact, type Growth, type Person,
} from '.';

const T0 = Date.UTC(2026, 9, 5, 17);
const TZ = 60;
const person = (id: string, more: Partial<Person> = {}): Person => ({ id, housed: true, ...more });
const PEOPLE = [person('ada', { about: 'A shy witch who watches the stars.' }), person('ben', { about: 'Loves the sea and fishing.' })];
const look = (g: Growth, now: number, facts: Fact[] = [], people: Person[] = PEOPLE, tz = TZ): Growth => advance(g, { now, tz, people, facts }).g;
const start = (facts: Fact[] = [], people: Person[] = PEOPLE, seed = 'seed'): Growth => look(newGrowth(seed, T0, TZ), T0, facts, people);
const chat = (who: string, at: number, lines: number): Fact => ({ id: `chat:${who}:${dateOf(at, TZ)}`, who, kind: 'chat', at, ms: 0, lines });
let n = 0;
const did = (who: string, kind: Fact['kind'], at: number, minutes: number, more: Partial<Fact> = {}): Fact => ({ id: `row${n++}`, who, kind, at, ms: minutes * 60_000, ...more });
const does = (g: Growth, a: Action, people: Person[] = PEOPLE): Growth => {
  const r = act(g, a, people);
  expect([a, r.code]).toEqual([a, 'ok']);
  return r.g;
};
const rich = (g: Growth): Growth => ({ ...g, coins: 100_000, finds: { ore: 50, ribbon: 50, glass: 50 } });

describe('the table of parts', () => {
  it('has the kit whole, every place filled at the start or able to be, and a way to every part', () => {
    const houses = [...PARTS.values()].filter((p) => p.slot);
    expect(houses).toHaveLength(112);
    for (const s of SLOTS) expect(COIN_PARTS.some((id) => PARTS.get(id)!.slot === s), s).toBe(true);
    for (const p of PARTS.values()) if (p.how.by !== 'start') expect(p.tags.length, p.id).toBeGreaterThan(0);
    expect([...LAND_PARTS.values()].flat().every((id) => PARTS.has(id))).toBe(true);
    // Coins alone fill a house: nobody needs another game for it.
    expect(COIN_PARTS.length).toBeGreaterThan(50);
  });
  it('more land never ends and never has the same name twice', () => {
    const ids = Array.from({ length: 60 }, (_, i) => landAt(i).id);
    expect(new Set(ids).size).toBe(60);
  });
});

describe('the first day', () => {
  it('has coins for something, three requests, and the first change to a house', () => {
    const { g, news } = advance(newGrowth('s', T0, TZ), { now: T0, tz: TZ, people: PEOPLE, facts: [] });
    expect(g.board.slice(0, 3).map((q) => q?.type)).toEqual(['talk', 'make', 'days']);
    expect(g.shelf.filter((id) => priceOf(id) <= g.coins).length).toBeGreaterThan(1);
    expect(news.filter((x) => x.kind === 'home')).toHaveLength(2);
    expect(g.shelf).toHaveLength(TUNING.shelf);
  });
  it('who has been here for long starts with what they did, and with few coins more', () => {
    const past = Array.from({ length: 80 }, (_, i) => did('ada', 'world', T0 - (i + 1) * DAY, 60));
    const g = start(past);
    expect(g.owned['dragon egg'] ?? g.owned[DID_PARTS.find((p) => p.kind === 'world' && p.times > 5)!.id]).toBeDefined();
    expect(g.coins).toBe(TUNING.welcome + TUNING.welcomeHistory);
    expect(g.homes.ada.turns).toBe(5);
    expect(g.homes.ben.turns).toBe(1);
    // It is not counted a second time.
    expect(look(g, T0 + HOUR, past).coins).toBeLessThanOrEqual(g.coins + 1);
  });
  it('without companions there is a shop and no requests, and they come with the first companion', () => {
    const g = start([], []);
    expect([g.board.filter(Boolean).length, g.shelf.length]).toEqual([0, TUNING.shelf]);
    expect(look(g, T0 + HOUR).board.filter(Boolean)).toHaveLength(3);
  });
});

it('gives the same result for the same input, and leaves its input alone', () => {
  const g = start();
  const kept = JSON.stringify(g);
  const input = { now: T0 + 3 * DAY, tz: TZ, people: PEOPLE, facts: [chat('ada', T0 + 2 * DAY, 9), did('ben', 'world', T0 + 2 * DAY, 60)] };
  expect(advance(g, input)).toEqual(advance(g, input));
  act(g, { do: 'land', coins: 5 }, PEOPLE);
  expect(JSON.stringify(g)).toBe(kept);
});

describe('coins', () => {
  it('count time, not visits: looking every minute brings no more than looking once', () => {
    let often = start();
    for (let i = 1; i <= 24 * 6; i++) often = look(often, T0 + i * 10 * 60_000);
    const once = look(start(), T0 + DAY);
    expect(Math.abs(often.coins - once.coins)).toBeLessThanOrEqual(1);
  });
  it('fill the basket and then wait: a year away is not a fortune, and nothing is lost', () => {
    const g = start();
    const back = look(g, T0 + 365 * DAY);
    expect(back.coins - g.coins).toBe(TUNING.basketHours * TUNING.basketPerHour);
    expect(Object.keys(back.owned)).toEqual(expect.arrayContaining(Object.keys(g.owned)));
  });
  it('for time together stop after the day\'s share, and two at the same time are one time', () => {
    // Still the same evening.
    const at = T0 + 4 * HOUR;
    const earned = (facts: Fact[]): number => look(start(), at, facts).earned - look(start(), at).earned;
    expect(earned([did('ada', 'world', at, 30)])).toBe(10);
    expect(earned([did('ada', 'world', at, 30), did('ben', 'world', at, 30)])).toBe(10);
    expect(earned([did('ada', 'world', at, 220)])).toBe(TUNING.minutesPerDay / TUNING.minutesPerCoin);
    expect(earned([did('ada', 'world', at, 220), did('ada', 'watch', at - 225 * 60_000, 100)])).toBe(TUNING.minutesPerDay / TUNING.minutesPerCoin);
  });
  it('do not come from opening and closing things, or from something left open with nobody there', () => {
    const at = T0 + 6 * HOUR;
    const taps = Array.from({ length: 200 }, (_, i) => did('ada', (['call', 'watch', 'world', 'draw', 'chess'] as const)[i % 5], at - i * 60_000, 1, { lines: 0, finished: false, moves: 2 }));
    const g = look(start(), at, taps);
    expect([g.earned, g.finds, g.did]).toEqual([look(start(), at).earned, {}, {}]);
    expect(judge(did('ada', 'call', at, 300, { lines: 0 })).counts).toBe(false);
    expect(judge(did('ada', 'chess', at, 5, { finished: true, moves: 3 })).counts).toBe(false);
    expect(judge(did('ada', 'world', at, 5000)).minutes).toBe(240);
  });
  it('come once for a row, however often it is handed over, and for new lines only', () => {
    const at = T0 + HOUR;
    const facts = [did('ada', 'world', at, 60), chat('ben', at, 6)];
    const once = look(start(), at, facts);
    expect(look(once, at, facts)).toEqual(once);
    const more = look(once, at + 60_000, [facts[0], chat('ben', at + 60_000, 12)]);
    expect(more.earned - once.earned).toBe(2);
    expect(more.did.chat).toBe(1);
  });
  it('are only ever earned: no action brings any but a finished request', () => {
    let g = rich(start());
    for (const a of [{ do: 'learn', id: g.shelf[0] }, { do: 'land', coins: 20 }, { do: 'plant', spot: 'home:0', plant: 'oak' }, { do: 'put', spot: 'home:0', id: null }] as Action[]) {
      const r = act(g, a, PEOPLE);
      expect(r.g.coins).toBeLessThanOrEqual(g.coins);
      g = r.g;
    }
    expect(act(g, { do: 'claim', quest: g.board[2]!.id }, PEOPLE).code).toBe('not_done');
  });
});

describe('a clock that is wrong', () => {
  const visit = (g: Growth, days: number, facts: Fact[] = []): Growth => look(g, T0 + days * DAY, facts);
  it('ahead and back again: the island waits, then goes on by itself, and nothing is lost', () => {
    const before = look(start(), T0 + DAY, [chat('ada', T0 + DAY, 5)]);
    const wrong = visit(before, 400);
    let g = visit(wrong, 1.1);
    expect(g.clock.low).not.toBeNull();
    expect(g.coins).toBe(wrong.coins);
    g = visit(visit(visit(g, 2), 3), 4);
    expect(g.clock.low).toBeNull();
    const later = visit(g, 6);
    expect(later.clock.days).toBeGreaterThan(g.clock.days);
    for (const id of Object.keys(before.owned)) expect(later.owned[id]).toBeDefined();
  });
  it('what it gave ahead of time is worked off: in the end the basket is no fuller than the days', () => {
    let g = start();
    const from = g.earned;
    // Thirty jumps in one sitting, each three days further.
    for (let i = 1; i <= 30; i++) g = visit(g, i * 3);
    expect(g.earned - from).toBe(30 * 36);
    for (let d = 1; d <= 90; d++) g = visit(g, d);
    expect(g.earned - from).toBe(90 * 12);
  });
  it('one wrong day does not stop the island for long', () => {
    let g = visit(visit(start(), 1), 366);
    const turns = g.homes.ada.turns;
    let quiet = 0;
    let most = 0;
    for (let d = 1; d <= 20; d++) {
      const r = advance(g, { now: T0 + d * DAY + HOUR, tz: TZ, people: PEOPLE, facts: [chat('ada', T0 + d * DAY + HOUR, 6)] });
      quiet = r.news.some((x) => x.kind !== 'basket') || r.g.coins > g.coins ? 0 : quiet + 1;
      most = Math.max(most, quiet);
      g = r.g;
    }
    expect(most).toBeLessThanOrEqual(3);
    expect(g.homes.ada.turns - turns).toBeGreaterThan(2);
  });
  it('does not pay: turning it forward and back for a month brings no more than coming every day', () => {
    let honest = start();
    let cheat = start();
    for (let d = 1; d <= 30; d++) {
      honest = visit(honest, d);
      cheat = visit(visit(visit(cheat, d + 200 + d * 7), d - 300), d);
    }
    // Coins that came too early are worked off once the clock stays right.
    for (let d = 31; d <= 150; d++) [honest, cheat] = [visit(honest, d), visit(cheat, d)];
    expect(cheat.earned).toBeLessThanOrEqual(honest.earned);
    expect(cheat.clock.days).toBeLessThanOrEqual(honest.clock.days + 1);
  });
  it('turned forward for good is one long time away', () => {
    const g = visit(start(), 5000);
    expect(g.clock.days).toBe(2);
    expect(g.clock.age).toBe(21);
    expect(g.earned - start().earned).toBe(36);
  });
  it('time zones make no days: flying round the world gives one at most', () => {
    let g = start();
    for (let i = 0; i < 40; i++) g = look(g, T0 + i * 60_000, [], PEOPLE, i % 2 ? 840 : -720);
    expect(g.clock.days).toBeLessThanOrEqual(2);
    const day = look(g, T0 + DAY, [], PEOPLE, TZ);
    expect(day.clock.days).toBeLessThanOrEqual(3);
  });
  it('a clock that was never set does nothing', () => {
    const g = start();
    expect(look(g, 0).coins).toBe(g.coins);
    expect(look(g, Number.NaN).coins).toBe(g.coins);
  });
  it('a row from the future counts once, now', () => {
    const f = did('ada', 'world', T0 + 90 * DAY, 60);
    const g = look(start(), T0 + HOUR, [f]);
    expect(g.did.world).toBe(1);
    expect(look(g, T0 + 2 * HOUR, [f]).did.world).toBe(1);
  });
});

describe('after a long time away', () => {
  it('there are at most two changes to a house, one present, and every request still waits', () => {
    const g = look(start(), T0 + DAY, [chat('ada', T0 + DAY, 1)]);
    const r = advance(g, { now: T0 + 60 * DAY, tz: TZ, people: PEOPLE, facts: [] });
    const turns = r.g.homes.ada.turns - g.homes.ada.turns;
    expect(turns).toBeGreaterThan(0);
    expect(turns).toBeLessThanOrEqual(2);
    expect(r.news.filter((x) => x.kind === 'gift').length).toBeLessThanOrEqual(1);
    expect(r.g.board.map((q) => q?.id)).toEqual(expect.arrayContaining(g.board.flatMap((q) => (q ? [q.id] : []))));
    // The next day is an ordinary day again.
    expect(look(r.g, T0 + 61 * DAY).homes.ada.turns - r.g.homes.ada.turns).toBeLessThanOrEqual(1);
  });
  it('days spent on the classic home count as days, and bring coins for the last week only', () => {
    const facts = Array.from({ length: 20 }, (_, i) => did('ada', 'world', T0 + (i + 1) * DAY, 90));
    const g = look(start(), T0 + 20 * DAY + HOUR, facts);
    expect(g.clock.days).toBe(21);
    expect(g.did.world).toBe(20);
    expect(g.together).toBe(20);
    const idle = look(start(), T0 + 20 * DAY + HOUR).earned;
    expect(g.earned - idle).toBe(TUNING.catchUpDays * 30);
  });
});

describe('requests', () => {
  /** Plays days until one of these is on the board. */
  function boards(facts: (d: number) => Fact[], days: number, people = PEOPLE): Growth[] {
    const all = [start([], people)];
    for (let d = 1; d <= days; d++) {
      let g = look(all.at(-1)!, T0 + d * DAY, facts(d), people);
      const spot = spotsOf(g).find((x) => !g.ground[x])!;
      for (const q of g.board) {
        if (q?.type === 'make') g = act(g, { do: 'learn', id: g.shelf[0] }, people).g;
        if (q?.type === 'plant') g = act(g, { do: 'plant', spot, plant: 'oak' }, people).g;
        if (q?.type === 'give') for (const id of Object.keys(g.owned).slice(0, 12)) g = act(g, { do: 'give', who: q.who!, id }, people).g;
      }
      for (const q of g.board) if (q && q.have >= q.need) g = does(g, { do: 'claim', quest: q.id }, people);
      all.push(g);
    }
    return all;
  }
  it('never ask for what there is no page for', () => {
    const t = { ...TUNING, hands: false };
    let g = advance(newGrowth('seed', T0, TZ), { now: T0, tz: TZ, people: PEOPLE, facts: [] }, t).g;
    expect(g.board.slice(0, 3).map((q) => q?.type)).toEqual(['talk', 'friends', 'days']);
    for (let d = 1; d <= 60; d++) {
      g = advance(g, { now: T0 + d * DAY, tz: TZ, people: PEOPLE, facts: [chat('ada', T0 + d * DAY, 20), chat('ben', T0 + d * DAY, 5)] }, t).g;
      for (const q of g.board) {
        expect(['make', 'plant', 'give', 'wish']).not.toContain(q?.type);
        if (q && q.have >= q.need) g = does(g, { do: 'claim', quest: q.id });
      }
    }
  });
  it('for somebody who only talks are never about a game', () => {
    const all = boards((d) => [chat('ada', T0 + d * DAY, 20), chat('ben', T0 + d * DAY, 5)], 100);
    const seen = all.flatMap((g) => g.board.slice(0, 3)).flatMap((q) => (q?.kind ? [q.kind] : []));
    expect(seen).toEqual([]);
    // What comes with the app may be suggested, once at a time.
    expect(all.some((g) => g.board[3]?.type === 'new')).toBe(true);
    // Whoever does not want to is left alone with it.
    expect(all.at(-1)!.board[3]).toBeNull();
    expect(all.at(-1)!.quests.done).toBeGreaterThan(30);
  });
  it('for somebody with one game ask for that game and never for another one', () => {
    const all = boards((d) => [did('ada', 'farm', T0 + d * DAY, 45)], 60);
    const seen = new Set(all.flatMap((g) => g.board.slice(0, 3)).flatMap((q) => (q?.kind ? [q.kind] : [])));
    expect([...seen]).toEqual(['farm']);
    expect(all.at(-1)!.quests.done).toBeGreaterThan(20);
    // Talking is not forced on them after the first days.
    expect(all.slice(20).every((g) => g.board[EASY] === null || g.board[EASY]!.type !== 'talk' || g.board[EASY]!.id < 5)).toBe(true);
  });
  it('a place is empty until the next day, so one day is one easy request', () => {
    let g = look(start(), T0 + HOUR, [chat('ada', T0 + HOUR, 5), chat('ben', T0 + HOUR, 5)]);
    const first = g.board[EASY]!;
    expect(first.have).toBe(first.need);
    g = does(g, { do: 'claim', quest: first.id });
    expect(act(g, { do: 'claim', quest: first.id }, PEOPLE).code).toBe('not_there');
    expect(look(g, T0 + 2 * HOUR).board[EASY]).toBeNull();
    expect(look(g, T0 + DAY).board[EASY]).not.toBeNull();
  });
  it('nobody touched are changed after some days, begun ones wait for good', () => {
    let g = look(start(), T0 + HOUR, [chat('ada', T0 + HOUR, 1), chat('ben', T0 + HOUR, 1)]);
    const [begun, idle] = [g.board[EASY]!, g.board[1]!];
    expect(begun.have).toBe(1);
    for (let d = 1; d <= 9; d++) g = look(g, T0 + d * DAY);
    expect(g.board[EASY]!.id).toBe(begun.id);
    expect(g.board[1]!.id).not.toBe(idle.id);
  });
  it('go away with the companion they were about, unless they are done', () => {
    const g = look(start(), T0 + HOUR, [chat('ada', T0 + HOUR, 5)]);
    const who = g.board[0]!.who!;
    const gone = look(g, T0 + 2 * HOUR, [], PEOPLE.filter((p) => p.id !== who));
    expect(gone.board.every((q) => !q || q.who !== who || q.have >= q.need)).toBe(true);
    expect(gone.board[2]).not.toBeNull();
  });
  describe('can all be finished', () => {
    const many = (k: number): Person[] => Array.from({ length: k }, (_, i) => person(`p${i}`, { housed: i < 5 }));
    const HABITS: Record<string, Fact['kind'][]> = { 'only chat': ['chat'], 'only calls': ['call'], 'only Minecraft': ['world'], 'only Stardew': ['farm'], 'only DST': ['wild'], 'only chess': ['chess'], 'our board games': ['four', 'fleet'], 'a bit of everything': ['chat', 'call', 'world', 'chess', 'draw'] };
    const today = (kinds: readonly Fact['kind'][], people: readonly Person[], at: number): Fact[] =>
      kinds.flatMap((k) => people.map((p) => (k === 'chat' ? chat(p.id, at, 20) : did(p.id, k, at, 45, { lines: 9, finished: true, moves: 30, won: true }))));
    /** Does everything this player can do for ten days, and says whether the request got done. */
    function finishes(g: Growth, id: number, at: number, kinds: readonly Fact['kind'][], people: Person[]): boolean {
      const now = (): Growth['board'][number] => g.board.find((q) => q?.id === id) ?? null;
      const tries = (a: Action): void => { g = act(g, a, people).g; };
      for (let d = 1; d <= 10; d++) {
        const q = now();
        if (!q) return false;
        if (q.have >= q.need) return true;
        g = rich(g);
        if (q.type === 'make') { tries({ do: 'learn', id: g.shelf[0] }); for (const id of Object.keys(g.owned)) if (PARTS.get(id)?.hard) tries({ do: 'make', part: id, find: 'glass' }); }
        if (q.type === 'plant') tries({ do: 'plant', spot: spotsOf(g).find((s) => !g.ground[s])!, plant: 'oak' });
        if (q.type === 'wish') { while ((g.finds[q.find!] ?? 0) < 2) tries({ do: 'buy_find', find: q.find! }); tries({ do: 'make', part: q.part!, find: q.find! }); }
        if (q.type === 'give' || q.type === 'wish') for (const id of q.type === 'wish' ? [madeId(q.part!, q.find!)] : Object.keys(g.owned)) if (now() && now()!.have < q.need) tries({ do: 'give', who: q.who!, id });
        // Talking, calls, and what comes with the app are there for everybody.
        g = look(g, at + d * DAY, today([...new Set([...kinds, 'chat', 'call', 'watch', 'chess', 'draw', 'four', 'fleet'] as const)], people, at + d * DAY), people);
      }
      return (now()?.have ?? 0) >= (now()?.need ?? 1);
    }
    /** Plays, hands in what is done, and tries out every request once. Returns those that never got done. */
    function stuck(days: number, seed: string, on: (d: number) => { kinds: readonly Fact['kind'][]; people: Person[]; check?: boolean }): string[] {
      const bad: string[] = [], tried = new Set<string>();
      let g = start([], on(0).people, seed);
      for (let d = 1; d <= days; d++) {
        const { kinds, people, check = true } = on(d), at = T0 + d * DAY;
        // Not every day, and not with everybody: so some stay open.
        g = look(g, at, today(kinds, people.filter((_, i) => hash(seed, d, i) < 0.5), at), people);
        for (const q of g.board) if (q && q.have >= q.need) g = act(g, { do: 'claim', quest: q.id }, people).g;
        const key = `${people.length} ${kinds.join()}`;
        for (const q of g.board) {
          if (!q || !check || tried.has(`${key} ${q.id}`)) continue;
          tried.add(`${key} ${q.id}`);
          if (!finishes(g, q.id, at, kinds, people)) bad.push(`day ${d}, ${people.length} here: ${q.type} ${q.kind ?? ''} ${q.need}`);
        }
      }
      expect(tried.size).toBeGreaterThan(days / 6);
      return bad;
    }
    it.each(Object.keys(HABITS).flatMap((h) => [1, 2, 8].map((k) => [h, k] as const)))('%s, %d companions', (h, k) => {
      for (const seed of ['a', 'b', 'c', 'd']) expect(stuck(60, seed, () => ({ kinds: HABITS[h], people: many(k) }))).toEqual([]);
    }, 30_000);
    it('also when companions leave', () => {
      for (const seed of ['a', 'b', 'c', 'd']) for (const left of [1, 2]) expect(stuck(50, seed, (d) => ({ kinds: HABITS['a bit of everything'], people: many(d < 25 ? 8 : left) }))).toEqual([]);
    }, 30_000);
    it('also when a game is gone, after some weeks without it', () => {
      for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) expect(stuck(110, seed, (d) => ({ kinds: d < 30 ? ['world', 'farm'] : ['chat'], people: many(2), check: d < 30 || d > 78 }))).toEqual([]);
    }, 30_000);
  });
  it('for a game wait for weeks, and make room when it was not played for so long that it may be gone', () => {
    let g = look(start(), T0 + HOUR, [did('ada', 'world', T0 + HOUR, 60)]);
    g.board[2] = { id: 90, day: 1, type: 'time', kind: 'world', need: 120, have: 60, marks: [], coins: 44, gives: { find: 'ore', finds: 4 } };
    for (let d = 1; d <= 44; d++) g = look(g, T0 + d * DAY);
    expect(g.board[2]!.id).toBe(90);
    for (let d = 45; d <= 47; d++) g = look(g, T0 + d * DAY);
    expect(g.board[2]!.kind).not.toBe('world');
  });
  it('what cannot be finished any more costs nothing: what was done for it is paid, and no swap is used', () => {
    const three = [...PEOPLE, person('cat'), person('dot')];
    const g = look(start([], three), T0 + HOUR, [], three);
    g.board[2] = { id: 90, day: 1, type: 'friends', need: 4, have: 2, marks: ['cat', 'dot'], coins: 45, gives: { find: 'ribbon', finds: 4 } };
    expect(look(g, T0 + 2 * HOUR, [], three.slice(0, 3)).board[2]!.id).toBe(90);
    const gone = look(g, T0 + 2 * HOUR, [], three.slice(3));
    expect(gone.board[2]!.type).not.toBe('friends');
    expect(gone.coins - look({ ...g, board: [null, null, null, null] }, T0 + 2 * HOUR, [], three.slice(3)).coins).toBe(22);
    expect(gone.today.swaps).toBe(0);
  });
  it('a wish that came true without the player is done, and one for somebody without a house makes room', () => {
    const g = look(start(), T0 + HOUR);
    const wish = { id: 90, day: 1, type: 'wish' as const, who: 'ada', need: 1, have: 0, marks: [], coins: 45, part: 'barrel', find: 'glass' as const, gives: {} };
    g.board[2] = wish;
    expect(look(g, T0 + 2 * HOUR).board[2]).toMatchObject({ id: 90, have: 0 });
    expect(look(g, T0 + 2 * HOUR, [], [{ ...PEOPLE[0], housed: false }, PEOPLE[1]]).board[2]!.id).not.toBe(90);
    g.homes.ada.yard.push({ part: 'barrel', find: 'glass', since: 0, by: 'self' });
    expect(look(g, T0 + 2 * HOUR).board[2]).toMatchObject({ id: 90, have: 1 });
  });
  it('stay while somebody only could not be read, and what they did is counted later', () => {
    const g = look(start(), T0 + HOUR, [chat('ada', T0 + HOUR, 1), chat('ben', T0 + HOUR, 1)]);
    const q = g.board[0]!, others = PEOPLE.filter((p) => p.id !== q.who);
    let away = advance(g, { now: T0 + 2 * HOUR, tz: TZ, people: others, facts: [], unread: [q.who!] }).g;
    expect(away.board[0]).toMatchObject({ id: q.id, have: 1 });
    // Much later than anything is read again otherwise.
    const said = did(q.who!, 'call', T0 + 3 * HOUR, 30, { lines: 9 });
    for (let d = 1; d <= 9; d++) away = advance(away, { now: T0 + d * DAY, tz: TZ, people: PEOPLE, facts: [], unread: [q.who!] }).g;
    expect(away.did.call).toBeUndefined();
    const back = look(readGrowth(JSON.parse(JSON.stringify(away)), T0, TZ)!, T0 + 10 * DAY, [said]);
    expect([back.did.call, back.bonds[q.who!].date, back.late]).toEqual([1, dateOf(T0, TZ), {}]);
  });
  it('the years before the island, read late, are remembered and pay nothing twice', () => {
    const past = Array.from({ length: 30 }, (_, i) => did('ada', 'world', T0 - (40 - i) * DAY, 60));
    let g = advance(newGrowth('seed', T0, TZ), { now: T0, tz: TZ, people: PEOPLE, facts: [], unread: ['ada'] }).g;
    g = look(g, T0 + HOUR);
    const plain = look(start(), T0 + HOUR);
    const later = look({ ...g, late: { ada: 0 } }, T0 + 2 * HOUR, past);
    expect([later.did.world, later.bonds.ada.days]).toEqual([30, 30]);
    expect(later.coins).toBe(look(plain, T0 + 2 * HOUR).coins);
  });
  it('can be put away twice a day', () => {
    let g = start();
    g = does(g, { do: 'other', quest: g.board[0]!.id });
    expect(g.board[0]).not.toBeNull();
    g = does(g, { do: 'other_part', id: g.shelf[0] });
    expect(act(g, { do: 'other', quest: g.board[0]!.id }, PEOPLE).code).toBe('tomorrow');
    expect(look(g, T0 + DAY).today.swaps).toBe(0);
  });
  it.each(['chess', 'four', 'fleet'] as const)('to win at a board game comes only after a finished one, and only a win counts: %s', (kind) => {
    const all = boards((d) => [did('ada', kind, T0 + d * DAY, 20, { finished: true, moves: 30, won: d % 9 === 0 })], 50);
    const i = all.findIndex((g) => g.board[2]?.type === 'win');
    expect(i).toBeGreaterThan(0);
    const g = all[i];
    const lost = look(g, T0 + i * DAY + HOUR, [did('ada', kind, T0 + i * DAY + HOUR, 20, { finished: true, moves: 30, won: false })]);
    expect(lost.board[2]!.have).toBe(g.board[2]!.have);
    const won = look(g, T0 + i * DAY + HOUR, [did(g.board[2]!.who ?? 'ada', kind, T0 + i * DAY + HOUR, 20, { finished: true, moves: 30, won: true })]);
    expect(won.board[2]!.have).toBe(1);
  });
});

describe('making, placing, giving', () => {
  it('learns once and uses as often as one likes', () => {
    let g = rich(start());
    const id = g.shelf.find((x) => PARTS.get(x)!.slot)!;
    const price = priceOf(id);
    g = does(g, { do: 'learn', id });
    expect(g.coins).toBe(100_000 - price);
    expect(g.shelf).not.toContain(id);
    expect(g.shelf).toHaveLength(TUNING.shelf);
    const slot = PARTS.get(id)!.slot!;
    g = does(g, { do: 'home', slot, id });
    g = does(g, { do: 'give', who: 'ada', id: Object.keys(g.homes.ada.slots).some((k) => g.homes.ada.slots[k as typeof slot]?.part === id) ? 'mailbox' : id });
    expect(g.you.slots[slot]!.part).toBe(id);
  });
  it('says no in words of its own, and changes nothing then', () => {
    const g = start();
    const no: [Action, string][] = [
      [{ do: 'learn', id: 'old tree' }, 'not_there'], [{ do: 'home', slot: 'door', id: 'great telescope' }, 'not_known'], [{ do: 'home', slot: 'door', id: 'window' }, 'does_not_fit'],
      [{ do: 'make', part: 'window', find: 'ore' }, 'no_finds'], [{ do: 'make', part: 'sprout', find: 'ore' }, 'not_known'], [{ do: 'put', spot: 'moon:1', id: 'mailbox' }, 'not_there'],
      [{ do: 'plant', spot: 'home:0', plant: 'glow mushrooms' }, 'not_known'], [{ do: 'give', who: 'nobody', id: 'window' }, 'not_there'], [{ do: 'land', coins: 9999 }, 'no_coins'],
      [{ do: 'land', coins: -50 }, 'not_there'], [{ do: 'land', coins: Number.NaN }, 'not_there'], [{ do: 'paint', what: 'roof', colour: 'red; x' }, 'does_not_fit'], [{ do: 'give', who: 'ada', id: 'window' }, 'has_it'],
    ];
    for (const [a, code] of no) {
      const r = act(g, a, PEOPLE);
      expect([a, r.code]).toEqual([a, code]);
      expect(r.g).toBe(g);
    }
  });
  it('what the player gives stays up for weeks, whatever they would rather have', () => {
    let g = rich(start());
    g = does(g, { do: 'learn', id: g.shelf[0] });
    const id = Object.keys(g.owned).at(-1)!;
    const slot = PARTS.get(id)!.slot;
    g = does(g, { do: 'give', who: 'ben', id });
    for (let d = 1; d <= 20; d++) g = look(g, T0 + d * DAY);
    if (slot) expect(g.homes.ben.slots[slot]!.part).toBe(id);
    else expect(g.homes.ben.yard.map((p) => p.part)).toContain(id);
  });
  it('somebody with one game can still make things of everything: what is missing can be bought', () => {
    let g: Growth = { ...start(), coins: 200, finds: {} };
    g = does(does(g, { do: 'buy_find', find: 'marble' }), { do: 'buy_find', find: 'marble' });
    g = does(g, { do: 'make', part: 'window', find: 'marble' });
    expect(g.coins).toBe(200 - 2 * TUNING.findPrice - TUNING.makeCoins);
    expect(g.finds.marble).toBe(0);
    expect(act({ ...g, coins: 1 }, { do: 'buy_find', find: 'ore' }, PEOPLE).code).toBe('no_coins');
    expect(act(g, { do: 'buy_find', find: 'gold' as never }, PEOPLE).code).toBe('not_known');
  });
  it('land is paid bit by bit, stage by stage, and brings its own things', () => {
    let g = rich(start());
    const spots = spotsOf(g).length;
    g = does(g, { do: 'land', coins: 10 });
    expect(landLeft(g)).toBe(TUNING.landFirst - 10);
    // More than is missing is not taken.
    const had = g.coins;
    const need = landLeft(g);
    g = does(g, { do: 'land', coins: 5000 });
    expect([had - g.coins, g.stage]).toEqual([need, 1]);
    for (let i = 0; i < 12; i++) g = does(g, { do: 'land', coins: 5000 });
    expect(g.lands).toBe(4);
    expect(spotsOf(g).length).toBeGreaterThan(spots + 30);
    for (const id of LAND_PARTS.get('ruins')!) expect(g.owned[id]).toBeDefined();
  });
  it('plants grow with the days and give a little when they are grown', () => {
    let g = does(rich(start()), { do: 'plant', spot: 'home:0', plant: 'flower bed' });
    expect(act(g, { do: 'plant', spot: 'home:0', plant: 'oak' }, PEOPLE).code).toBe('not_there');
    for (let d = 1; d <= 8; d++) g = look(g, T0 + d * DAY);
    const without = look(does(g, { do: 'put', spot: 'home:0', id: null }), T0 + 9 * DAY);
    expect(look(g, T0 + 9 * DAY).coins - without.coins).toBe(1);
    expect(isPlanted(g.ground['home:0'])).toBe(true);
  });
});

describe('the houses of the companions', () => {
  const run = (people: Person[], days: number, facts: (d: number) => Fact[] = () => []): Growth => {
    let g = start([], people);
    for (let d = 1; d <= days; d++) g = look(g, T0 + d * DAY, facts(d), people);
    return g;
  };
  it('go on changing after three months, and one thing at a time', () => {
    let g = run(PEOPLE, 90);
    let changes = 0;
    for (let d = 91; d <= 120; d++) {
      const r = advance(g, { now: T0 + d * DAY, tz: TZ, people: PEOPLE, facts: [] });
      const here = r.news.filter((x) => x.kind === 'home').length;
      expect(here).toBeLessThanOrEqual(PEOPLE.length + 1);
      changes += here;
      g = r.g;
    }
    expect(changes).toBeGreaterThan(10);
  });
  it('look like who lives there', () => {
    const g = run(PEOPLE, 30);
    const tags = (id: string): string[] => Object.values(g.homes[id].slots).flatMap((p) => [...PARTS.get(p.part)!.tags]);
    const count = (id: string, tag: string): number => tags(id).filter((t) => t === tag).length;
    expect(count('ada', 'night')).toBeGreaterThan(count('ben', 'night'));
    expect(count('ben', 'sea')).toBeGreaterThan(count('ada', 'sea'));
  });
  it('do not come out alike: 26 plain people with the same days, five on an island', () => {
    const plain = Array.from({ length: 26 }, (_, i) => person(`c${i}`, { look: { top: 'Hoodie', topColor: '#303038', hairColor: '#5a4638', extraColor: '#4060a0' } }));
    let pairs = 0;
    let alike = 0;
    for (let i = 0; i < 25; i += 5) {
      const five = plain.slice(i, i + 5);
      const g = run(five, 45, (d) => [did(five[d % 5].id, 'world', T0 + d * DAY, 60)]);
      five.forEach((a, k) => five.slice(k + 1).forEach((b) => ((pairs += 1), (alike += twins(g.homes[a.id], g.homes[b.id]) ? 1 : 0))));
    }
    expect([pairs, alike]).toEqual([50, 0]);
  });
  it('keep the colours they were painted in: a door gets a soft tone near what its owner wears, and two of the roofs do', () => {
    const wears = ['#e02020', '#2050e0', '#20c040', '#e060c0', '#e0a020'];
    const five = wears.map((c, i) => person(`c${i}`, { house: `house${i + 1}`, look: { topColor: c, hatColor: c } }));
    const g = run(five, 60);
    const paint = five.map((p) => g.homes[p.id].paint);
    paint.forEach((p) => expect(tonesOf('house1', 'door')).toContain(p.door));
    expect(new Set(paint.map((p) => p.door)).size).toBeGreaterThan(3);
    expect(paint.map((p) => p.roof !== undefined)).toEqual([false, false, false, true, true]);
    expect(paint[3].roof).not.toBe(paint[4].roof);
    expect(tonesOf('house4', 'roof')).toContain(paint[3].roof);
    expect(paint.some((p) => 'wall' in p)).toBe(false);
  });
  it('a loud colour from an older file is shown as the nearest tone, or as painted', () => {
    const old = { roof: '#e8709a', wall: '#f0a0c0', door: '#ff2010', ground: 'snow' } as const;
    expect(paintOn('house1', old)).toEqual({ door: tonesFor('house1', 'door', old.door)[0], ground: 'snow' });
    expect(paintOn('house4', old)).toEqual({ roof: tonesFor('house4', 'roof', old.roof)[0], door: '#a0604f', ground: 'snow' });
    for (const h of ['yourHouse', 'house1', 'house2', 'house3', 'house4', 'house5']) for (const what of ['roof', 'door'] as const) for (const c of tonesOf(h, what)) expect(paintOn(h, { [what]: c })).toEqual({ [what]: c });
    expect(paintOn('house5', {})).toEqual({});
  });
  it("the player's own door takes the nearest tone, the acorn stays brown", () => {
    let g = start();
    g = does(g, { do: 'paint', what: 'door', colour: '#ff2010' });
    expect(g.you.paint).toEqual({ door: '#a0604f' });
    expect(act(g, { do: 'paint', what: 'roof', colour: '#7f7490' }, PEOPLE).code).toBe('does_not_fit');
    expect(act(g, { do: 'paint', what: 'wall', colour: '#7f7490' }, PEOPLE).code).toBe('does_not_fit');
  });
  it('stay as they are while somebody is gone, and go on when they are back', () => {
    const g = run(PEOPLE, 20);
    const alone = look(g, T0 + 21 * DAY, [], [PEOPLE[0]]);
    expect(alone.homes.ben).toEqual(g.homes.ben);
    const back = look(look(alone, T0 + 40 * DAY, [], [PEOPLE[0]]), T0 + 41 * DAY);
    expect(back.homes.ben.moved).toBe(g.homes.ben.moved);
    expect(back.homes.ben.turns - g.homes.ben.turns).toBeLessThanOrEqual(2);
  });
  it('are only for who has one', () => {
    const g = run([...PEOPLE, person('guest', { housed: false })], 5);
    expect(g.homes.guest).toBeUndefined();
  });
  it('a taste needs nothing: no look and no words are fine', () => {
    for (const p of [{}, { look: null, about: null }, { look: { extras: 'x', being: 7, hat: {} }, about: '' }]) {
      const t = tasteOf('x', p as Person);
      expect(Object.values(t).every(Number.isFinite)).toBe(true);
      expect(Math.max(...[...PARTS.keys()].map((id) => fitOf(t, id)))).toBeGreaterThan(0.9);
    }
  });
});

it('there is always something ahead, also after a year of doing all there is', () => {
  let g = start();
  for (let d = 1; d <= 365; d++) {
    g = look(g, T0 + d * DAY, [chat('ada', T0 + d * DAY, 20), did('ben', 'world', T0 + d * DAY, 100)]);
    for (const q of g.board) if (q && q.have >= q.need) g = does(g, { do: 'claim', quest: q.id });
    for (const id of g.shelf) g = act(g, { do: 'learn', id }, PEOPLE).g;
    if (d % 3 === 0 && g.coins > 0) g = does(g, { do: 'land', coins: Math.min(g.coins, landLeft(g)) });
  }
  const kinds = new Set(nextThings(g).map((x) => x.kind));
  expect([...kinds]).toEqual(expect.arrayContaining(['quest', 'learn', 'land']));
  expect(g.lands).toBeGreaterThan(5);
  // And it stays small enough to be read and written all the time.
  expect(JSON.stringify(g).length).toBeLessThan(200_000);
  expect(readGrowth(JSON.parse(JSON.stringify(g)), T0, TZ)).toEqual(g);
}, 60_000);

it('asks for no more than the last days once it runs', () => {
  const g = start();
  expect(factsSince(newGrowth('x', T0, TZ), T0)).toBe(0);
  expect(factsSince(g, T0 + DAY)).toBe(T0 - 2 * DAY);
  expect(KINDS.every((k) => FIND_OF[k])).toBe(true);
  expect(madeId('window', 'ore')).toBe('window~ore');
});

describe('reading', () => {
  it('the coins of the first day come once, also when the workshop is empty or full of things nobody knows', () => {
    const g = look(start(), T0 + HOUR, [chat('ada', T0 + HOUR, 5)]);
    for (const shelf of [undefined, [], ['a part of next year']]) {
      const again = look(readGrowth({ ...JSON.parse(JSON.stringify(g)), shelf }, T0, TZ)!, T0 + HOUR);
      expect([again.coins, again.shelf.length, again.news.filter((x) => x.kind === 'welcome').length]).toEqual([g.coins, TUNING.shelf, 1]);
    }
    // A file from before the mark.
    const { welcomed: _, ...old } = JSON.parse(JSON.stringify(g)) as Growth;
    expect(look(readGrowth(old, T0, TZ)!, T0 + HOUR).coins).toBe(g.coins);
  });
  it('takes no file for a file that is none', () => {
    for (const x of [null, 7, [], {}, { v: 2, seed: 'x' }, { v: 1 }]) expect(readGrowth(x, T0, TZ)).toBeNull();
  });
  it('keeps what is earned when something else in it is broken', () => {
    const g = look(rich(start()), T0 + HOUR);
    const bad = { ...JSON.parse(JSON.stringify(g)), clock: 'gone', board: 'x', today: null, homes: { ada: 3, __proto__: { x: 1 } }, news: [{ kind: 'gift' }, null, { kind: 'part', part: 'nope', why: 'age' }], shelf: ['nope', 'window'], finds: { ore: -4, ribbon: 'x', glass: 2 }, ground: { 'home:0': { part: 'great telescope' }, 'home:1': { plant: 'oak' } } };
    const r = readGrowth(bad, T0 + DAY, TZ)!;
    expect(r.owned).toEqual(g.owned);
    expect(r.coins).toBe(g.coins);
    expect(r.finds).toEqual({ glass: 2 });
    expect([r.news, r.shelf]).toEqual([[], ['window']]);
    expect(Object.keys(r.ground)).toEqual(['home:1']);
    // And it can go on from there.
    const on = look(r, T0 + 2 * DAY);
    expect(on.board.filter(Boolean).length).toBeGreaterThan(0);
    expect(on.shelf).toHaveLength(TUNING.shelf);
  });
});
