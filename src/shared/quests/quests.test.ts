import { describe, expect, it } from 'vitest';
import { dateOf, HOUR } from '../grow';
import { doInBook, emptyBook, mergeBooks, pointsWith, readBook, stable, type Book } from '../islandAccount';
import {
  answerName, canDoAgain, chessDone, dayPoints, emptyLocal, noteAlone, noteZone, QUEST_NAMES, questDef, QUESTS, questView, readLocal, solve, TITLE_NAMES, TITLES, titleNeeds, waitForName, whoIs, wildDay, diedIn, answered, drawDone, fourDone, joinLocal,
  type Facts, type Local, type Proven, type Sit,
} from '.';

const MIN = 60_000, DAY = 24 * HOUR;
/** A Monday, noon, UTC. */
const T = Date.UTC(2026, 10, 16, 12);
const utc = (): Local => ({ ...emptyLocal(), zones: [[0, 0]] });
const sit = (who: string, kind: Sit['kind'], from: number, minutes: number, more: Partial<Sit> = {}): Sit => ({ who, kind, from, at: from + minutes * MIN, counts: true, ...more });
const live = (id: string, who: string[], at: number): Proven => ({ id, who, from: at, at });
const none: Facts = { sits: [], typed: [] };

/** One computer. */
class Pc {
  book: Book = emptyBook();
  local: Local = utc();
  look(facts: Partial<Facts>, now: number, more: Partial<Parameters<typeof solve>[2]> = {}) {
    const r = solve(this.book, this.local, { facts: { ...none, ...facts }, island: null, now, ...more });
    this.book = r.book;
    this.local = r.local;
    return r;
  }
  do(a: Parameters<typeof doInBook>[1], now: number) {
    const r = doInBook(this.book, a, now);
    this.book = r.book;
    return r.code;
  }
  finished(id: string): boolean {
    return questView(this.book, this.local).quests.find((q) => q.id === id)!.state === 'done';
  }
}

describe('what there is', () => {
  it('has 86 quests with names, each once, and titles that somebody can earn or that say why not', () => {
    expect(QUESTS).toHaveLength(86);
    expect(new Set(QUESTS.map((q) => q.id)).size).toBe(86);
    expect(Object.keys(QUEST_NAMES).sort()).toEqual(QUESTS.map((q) => q.id).sort());
    expect(Object.keys(TITLE_NAMES).sort()).toEqual(TITLES.map((t) => t.id).sort());
    expect(QUESTS.filter((q) => q.needs === 'stardew_mod')).toHaveLength(6);
    expect(QUESTS.filter((q) => q.needs)).toHaveLength(7);
    expect(TITLES.filter((t) => titleNeeds(t)).map((t) => t.id)).toEqual(['stardew.bronze', 'stardew.silver', 'stardew.gold', 'stardew.star', 'dst.star', 'all.star']);
  });
  it('never says of something it cannot prove that it is open', () => {
    const v = questView(emptyBook(), utc());
    for (const q of v.quests) expect(q.state === 'needs').toBe(!!questDef(q.id)!.needs);
    for (const t of v.titles) expect(t.state === 'needs').toBe(!!titleNeeds(TITLES.find((x) => x.id === t.id)!));
    // Not enough of the farm can be proven for its titles.
    expect(v.titles.find((t) => t.id === 'stardew.star')!.state).toBe('needs');
    const pc = new Pc();
    pc.look({}, T, { live: [live('stardew.fish', ['a'], T), live('star.no_death', ['a'], T)] });
    expect(pc.book.quests).toEqual({});
    expect(pc.book.titles).toEqual({});
  });
});

