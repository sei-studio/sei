/**
 * The rules of the island's growth (T845), in short:
 *
 *   1. Time together, requests from the guild and simply time bring coins and finds.
 *   2. With them one learns to make things. What one can make, one can use as often as one likes: at home, on the ground, as a present.
 *   3. Companions change their own houses every few days.
 *   4. More land can be built, without an end.
 *
 * `advance` lets time pass and counts what happened; `act` is something the player does. Both leave their input alone and give the same
 * result for the same input. They answer with codes and ids, never with sentences.
 */
import { DAY, dateOf, tick } from './clock';
import { judge, type Fact, type Person, type Sitting } from './facts';
import { giveTo, homeTaste, liveOn, newHome } from './homes';
import {
  AGE_PARTS, COIN_PARTS, DID_PARTS, FIND_OF, FINDS, GIFT_PARTS, LAND_PARTS, LAND_STAGES, landAt, madeId, PARTS, plantOf, PLANTS, stageOf, standsOnGround, WINTER_PARTS,
  type Find, type Slot,
} from './parts';
import { clearBoard, countAct, countSitting, fillBoard, isDone, madeFor, NEW } from './quests';
import { copyOf, emptyDay, emptyGrowth, isPlanted, MOST_LINES, MOST_NEWS, MOST_SEEN, type Growth, type News, type Put, type Quest } from './state';
import { tonesFor } from './tones';
import { fitOf, hash, isHex, tasteOf, type Taste } from './taste';
import { TUNING, type Tuning } from './tuning';

export interface Input {
  now: number;
  /** Minutes east of UTC. */
  tz: number;
  /** Who is here now. */
  people: readonly Person[];
  /** What happened, at least since `factsSince`. Counted once, however often it is handed over. */
  facts: readonly Fact[];
  /** Who is on the disk, but whose card or transcript could not be read now. They count as here, and what is missing is counted later. */
  unread?: readonly string[];
}

export const newGrowth = (seed: string, now: number, tz: number): Growth => emptyGrowth(seed, now, tz);
/** Nothing earlier than this needs to be handed to `advance`. Before the first time: everything. */
export const factsSince = (g: Growth, now: number): number => (!g.welcomed ? 0 : Math.min(g.clock.last, g.clock.low?.from ?? now, now) - 2 * DAY);

const mark = (id: string): string => Math.floor(hash(id) * 4294967296).toString(36) + Math.floor(hash('b', id) * 46656).toString(36);

function earn(g: Growth, coins: number): void {
  g.coins += coins;
  g.earned += coins;
}
const own = (g: Growth, id: string): boolean => {
  if (id in g.owned) return false;
  g.owned[id] = g.clock.age;
  return true;
};
export const priceOf = (id: string, t: Tuning = TUNING): number => (id.includes('~') ? t.makeCoins : Math.round(PARTS.get(id)!.price * t.priceScale));
/** The next stage of the next land, whole; `landLeft`: what is still missing. It is paid bit by bit, so nobody has to save up for it. */
export const landPrice = (g: Growth, t: Tuning = TUNING): number => Math.round(Math.min(t.landMost, t.landFirst * t.landStep ** (g.lands * LAND_STAGES + g.stage)) / 5) * 5;
export const landLeft = (g: Growth, t: Tuning = TUNING): number => Math.max(1, landPrice(g, t) - g.paid);

/** All free places on the ground, in order. */
export function spotsOf(g: Growth, t: Tuning = TUNING): string[] {
  const at = (id: string, n: number): string[] => Array.from({ length: n }, (_, i) => `${id}:${i}`);
  const next = landAt(g.lands);
  return [
    ...at('home', t.spots),
    ...Array.from({ length: g.lands }, (_, n) => landAt(n)).flatMap((l) => at(l.id, l.spots)),
    // The first stage is the way there; with the second one can begin.
    ...(g.stage >= 2 ? at(next.id, Math.floor(next.spots / 2)) : []),
  ];
}
export const canPlant = (g: Growth, id: string): boolean => {
  const p = plantOf(id);
  return p !== undefined && (!p.land || Array.from({ length: g.lands }, (_, n) => landAt(n).id).includes(p.land));
};
const grown = (g: Growth): number =>
  Object.values(g.ground).filter((p) => isPlanted(p) && stageOf(plantOf(p.plant)!, g.clock.age - p.since) === plantOf(p.plant)!.stages.length - 1).length;

