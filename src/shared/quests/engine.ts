/**
 * From what the app saw to the book (T904). Pure. It may be asked with the same facts as often as one likes, in any pieces: a quest is
 * finished once, a day has the points it has, and what has several parts is remembered in the book (`counts`) by what it was, not as a
 * number that grows. So a crash in between, a second look and a second computer never count anything twice.
 */
import { dateOf, DAY, MOST_MINUTES } from '../grow';
import { daysHere, doAllInBook, doInBook, isFinished, isId, levelOf, pointsWith, TALK_A_DAY, type Book, type GameAction } from '../islandAccount';
import { MAX_COMPANION_SLOTS } from '../characterSchema';
import { questDef, QUESTS, titleNeeds, TITLES, type TitleDef } from './defs';
import type { Facts, Proven, Sit } from './facts';
import { offsetAt, type Local } from './local';

const MIN = 60_000;
/** Rows are written a moment after the thing itself, a game's after its recap. */
const SLACK = 2 * MIN;
const AGAIN_WITHIN = 15 * MIN;
const LINES = 3;
/** Of a day's points, for lines typed. */
const MOST_FOR_LINES = 10;
/** The book keeps 1000 counts; the rest is for others. */
const MOST_MARKS = 900;
const WORLDS = { world: 'minecraft.world', farm: 'stardew.farm', wild: 'dst.wild' } as const;
const isWorld = (k: Sit['kind']): k is keyof typeof WORLDS => k in WORLDS;

export interface Island {
  /** `created`: 0 when that is not known. `given`: has something at home that the player put there. */
  people: readonly { id: string; own: boolean; created: number; housed: boolean; given: boolean }[];
  /** The player's own figure was saved once. */
  look: boolean;
  /** Ideas of the day done so far (grow's board). */
  ideas: number;
}
export interface Input {
  facts: Facts;
  /** null: not known right now. */
  island: Island | null;
  /** What a running game just told. */
  live?: readonly Proven[];
  now: number;
}
export interface Finished {
  quest: string;
  who: string[];
}
export interface Solved {
  book: Book;
  local: Local;
  /** Finished now, oldest first. */
  done: Finished[];
  titles: string[];
}

/** From when on something counts for this quest: 0, or when it was opened again. null: it is finished. */
function openSince(b: Book, id: string): number | null {
  const q = Object.hasOwn(b.quests, id) ? b.quests[id] : undefined;
  return !q ? 0 : isFinished(b, id) ? null : q.last;
}
const byStart = (list: readonly Sit[]): Sit[] => list.slice().sort((a, b) => a.from - b.from || a.at - b.at || (a.who < b.who ? -1 : 1));

/** Each with those that had begun before it and were still going on. */
function* running(sorted: readonly Sit[]): Generator<[Sit, readonly Sit[]]> {
  let on: Sit[] = [];
  for (const s of sorted) {
    on = on.filter((o) => o.at > s.from);
    yield [s, on];
    on.push(s);
  }
}
/** Times at which so many of them were at it at once, for at least so long. */
function atOnce(list: readonly Sit[], n: number, least: number): Omit<Proven, 'id'>[] {
  const out: Omit<Proven, 'id'>[] = [];
  for (const [s, on] of running(byStart(list))) {
    const ends = new Map<string, number>();
    for (const o of on) if (o.who !== s.who) ends.set(o.who, Math.max(ends.get(o.who) ?? 0, o.at));
    const others = [...ends].sort((a, b) => b[1] - a[1]);
    if (others.length < n - 1) continue;
    const at = Math.min(s.at, others[n - 2][1]);
    if (at - s.from >= least) out.push({ who: [s.who, ...others.filter(([, end]) => end >= at).map(([who]) => who)], from: s.from, at });
  }
  return out;
}