describe('a quest', () => {
  it('counts once, for everybody who was there, however often it is seen', () => {
    const pc = new Pc();
    const world = [sit('a', 'world', T, 30), sit('b', 'world', T + MIN, 29)];
    const first = pc.look({ sits: world }, T + HOUR);
    expect(first.done.map((d) => d.quest).sort()).toEqual(['company.met', 'company.world', 'first.play', 'minecraft.world']);
    expect(Object.keys(pc.book.quests['company.world'].who).sort()).toEqual(['a', 'b']);
    const was = stable(pc.book);
    expect(pc.look({ sits: world }, T + 2 * HOUR).done).toEqual([]);
    expect(stable(pc.book)).toBe(was);
    // Another day with somebody new: the book is not touched for this quest.
    pc.look({ sits: [...world, sit('c', 'world', T + DAY, 30)] }, T + DAY + HOUR);
    expect(pc.book.quests['minecraft.world'].who.c).toBeUndefined();
  });
  it('gives the points to the one whose session was written down a moment later, too', () => {
    const pc = new Pc();
    pc.look({}, T, { live: [live('minecraft.diamond', ['a'], T)] });
    pc.look({}, T + 2000, { live: [live('minecraft.diamond', ['b'], T + 2000)] });
    pc.look({}, T + 10 * MIN, { live: [live('minecraft.diamond', ['c'], T + 10 * MIN)] });
    expect(pc.book.quests['minecraft.diamond'].who).toEqual({ a: 20, b: 20 });
    expect(pc.book.quests['minecraft.diamond'].last).toBe(T);
  });
  it('opened again counts what comes after, and pays only who has not had it', () => {
    const pc = new Pc();
    const old = [sit('a', 'world', T, 30)];
    pc.look({ sits: old }, T + HOUR);
    const had = pointsWith(pc.book, 'a');
    expect(pc.do({ do: 'reset', quest: 'minecraft.world' }, T + 2 * HOUR)).toBe('ok');
    pc.look({ sits: old }, T + 3 * HOUR);
    expect(pc.finished('minecraft.world')).toBe(false);
    // Begun before it was opened again: not that one either.
    pc.look({ sits: [...old, sit('a', 'world', T + 2 * HOUR - 5 * MIN, 20)] }, T + 3 * HOUR);
    expect(pc.finished('minecraft.world')).toBe(false);
    const again = [...old, sit('a', 'world', T + 4 * HOUR, 30), sit('b', 'world', T + 4 * HOUR, 30)];
    pc.look({ sits: again }, T + 5 * HOUR);
    expect(pc.finished('minecraft.world')).toBe(true);
    expect(pc.book.quests['minecraft.world'].who).toEqual({ a: 10, b: 10 });
    // Ten times more: nothing more for either.
    const quest = (who: string): number => Object.values(pc.book.quests).reduce((n, q) => n + (q.who[who] ?? 0), 0);
    const [a, b] = [quest('a'), quest('b')];
    for (let i = 1; i <= 10; i++) {
      const at = T + i * DAY;
      pc.do({ do: 'reset', quest: 'minecraft.world' }, at);
      pc.look({ sits: [sit('a', 'world', at + MIN, 30), sit('b', 'world', at + MIN, 30)] }, at + HOUR);
      expect(pc.finished('minecraft.world')).toBe(true);
    }
    expect([quest('a'), quest('b')]).toEqual([a, b]);
    expect(pointsWith(pc.book, 'a')).toBeGreaterThanOrEqual(had);
  });
  it('leaves titles where they are when it is opened again', () => {
    const pc = new Pc();
    pc.look({}, T, { live: ['sleep', 'iron_pick', 'tame', 'diamond', 'nether', 'end', 'dragon'].map((id) => live(`minecraft.${id}`, ['a'], T)) });
    const titles = { ...pc.book.titles };
    expect(Object.keys(titles)).toContain('minecraft.silver');
    pc.do({ do: 'reset', quest: 'minecraft.dragon' }, T + HOUR);
    pc.do({ do: 'reset', quest: 'minecraft.end' }, T + HOUR);
    pc.look({}, T + 2 * HOUR);
    expect(pc.book.titles).toEqual(titles);
    expect(questView(pc.book, pc.local).titles.find((t) => t.id === 'minecraft.silver')!.state).toBe('won');
    expect(questView(pc.book, pc.local).quests.find((q) => q.id === 'minecraft.end')).toMatchObject({ state: 'open', again: true, canReset: false });
  });
  it('of the days together cannot be opened again', () => expect(QUESTS.filter((q) => !canDoAgain(q)).every((q) => q.chapter === 'days')).toBe(true));
});

describe('several at once', () => {
  it('needs them together long enough', () => {
    const pc = new Pc();
    pc.look({ sits: [sit('a', 'world', T, 30), sit('b', 'world', T + 27 * MIN, 30), sit('c', 'farm', T, 30)] }, T + 2 * HOUR);
    expect(pc.finished('company.world')).toBe(false);
    expect(pc.finished('company.met')).toBe(false);
    pc.look({ sits: [sit('a', 'call', T, 10), sit('b', 'call', T + 5 * MIN, 10, { counts: false })] }, T + 2 * HOUR);
    expect(pc.finished('company.call')).toBe(true);
  });
  it('knows a full party, five people, and three on one day', () => {
    const pc = new Pc();
    pc.look({ sits: ['a', 'b', 'c'].map((w) => sit(w, 'world', T, 30)) }, T + HOUR);
    expect(pc.finished('company.full_party')).toBe(false);
    expect(questView(pc.book, pc.local).quests.find((q) => q.id === 'company.five_people')!.progress).toEqual({ have: 3, of: 5 });
    pc.look({ sits: ['a', 'b', 'c', 'd'].map((w) => sit(w, 'world', T + DAY, 30)) }, T + DAY + HOUR);
    expect(pc.finished('company.full_party')).toBe(true);
    pc.look({ sits: [sit('e', 'draw', T + 2 * DAY, 10)] }, T + 2 * DAY + HOUR);
    expect(pc.finished('company.five_people')).toBe(true);
    const typed = ['a', 'b'].map((who) => ({ who, date: '2026-11-20', times: [1, 2, 3].map((i) => T + 4 * DAY + i * MIN) }));
    pc.look({ typed }, T + 4 * DAY + HOUR);
    expect(pc.finished('company.three_a_day')).toBe(false);
    pc.look({ typed, sits: [sit('c', 'call', T + 4 * DAY + HOUR, 5)] }, T + 4 * DAY + 2 * HOUR);
    expect(pc.book.quests['company.three_a_day'].who).toEqual({ a: 10, b: 10, c: 10 });
  });
  it('tells what they watched from what they had seen before', () => {
    const pc = new Pc();
    const watch = (who: string, at: number, game: string): Sit => sit(who, 'watch', at, 20, { game });
    const all = [watch('a', T, 'elden_ring')];
    pc.look({ sits: all }, T + HOUR);
    expect(pc.finished('backseat.new_game')).toBe(true);
    all.push(watch('a', T + 2 * HOUR, 'elden_ring'));
    pc.look({ sits: all }, T + 3 * HOUR);
    expect(pc.finished('backseat.come_back')).toBe(false);
    all.push(watch('b', T + DAY, 'elden_ring'));
    pc.look({ sits: all }, T + DAY + HOUR);
    expect(pc.finished('backseat.come_back')).toBe(false);
    all.push(watch('a', T + 2 * DAY, 'elden_ring'), watch('a', T + 2 * DAY + HOUR, 'hades'), watch('a', T + 2 * DAY + 2 * HOUR, 'celeste'));
    pc.look({ sits: all }, T + 3 * DAY);
    expect(pc.finished('backseat.come_back')).toBe(true);
    expect(pc.finished('backseat.three_games')).toBe(true);
    expect(questView(pc.book, pc.local).quests.find((q) => q.id === 'backseat.ten_games')!.progress).toEqual({ have: 3, of: 10 });
    pc.look({ sits: [sit('a', 'watch', T + 5 * DAY, 20), sit('a', 'call', T + 5 * DAY + 5 * MIN, 10), sit('a', 'chess', T + 5 * DAY + 30 * MIN, 10)] }, T + 6 * DAY);
    expect(pc.finished('backseat.talking')).toBe(true);
    expect(pc.finished('backseat.then_play')).toBe(true);
  });
});