/** What the workshop shows. It stays until it is learned or put away. */
function fillShelf(g: Growth, t: Tuning, not?: string): void {
  while (g.shelf.length < t.shelf) {
    const salt = Object.keys(g.owned).length * 100 + g.shelf.length;
    // At first there has to be something the first coins are enough for.
    const cheap = g.shelf.length < 3 && g.earned <= t.welcome + t.welcomeHistory;
    const free = COIN_PARTS.filter((id) => !(id in g.owned) && !g.shelf.includes(id) && id !== not);
    const from = cheap ? free.filter((id) => priceOf(id, t) <= t.welcome) : free;
    const id = (from.length ? from : free).sort((a, b) => hash(g.seed, salt, a) - hash(g.seed, salt, b))[0] ?? madeFor(g, undefined, salt, new Set([...g.shelf, not ?? '']));
    if (!id) return;
    g.shelf.push(id);
  }
}

const minutesOf = (spans: readonly [number, number][]): number => spans.reduce((n, [a, b]) => n + (b - a), 0) / 60_000;
/** The same minute with two of them is one minute. */
function joined(spans: readonly [number, number][], add: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of [...spans, add].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

interface Run {
  g: Growth;
  t: Tuning;
  news: News[];
  /** `g.seen`, to look things up in. */
  seen: Set<string>;
}

/** One fact. `date`: the running day it falls in; `pays`: brings coins and finds; `old`: from before the island. */
function count({ g, t, news, seen }: Run, f: Fact, at: number, date: string, pays: boolean, old: boolean): void {
  let s: Omit<Sitting, 'beside'>;
  if (f.kind === 'chat') {
    const had = g.lines[f.id] ?? 0;
    const now = judge(f);
    if (now.lines <= had) return;
    delete g.lines[f.id];
    g.lines[f.id] = now.lines;
    // The day counts once, with the line that makes it a talk.
    s = { ...now, lines: now.lines - had, counts: now.counts && !judge({ ...f, lines: had }).counts };
  } else {
    const m = mark(f.id);
    if (seen.has(m)) return;
    seen.add(m);
    g.seen.push(m);
    s = judge(f);
  }
  const from = at - s.minutes * 60_000;
  if (s.counts) {
    const b = (g.bonds[f.who] ??= { days: 0, date: '', did: {}, lately: [] });
    g.did[f.kind] = (g.did[f.kind] ?? 0) + 1;
    g.last[f.kind] = g.clock.age;
    b.did[f.kind] = (b.did[f.kind] ?? 0) + 1;
    b.lately = [...b.lately, { kind: f.kind, age: g.clock.age }].slice(-8);
    if (b.date !== date) {
      b.date = date;
      b.days += 1;
    }
  }
  if (old) return;
  const d = g.today;
  const beside = Math.max(0, ...d.who.filter((w) => w.who !== f.who).map((w) => (Math.min(at, w.to) - Math.max(from, w.from)) / 60_000));
  if (s.minutes > 0) {
    d.who = [...d.who, { who: f.who, from, to: at }].slice(-40);
    d.spans = joined(d.spans, [from, at]);
  }
  d.lines += s.lines;
  if (s.counts && !d.met) {
    d.met = true;
    g.together += 1;
  }
  if (pays) {
    const due = Math.floor(Math.min(t.minutesPerDay, minutesOf(d.spans) + Math.min(t.chatMinutes, d.lines)) / t.minutesPerCoin);
    if (due > d.paid) {
      earn(g, due - d.paid);
      d.paid = due;
    }
    if (s.counts) {
      const n = Math.min(t.findsPerDay - d.finds, s.minutes >= 30 ? 2 : 1);
      if (n > 0) {
        d.finds += n;
        g.finds[FIND_OF[f.kind]] = (g.finds[FIND_OF[f.kind]] ?? 0) + n;
      }
    }
  }
  for (const id of countSitting(g, { ...s, beside }, date)) news.push({ kind: 'quest', id });
}

/** What comes by itself: with the days, for the first time of something, in winter, and as a present. */
function hand({ g, t, news }: Run, people: readonly Person[], tastes: ReadonlyMap<string, Taste>, day: boolean, quiet: boolean): void {
  const say = (part: string, why: 'age' | 'did' | 'winter'): void => {
    if (own(g, part) && !quiet) news.push({ kind: 'part', part, why });
  };
  for (const p of AGE_PARTS) if (g.clock.age >= p.day) say(p.id, 'age');
  for (const p of DID_PARTS) if ((g.did[p.kind] ?? 0) >= p.times) say(p.id, 'did');
  if (!day) return;
  const winter = /-(12|01|02)-/.test(g.clock.date) && WINTER_PARTS.find((id) => !(id in g.owned));
  if (winter) say(winter, 'winter');
  const at = g.presents < t.giftDays.length ? t.giftDays[g.presents] : (t.giftDays.at(-1) ?? 0) + (g.presents - t.giftDays.length + 1) * t.giftEvery;
  if (g.together < at || people.length === 0) return;
  // From whoever was there most of late, one after the other.
  const near = people.slice().sort((a, b) => (g.bonds[b.id]?.date ?? '').localeCompare(g.bonds[a.id]?.date ?? '') || hash(g.seed, g.presents, a.id) - hash(g.seed, g.presents, b.id))[0];
  const taste = tastes.get(near.id)!;
  const id = GIFT_PARTS.filter((x) => !(x in g.owned)).sort((a, b) => fitOf(taste, b) + 0.4 * hash(near.id, b) - fitOf(taste, a) - 0.4 * hash(near.id, a))[0] ?? madeFor(g, taste, g.presents);
  g.presents += 1;
  if (!id || !own(g, id)) return;
  const [part, find] = id.split('~');
  news.push({ kind: 'gift', who: near.id, part, ...(find ? { find: find as Find } : {}) });
}

const tastesOf = (people: readonly Person[]): Map<string, Taste> => new Map(people.map((p) => [p.id, tasteOf(p.id, p)]));

export function advance(was: Growth, input: Input, t: Tuning = TUNING): { g: Growth; news: News[] } {
  const g = copyOf(was);
  const news: News[] = [];
  const run: Run = { g, t, news, seen: new Set(g.seen) };
  const { now, tz, people } = input;
  const tastes = tastesOf(people);
  const first = !g.welcomed;
  g.welcomed = true;
  const since = factsSince(was, now);
  const unread = new Set(input.unread ?? []);
  // A row with a time that is still to come was written by a clock that ran ahead: it happened, at the latest, now.
  const facts = input.facts
    .filter((f) => Number.isFinite(f.at) && f.at >= Math.min(since, was.late[f.who] ?? since))
    .map((f) => ({ f, at: Math.min(f.at, now) }))
    .sort((a, b) => a.at - b.at || (a.f.id < b.f.id ? -1 : 1));

  let begun = false;
  if (first) {
    let past = 0;
    for (const { f, at } of facts) {
      count(run, f, at, dateOf(at, tz), false, true);
      if (judge(f).counts) past += 1;
    }
    const coins = t.welcome + Math.min(t.welcomeHistory, past * 2);
    earn(g, coins);
    hand(run, people, tastes, false, true);
    news.push({ kind: 'welcome', coins, known: Object.keys(g.owned).length });
  } else {
    const before = g.clock;
    const fresh = facts.filter(({ f }) => (f.kind === 'chat' ? (g.lines[f.id] ?? 0) < (f.lines ?? 0) : !run.seen.has(mark(f.id))) && judge(f).counts);
    const step = tick(before, now, tz, t.basketHours, fresh.map(({ at }) => dateOf(at, tz)));
    const plants = grown(g);
    const stages = new Map(Object.entries(g.ground).flatMap(([k, p]) => (isPlanted(p) ? [[k, stageOf(plantOf(p.plant)!, before.age - p.since)] as const] : [])));
    const paid = new Set([before.date, ...step.begun].slice(-t.catchUpDays));
    // Day by day, as if the island had been open all the time.
    for (const date of [before.date, ...step.begun]) {
      if (date !== before.date) g.today = emptyDay();
      g.clock = { ...step.clock, date };
      for (const { f, at } of facts) {
        const on = step.held || dateOf(at, tz) < before.date ? before.date : dateOf(at, tz);
        if (on === date || (date === step.clock.date && !step.begun.includes(on) && on !== before.date)) {
          // Read late: it counts for the day it was on, and what is older than the island is only remembered.
          const late = f.who in was.late;
          count(run, f, at, late ? dateOf(at, tz) : date, paid.has(date), late && at < before.born);
        }
      }
      if (date !== before.date) hand(run, people, tastes, true, false);
    }
    g.clock = step.clock;

    const { hours } = step;
    const got = hours * t.basketPerHour + (hours / 24) * Math.min(t.plantMost, plants) * t.plantCoins + g.rest;
    g.rest = got - Math.floor(got);
    earn(g, Math.floor(got));
    // Every third day the garden has a seed to spare.
    const seeds = plants > 0 && Math.floor(g.clock.age / 3) > Math.floor(before.age / 3) ? 1 : 0;
    if (seeds) g.finds.seed = (g.finds.seed ?? 0) + seeds;
    if (hours >= 6) news.push({ kind: 'basket', coins: Math.floor(got), seeds });
    for (const [spot, stage] of stages) {
      const p = g.ground[spot];
      const s = isPlanted(p) ? stageOf(plantOf(p.plant)!, g.clock.age - p.since) : 0;
      if (isPlanted(p) && s > stage) news.push({ kind: 'grown', spot, plant: p.plant, stage: s });
    }
    hand(run, people, tastes, false, false);
    begun = step.begun.length > 0;
  }
  for (const p of people) if (!unread.has(p.id)) delete g.late[p.id];
  for (const id of unread) g.late[id] ??= since;

  for (const p of people) {
    if (!p.housed || g.homes[p.id]) continue;
    g.homes[p.id] = newHome(g.clock.age, g.bonds[p.id]?.days ?? 0);
    if (!first) news.push({ kind: 'moved_in', who: p.id });
  }
  news.push(...liveOn(g, people, tastes, t, first));
  // After the houses: what somebody got meanwhile need not be given any more.
  const { free, done } = clearBoard(g, people, unread, t);
  for (const id of done) news.push({ kind: 'quest', id });
  fillBoard(g, people, tastes, t, first || begun ? undefined : free);
  fillShelf(g, t);
  g.seen = g.seen.slice(-MOST_SEEN);
  g.lines = Object.fromEntries(Object.entries(g.lines).slice(-MOST_LINES));
  g.news = [...g.news, ...news].slice(-MOST_NEWS);
  return { g, news };
}

// ── what the player does ────────────────────────────────────────────────

export type Action =
  | { do: 'learn'; id: string }
  | { do: 'make'; part: string; find: Find }
  | { do: 'buy_find'; find: Find }
  | { do: 'home'; slot: Slot; id: string | null; colour?: string }
  | { do: 'paint'; what: 'roof' | 'wall' | 'door'; colour: string | null }
  | { do: 'put'; spot: string; id: string | null; colour?: string }
  | { do: 'plant'; spot: string; plant: string }
  | { do: 'give'; who: string; id: string; colour?: string }
  | { do: 'claim'; quest: number }
  | { do: 'other'; quest: number }
  | { do: 'other_part'; id: string }
  | { do: 'land'; coins: number }
  | { do: 'seen' };
export type Code = 'ok' | 'no_coins' | 'no_finds' | 'not_known' | 'not_there' | 'not_done' | 'does_not_fit' | 'has_it' | 'tomorrow';
/** How they take a present. */
export type Reaction = 'loves' | 'likes' | 'smiles';

/** Requests and parts that can be put away for others in a day, together. */
const SWAPS = 2;

function putOf(g: Growth, id: string, colour: string | undefined): Put | null {
  if (!(id in g.owned)) return null;
  const [part, find] = id.split('~');
  return { part, ...(find ? { find: find as Find } : {}), ...(colour && PARTS.get(part)!.colours.includes(colour) ? { colour } : {}), since: g.clock.age, by: 'player' };
}

export function act(was: Growth, a: Action, people: readonly Person[], t: Tuning = TUNING): { g: Growth; code: Code; news: News[]; reaction?: Reaction } {
  const g = copyOf(was);
  const news: News[] = [];
  let reaction: Reaction | undefined;
  const say = (ids: number[]): void => ids.forEach((id) => news.push({ kind: 'quest', id }));
  const code = ((): Code => {
    switch (a.do) {
      case 'learn': {
        if (!g.shelf.includes(a.id)) return 'not_there';
        const [part, find] = a.id.split('~') as [string, Find | undefined];
        if (find) {
          const done = make(part, find);
          if (done !== 'ok') return done;
        } else {
          const price = priceOf(a.id, t);
          if (g.coins < price) return 'no_coins';
          g.coins -= price;
          own(g, a.id);
          say(countAct(g, { type: 'make' }));
        }
        g.shelf = g.shelf.filter((id) => id !== a.id);
        fillShelf(g, t);
        return 'ok';
      }
      case 'make': {
        const done = make(a.part, a.find);
        if (done === 'ok') {
          g.shelf = g.shelf.filter((id) => id !== madeId(a.part, a.find));
          fillShelf(g, t);
        }
        return done;
      }
      case 'buy_find':
        if (!FINDS.includes(a.find)) return 'not_known';
        if (g.coins < t.findPrice) return 'no_coins';
        g.coins -= t.findPrice;
        g.finds[a.find] = (g.finds[a.find] ?? 0) + 1;
        return 'ok';
      case 'home': {
        if (a.id === null) {
          delete g.you.slots[a.slot];
          return 'ok';
        }
        const put = putOf(g, a.id, a.colour);
        if (!put) return 'not_known';
        if (PARTS.get(put.part)!.slot !== a.slot) return 'does_not_fit';
        g.you.slots[a.slot] = put;
        return 'ok';
      }
      case 'paint':
        if (a.colour === null) delete g.you.paint[a.what];
        else {
          const tone = isHex(a.colour) && tonesFor('yourHouse', a.what, a.colour)[0];
          if (!tone) return 'does_not_fit';
          g.you.paint[a.what] = tone;
        }
        return 'ok';
      case 'put': {
        if (!spotsOf(g, t).includes(a.spot)) return 'not_there';
        if (a.id === null) {
          delete g.ground[a.spot];
          return 'ok';
        }
        const put = putOf(g, a.id, a.colour);
        if (!put) return 'not_known';
        if (!standsOnGround(put.part)) return 'does_not_fit';
        g.ground[a.spot] = put;
        return 'ok';
      }
      case 'plant':
        if (!spotsOf(g, t).includes(a.spot) || g.ground[a.spot]) return 'not_there';
        if (!canPlant(g, a.plant)) return 'not_known';
        if (g.coins < t.plantPrice) return 'no_coins';
        g.coins -= t.plantPrice;
        g.ground[a.spot] = { plant: a.plant, since: g.clock.age };
        say(countAct(g, { type: 'plant' }));
        return 'ok';
      case 'give': {
        const p = people.find((x) => x.id === a.who);
        const put = putOf(g, a.id, a.colour);
        if (!put) return 'not_known';
        if (!p?.housed || !g.homes[a.who]) return 'not_there';
        const home = g.homes[a.who];
        if ([...Object.values(home.slots), ...home.yard].some((q) => q.part === put.part && q.find === put.find)) return 'has_it';
        const slot = PARTS.get(put.part)!.slot;
        if (!slot && home.yard.length >= t.yard + 2) return 'does_not_fit';
        giveTo(g, a.who, put);
        const fit = fitOf(homeTaste(g, a.who, tasteOf(p.id, p)), put.part);
        const wished = g.board.some((q) => q?.type === 'wish' && q.who === a.who && q.part === put.part && q.find === put.find);
        reaction = wished || fit > 0.8 ? 'loves' : fit > 0.36 ? 'likes' : 'smiles';
        say(countAct(g, { type: 'give', who: a.who, part: put.part, find: put.find }));
        return 'ok';
      }
      case 'claim': {
        const i = g.board.findIndex((q) => q?.id === a.quest);
        const q = g.board[i];
        if (!q) return 'not_there';
        if (!isDone(q)) return 'not_done';
        earn(g, q.coins);
        if (q.gives.find) g.finds[q.gives.find] = (g.finds[q.gives.find] ?? 0) + (q.gives.finds ?? 1);
        if (q.gives.trophy && own(g, q.gives.trophy)) {
          const [part, find] = q.gives.trophy.split('~');
          news.push({ kind: 'part', part, ...(find ? { find: find as Find } : {}), why: 'quest' });
        }
        g.quests.done += 1;
        if (i === 2) g.quests.long += 1;
        g.board[i] = null;
        return 'ok';
      }
      case 'other': {
        const i = g.board.findIndex((q) => q?.id === a.quest);
        const q = g.board[i];
        if (!q) return 'not_there';
        // What is done is only waiting to be handed in.
        if (isDone(q)) return 'has_it';
        if (g.today.swaps >= SWAPS) return 'tomorrow';
        g.today.swaps += 1;
        if (i === NEW && q.kind) g.quests.tried.push(q.kind);
        g.board[i] = null;
        fillBoard(g, people, tastesOf(people), t, [i], q);
        return 'ok';
      }
      case 'other_part':
        if (!g.shelf.includes(a.id)) return 'not_there';
        if (g.today.swaps >= SWAPS) return 'tomorrow';
        g.today.swaps += 1;
        g.shelf = g.shelf.filter((id) => id !== a.id);
        fillShelf(g, t, a.id);
        return 'ok';
      case 'land': {
        // More than is missing is not taken; one stage at a time.
        const coins = Math.min(Math.floor(a.coins), landLeft(g, t));
        if (!(coins > 0)) return 'not_there';
        if (g.coins < coins) return 'no_coins';
        const left = landLeft(g, t) - coins;
        g.coins -= coins;
        g.paid += coins;
        if (left > 0) return 'ok';
        g.paid = 0;
        g.stage += 1;
        const land = landAt(g.lands).id;
        news.push({ kind: 'land', land, stage: g.stage });
        if (g.stage < LAND_STAGES) return 'ok';
        for (const part of LAND_PARTS.get(land) ?? []) if (own(g, part)) news.push({ kind: 'part', part, why: 'land' });
        g.lands += 1;
        g.stage = 0;
        return 'ok';
      }
      case 'seen':
        g.news = [];
        return 'ok';
    }
  })();
  if (code !== 'ok') return { g: was, code, news: [] };
  if (a.do !== 'seen') g.news = [...g.news, ...news].slice(-MOST_NEWS);
  return { g, code, news, ...(reaction ? { reaction } : {}) };

  function make(part: string, find: Find): Code {
    const id = madeId(part, find);
    if (!(part in g.owned) || !PARTS.get(part)?.hard || !FINDS.includes(find)) return 'not_known';
    if (id in g.owned) return 'has_it';
    if ((g.finds[find] ?? 0) < t.makeFinds) return 'no_finds';
    if (g.coins < t.makeCoins) return 'no_coins';
    g.finds[find] = g.finds[find]! - t.makeFinds;
    g.coins -= t.makeCoins;
    own(g, id);
    say(countAct(g, { type: 'make' }));
    return 'ok';
  }
}

// ── what comes next ─────────────────────────────────────────────────────

export type Next =
  | { kind: 'quest'; quest: Quest; done: boolean }
  | { kind: 'learn'; id: string; price: number; short: number }
  | { kind: 'make'; part: string; find: Find }
  | { kind: 'land'; land: string; stage: number; price: number; left: number }
  | { kind: 'did'; part: string; of: keyof typeof FIND_OF; left: number }
  | { kind: 'age'; part: string; days: number }
  | { kind: 'grows'; spot: string; plant: string; days: number }
  | { kind: 'plant'; plant: string; price: number };

/** Everything somebody could look forward to now, for the screens and the simulation. Never empty while a companion is here. */
export function nextThings(g: Growth, t: Tuning = TUNING): Next[] {
  const short = (p: number): number => Math.max(0, p - g.coins);
  const spots = spotsOf(g, t);
  const makes = FINDS.filter((f) => (g.finds[f] ?? 0) >= t.makeFinds).flatMap((find) => {
    const part = Object.keys(g.owned).find((id) => PARTS.get(id)?.hard && !(madeId(id, find) in g.owned));
    return part ? [{ kind: 'make' as const, part, find }] : [];
  });
  return [
    ...g.board.flatMap((q) => (q ? [{ kind: 'quest' as const, quest: q, done: isDone(q) }] : [])),
    ...g.shelf.map((id) => ({ kind: 'learn' as const, id, price: priceOf(id, t), short: short(priceOf(id, t)) })),
    ...makes,
    { kind: 'land', land: landAt(g.lands).id, stage: g.stage, price: landPrice(g, t), left: landLeft(g, t) },
    // Only for what this player does anyway: nobody is told to buy a game.
    ...DID_PARTS.filter((p) => !(p.id in g.owned) && (g.did[p.kind] ?? 0) > 0).map((p) => ({ kind: 'did' as const, part: p.id, of: p.kind, left: p.times - (g.did[p.kind] ?? 0) })),
    ...AGE_PARTS.filter((p) => !(p.id in g.owned)).slice(0, 1).map((p) => ({ kind: 'age' as const, part: p.id, days: p.day - g.clock.age })),
    ...Object.entries(g.ground).flatMap(([spot, p]) => {
      const next = isPlanted(p) ? plantOf(p.plant)!.stages.find((s) => s.day > g.clock.age - p.since) : undefined;
      return isPlanted(p) && next ? [{ kind: 'grows' as const, spot, plant: p.plant, days: next.day - (g.clock.age - p.since) }] : [];
    }),
    ...(spots.some((s) => !g.ground[s]) ? PLANTS.filter((p) => canPlant(g, p.id)).map((p) => ({ kind: 'plant' as const, plant: p.id, price: t.plantPrice })) : []),
  ];
}
