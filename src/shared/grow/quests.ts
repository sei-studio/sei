/**
 * What the guild asks for (T845). Three requests at a time and sometimes something new to try: one that is easy today, one to do
 * together, one that takes longer. What was begun waits as long as it takes. A place is filled again on the next day, so nothing is won by
 * doing the same thing all day. Only what the app can count is asked for (main/town/growFacts.ts), and only games somebody has played already;
 * calls, screen sharing, drawing and the board games come with the app, so those can be suggested as new. Nothing is asked for that this player cannot
 * finish now (`canFinish`), and what cannot be finished any more makes room.
 */
import { DAY_KINDS, type Person, type Sitting } from './facts';
import { DID_PARTS, FIND_OF, FINDS, KINDS, landAt, madeId, PARTS, QUEST_PARTS, type Find, type Kind } from './parts';
import type { Growth, Home, Quest, QuestType } from './state';
import { fitOf, hash, type Taste } from './taste';
import type { Tuning } from './tuning';

/** Come with the app, and need no other game. */
const BUILT_IN: readonly Kind[] = ['call', 'chess', 'draw', 'watch', 'four', 'fleet'];
/** Done on a page of the island itself. */
const BY_HAND: readonly QuestType[] = ['make', 'plant', 'give', 'wish'];
/** Games that somebody wins. */
const BOARDS: readonly Kind[] = ['chess', 'four', 'fleet'];
export const EASY = 0;
export const TOGETHER = 1;
export const LONGER = 2;
export const NEW = 3;

/** A game not played for this many days may not even be installed any more. */
const GAME_DAYS = 45;

type Draft = Pick<Quest, 'type' | 'need'> & Partial<Pick<Quest, 'who' | 'kind' | 'part' | 'find' | 'gives'>>;

/** An easy or shared request nobody touched on this many days here is changed for another one, so the board does not stand still. */
const STALE: readonly number[] = [3, 7, Infinity, 14];

/** Done within this many days of the island. */
const recent = (g: Growth, k: Kind, days: number): boolean => (g.did[k] ?? 0) > 0 && g.clock.age - (g.last[k] ?? -999) <= days;
const sittings = (k: Kind): boolean => BOARDS.includes(k) || k === 'draw';

/** The one who was asked for longest ago, among those who are here. */
function whoNext(g: Growth, people: readonly Person[], n: number): string | undefined {
  const at = (id: string): number => g.quests.who.lastIndexOf(id);
  return people.slice().sort((a, b) => at(a.id) - at(b.id) || hash(g.seed, n, a.id) - hash(g.seed, n, b.id))[0]?.id;
}

/** Something a companion would like to have, made of what the player brings home: a wish never runs out. */
export function wishOf(g: Growth, p: Person, taste: Taste, n: number): Pick<Quest, 'part' | 'find'> | null {
  const finds = FINDS.filter((f) => KINDS.some((k) => FIND_OF[k] === f && recent(g, k, 30)) || (g.finds[f] ?? 0) >= 2);
  const home = g.homes[p.id];
  if (finds.length === 0 || !home) return null;
  const has = new Set([...Object.values(home.slots), ...home.yard].map((q) => (q.find ? madeId(q.part, q.find) : q.part)));
  const all = Object.keys(g.owned)
    .filter((id) => PARTS.get(id)?.hard)
    .flatMap((part) => finds.map((find) => ({ part, find })))
    .filter((w) => !has.has(madeId(w.part, w.find)) && !home.had.includes(madeId(w.part, w.find)));
  return all.sort((a, b) => fitOf(taste, b.part) + hash(g.seed, n, b.part, b.find) - fitOf(taste, a.part) - hash(g.seed, n, a.part, a.find))[0] ?? null;
}