describe('chess and Draw!', () => {
  const uci = (list: string): { san: string; uci: string }[] => list.split(' ').map((m) => ({ uci: m, san: m === 'e1g1' || m === 'e8g8' ? 'O-O' : m }));
  it('reads the moves', () => {
    const c = chessDone({ moves: uci('e2e4 e7e5 d1h5 b8c6 f1c4 g8f6 h5f7 e8f7 g1f3 d8e7 e1g1 e7c5'), playerColor: 'w', result: { winner: 'w', reason: 'checkmate' }, aiElo: 2100 });
    expect(c).toMatchObject({ finished: true, won: true, moves: 6, castled: true, queenLost: true, promoted: false, black: false, elo: 2100 });
    expect(chessDone({ moves: uci('a7a8q h7h6 a8b8 c7b8'), playerColor: 'w', result: null })).toMatchObject({ finished: false, won: null, promoted: true, queenLost: true });
    expect(chessDone({ moves: uci('e2e4 d8h4 g2g3 h4e4'), playerColor: 'b', result: { winner: null, reason: 'stalemate' } })).toMatchObject({ black: true, won: null, drawn: true, queenLost: false, moves: 2 });
  });
  it('counts each thing that was in the game', () => {
    const pc = new Pc();
    const c = { finished: true, won: false as boolean | null, drawn: false, moves: 20, black: false, castled: false, promoted: false, queenLost: false, elo: 1200 };
    pc.look({ sits: [sit('a', 'chess', T, 10, { chess: c }), sit('a', 'chess', T + 12 * MIN, 1, { counts: false, chess: { ...c, finished: false, won: null, moves: 1 } })] }, T + HOUR);
    expect(Object.keys(pc.book.quests).filter((q) => q.startsWith('chess')).sort()).toEqual(['chess.again', 'chess.end']);
    pc.look({ sits: [sit('a', 'chess', T + DAY, 10, { chess: { ...c, won: true, black: true, castled: true, promoted: true, queenLost: true, elo: 2000 } })] }, T + DAY + HOUR);
    pc.look({ sits: [sit('a', 'chess', T + 2 * DAY, 10, { chess: { ...c, won: null, drawn: true } })] }, T + 2 * DAY + HOUR);
    expect(QUESTS.filter((q) => q.chapter === 'chess').every((q) => pc.finished(q.id))).toBe(true);
    for (const t of ['chess.bronze', 'chess.silver', 'chess.gold', 'chess.star']) expect(pc.book.titles[t]).toBeGreaterThan(0);
  });
  it('takes nothing from a game the companion gave up, or stopped with the player, that the board does not say (T904 review)', () => {
    const over = (winner: string | null, reason: string, clear = false) => chessDone({ moves: uci('e2e4'), playerColor: 'w', result: { winner, reason }, aiElo: 2200 }, clear);
    expect(over('w', 'forfeit')).toMatchObject({ finished: true, won: null, drawn: false });
    expect(over('w', 'forfeit', true)).toMatchObject({ finished: true, won: true });
    expect(over(null, 'draw-agreed')).toMatchObject({ finished: true, won: null, drawn: false });
    expect(['stalemate', 'draw-material', 'draw-repetition', 'draw-fifty'].every((r) => over(null, r)!.drawn)).toBe(true);
    expect(over('b', 'resign')).toMatchObject({ won: false });
    const pc = new Pc();
    pc.look({ sits: ['forfeit', 'draw-agreed'].map((r, i) => sit('a', 'chess', T + i * HOUR, 10, { chess: over(r === 'forfeit' ? 'w' : null, r)! })) }, T + 3 * HOUR);
    expect(pc.finished('chess.end')).toBe(true);
    expect(['chess.win', 'chess.nobody'].some((q) => pc.finished(q))).toBe(false);
  });
  const round = (who: string, at: number, moves: string, left?: 'resign' | 'abandoned'): Sit => sit(who, 'four', at, 5, { four: fourDone({ moves, player: 'r', left })! });
  const WON = '1213121', GONE = '14241474';
  it('two rounds won one after the other, also days apart and with somebody else', () => {
    const pc = new Pc();
    pc.look({ sits: [round('a', T, WON)] }, T + HOUR);
    // The first one is not read again by then. What was left in between is nothing.
    pc.look({ sits: [round('a', T + 4 * DAY, '12', 'abandoned')] }, T + 4 * DAY + HOUR);
    expect(pc.finished('four.twice')).toBe(false);
    const second = round('b', T + 5 * DAY, WON);
    pc.look({ sits: [second] }, T + 5 * DAY + HOUR);
    expect(pc.finished('four.twice')).toBe(true);
    expect(Object.keys(pc.book.quests['four.twice'].who)).toEqual(['b']);
    // Opened again, it takes two new ones, however often the old ones are seen.
    expect(pc.do({ do: 'reset', quest: 'four.twice' }, T + 5 * DAY + 2 * HOUR)).toBe('ok');
    pc.look({ sits: [second] }, T + 5 * DAY + 3 * HOUR);
    pc.look({ sits: [second, round('a', T + 6 * DAY, WON)] }, T + 6 * DAY + HOUR);
    expect(pc.finished('four.twice')).toBe(false);
    pc.look({ sits: [round('a', T + 7 * DAY, WON)] }, T + 7 * DAY + HOUR);
    expect(pc.finished('four.twice')).toBe(true);
  });
  it('a round lost, given up or without a winner stands between two that were won', () => {
    for (const between of [round('a', T + HOUR, GONE), round('a', T + HOUR, '12', 'resign')]) {
      const pc = new Pc();
      pc.look({ sits: [round('a', T, WON), between, round('a', T + 2 * HOUR, WON)] }, T + 3 * HOUR);
      expect([pc.finished('four.win'), pc.finished('four.twice')]).toEqual([true, false]);
    }
  });
  it('one win seen again and again is one, and a clock that was far ahead does not stop it', () => {
    const pc = new Pc(), one = round('a', T, WON);
    for (let i = 1; i < 4; i++) pc.look({ sits: [one] }, T + i * HOUR);
    expect(pc.finished('four.twice')).toBe(false);
    pc.local.four = { last: T + 400 * DAY, won: T + 399 * DAY };
    pc.look({ sits: [] }, T + 5 * HOUR);
    pc.look({ sits: [round('a', T + 6 * HOUR, WON)] }, T + 7 * HOUR);
    expect(pc.finished('four.twice')).toBe(false);
    pc.look({ sits: [round('a', T + 8 * HOUR, WON)] }, T + 9 * HOUR);
    expect(pc.finished('four.twice')).toBe(true);
  });
  it('right after losing is with the same companion, and within a quarter of an hour', () => {
    const after = (who: string, minutes: number): boolean => {
      const pc = new Pc();
      pc.look({ sits: [round('a', T, GONE), round(who, T + (5 + minutes) * MIN, WON)] }, T + 3 * HOUR);
      return pc.finished('four.revenge');
    };
    expect([after('a', 1), after('a', 16), after('b', 1)]).toEqual([true, false, false]);
  });
  it('reads whatever is in a row without falling over it', () => {
    for (const x of [null, 1, 'x', [], {}, { moves: {} , playerColor: 'w' }, { moves: [] }]) expect(chessDone(x)).toBeNull();
    expect(chessDone({ moves: [null, 3, { uci: 7 }, { san: 'O-O', uci: 'e1g1' }], playerColor: 'b', result: 'x', aiElo: 'y' })).toMatchObject({ finished: false, moves: 1, elo: 0 });
    for (const x of [null, 1, 'x', [], {}, { shown: 5, guess: {} }]) expect(drawDone(x)).toBeNull();
    expect(drawDone({ shown: '1x0', guess: 4, done: 1, won: true })).toEqual({ done: false, won: true, shown: '10', guess: '' });
  });
  it('goes on counting the drawings after a clock that was far ahead', () => {
    const pc = new Pc(), game = (at: number): Sit => sit('a', 'draw', at, 5, { draw: { done: true, won: false, guess: '111', shown: '111' } });
    const ahead = game(T + 400 * DAY);
    pc.local.draw.last = ahead.at;
    pc.look({ sits: [] }, T);
    pc.look({ sits: [ahead, game(T + HOUR)] }, T + 2 * HOUR);
    expect([pc.finished('draw.guess3'), pc.finished('draw.shown3')]).toEqual([true, true]);
    expect(pc.local.draw.last).toBeLessThan(T + 2 * HOUR);
  });
  it('adds the turns up over games, once each', () => {
    const pc = new Pc();
    const game = (at: number, guess: string, shown: string, more = {}): Sit => sit('a', 'draw', at, 5, { draw: { done: true, won: false, guess, shown, ...more } });
    const all = [game(T, '10', '10')];
    for (let i = 0; i < 3; i++) pc.look({ sits: all }, T + HOUR);
    expect(pc.local.draw.guess3.n).toBe(1);
    expect(pc.finished('draw.riddle')).toBe(true);
    all.push(game(T + HOUR, '11', '1-', { fast: true, line: true, won: true }));
    pc.look({ sits: all }, T + 2 * HOUR);
    expect(pc.finished('draw.guess3')).toBe(true);
    expect(pc.finished('draw.shown3')).toBe(false);
    expect(pc.finished('draw.all')).toBe(false);
    pc.do({ do: 'reset', quest: 'draw.guess3' }, T + 3 * HOUR);
    all.push(game(T + 4 * HOUR, '11', '11'));
    pc.look({ sits: all }, T + 5 * HOUR);
    expect(pc.local.draw.guess3.n).toBe(2);
    expect(pc.finished('draw.guess3')).toBe(false);
    expect(pc.finished('draw.all')).toBe(true);
    all.push(game(T + 6 * HOUR, '111111', '11'));
    pc.look({ sits: all }, T + 7 * HOUR);
    expect(pc.book.titles['draw.star']).toBeGreaterThan(0);
  });
});