/** What one sitting proves for itself. */
function ofOne(s: Sit): string[] {
  const c = s.chess, d = s.draw, f = s.four, b = s.fleet, out: string[] = [];
  if (s.kind === 'call') return s.counts ? ['first.call'] : [];
  if (isWorld(s.kind)) return s.counts ? ['first.play', WORLDS[s.kind]] : [];
  if (s.kind === 'watch') return [...(s.counts ? ['first.backseat', ...(s.video ? ['backseat.not_a_game'] : [])] : []), ...(s.clip ? ['backseat.moment'] : [])];
  if (s.counts || d?.done) out.push('first.play');
  if (c) {
    if (s.counts) out.push('chess.end');
    if (s.counts && c.drawn) out.push('chess.nobody');
    if (c.castled && s.counts) out.push('chess.castle');
    if (c.promoted) out.push('chess.queen');
    if (c.finished && c.won) {
      out.push('chess.win');
      if (c.black) out.push('chess.black');
      if (c.queenLost) out.push('chess.without_queen');
      if (c.elo >= 2000) out.push('star.giant');
    }
  }
  if (d) {
    if (d.fast) out.push('draw.fast');
    if (d.line) out.push('draw.one_line');
    if (d.shown.includes('0')) out.push('draw.riddle');
    if (d.done) out.push('draw.end', ...(d.won ? ['draw.win'] : []), ...(d.shown && d.guess && /^1+$/.test(d.shown + d.guess) ? ['draw.all'] : []));
  }
  if (f?.over) {
    out.push('four.end');
    if (f.full) out.push('four.full_board');
    if (f.won) {
      out.push('four.win');
      if (f.slanted) out.push('four.slanted');
      if (f.stopped) out.push('four.stop_three');
      if (f.discs <= 6) out.push('four.six_discs');
      if (f.five) out.push('star.five');
    }
  }
  // Single deeds in a battle that was given up count too, when it was long enough to count at all.
  if (b && s.counts) {
    if (b.over) out.push('fleet.end');
    if (b.first) out.push('fleet.first_shot');
    if (b.three) out.push('fleet.three_hits');
    if (b.smallest) out.push('fleet.smallest_first');
    if (b.last) out.push('fleet.last_boats');
    if (b.won) {
      out.push('fleet.win');
      if (b.ships === 1) out.push('fleet.one_left');
      if (b.ships === 5) out.push('fleet.none_lost');
      if (b.unhit) out.push('star.unhit');
    }
  }
  return out;
}

