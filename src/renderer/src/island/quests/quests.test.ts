import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { doAllInBook, emptyBook, type GameAction } from '@shared/islandAccount';
import { CHAPTER_NAMES, emptyLocal, QUEST_NAMES, QUESTS, questView, TITLE_NAMES, TITLES, type QuestBookView } from '@shared/quests';
import { DICTIONARIES } from '../../lib/i18n';
import type { IslandSeen } from '../../lib/stores/useIslandStore';
import { questRows, rowsBefore } from './chatRows';
import { wayOf } from './go';
import { countOf, GROUPS, groupOf, ladderOf, listOf, nextQuest, pointsFor, questIn, titleAhead, titleFirst, titlesShown, wonWith } from './model';
import { momentsOf, withDone } from './news';
import { ideaText, questHint, questName, titleHow } from './texts';
import { isShort, plateFiles } from './plates/Plate';

// The bridge is looked up when the modules load.
vi.hoisted(() => vi.stubGlobal('window', { sei: {} }));

const T = Date.UTC(2027, 0, 2, 12);
const en = (s: string, p: Record<string, string | number> = {}): string => s.replace(/\{(\w+)\}/g, (_, k: string) => String(p[k]));
const did = (...ids: [string, string[]][]): QuestBookView => {
  const all = ids.map(([quest, who], i): GameAction => ({ do: 'finish', quest, who, points: 10, day: '2027-01-02', at: T + i }));
  return questView(doAllInBook(emptyBook(), all, T + 1000), emptyLocal());
};
/** What main would say, for states only time brings. */
const made = (v: QuestBookView, change: Record<string, Partial<QuestBookView['quests'][number]>>, titles: Record<string, Partial<QuestBookView['titles'][number]>> = {}): QuestBookView => ({
  ...v,
  quests: v.quests.map((q) => ({ ...q, ...change[q.id] })),
  titles: v.titles.map((t) => ({ ...t, ...titles[t.id] })),
});
const NEW = did();
const done = (who: string[], at = T): Partial<QuestBookView['quests'][number]> => ({ state: 'done', at, who, canReset: true });

describe('the book', () => {
  it('has every quest that can be proven in one of its five places, and no other', () => {
    const all = GROUPS.flatMap((g) => g.chapters.flatMap((c) => listOf(NEW, c).map((q) => q.id)));
    expect([...all].sort()).toEqual(QUESTS.filter((q) => !q.needs).map((q) => q.id).sort());
    expect(all).not.toContain('stardew.fish');
    expect(questIn(NEW, 'stardew.fish')).toBeUndefined();
    expect(GROUPS.map((g) => countOf(NEW, g.chapters)).every((c) => c.have === 0 && c.of > 0)).toBe(true);
    for (const q of QUESTS) expect(GROUPS.map((g) => g.id)).toContain(groupOf(q.chapter));
  });
  it('opens with the first steps, then goes on where one was last, and with what was opened again before all', () => {
    expect(nextQuest(NEW)!.id).toBe('first.write');
    const some = made(NEW, { 'first.write': done(['a'], T), 'first.call': done(['a'], T + 1), 'first.play': done(['a'], T + 2), 'chess.end': done(['a'], T + 3), 'chess.win': done(['a'], T + 4) });
    expect(nextQuest(some)!.id).toBe('chess.castle');
    // Coming back every day is nobody's last adventure.
    expect(nextQuest(made(some, { 'days.d3': done([], T + 9) }))!.id).toBe('chess.castle');
    expect(nextQuest(made(some, { 'chess.end': { state: 'open', again: true, canReset: false } }))!.id).toBe('chess.end');
    expect(nextQuest(made(NEW, Object.fromEntries(NEW.quests.filter((q) => q.chapter !== 'days').map((q) => [q.id, q.state === 'needs' ? {} : done(['a'])]))))).toBeNull();
  });
  it('counts a quest that was opened again as done, and lists it first', () => {
    const v = made(NEW, { 'chess.end': { state: 'open', again: true, at: T, who: ['a'] }, 'chess.win': done(['a'], T + 1), 'chess.castle': done(['a'], T + 2) });
    expect(countOf(v, ['chess'])).toEqual({ have: 3, of: 8 });
    expect(listOf(v, 'chess').map((q) => q.id)).toEqual(['chess.end', 'chess.queen', 'chess.black', 'chess.nobody', 'chess.again', 'chess.without_queen', 'chess.castle', 'chess.win']);
  });
  it('gives points only with somebody who has not done it', () => {
    const q = questIn(made(NEW, { 'chess.end': { state: 'open', again: true, who: ['a'] } }), 'chess.end')!;
    expect([pointsFor(q, 'a'), pointsFor(q, 'b'), pointsFor(q, undefined)]).toEqual([0, q.points, 0]);
  });
});