describe('a point a minute', () => {
  const zero = (): number => 0;
  it('stops at 20 a day for each, and counts things done at once once', () => {
    const p = dayPoints({ sits: [sit('a', 'call', T, 12), sit('a', 'world', T + 5 * MIN, 10), sit('b', 'watch', T, 300)], typed: [] }, zero);
    expect(p).toEqual([{ who: 'a', day: '2026-11-16', points: 15 }, { who: 'b', day: '2026-11-16', points: 20 }]);
  });
  it('gives each side of midnight its own minutes', () => {
    const midnight = Date.UTC(2026, 10, 17);
    const p = dayPoints({ sits: [sit('a', 'call', midnight - 7 * MIN, 20)], typed: [] }, zero);
    expect(p).toEqual([{ who: 'a', day: '2026-11-16', points: 7 }, { who: 'a', day: '2026-11-17', points: 13 }]);
  });
  it('gives nothing twice when it is asked again, and nothing for two lines', () => {
    const pc = new Pc();
    const facts: Facts = { sits: [sit('a', 'call', T, 8)], typed: [{ who: 'a', date: '2026-11-16', times: [T, T + 1, T + 2, T + 3] }, { who: 'b', date: '2026-11-16', times: [T, T + 1] }] };
    for (let i = 0; i < 5; i++) pc.look(facts, T + HOUR);
    const talk = pointsWith(pc.book, 'a') - Object.values(pc.book.quests).reduce((n, q) => n + (q.who.a ?? 0), 0);
    expect(talk).toBe(12);
    expect(pointsWith(pc.book, 'b')).toBe(0);
  });
  it('does not make two days out of one evening when the player travels or the clock is changed', () => {
    const pc = new Pc();
    const evening = Date.UTC(2026, 10, 16, 22), facts: Facts = { sits: [sit('a', 'call', evening, 60)], typed: [] };
    pc.look(facts, evening + 2 * HOUR);
    const was = pointsWith(pc.book, 'a');
    // In Tokyo it is already the 17th. What was yesterday evening at home stays that.
    pc.local = noteZone(pc.local, evening + 10 * HOUR, 540);
    pc.look(facts, evening + 11 * HOUR);
    expect(pointsWith(pc.book, 'a')).toBe(was);
    expect(Object.keys(pc.book.quests)).not.toContain('days.d3');
    pc.look({ sits: [...facts.sits, sit('a', 'call', evening + 17 * HOUR, 60)] }, evening + 19 * HOUR);
    expect(pointsWith(pc.book, 'a')).toBe(was + 20);
    // Summer time ends: the day has 25 hours and is still one.
    const [on, off] = [120, 60];
    const change = Date.UTC(2026, 9, 25, 1);
    const p = dayPoints({ sits: [sit('b', 'call', Date.UTC(2026, 9, 25, 0, 50), 20)], typed: [] }, (ms) => (ms < change ? on : off));
    expect(p).toEqual([{ who: 'b', day: '2026-10-25', points: 20 }]);
    // A clock that ran ahead and was put right: the same day never has more than its 20, and no day from the future is written.
    const wrong = new Pc();
    wrong.look({ sits: [sit('a', 'call', T, 60), sit('a', 'call', T + 400 * DAY, 60)] }, T + HOUR);
    expect(Object.values(wrong.book.today).every((d) => Object.keys(d).every((day) => day <= '2026-11-16'))).toBe(true);
    expect(wrong.book.quests['first.call'].last).toBeLessThanOrEqual(T + HOUR);
  });
  it('finishes the days together from what is in the book', () => {
    const pc = new Pc();
    for (let i = 0; i < 7; i++) pc.look({ sits: [sit('a', 'call', T + 2 * i * DAY, 5)] }, T + 2 * i * DAY + HOUR);
    // Every other day: a missed one costs nothing.
    expect(pc.finished('days.d7')).toBe(true);
    expect(pc.finished('days.d14')).toBe(false);
    expect(dateOf(T, 0)).toBe('2026-11-16');
  });
});