interface Look {
  proven: Proven[];
  marks: Record<string, number>;
  draw: Local['draw'];
  four: Local['four'];
}
function look(b: Book, l: Local, { facts, island, now }: Input, date: (ms: number) => string): Look {
  const { sits, typed } = facts;
  const proven: Proven[] = [];
  const say = (id: string, who: readonly string[], from: number, at: number): void => void proven.push({ id, who: [...who], from, at });
  const pick = (...kinds: Sit['kind'][]): Sit[] => sits.filter((s) => s.counts && kinds.includes(s.kind));
  for (const s of sits) for (const id of ofOne(s)) say(id, [s.who], s.from, s.at);

  // Several at once.
  const calls = atOnce(sits.filter((s) => s.kind === 'call'), 2, 2 * MIN);
  const worlds = (['world', 'farm', 'wild'] as const).flatMap((k) => atOnce(pick(k), 2, 5 * MIN));
  for (const p of calls) say('company.call', p.who, p.from, p.at);
  for (const p of worlds) say('company.world', p.who, p.from, p.at);
  for (const p of atOnce(pick('watch'), 2, 5 * MIN)) say('company.backseat', p.who, p.from, p.at);
  for (const k of ['world', 'farm', 'wild'] as const) for (const p of atOnce(pick(k), MAX_COMPANION_SLOTS, 5 * MIN)) say('company.full_party', p.who, p.from, p.at);
  for (const [s, on] of running(byStart(pick('call', 'watch')))) {
    for (const o of on) if (o.who === s.who && o.kind !== s.kind && Math.min(o.at, s.at) - s.from >= 5 * MIN) say('backseat.talking', [s.who], s.from, Math.min(o.at, s.at));
  }

  // One after the other, with the same companion.
  const lost = new Map<string, Sit>(), lostFour = new Map<string, Sit>(), seen = new Map<string, Sit>();
  for (const s of byStart(sits)) {
    if (s.chess) {
      const was = lost.get(s.who);
      if (was && s.chess.moves > 0 && s.from - was.at <= AGAIN_WITHIN) say('chess.again', [s.who], s.from, s.at);
      if (s.counts && s.chess.won === false) lost.set(s.who, s);
      else lost.delete(s.who);
    }
    // A round that was left is as if it had never been.
    if (s.four && s.four.left !== 'abandoned') {
      const was = lostFour.get(s.who);
      if (was && s.four.won && s.from - was.at <= AGAIN_WITHIN) say('four.revenge', [s.who], was.from, s.at);
      if (s.four.won === false) lostFour.set(s.who, s);
      else lostFour.delete(s.who);
    }
    if (s.kind === 'watch' && s.counts) seen.set(s.who, s);
    else if (s.kind !== 'call' && s.counts) {
      const was = seen.get(s.who);
      if (was && s.from >= was.at - SLACK && date(was.at) === date(s.at)) say('backseat.then_play', [s.who], was.from, s.at);
    }
  }

  // Lines typed. Only those after it was opened again.
  const third = (t: Facts['typed'][number], since: number): number[] => t.times.filter((x) => x >= since).sort((x, y) => x - y).slice(0, LINES);
  const write = openSince(b, 'first.write'), three = openSince(b, 'company.three_a_day');
  if (write !== null) for (const t of typed) {
    const x = third(t, write);
    if (x.length === LINES) say('first.write', [t.who], x[0], x[LINES - 1]);
  }
  if (three !== null) {
    const days = new Map<string, Map<string, [from: number, at: number]>>();
    const add = (day: string, who: string, from: number, at: number): void => {
      const d = days.get(day) ?? new Map<string, [number, number]>();
      const was = d.get(who);
      if (!was || at < was[1]) d.set(who, [from, at]);
      days.set(day, d);
    };
    for (const t of typed) {
      const x = third(t, three);
      if (x.length === LINES) add(t.date, t.who, x[0], x[LINES - 1]);
    }
    for (const s of pick('call')) if (s.from >= three) add(date(s.at), s.who, s.from, s.at);
    for (const d of days.values()) {
      const x = [...d].sort((p, q) => p[1][1] - q[1][1]).slice(0, 3);
      if (x.length === 3) say('company.three_a_day', x.map(([who]) => who), Math.min(...x.map(([, [from]]) => from)), x[2][1][1]);
    }
  }

  // What has several parts. A mark is the minute it happened last: a look at the same rows again finds it already there.
  const marks: Record<string, number> = {};
  let room = MOST_MARKS - Object.keys(b.counts).length;
  const markOf = (key: string): number => marks[key] ?? (Object.hasOwn(b.counts, key) ? b.counts[key] : 0);
  const mark = (key: string, at: number): void => {
    const to = Math.floor(at / MIN);
    if (to <= markOf(key) || !isId(key) || (!markOf(key) && room-- <= 0)) return;
    marks[key] = to;
  };
  for (const p of [...calls, ...worlds].sort((x, y) => x.at - y.at)) {
    for (const other of p.who.slice(1)) {
      const key = `met:${[p.who[0], other].sort().join(':')}`;
      if (!markOf(key)) say('company.met', [p.who[0], other], p.from, p.at);
      mark(key, p.at);
    }
  }
  for (const s of sits.slice().sort((x, y) => x.at - y.at)) {
    if (!s.counts || s.kind === 'call') continue;
    mark(`with:${s.who}`, s.at);
    if (s.kind !== 'watch' || !s.game) continue;
    const key = `game:${s.who}:${s.game}`, was = markOf(key);
    if (!was) say('backseat.new_game', [s.who], s.from, s.at);
    else if (was * MIN < s.from && date(was * MIN) !== date(s.from)) say('backseat.come_back', [s.who], s.from, s.at);
    mark(key, s.at);
  }
  /** The last parts of each kind since it was opened, when there are enough of them. */
  const enough = (id: string, prefix: string, whole: (key: string) => string): void => {
    const since = openSince(b, id), need = questDef(id)!.of!;
    if (since === null) return;
    const parts = new Map<string, { at: number; who: Set<string> }>();
    for (const key of new Set([...Object.keys(b.counts), ...Object.keys(marks)])) {
      const at = markOf(key) * MIN;
      if (!key.startsWith(prefix) || at < since) continue;
      const part = parts.get(whole(key)) ?? { at: 0, who: new Set<string>() };
      part.at = Math.max(part.at, at);
      part.who.add(key.split(':')[1]);
      parts.set(whole(key), part);
    }
    if (parts.size < need) return;
    const at = Math.max(...[...parts.values()].map((p) => p.at));
    say(id, [...new Set([...parts.values()].flatMap((p) => [...p.who]))].slice(0, 20), at, at);
  };
  enough('company.five_people', 'with:', (key) => key);
  enough('backseat.ten_games', 'game:', (key) => key.split(':')[2]);
  for (const who of new Set(sits.map((s) => s.who))) enough('backseat.three_games', `game:${who}:`, (key) => key);

  // Draw!, turn by turn over all games.
  // The clock may have been far ahead once. What it wrote down for later is not from now, and nothing waits for that time.
  const draw: Local['draw'] = { ...l.draw, last: Math.min(l.draw.last, now) };
  for (const s of sits.filter((x) => x.draw && x.at > draw.last && x.at <= now + SLACK).sort((x, y) => x.at - y.at)) {
    draw.last = s.at;
    for (const [id, turns] of [['guess3', s.draw!.guess], ['shown3', s.draw!.shown]] as const) {
      const since = openSince(b, `draw.${id}`);
      if (since === null) continue;
      if (since > draw[id].since) draw[id] = { n: 0, since };
      if (s.from < since) continue;
      draw[id] = { ...draw[id], n: draw[id].n + turns.replace(/[^1]/g, '').length };
      if (draw[id].n >= questDef(`draw.${id}`)!.of!) say(`draw.${id}`, [s.who], s.from, s.at);
    }
    for (const turn of s.draw!.guess) {
      draw.run = turn === '1' ? draw.run + 1 : 0;
      if (draw.run >= 10) say('star.ten_in_a_row', [s.who], s.from, s.at);
    }
  }

  // Two rounds won one after the other may lie days apart, and only the last days are read again. With whom does not matter, as above.
  const four: Local['four'] = l.four.last > now + SLACK ? { last: now, won: 0 } : { ...l.four };
  for (const s of sits.filter((x) => x.four && x.four.left !== 'abandoned' && x.at > four.last && x.at <= now + SLACK).sort((x, y) => x.at - y.at)) {
    if (s.four!.won && four.won) say('four.twice', [s.who], four.won, s.at);
    [four.last, four.won] = [s.at, s.four!.won ? s.from : 0];
  }

  // What stands on the island. It says nothing about when, so it only counts the first time; after that the thing itself is told (`live`).
  if (island) {
    const settled = (created: number): number => Math.min(now, Math.max(created, b.card.since));
    for (const p of island.people) {
      if (p.own) say('first.companion', [p.id], p.created, p.created || now);
      if (p.housed) say('first.house', [p.id], settled(p.created), settled(p.created));
      if (p.given && openSince(b, 'first.give') === 0) say('first.give', [p.id], now, now);
    }
    const again = openSince(b, 'first.look');
    if (again === 0 ? island.look : again !== null && b.card.look.is && b.card.look.at > again) say('first.look', [], now, now);
  }
  return { proven, marks, draw, four };
}