function drafts(place: number, g: Growth, people: readonly Person[], who: string | undefined, tastes: ReadonlyMap<string, Taste>, n: number, t: Tuning): Draft[] {
  const often = DAY_KINDS.filter((k) => recent(g, k, 14));
  const known = DAY_KINDS.filter((k) => recent(g, k, GAME_DAYS));
  const talks = often.length === 0 || recent(g, 'chat', 14) || recent(g, 'call', 14);
  const out: Draft[] = [];
  const canMake = Object.keys(g.owned).length > 11;
  if (place === EASY) {
    if (talks) out.push({ type: 'talk', who, need: 5 });
    for (const k of often) out.push(sittings(k) ? { type: 'finish', kind: k, need: 1 } : { type: 'time', kind: k, need: 10, who: hash(g.seed, n, k) < 0.5 ? who : undefined });
    if (canMake && g.coins >= 2 * t.plantPrice && hasRoom(g, t)) out.push({ type: 'plant', need: 1 });
    if (canMake && who && hash(g.seed, n, 'give') < 0.5) out.push({ type: 'give', who, need: 1 });
  }
  if (place === TOGETHER) {
    for (const k of known) if (!sittings(k)) out.push({ type: 'time', kind: k, need: k === 'call' ? 20 : 40, who: hash(g.seed, n, k) < 0.4 ? who : undefined });
    for (const k of known) if (sittings(k)) out.push({ type: 'finish', kind: k, need: 2 });
    if (talks) out.push({ type: 'talk', who, need: 15 });
    out.push({ type: 'friends', need: Math.max(2, Math.min(3, people.length)) });
    if (g.quests.done > 1) out.push({ type: 'make', need: 1 });
    const wish = who && people.length > 0 ? wishOf(g, people.find((p) => p.id === who)!, tastes.get(who)!, n) : null;
    if (wish && g.quests.done > 2) out.push({ type: 'wish', who, need: 1, ...wish });
  }
  if (place === LONGER) {
    out.push({ type: 'days', who, need: g.quests.long < 2 ? 2 : 3 });
    for (const k of known) if (!sittings(k)) out.push({ type: 'time', kind: k, need: k === 'call' ? 60 : 120 });
    // Beating them is asked for only after a game was played to its end.
    for (const k of BOARDS) if (recent(g, k, GAME_DAYS) && (g.did[k] ?? 0) > 1) out.push({ type: 'win', kind: k, need: 1 });
    if (known.length > 1) out.push({ type: 'friends', need: Math.min(4, Math.max(2, people.length)) });
    // Two of them at the same time: only for who has done such things.
    if (people.length > 1 && recent(g, 'call', 30)) out.push({ type: 'pair', need: 10 });
    const wish = who ? wishOf(g, people.find((p) => p.id === who)!, tastes.get(who)!, n) : null;
    if (wish) out.push({ type: 'wish', who, need: 1, ...wish });
  }
  return out.filter((d) => canFinish(d, g, people, NOBODY, t));
}
const NOBODY: ReadonlySet<string> = new Set();
/** A free place on the ground, on finished land. */
const hasRoom = (g: Growth, t: Tuning): boolean =>
  Object.keys(g.ground).length < t.spots + Array.from({ length: g.lands }, (_, n) => landAt(n).spots).reduce((a, b) => a + b, 0);

/** It hangs or stands at their house already. */
const hasIt = (home: Home, part: string, find?: Find): boolean => [...Object.values(home.slots), ...home.yard].some((q) => q.part === part && q.find === find);
const fits = (home: Home, part: string, t: Tuning): boolean => PARTS.get(part)?.slot !== undefined || home.yard.length < t.yard + 2;

/**
 * Whether this player can finish it with whom and what is here now. Coins and finds always come, so they are no reason. `unread`: they are on
 * the disk and could not be read just now, so nothing is said about them.
 */
export function canFinish(q: Draft & Partial<Pick<Quest, 'have' | 'marks'>>, g: Growth, people: readonly Person[], unread: ReadonlySet<string>, t: Tuning): boolean {
  const here = new Set([...people.map((p) => p.id), ...unread]);
  if (here.size === 0 || (q.who && !here.has(q.who))) return false;
  if (q.kind && !BUILT_IN.includes(q.kind) && !recent(g, q.kind, GAME_DAYS)) return false;
  if (!t.hands && BY_HAND.includes(q.type)) return false;
  switch (q.type) {
    case 'friends': return (q.have ?? 0) + [...here].filter((id) => !q.marks?.includes(id)).length >= q.need;
    case 'pair': return here.size > 1;
    case 'make': return g.shelf.length > 0 || madeFor(g, undefined, 0) !== undefined;
    case 'give':
    case 'wish': {
      if (q.who && unread.has(q.who)) return true;
      const things = q.type === 'wish' ? [madeId(q.part!, q.find!)] : Object.keys(g.owned);
      return people.some((p) => {
        const home = g.homes[p.id];
        if (!p.housed || !home || (q.who && q.who !== p.id)) return false;
        return things.some((id) => {
          const [part, find] = id.split('~') as [string, Find | undefined];
          return !hasIt(home, part, find) && fits(home, part, t);
        });
      });
    }
    default: return true;
  }
}