describe('two computers', () => {
  it('have the same afterwards, and nothing twice', () => {
    const one = new Pc(), two = new Pc();
    one.look({ sits: [sit('a', 'world', T, 30)] }, T + HOUR);
    two.look({ sits: [sit('a', 'call', T, 5), sit('b', 'world', T + DAY, 30)] }, T + DAY + HOUR);
    const both = mergeBooks(one.book, two.book);
    expect(stable(mergeBooks(two.book, one.book))).toBe(stable(both));
    expect(stable(mergeBooks(both, one.book))).toBe(stable(both));
    // The same quest on both: each companion's points once. The day has its 20.
    expect(both.quests['minecraft.world']).toMatchObject({ first: T + 30 * MIN, done: 1, who: { a: 10, b: 10 } });
    one.book = both;
    const points = pointsWith(both, 'a');
    one.look({ sits: [sit('a', 'world', T, 30)] }, T + 2 * DAY);
    expect(pointsWith(one.book, 'a')).toBe(points);
    // Opened again there: here it is open too, and what this computer saw before does not finish it.
    two.book = both;
    two.do({ do: 'reset', quest: 'minecraft.world' }, T + 3 * DAY);
    one.book = mergeBooks(one.book, two.book);
    one.look({ sits: [sit('a', 'world', T, 30)] }, T + 4 * DAY);
    expect(one.finished('minecraft.world')).toBe(false);
  });
  it('survives being written down', () => {
    const pc = new Pc();
    pc.look({ sits: ['a', 'b', 'c', 'd'].flatMap((w) => [sit(w, 'world', T, 30), sit(w, 'watch', T + HOUR, 30, { game: 'hades' })]) }, T + 3 * HOUR);
    pc.local = waitForName(noteAlone(pc.local, 'Kai'), ['Kai', 'Tom'], { by: 'Kai', id: 'minecraft.diamond', who: 'a', at: T });
    pc.local = wildDay(pc.local, 'w1', { day: 21, season: 'winter', left: 15, dead: false }, T).local;
    expect(stable(readBook(JSON.parse(JSON.stringify(pc.book))))).toBe(stable(pc.book));
    expect(readLocal(JSON.parse(JSON.stringify(pc.local)))).toEqual(pc.local);
    for (const broken of [null, 1, 'x', [], { zones: 'x', ask: { names: [1] }, names: 3, winters: { a: 1 }, draw: [] }]) expect(readLocal(broken)).toEqual(emptyLocal());
  });
  it('keeps the book small however many games there were', () => {
    const pc = new Pc();
    pc.look({ sits: Array.from({ length: 2000 }, (_, i) => sit(`c${i % 40}`, 'watch', T + i * HOUR, 20, { game: `g${i}` })) }, T + 3000 * HOUR);
    expect(Object.keys(pc.book.counts).length).toBeLessThanOrEqual(900);
    expect(readBook(JSON.parse(JSON.stringify(pc.book)))!.counts).toEqual(pc.book.counts);
  });
});