/** Points of each day with each companion: a minute together is one, however many things they did at once; then the lines typed. */
export function dayPoints({ sits, typed }: Facts, offset: (ms: number) => number): { who: string; day: string; points: number }[] {
  const minutes = new Map<string, number>();
  const add = (who: string, from: number, to: number): void => {
    for (let t = from; t < to; ) {
      const midnight = (Math.floor((t + offset(t) * MIN) / DAY) + 1) * DAY;
      const end = Math.max(t + MIN, Math.min(to, midnight - offset(midnight - offset(t) * MIN) * MIN));
      const key = `${who} ${dateOf(t, offset(t))}`;
      minutes.set(key, (minutes.get(key) ?? 0) + (Math.min(to, end) - t) / MIN);
      t = end;
    }
  };
  for (const who of new Set(sits.map((s) => s.who))) {
    let from = 0, to = 0;
    for (const s of byStart(sits.filter((x) => x.who === who && x.counts))) {
      // A game left open over night is not a night together.
      const end = Math.min(s.at, s.from + MOST_MINUTES * MIN);
      if (s.from > to) {
        add(who, from, to);
        [from, to] = [s.from, end];
      } else to = Math.max(to, end);
    }
    add(who, from, to);
  }
  for (const t of typed) if (t.times.length >= LINES) {
    const key = `${t.who} ${t.date}`;
    minutes.set(key, (minutes.get(key) ?? 0) + Math.min(MOST_FOR_LINES, t.times.length));
  }
  return [...minutes].map(([key, n]) => {
    const [who, day] = key.split(' ');
    return { who, day, points: Math.min(TALK_A_DAY, Math.floor(n + 1e-6)) };
  });
}