describe('titles', () => {
  it('says which one a quest brings closer, and how far it still is', () => {
    const chess = (n: number): QuestBookView => did(...QUESTS.filter((q) => q.chapter === 'chess').slice(0, n).map((q): [string, string[]] => [q.id, ['a']]));
    const open = (v: QuestBookView) => titleAhead(v, v.quests.find((q) => q.chapter === 'chess' && q.state === 'open')!)!;
    const first = open(NEW);
    expect(first.title.id).toBe('chess.bronze');
    expect(open(chess(1)).left).toBe(first.left - 1);
    expect(titleAhead(chess(1), questIn(chess(1), 'chess.end')!)).toBeNull();
    expect(titleAhead(NEW, questIn(NEW, 'first.write')!)!.title.id).toBe('island.bronze');
    expect(titleAhead(NEW, questIn(NEW, 'stardew.farm')!)).toBeNull();
  });
  it('puts them on the way through a chapter, all pieces together', () => {
    for (const c of GROUPS.flatMap((g) => g.chapters)) {
      const steps = ladderOf(NEW, c);
      if (steps.length) expect(steps.reduce((n, s) => n + s.quests, 0), c).toBe(countOf(NEW, [c]).of);
    }
    expect(ladderOf(NEW, 'stardew')).toEqual([]);
    expect(ladderOf(NEW, 'minecraft').map((s) => [s.title?.id, s.need])).toEqual([['minecraft.bronze', 3], ['minecraft.silver', 6], ['minecraft.gold', 8]]);
    expect(ladderOf(NEW, 'days').some((s) => s.title)).toBe(true);
  });
  it('shows what can be won, says how, and never a level', () => {
    const all = titlesShown(NEW);
    expect(all.map((t) => t.id).sort()).toEqual(NEW.titles.filter((t) => t.state !== 'needs').map((t) => t.id).sort());
    for (const t of all) {
      const how = titleHow(en, t.id, (c) => countOf(NEW, [c]).of);
      expect(how.length, t.id).toBeGreaterThan(5);
      expect(how).not.toMatch(/level|undefined|NaN|\{/i);
    }
    expect(titleHow(en, 'minecraft.gold', () => 8)).toBe('Minecraft: all 8 quests');
  });
  it('opens with the one that is worn, or the newest, or the closest', () => {
    const won = made(NEW, { 'chess.end': done(['a', 'b'], T) }, { 'chess.bronze': { state: 'won', at: T + 5 }, 'draw.bronze': { state: 'won', at: T + 9 } });
    expect(titleFirst(won)!.id).toBe('draw.bronze');
    expect(titleFirst({ ...won, worn: 'chess.bronze' })!.id).toBe('chess.bronze');
    expect(titleFirst(NEW)!.state).toBe('open');
    expect(wonWith(won, won.titles.find((t) => t.id === 'chess.bronze')!)).toEqual(['a', 'b']);
  });
  it('has a picture for every sign and metal', () => {
    for (const t of TITLES) for (const f of plateFiles(t.set, t.rank)) expect(f, t.id).toBeTruthy();
    expect([isShort('Pathfinder'), isShort('Herald of the Front Row'), isShort('夜を守る者'), isShort('最前列の案内人')]).toEqual([true, false, true, false]);
  });
});

describe('where a quest leads', () => {
  it('is somewhere for every one of them, except for days', () => {
    for (const q of NEW.quests.filter((x) => x.state !== 'needs')) {
      const way = wayOf(q, 4);
      if (q.chapter === 'days') expect(way).toBeNull();
      else expect(way, q.id).not.toBeNull();
      // With nobody here yet it starts with somebody.
      if (way?.faces) expect(wayOf(q, 0)!.target, q.id).toBe('new');
    }
    expect(wayOf(questIn(NEW, 'company.call')!, 1)!.target).toBe('new');
    expect(wayOf(questIn(NEW, 'first.look')!, 0)!.target).toBe('look');
  });
});

describe('what is new', () => {
  const was: IslandSeen = { quests: { since: 5 } };
  const quest = (id: string) => ({ id, who: ['a'] });
  it('is told one by one, in one sentence when it is much, and once for everything from before the book', () => {
    const one = withDone(was, { quests: [quest('chess.end')], titles: ['chess.bronze'], past: false }, 9);
    expect(momentsOf(one.quests)).toEqual([{ kind: 'quest', id: 'chess.end', who: ['a'], title: 'chess.bronze' }]);
    const more = withDone(one, { quests: [quest('chess.win'), quest('chess.castle')], titles: [], past: false }, 9);
    expect(momentsOf(more.quests)).toEqual([{ kind: 'many', n: 3, title: 'chess.bronze' }]);
    expect(momentsOf(withDone(was, { quests: [quest('a'), quest('b'), quest('c'), quest('d')], titles: [], past: true }, 9).quests)).toEqual([{ kind: 'past', n: 4 }]);
    expect(momentsOf(withDone(was, { quests: [], titles: ['island.bronze'], past: false }, 9).quests)).toEqual([{ kind: 'title', title: 'island.bronze' }]);
    expect(momentsOf(undefined)).toEqual([]);
    expect(one.quests!.since).toBe(5);
  });
  it('stands in her chat where it happened, and only from the day there is a book', () => {
    const v = made(NEW, { 'chess.end': done(['a'], 20), 'chess.win': done(['a', 'b'], 40), 'draw.end': done(['b'], 30), 'first.write': done(['a'], 2) });
    const rows = questRows(v, 'a', 10);
    expect(rows.map((r) => r.id)).toEqual(['chess.end', 'chess.win']);
    const said = [{ ts: 15 }, { ts: 25 }, { ts: 35 }];
    expect([0, 1, 2, 3].map((i) => rowsBefore(rows, said, i).map((r) => r.id))).toEqual([[], ['chess.end'], [], ['chess.win']]);
    // Older messages are not loaded: what belongs between them is not put before the first one.
    expect(rowsBefore(rows, [{ ts: 25 }], 0)).toEqual([]);
    expect(questRows(v, 'a', undefined)).toEqual([]);
    expect(questRows(null, 'a', 1)).toEqual([]);
  });
});

describe('the words', () => {
  const LANGS = Object.keys(DICTIONARIES) as (keyof typeof DICTIONARIES)[];
  /** The names of games are the same in most languages. */
  const missing = (texts: Iterable<string>): string[] => [...new Set(texts)].flatMap((s) => LANGS.filter((l) => DICTIONARIES[l][s] === undefined).map((l) => `${l}: ${s}`));
  it('are there in every language: quests, titles, chapters, and every sentence of the page', () => {
    expect(missing([...Object.values(QUEST_NAMES), ...Object.values(TITLE_NAMES), ...Object.values(CHAPTER_NAMES)].filter((s) => s !== 'Minecraft'))).toEqual([]);
    const files = readdirSync(__dirname, { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'));
    const found = files.flatMap((f) => {
      const s = readFileSync(join(__dirname, f), 'utf8');
      const called = [...s.matchAll(/\bt\(\s*(?:\w+ === 1 \? )?(['"])((?:(?!\1).)+)\1/g)].map((m) => m[2]);
      // Lists of sentences, and words of buttons.
      const listed = f === 'texts.ts' ? [...s.matchAll(/^ {2}(?:'[\w.]+'|\w+): (['"])(.+)\1,$/gm)].map((m) => m[2]) : f === 'go.ts' ? [...s.matchAll(/word: '([^']+)'/g)].map((m) => m[1]) : [];
      return [...called, ...listed];
    });
    expect(found.length).toBeGreaterThan(80);
    expect(missing(found.filter((s) => s !== 'Minecraft'))).toEqual([]);
  });
  it('of titles fit their plates', () => {
    for (const l of LANGS) for (const name of Object.values(TITLE_NAMES)) expect([...DICTIONARIES[l][name]].length, `${l}: ${DICTIONARIES[l][name]}`).toBeLessThanOrEqual(l === 'zh' || l === 'ja' ? 9 : 23);
    for (const l of LANGS) expect(new Set(Object.values(TITLE_NAMES).map((n) => DICTIONARIES[l][n])).size, l).toBe(Object.keys(TITLE_NAMES).length);
  });
  it('say what the guild asks for, and nothing about what has no page yet', () => {
    const idea = (type: string, more: object = {}) => ({ id: 1, type, need: 2, have: 0, ...more }) as never;
    expect(ideaText(en, idea('time', { kind: 'chess', need: 10 }), 'Lyra')).toBe('Chess with Lyra, 10 minutes');
    for (const type of ['make', 'plant', 'give', 'wish']) expect(ideaText(en, idea(type), null)).toBeNull();
    expect(questName(en, 'nothing.like_this')).toBe('');
    expect(questHint(en, 'minecraft.world', 'minecraft')).toBeNull();
    expect(questHint(en, 'minecraft.nether', 'minecraft')).toContain('Survival');
  });
});