describe('the island', () => {
  const p = { id: 'a', own: true, created: T - DAY, housed: true, given: false };
  it('counts what stands there', () => {
    const pc = new Pc();
    pc.do({ do: 'since', at: T }, T);
    pc.look({}, T + HOUR, { island: { people: [p, { ...p, id: 'd', own: false, given: true }], look: true, ideas: 0 } });
    expect(['first.companion', 'first.house', 'first.look'].map((q) => Object.keys(pc.book.quests[q].who).sort())).toEqual([['a'], ['a', 'd'], []]);
    // Opened again: what stands there already is not done again.
    for (const quest of ['first.companion', 'first.house', 'first.look']) pc.do({ do: 'reset', quest }, T + 2 * HOUR);
    pc.look({}, T + 3 * HOUR, { island: { people: [{ ...p, given: true }], look: true, ideas: 0 } });
    expect(['first.companion', 'first.house', 'first.look'].some((q) => pc.finished(q))).toBe(false);
    pc.look({}, T + 5 * HOUR, { island: { people: [{ ...p, id: 'n', created: T + 4 * HOUR }], look: true, ideas: 0 }, live: [live('first.give', ['a'], T + 4 * HOUR)] });
    expect(['first.companion', 'first.house'].every((q) => pc.finished(q))).toBe(true);
    // There is no page to give anything yet, so it is never open and never finished.
    expect([pc.finished('first.give'), questView(pc.book, pc.local).quests.find((q) => q.id === 'first.give')!.state]).toEqual([false, 'needs']);
  });
});