const everDone = (b: Book, id: string): boolean => Object.hasOwn(b.quests, id) && b.quests[id].done > 0;
/** How far a title is, and what it takes. */
export function titleProgress(b: Book, t: TitleDef): { have: number; of: number } {
  const r = t.rule;
  if ('chapter' in r) return { have: QUESTS.filter((q) => q.chapter === r.chapter && everDone(b, q.id)).length, of: r.least };
  if ('days' in r) return { have: daysHere(b), of: r.days };
  if ('ideas' in r) return { have: b.counts.ideas ?? 0, of: r.ideas };
  if ('firsts' in r) return { have: r.firsts.filter((c) => everDone(b, QUESTS.find((q) => q.chapter === c)!.id)).length, of: r.firsts.length };
  if ('golds' in r) {
    const golds = TITLES.filter((x) => x.rank === 'gold');
    return { have: golds.filter((x) => x.id in b.titles).length, of: golds.length };
  }
  if ('level' in r) {
    const who = new Set([...Object.keys(b.talk), ...Object.keys(b.today), ...Object.values(b.quests).flatMap((q) => Object.keys(q.who))]);
    const levels = [...who].map((id) => levelOf(pointsWith(b, id)).level);
    // With one it is their level that goes up, with several how many have it.
    return r.with === 1 ? { have: Math.max(0, ...levels), of: r.level } : { have: levels.filter((n) => n >= r.level).length, of: r.with };
  }
  return { have: t.id in b.titles ? 1 : 0, of: 1 };
}

export function solve(was: Book, local: Local, input: Input): Solved {
  const { now } = input;
  const offset = (ms: number): number => offsetAt(local.zones, ms);
  const date = (ms: number): string => dateOf(ms, offset(ms));
  let book = was;
  const act = (a: GameAction): boolean => {
    const r = doInBook(book, a, now);
    book = r.book;
    return r.code === 'ok';
  };
  const done: Finished[] = [], titles: string[] = [];
  const { proven, marks, draw, four } = look(was, local, input, date);
  const earn = (id: string): void => {
    if (act({ do: 'title', title: id })) titles.push(id);
  };
  const finish = (id: string, who: readonly string[], from: number, at: number): void => {
    const q = questDef(id);
    if (!q || q.needs) return;
    const since = openSince(book, id);
    // That somebody was made long ago is no day together.
    const day = date(q.proof === 'island' ? now : Math.min(at, now));
    const people = who.filter(isId).slice(0, 20);
    if (since === null) {
      const end = book.quests[id].last;
      // It was finished in the middle of this: they were there as well.
      if (people.length && from - SLACK <= end && end <= at + SLACK) act({ do: 'also', quest: id, who: people, points: q.points });
    } else if (from >= since && act({ do: 'finish', quest: id, who: people, points: q.points, day, at: Math.max(1, Math.min(at, now)) })) {
      done.push({ quest: id, who: people });
    }
  };
  for (const p of [...proven, ...(input.live ?? [])].sort((a, b) => a.at - b.at)) {
    const star = p.id.startsWith('star.') ? TITLES.find((t) => 'deed' in t.rule && t.rule.deed === p.id && !t.rule.needs) : undefined;
    if (star) earn(star.id);
    else finish(p.id, p.who, p.from, p.at);
  }
  const today = date(now), many: GameAction[] = [];
  for (const p of dayPoints(input.facts, offset)) if (p.day <= today) many.push(p.points ? { do: 'past', ...p } : { do: 'here', day: p.day });
  for (const [what, to] of Object.entries(marks)) many.push({ do: 'count', what, to });
  if (input.island && input.island.ideas > 0) many.push({ do: 'count', what: 'ideas', to: Math.floor(input.island.ideas) });
  book = doAllInBook(book, many, now);
  for (const q of QUESTS) if (q.chapter === 'days' && daysHere(book) >= q.of!) finish(q.id, [], now, now);
  // In their order: the last one asks for all of a rank.
  for (const t of TITLES) {
    if ('deed' in t.rule || t.id in book.titles || titleNeeds(t)) continue;
    const { have, of } = titleProgress(book, t);
    if (have >= of) earn(t.id);
  }
  return { book, local: { ...local, draw, four }, done, titles };
}