/** The next trophy; when all are there, a part for a game this player does not play; after that something made. */
export function trophyFor(g: Growth, taste: Taste | undefined, n: number): string | undefined {
  const rank = (id: string): number => (taste ? fitOf(taste, id) : 0) + hash(g.seed, 'trophy', id) * 0.4;
  const promised = new Set(g.board.flatMap((q) => q?.gives.trophy ?? []));
  const free = (ids: readonly string[]): string | undefined => ids.filter((id) => !(id in g.owned) && !promised.has(id)).sort((a, b) => rank(b) - rank(a))[0];
  return free(QUEST_PARTS) ?? free(DID_PARTS.map((p) => p.id)) ?? madeFor(g, taste, n, promised);
}
/** A known part in a material it was not made of yet. */
export function madeFor(g: Growth, taste: Taste | undefined, n: number, not: ReadonlySet<string> = new Set()): string | undefined {
  return Object.keys(g.owned)
    .filter((id) => PARTS.get(id)?.hard)
    .flatMap((id) => FINDS.map((f) => madeId(id, f)))
    .filter((id) => !(id in g.owned) && !not.has(id))
    // Rather of what this player brings home.
    .map((id) => ({ id, r: (taste ? fitOf(taste, id.split('~')[0]) : 0) * 0.5 + ((g.finds[id.split('~')[1] as Find] ?? 0) >= 2 ? 0.6 : 0) + hash(g.seed, n, id) }))
    .sort((a, b) => b.r - a.r)[0]?.id;
}

const WANTED: Partial<Record<QuestType, number>> = { days: 0.15, win: 0.2, pair: 0.1, give: 0.1, wish: 0.25, talk: 0.1 };

function draw(place: number, g: Growth, people: readonly Person[], tastes: ReadonlyMap<string, Taste>, t: Tuning, not?: Quest): Quest | null {
  if (people.length === 0) return null;
  const n = g.quests.next;
  const who = whoNext(g, people, n);
  const open = g.board.filter((q): q is Quest => q !== null);
  const same = (d: Draft): boolean => [...open, ...(not ? [not] : [])].some((q) => q.type === d.type && q.kind === d.kind);
  const all = drafts(place, g, people, who, tastes, n, t);
  const lately = (d: Draft): number => (g.quests.types.includes(d.type) ? 0.5 : 0);
  const best = all.filter((d) => !same(d));
  const pick = (best.length ? best : all)
    .map((d) => ({ d, r: hash(g.seed, n, d.type, d.kind ?? '') + (WANTED[d.type] ?? 0) - lately(d) }))
    .sort((a, b) => b.r - a.r)[0]?.d;
  if (!pick) return null;
  const long = place === LONGER;
  // Told before it is done, so there is something to look forward to.
  const trophy = long && g.quests.long % t.trophyEvery === t.trophyEvery - 1 ? trophyFor(g, who ? tastes.get(who) : undefined, n) : undefined;
  const find = pick.kind ? FIND_OF[pick.kind] : pick.type === 'wish' && pick.find ? pick.find : 'ribbon';
  const gives: Quest['gives'] = trophy ? { trophy } : place === EASY ? {} : { find, finds: long ? 4 : 2 };
  return { id: n, day: g.clock.days, type: pick.type, need: pick.need, have: 0, marks: [], coins: t.pay[place], gives, ...(pick.who ? { who: pick.who } : {}), ...(pick.kind ? { kind: pick.kind } : {}), ...(pick.part ? { part: pick.part } : {}), ...(pick.type === 'wish' && pick.find ? { find: pick.find } : {}) };
}

/** What comes with the app and was never done here: one at a time, not on the first day, and after two weeks it is not asked again. */
function somethingNew(g: Growth, t: Tuning): Quest | null {
  if (g.clock.days < 2) return null;
  const kind = BUILT_IN.filter((k) => !g.did[k] && !g.quests.tried.includes(k)).sort((a, b) => hash(g.seed, 'new', a) - hash(g.seed, 'new', b))[0];
  return kind ? { id: g.quests.next, day: g.clock.days, type: 'new', kind, need: 1, have: 0, marks: [], coins: t.payTry, gives: { find: FIND_OF[kind], finds: 3 } } : null;
}

/** The very first board says what one can do here: talk, make something, come back another day. */
function firstBoard(g: Growth, people: readonly Person[], t: Tuning): void {
  const who = people[0]?.id;
  const q = (place: number, d: Draft): Quest => ({ id: g.quests.next++, day: g.clock.days, have: 0, marks: [], coins: t.pay[place], gives: place === LONGER ? { find: 'ribbon', finds: 4 } : {}, ...d });
  g.board[EASY] = q(EASY, { type: 'talk', who, need: 3 });
  g.board[TOGETHER] = q(TOGETHER, t.hands ? { type: 'make', need: 1 } : { type: 'friends', need: Math.min(2, people.length) });
  g.board[LONGER] = q(LONGER, { type: 'days', who, need: 2 });
}