describe('which one is you', () => {
  it('is the only person there', () => {
    const l = emptyLocal();
    expect(whoIs(l, 'Kai', ['Kai'])).toEqual({ is: 'you' });
    expect(whoIs(l, 'Kai', ['Kai', 'Tom'])).toEqual({ is: 'ask', names: ['Kai', 'Tom'] });
    // Alone with the companions before: that was the player.
    const known = noteAlone(l, 'Kai');
    expect(whoIs(known, 'kai', ['Kai', 'Tom'])).toEqual({ is: 'you' });
    expect(whoIs(known, 'Tom', ['Kai', 'Tom'])).toEqual({ is: 'stranger' });
    // Both were alone there once (a computer two people use): it has to be asked.
    expect(whoIs(noteAlone(known, 'Tom'), 'Tom', ['Kai', 'Tom']).is).toBe('ask');
  });
  it('is not simply whoever is alone there, when that was somebody else before (T904 review)', () => {
    const known = noteAlone(emptyLocal(), 'Kai');
    expect(whoIs(known, 'KAI', ['KAI'])).toEqual({ is: 'you' });
    expect(whoIs(known, 'Tom', ['Tom'])).toEqual({ is: 'ask', names: ['Tom'] });
    // The bot tells who was alone. That does not make the friend the player, with others there neither.
    let both = noteAlone(known, 'Tom');
    expect(whoIs(both, 'Tom', ['Tom'])).toEqual({ is: 'ask', names: ['Tom'] });
    expect(whoIs(both, 'Tom', ['Tom', 'Ben']).is).toBe('ask');
    for (let i = 0; i < 50; i++) both = noteAlone(both, `n${i}`);
    expect(whoIs(readLocal(both), 'Kai', ['Kai'])).toEqual({ is: 'you' });
    const asked = waitForName(known, ['Tom'], { by: 'Tom', id: 'minecraft.diamond', who: 'a', at: T });
    expect(whoIs(answerName(asked, null)!.local, 'Tom', ['Tom'])).toEqual({ is: 'stranger' });
    expect(answerName(asked, 'Tom')!.proven).toHaveLength(1);
  });
  it('can be asked again after a no, when nobody else is there (T904 recheck)', () => {
    const no = answerName(waitForName(emptyLocal(), ['Kai'], { by: 'Kai', id: 'minecraft.diamond', who: 'a', at: T }), null)!.local;
    expect(whoIs(no, 'Kai', ['Kai'])).toEqual({ is: 'stranger' });
    expect(whoIs(no, 'Kai', ['Kai'], true)).toEqual({ is: 'ask', names: ['Kai'] });
    expect(whoIs(no, 'Kai', ['Kai', 'Tom'], true)).toEqual({ is: 'stranger' });
    // The question is open: what comes now waits with it.
    const open = waitForName(no, ['Kai'], { by: 'Kai', id: 'minecraft.nether', who: 'a', at: T + 1 });
    expect(whoIs(open, 'kai', ['kai']).is).toBe('ask');
    const yes = answerName(open, 'Kai')!;
    expect(yes).toMatchObject({ local: { ask: null, names: { me: ['Kai'], others: [] } }, proven: [{ id: 'minecraft.nether' }] });
    expect(joinLocal(emptyLocal(), open).ask).toEqual(open.ask);
    expect(joinLocal(open, no).ask).toEqual(open.ask);
  });
  it('takes a name they said no to at any time (T904 recheck)', () => {
    const no: Local = { ...emptyLocal(), names: { me: ['Ben'], alone: [], others: ['Kai', 'Tom'] } };
    expect(answerName(no, 'kai')).toEqual({ local: { ...no, names: { me: ['Ben', 'kai'], alone: [], others: ['Tom'] } }, proven: [] });
    expect(answerName(no, 'Zoe')).toBeNull();
    // And a yes can be taken back.
    expect(answerName(no, null)!.local.names).toEqual({ me: [], alone: [], others: ['Kai', 'Tom', 'Ben'] });
    expect(answerName({ ...no, names: { ...no.names, me: [] } }, null)).toBeNull();
    const open = waitForName(no, ['Zoe'], { by: 'Zoe', id: 'minecraft.nether', who: 'a', at: T });
    expect(answerName(open, 'Kai')!.local).toMatchObject({ ask: open.ask, names: { others: ['Tom'] } });
  });
  it('is asked once, and what waited counts for the right one', () => {
    let l = waitForName(emptyLocal(), ['Kai', 'Tom'], { by: 'Kai', id: 'minecraft.diamond', who: 'a', at: T });
    l = waitForName(l, ['Kai', 'Tom'], { by: 'Tom', id: 'minecraft.nether', who: 'a', at: T + 1 });
    expect(answerName(l, 'Ben')).toBeNull();
    const me = answerName(l, 'Kai')!;
    expect(me.proven).toEqual([{ id: 'minecraft.diamond', who: ['a'], from: T, at: T }]);
    expect(whoIs(me.local, 'Kai', ['Kai', 'Tom', 'Ben'])).toEqual({ is: 'you' });
    expect(whoIs(me.local, 'Ben', ['Kai', 'Tom', 'Ben'])).toEqual({ is: 'stranger' });
    expect(whoIs(me.local, 'Tom', ['Tom'])).toEqual({ is: 'stranger' });
    // Somebody else is there without them: nobody knows whether that is a second account.
    expect(whoIs(me.local, 'Ben', ['Ben']).is).toBe('ask');
    const nobody = answerName(l, null)!;
    expect(nobody.proven).toEqual([]);
    expect(whoIs(nobody.local, 'Kai', ['Kai', 'Tom'])).toEqual({ is: 'stranger' });
  });
});

describe('a winter', () => {
  /** From day 21 to 35, seen on these days. `left`: the helper says how long the season is. */
  const year = (days: number[], { left = true, from = emptyLocal() } = {}): { local: Local; whole: (number | null)[] } => {
    let local = from;
    const whole = days.map((day) => {
      const season = day < 21 ? 'autumn' : day < 36 ? 'winter' : day < 56 ? 'spring' : 'summer';
      const r = wildDay(local, 'w', { day, season, left: left ? { autumn: 21, winter: 36, spring: 56, summer: 71 }[season]! - day : 0, dead: false }, T + day);
      local = r.local;
      return r.whole;
    });
    return { local, whole };
  };
  const range = (a: number, b: number): number[] => Array.from({ length: b - a + 1 }, (_, i) => a + i);
  const isWhole = (days: number[], o = {}): boolean => year(days, o).whole.some((x) => x !== null);
  it('is whole when somebody was there, and says when they first saw it', () => {
    for (const left of [true, false]) {
      expect(year(range(18, 37), { left }).whole.filter((x) => x !== null)).toEqual([T + 21]);
      expect(isWhole(range(20, 35), { left })).toBe(false);
    }
  });
  it('may have three days that nobody saw, wherever they are, and not four', () => {
    for (const left of [true, false]) {
      for (const [gone, fine] of [[[21, 22, 23], true], [[33, 34, 35], true], [[21, 28, 35], true], [[27, 28, 29], true], [[21, 22, 23, 24], false], [[32, 33, 34, 35], false], [[21, 22, 34, 35], false], [[25, 27, 29, 31], false]] as const)
        expect([gone, isWhole(range(20, 36).filter((d) => !(gone as readonly number[]).includes(d)), { left })]).toEqual([gone, fine]);
    }
  });
  it('only counts days of the winter, when the helper says how long a season is', () => {
    const days = [5, ...range(22, 34), 60];
    expect(isWhole(days)).toBe(true);
    // Else nobody knows when it began, and when it was over.
    expect(isWhole(days, { left: false })).toBe(false);
    expect(isWhole([5, ...range(24, 34), 60])).toBe(false);
  });
  it('is not whole when they came into it from nowhere, or back from a later day', () => {
    expect(isWhole(range(21, 36))).toBe(false);
    expect(isWhole([40, ...range(30, 36)])).toBe(false);
    // The next one is another one.
    const { local } = year(range(20, 30));
    expect(wildDay(local, 'w', { day: 92, season: 'winter', left: 14, dead: false }, T).local.winters.w.winter!.missed).toBeGreaterThan(3);
    expect(wildDay(local, 'other', { day: 36, season: 'spring', left: 20, dead: false }, T).whole).toBeNull();
  });
  it('is over with a death, seen while it happened or afterwards', () => {
    const { local } = year(range(20, 34));
    const spring = { day: 36, season: 'spring', left: 20, dead: false };
    expect(wildDay(local, 'w', spring, T).whole).toBe(T + 21);
    expect(wildDay(diedIn(local, 'w'), 'w', spring, T).whole).toBeNull();
    expect(wildDay(local, 'w', { ...spring, dead: true }, T).whole).toBeNull();
    expect(wildDay(wildDay(local, 'w', { day: 35, season: 'winter', left: 1, dead: true }, T).local, 'w', spring, T).whole).toBeNull();
    // Not in the autumn before it.
    expect(isWhole(range(21, 36), { from: diedIn(year([20]).local, 'w') })).toBe(true);
  });
  it('is kept as it is', () => {
    const { local } = year(range(20, 30));
    expect(readLocal(JSON.parse(JSON.stringify(local)))).toEqual(local);
    expect(readLocal({ winters: { a: { at: T }, b: 4, c: { at: T, day: 3, winter: { at: T } } } }).winters).toEqual({ c: { at: T, day: 3, next: 0, winter: { at: T, missed: 99, died: false } } });
    expect(wildDay(emptyLocal(), '__proto__', { day: 22, season: 'spring', left: 1, dead: false }, T).whole).toBeNull();
  });
});

describe('signing in', () => {
  it('brings along what waits, the names and the winters, and can be done twice', () => {
    const at = (x: Partial<Local>): Local => ({ ...utc(), ...x });
    const old = at({
      read: { a: T }, names: { me: [], alone: ['Kai'], others: ['Tom'] }, draw: { last: T, run: 4, guess3: { n: 2, since: 0 }, shown3: { n: 1, since: 0 } },
      ask: { names: ['Kai', 'Ben'], deeds: [{ by: 'Kai', id: 'minecraft.diamond', who: 'a', at: T }] },
      winters: { w1: { at: T, day: 24, next: 36, winter: { at: T - 5, missed: 1, died: true } }, w2: { at: T, day: 20, next: 21, winter: null } },
    });
    const mine = at({ read: { b: T }, names: { me: ['Kai'], alone: [], others: [] }, winters: { w1: { at: T + 5, day: 25, next: 36, winter: { at: T, missed: 2, died: false } } }, draw: { last: T - 5, run: 1, guess3: { n: 1, since: 0 }, shown3: { n: 2, since: 9 } } });
    const r = joinLocal(mine, old);
    expect(r).toMatchObject({
      read: { b: T }, names: { me: ['Kai'], alone: ['Kai'], others: ['Tom'] }, ask: old.ask, draw: { last: T, run: 4, guess3: { n: 2 }, shown3: { n: 2, since: 9 } },
      winters: { w1: { at: T + 5, day: 25, winter: { at: T, missed: 2, died: true } }, w2: old.winters.w2 },
    });
    expect(joinLocal(r, old)).toEqual(r);
    expect(joinLocal(mine, emptyLocal())).toEqual(mine);
    // They said who they are in the account already.
    expect(answered(r)).toMatchObject({ local: { ask: null }, proven: [{ id: 'minecraft.diamond', at: T }] });
    expect(answered(joinLocal(utc(), old))).toBeNull();
  });
});

describe('the words', () => {
  it('say together where it may have been the companion', () => {
    for (const id of ['dst.wild', 'dst.fire', 'dst.machine', 'dst.meal', 'dst.winter', 'minecraft.iron_pick', 'minecraft.diamond']) expect(QUEST_NAMES[id]).toMatch(/together/);
  });
});