/** Fills the free places, or only these. `not`: what was just put away. Changes `g`. */
export function fillBoard(g: Growth, people: readonly Person[], tastes: ReadonlyMap<string, Taste>, t: Tuning, only: readonly number[] = [EASY, TOGETHER, LONGER, NEW], not?: Quest): void {
  if (people.length === 0) return;
  if (g.quests.next === 1) {
    firstBoard(g, people, t);
    return;
  }
  for (const place of [EASY, TOGETHER, LONGER]) {
    const now = g.board[place];
    const stale = now && now.have === 0 && g.clock.days - now.day >= STALE[place] ? now : undefined;
    if ((now && !stale) || !only.includes(place)) continue;
    const q = draw(place, g, people, tastes, t, not ?? stale);
    if (!q) continue;
    g.board[place] = q;
    g.quests.next += 1;
    g.quests.types = [...g.quests.types, q.type].slice(-4);
    if (q.who) g.quests.who = [...g.quests.who.filter((id) => id !== q.who), q.who].slice(-12);
  }
  const idea = g.board[NEW];
  // Not for them: it is not asked again.
  if (idea && !isDone(idea) && g.clock.days - idea.day >= STALE[NEW]) {
    if (idea.kind) g.quests.tried.push(idea.kind);
    g.board[NEW] = null;
  }
  if (!g.board[NEW] && only.includes(NEW)) {
    g.board[NEW] = somethingNew(g, t);
    if (g.board[NEW]) g.quests.next += 1;
  }
}

/**
 * What cannot be finished any more makes room (a companion or a game is gone), and what was done for it so far is paid. A wish that came true
 * without the player is done. Returns the free places, and what is done.
 */
export function clearBoard(g: Growth, people: readonly Person[], unread: ReadonlySet<string>, t: Tuning): { free: number[]; done: number[] } {
  const free: number[] = [], done: number[] = [];
  g.board.forEach((q, i) => {
    if (!q || isDone(q) || canFinish(q, g, people, unread, t)) return;
    const home = q.type === 'wish' && people.some((p) => p.id === q.who && p.housed) ? g.homes[q.who!] : undefined;
    if (home && hasIt(home, q.part!, q.find)) {
      q.have = q.need;
      done.push(q.id);
      return;
    }
    const coins = Math.floor((q.coins * q.have) / q.need);
    g.coins += coins;
    g.earned += coins;
    g.board[i] = null;
    free.push(i);
  });
  return { free, done };
}

export const isDone = (q: Quest): boolean => q.have >= q.need;

/** One thing that was done counts for every request it fits. Returns those that are done by it. */
export function countSitting(g: Growth, s: Sitting, date: string): number[] {
  const done: number[] = [];
  for (const q of g.board) {
    if (!q || isDone(q)) continue;
    const with_ = !q.who || q.who === s.who;
    const once = (mark: string): void => {
      if (!q.marks.includes(mark)) {
        q.marks.push(mark);
        q.have += 1;
      }
    };
    if (q.type === 'talk' && with_) q.have += s.lines;
    else if (q.type === 'time' && with_ && q.kind === s.kind) q.have += s.minutes;
    else if ((q.type === 'finish' || q.type === 'new') && s.counts && q.kind === s.kind && with_) q.have += 1;
    else if (q.type === 'win' && s.won && q.kind === s.kind && with_) q.have += 1;
    else if (q.type === 'days' && with_ && s.counts) once(date);
    else if (q.type === 'friends' && s.counts) once(s.who);
    else if (q.type === 'pair') q.have += s.beside;
    if (isDone(q)) {
      q.have = q.need;
      done.push(q.id);
    }
  }
  return done;
}
/** The same for what is done on the island itself. */
export function countAct(g: Growth, a: { type: 'make' | 'plant' } | { type: 'give'; who: string; part: string; find?: Find }): number[] {
  const done: number[] = [];
  for (const q of g.board) {
    if (!q || isDone(q)) continue;
    if (q.type === a.type && (a.type !== 'give' || !q.who || q.who === a.who)) q.have += 1;
    else if (q.type === 'wish' && a.type === 'give' && q.who === a.who && q.part === a.part && q.find === a.find) q.have += 1;
    if (isDone(q)) done.push(q.id);
  }
  return done;
}
