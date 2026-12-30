/**
 * How the companions' day on the island is chosen (T845). Pure: the same day record and the same note give the same day, on any side, now
 * and when looked back at. No dice are stored.
 *
 * It is planned in the order things begin, and every choice only knows what was there when it began: who runs around then, what was seen by
 * then, who lived there by then. So nothing that happens later changes what somebody is doing right now, or did before.
 *
 *   1. Scenes for two and more come first and are set when the day begins.
 *   2. Then everybody alone, in stretches of 9 to 20 minutes, round the others.
 *   3. Of the shuffled list the first that keeps the rules wins (`pick`); when nothing does, rules are dropped one by one, and at last the
 *      one seen longest ago comes again.
 *
 * A day of the island goes from five in the morning to the next, so nothing special happens at midnight.
 */
import { ACT_PLACES, actById, ACTS, DRAWN_PLACES, isDrawn, SLEEP, type Act, type ActPlace, type DayPart, type TownChoice } from './townActs';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** Minutes of the clock on the wall, counted on after midnight: 25:00 is one in the morning. */
const DAWN = 5 * 60;
const NEXT_DAWN = DAWN + 24 * 60;
/** Before the same activity is seen on the same companion again. */
const REST_DAYS = 8;
/** Minutes a scene for several takes at most. */
const SCENE_MOST = 16;
/** Before the same picture (place, pose, thing) is seen on the same companion again. */
const PICTURE_DAYS = 30;
/** Without a note: the list is dealt into so many hands by id, and each day uses one. */
const HANDS = 3;
/** Late at night only what is quiet. */
const LATE = 23 * 60;
const LOUD: ReadonlySet<string> = new Set(['fire_songs', 'radio']);
/** Somebody who was up all night sleeps from eight, when the others are up, and somebody who lives alone from five. */
const WATCH_ENDS = 8 * 60;
const SLEEPS_IN = 10 * 60 + 30;

// ── the record of a day ─────────────────────────────────────────────────

export interface Traits {
  /** Tastes of shared/grow, and calm or lively. */
  likes: readonly string[];
  kind: 'person' | 'animal' | 'robot' | 'ghost';
  /** false: a painted figure, or a body without arms. */
  arms: boolean;
}
export interface DayPerson extends Traits {
  id: string;
  housed: boolean;
  /** Came or left in the middle of this day. */
  came?: number;
  left?: number;
}
/** Something that is really there: `need` as in the list. */
export interface DayFact {
  need: string;
  /** Only for this companion. */
  who?: string;
  /** In words, and on which spot of the ground. */
  name?: string;
  spot?: string;
  /** Not long ago: looked at more often. */
  fresh?: boolean;
  /** Since when and until when, inside this day. */
  from?: number;
  to?: number;
}
/** Everything a day is made from, besides the note. In the order they moved in; whoever comes later goes to the end. */
export interface TownDay {
  date: string;
  people: DayPerson[];
  facts: DayFact[];
}
/** One thing that was seen: number of the activity, place in ACT_PLACES, thing in its list, minutes since 1970. */
export type Seen = readonly [act: number, place: number, thing: number, minute: number];
/** By companion, oldest first. null instead: nothing can be kept. */
export type SeenNote = ReadonlyMap<string, readonly Seen[]>;

/** One stretch of a plan in numbers, minutes of the day: `n` of the activity (0: asleep), who is in it by their place in TownDay.people. */
export type PlanRow = readonly [act: number, version: number, from: number, until: number, group: readonly number[], name?: string, spot?: string];
/** As far as a day was worked out. It stays like this whatever is learned later: what somebody did does not change any more. */
export interface KeptPlan {
  date: string;
  /** Whom the numbers mean. */
  ids: string[];
  scenes: PlanRow[];
  /** By person, oldest first. */
  done: PlanRow[][];
  /** The day is over, and only what several did together is left of it. */
  over?: true;
}

// ── the clock ───────────────────────────────────────────────────────────

const two = (n: number): string => String(n).padStart(2, '0');
/** The day of the island `now` belongs to. */
export function islandDate(now: number): string {
  const d = new Date(now);
  if (d.getHours() * 60 + d.getMinutes() < DAWN) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
interface Clock {
  /** The moment that minute of this day begins. Never goes back: an hour that is left out in spring takes no time. */
  ms(minute: number): number;
  minute(ms: number): number;
  /** Days since 1970, for counting. */
  number: number;
}
function clockOf(date: string): Clock {
  const [y, m, d] = date.split('-').map(Number);
  const raw = (min: number): Date => new Date(y, m - 1, d, 0, min);
  const base = raw(0).getTime();
  const wall = (t: Date): number => t.getHours() * 60 + t.getMinutes();
  // 25 hours of winter time, 23 of summer time, or a day like any other.
  const even = raw(NEXT_DAWN).getTime() - base === NEXT_DAWN * MIN && wall(raw(0)) === 0;
  const ms = (min: number): number => {
    if (even) return base + min * MIN;
    let k = min;
    while (k < min + 180 && wall(raw(k)) !== k % 1440) k++;
    return raw(k).getTime();
  };
  const minute = (t: number): number => {
    if (even) return Math.floor((t - base) / MIN);
    const at = new Date(t);
    // The hour that comes twice in autumn: the second time it is still the last minute of the first.
    let m = wall(at) + (at.getDate() === d ? 0 : 1440);
    while (ms(m) > t) m--;
    while (ms(m + 1) <= t) m++;
    return m;
  };
  return { ms, minute, number: Math.round(Date.UTC(y, m - 1, d) / DAY) };
}
/** When that day of the island begins. */
export const dawnOf = (date: string): number => clockOf(date).ms(DAWN);
const partOf = (minute: number): DayPart => {
  const m = minute % 1440;
  return m < DAWN ? 'night' : m < 660 ? 'morning' : m < 1050 ? 'day' : m < 1260 ? 'evening' : 'night';
};

// ── the same numbers for the same words ─────────────────────────────────

export function hashOf(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  return (h ^ (h >>> 15)) >>> 0;
}
const mix = (a: number, b: number): number => {
  let h = Math.imul(a ^ b, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  return ((h ^ (h >>> 14)) >>> 0) / 4294967296 + 1e-10;
};
const unit = (s: string): number => (hashOf(s) + 0.5) / 4294967296;

// ── the list, prepared ──────────────────────────────────────────────────

interface Version { i: number; place: ActPlace; hash: number; picture: number }
interface Choosable { act: Act; hash: number; pose: string; versions: Version[] }
const pictures = new Map<string, number>();
const pictureOf = (key: string): number => {
  let n = pictures.get(key);
  if (n === undefined) pictures.set(key, (n = pictures.size));
  return n;
};
const prepare = (a: Act): Choosable => ({
  act: a, hash: hashOf(a.id), pose: a.poses[0],
  versions: a.versions.map((v, i) => ({ i, place: v.place, hash: hashOf(v.place + v.thing), picture: pictureOf(`${v.place}|${a.poses[0]}|${v.thing || a.id}`) })),
});
const ALL = ACTS.map(prepare);
const BY_NUMBER = new Map(ALL.map((c) => [c.act.n, c]));
const BY_NAME = new Map(ALL.map((c) => [c.act.id, c]));
/** What this version of the app can draw. */
export const BUILT: readonly Choosable[] = ALL.filter((c) => isDrawn(c.act));
const PLACE_NUMBER = new Map(ACT_PLACES.map((p, i) => [p.id, i]));

/** One line of the note for what somebody does. */
export function seenOf(c: TownChoice, now: number): Seen | null {
  const a = c.act === SLEEP.id ? undefined : actById(c.act);
  const v = a?.versions[c.version];
  if (!a || !v) return null;
  return [a.n, PLACE_NUMBER.get(v.place) ?? 0, c.version % (a.versions.length / a.places.length), Math.floor(now / MIN)];
}
const MOST_NUMBER = Math.max(...ACTS.map((a) => a.n));

/** What this body can do: never something it has no arms, no fur or no stomach for. */
export function canDo(a: Act, p: Traits): boolean {
  if (a.painted === 'no' && !p.arms) return false;
  if (a.only.length && !a.only.includes(p.kind)) return false;
  return !a.notFor.includes(p.kind) && !(p.kind === 'ghost' && a.notFor.includes('robot'));
}

// ── bedtime ─────────────────────────────────────────────────────────────

const bedOf = (id: string): number => 22 * 60 + Math.floor(unit(`bed ${id}`) * 7) * 30;
const upOf = (id: string): number => 390 + Math.floor(unit(`up ${id}`) * 4) * 30;
/**
 * Who stays up in the night of this day: always one, and at least a third, each in turn. The same whether somebody looks or not, so nobody
 * wakes up because the window opens.
 */
function watchers(ids: readonly string[], day: number): Set<string> {
  const row = [...ids].sort((a, b) => hashOf(`watch ${a}`) - hashOf(`watch ${b}`) || (a < b ? -1 : 1));
  const k = Math.ceil(row.length / 3);
  return new Set(Array.from({ length: k }, (_, i) => row[(day * k + i) % row.length]));
}
/** From when until when each of them is up, in minutes. Whoever moves in stays up their first night. */
function awake(day: TownDay, clock: Clock): [number, number][][] {
  const here = day.people.filter((p) => p.came === undefined).map((p) => p.id);
  const [last, tonight] = [watchers(here, clock.number - 1), watchers(here, clock.number)];
  const alone = here.length < 2;
  return day.people.map((p) =>
    p.came !== undefined ? [[clock.minute(p.came), NEXT_DAWN]]
    : last.has(p.id) ? [...(alone ? [] : [[DAWN, WATCH_ENDS] as [number, number]]), [alone ? WATCH_ENDS : SLEEPS_IN, tonight.has(p.id) ? NEXT_DAWN : bedOf(p.id)]]
    : [[upOf(p.id), tonight.has(p.id) ? NEXT_DAWN : bedOf(p.id)]],
  );
}
/** Somebody left who would have stayed up: the next ones do it, if they are not in bed yet. */
function takeOver(day: TownDay, clock: Clock, spans: [number, number][][]): void {
  const all = day.people.map((p, i) => ({ p, span: spans[i][spans[i].length - 1], left: p.left === undefined ? Infinity : clock.minute(p.left) }));
  // One after the other, so whoever took over the first time still does after the second.
  for (const { left: at } of all.filter((x) => x.left < Infinity).sort((a, b) => a.left - b.left)) {
    const here = all.filter((x) => x.left > at);
    const missing = Math.ceil(here.length / 3) - here.filter((x) => x.span[1] === NEXT_DAWN).length;
    here
      .filter((x) => x.span[1] < NEXT_DAWN && x.span[1] > at)
      .sort((a, b) => hashOf(`watch ${a.p.id}`) - hashOf(`watch ${b.p.id}`))
      .slice(0, Math.max(0, missing))
      .forEach((x) => (x.span[1] = NEXT_DAWN));
  }
}

// ── what was seen ───────────────────────────────────────────────────────

const NEVER = -10_000;
/** The note, read up to a moment. Days count from the day that is planned: 0 is today. */
class Memory {
  private readonly acts: Int16Array[];
  private readonly pics: Int16Array[];
  /** On how many of them each was seen today or yesterday. */
  private readonly lately = new Uint8Array(MOST_NUMBER + 1);
  private readonly rows: Seen[][];
  private readonly at: number[];
  /** The next line of any of them, so nothing is read when nothing is new. */
  private due = -Infinity;
  /** Every line before this minute was read. */
  private read = -Infinity;
  constructor(readonly keeps: boolean, people: readonly DayPerson[], note: SeenNote | null, private readonly dawn: number) {
    this.acts = people.map(() => new Int16Array(MOST_NUMBER + 1).fill(NEVER));
    this.pics = people.map(() => new Int16Array(pictures.size).fill(NEVER));
    this.rows = people.map((p) => [...(note?.get(p.id) ?? [])]);
    this.at = people.map(() => 0);
  }
  /** Something was seen just now. */
  add(i: number, row: Seen): void {
    if (row[3] < this.read) return this.take(i, row);
    const rows = this.rows[i];
    let k = rows.length;
    while (k > this.at[i] && rows[k - 1][3] > row[3]) k--;
    rows.splice(k, 0, row);
    this.due = Math.min(this.due, row[3]);
  }
  /** Everything seen before `ms`. What a wrong clock put into the future is not there yet. */
  readTo(ms: number): void {
    const minute = ms / MIN;
    this.read = Math.max(this.read, minute);
    if (minute <= this.due) return;
    this.due = Infinity;
    for (let i = 0; i < this.rows.length; i++) {
      const rows = this.rows[i];
      let k = this.at[i];
      for (; k < rows.length && rows[k][3] < minute; k++) this.take(i, rows[k]);
      this.at[i] = k;
      if (k < rows.length) this.due = Math.min(this.due, rows[k][3]);
    }
  }
  private take(i: number, row: Seen): void {
    const t = row[3] * MIN;
    const day = t >= this.dawn ? 0 : -Math.ceil((this.dawn - t) / DAY);
    const c = BY_NUMBER.get(row[0]);
    if (!c || day < -PICTURE_DAYS - 1) return;
    if (day >= -1 && this.acts[i][c.act.n] < -1) this.lately[c.act.n]++;
    this.acts[i][c.act.n] = day;
    const at = c.act.places.indexOf(ACT_PLACES[row[1]]?.id);
    const v = at < 0 ? undefined : c.versions[at * (c.versions.length / c.act.places.length) + row[2]];
    if (v) this.pics[i][v.picture] = day;
  }
  act(i: number, n: number): number {
    return this.acts[i][n];
  }
  rested(i: number, n: number): boolean {
    return this.acts[i][n] <= -REST_DAYS;
  }
  /** 0: this picture was not seen for a month. Else the more recent, the higher. */
  picture(i: number, v: Version): number {
    const d = this.pics[i][v.picture];
    return d > -PICTURE_DAYS ? 31 + d : 0;
  }
  /** Today or yesterday. */
  onOthers(i: number, n: number): boolean {
    return this.lately[n] > (this.acts[i][n] >= -1 ? 1 : 0);
  }
}

// ── choosing ────────────────────────────────────────────────────────────

/** A stretch in the making, in minutes. */
interface Stretch {
  c: Choosable | null;
  v: Version | null;
  from: number;
  until: number;
  /** Everybody in it, the leader first. */
  group: number[];
  fact?: DayFact;
}
const crosses = (x: Stretch, from: number, until: number): boolean => x.from < until && x.until > from;

/** What also goes in the evening or at night is kept for then: more is looked at in the evening, and less can be done at night. */
const later = (a: Act, part: DayPart): number =>
  part === 'morning' || part === 'day' ? (a.when.includes('evening') ? 0.4 : 1) * (a.when.includes('night') ? 0.4 : 1) : part === 'evening' && a.when.includes('night') ? 0.5 : 1;
const isLoud = (a: Act): boolean => a.likes.includes('lively') || LOUD.has(a.id);

/** In winter everybody likes what is warm. */
const weightOf = (a: Act, p: Traits, winter: boolean): number =>
  a.likes.length === 0 ? 1.2 : a.likes.some((t) => p.likes.includes(t) || (winter && t === 'snow')) ? 2.5 : 1;

/** What somebody like this can do alone in that part of the day, and how much they like it then. */
type Pool = readonly { c: Choosable; w: number; loud: boolean }[];
const pools = new WeakMap<readonly Choosable[], Map<string, Pool>>();
function poolOf(built: readonly Choosable[], p: Traits, part: DayPart, winter: boolean): Pool {
  let of = pools.get(built);
  if (!of || of.size > 500) pools.set(built, (of = new Map()));
  const key = `${part} ${winter} ${p.kind} ${p.arms} ${p.likes.join()}`;
  let pool = of.get(key);
  if (!pool) {
    pool = built
      .filter((c) => c.act.people[0] === 1 && canDo(c.act, p) && c.act.when.includes(part))
      .map((c) => ({ c, w: weightOf(c.act, p, winter) * later(c.act, part), loud: isLoud(c.act) }));
    of.set(key, pool);
  }
  return pool;
}

/** One day being worked out, stretch by stretch: every step is short, and it goes on where it stopped. */
export class DayPlan {
  readonly clock: Clock;
  readonly memory: Memory;
  private readonly winter: boolean;
  private readonly pools: Partial<Record<DayPart, Pool>>[];
  private readonly luck: Float64Array;
  private readonly level: Uint8Array;
  /** By number of the activity: who does it now (as the last mark), and how often each of them does it today, scenes to come included. */
  private readonly taken = new Int32Array(MOST_NUMBER + 1);
  private marks = 0;
  private readonly times: Uint8Array[];
  private readonly done: Stretch[][];
  private readonly scenes: Stretch[] = [];
  private next = 0;
  private readonly spans: [number, number][][];
  /** The scenes, until all of them are set. */
  private setting: Iterator<void> | null;
  /** By person: how far they are, how far it goes, and their scenes. */
  private readonly at: number[];
  private readonly ends: number[];
  private mine: Stretch[][] = [];
  private readonly over: boolean;
  /** Everybody's day by id, as far as it was worked out, oldest first and without a gap. Grows with it. */
  readonly said: ReadonlyMap<string, TownChoice[]>;

  /** `kept`: what was worked out of this day before, with whatever was known then. Something that is not of this day is left out. */
  constructor(readonly day: TownDay, note: SeenNote | null, kept?: KeptPlan, private readonly built: readonly Choosable[] = BUILT) {
    this.clock = clockOf(day.date);
    this.memory = new Memory(note !== null, day.people, note, this.clock.ms(DAWN));
    this.winter = /-(12|01|02)-/.test(day.date);
    this.pools = day.people.map(() => ({}));
    this.times = day.people.map(() => new Uint8Array(MOST_NUMBER + 1));
    this.luck = new Float64Array(built.length);
    this.level = new Uint8Array(built.length);
    this.done = day.people.map(() => []);
    this.spans = awake(day, this.clock);
    this.said = new Map(day.people.map((p) => [p.id, []]));
    const was = kept && this.unpack(kept);
    this.over = was !== undefined && kept?.over === true;
    this.setting = was ? null : this.setScenes();
    if (was) {
      this.scenes.push(...was.scenes);
      for (const b of was.scenes) for (const i of b.group) this.times[i][b.c!.act.n]++;
      was.done.forEach((rows, i) => rows.forEach((b) => { this.push(i, b); if (b.c && b.group.length === 1) this.times[i][b.c.act.n]++; }));
      this.share();
    }
    this.ends = day.people.map((p) => (p.left === undefined ? NEXT_DAWN : Math.min(NEXT_DAWN, this.clock.minute(p.left))));
    this.at = day.people.map((p, i) => this.done[i][this.done[i].length - 1]?.until ?? (p.came === undefined ? DAWN : Math.max(DAWN, this.clock.minute(p.came))));
  }

  private unpack(k: KeptPlan): { scenes: Stretch[]; done: Stretch[][] } | undefined {
    const { people, date } = this.day;
    if (k.date !== date || k.ids.length > people.length || k.done.length !== k.ids.length || k.ids.some((id, i) => people[i].id !== id)) return undefined;
    let good = true;
    const read = ([n, version, from, until, group, name, spot]: PlanRow): Stretch => {
      const c = n === 0 ? null : BY_NUMBER.get(n);
      const v = c?.versions[version] ?? null;
      if (c === undefined || (c && !v) || !(from < until) || !group.length || group.some((i) => i >= k.ids.length)) good = false;
      return { c: c ?? null, v, from, until, group: [...group], ...(name !== undefined ? { fact: { need: c?.act.needs ?? '', name, ...(spot !== undefined ? { spot } : {}) } } : {}) };
    };
    const out = { scenes: k.scenes.map(read), done: k.done.map((rows) => rows.map(read)) };
    good &&= out.scenes.every((b) => b.c !== null) && (k.over === true || out.done.every((rows) => rows.every((b, j) => !j || rows[j - 1].until === b.from)));
    return good ? out : undefined;
  }
  /** For the disk, and to go on from. */
  kept(): KeptPlan | null {
    if (this.setting) return null;
    const row = (b: Stretch): PlanRow => {
      const { name, spot } = b.fact ?? {};
      return [b.c?.act.n ?? 0, b.v?.i ?? 0, b.from, b.until, b.group, ...(name !== undefined ? [name, ...(spot !== undefined ? [spot] : [])] : [])] as unknown as PlanRow;
    };
    const over = this.over || this.at.every((t, i) => t >= this.ends[i]);
    return {
      date: this.day.date, ids: this.day.people.map((p) => p.id),
      scenes: over ? [] : this.scenes.map(row),
      done: this.done.map((d) => (over ? d.filter((b) => b.group.length > 1) : d).map(row)),
      ...(over ? { over: true } : {}),
    };
  }
  private push(i: number, b: Stretch): void {
    this.done[i].push(b);
    this.said.get(this.day.people[i].id)!.push(this.choice(b, i));
  }
  /** What the player saw of somebody just now. */
  saw(id: string, row: Seen): void {
    const i = this.day.people.findIndex((p) => p.id === id);
    if (i >= 0) this.memory.add(i, row);
  }

  private weight(i: number, a: Act): number {
    return weightOf(a, this.day.people[i], this.winter);
  }
  /** What an activity needs, when it is there at that moment. undefined: it is not. null: it needs nothing. */
  factFor(i: number, a: Act, from: number): DayFact | null | undefined {
    if (a.needs === null) return null;
    const ms = this.clock.ms(from);
    const all = this.day.facts.filter((f) => f.need === a.needs && (f.who === undefined || f.who === this.day.people[i].id) && (f.from ?? 0) <= ms && (f.to ?? Infinity) > ms);
    return all.length ? all[hashOf(`${this.day.people[i].id} ${this.day.date} ${a.id}`) % all.length] : undefined;
  }
  /** Is it in today's hand of this companion? */
  private hand(i: number, c: Choosable): boolean {
    return this.memory.keeps || (hashOf(`hand ${this.day.people[i].id} ${c.act.id}`) + this.clock.number) % HANDS === 0;
  }
  /** Two houses are two places. */
  private placeKey(group: readonly number[], place: ActPlace): string {
    return place === 'house' || place === 'garden' ? `${place} ${group[0]}` : place === 'friend' ? `house ${group[1]}` : place;
  }
  private open(group: readonly number[], place: ActPlace, fact: DayFact | null | undefined): boolean {
    if (!DRAWN_PLACES.has(place)) return false;
    // A plant stands on open ground, a cat by its house.
    if (fact?.spot !== undefined) return place === 'clearing';
    if (fact?.need.startsWith('part:')) return place === 'house' && this.day.people[group[0]].housed;
    if (place === 'house' || place === 'garden') return this.day.people[group[0]].housed;
    return place !== 'friend' || (group[1] !== undefined && this.day.people[group[1]].housed);
  }
  /** Which place and which thing: another one each time. */
  private version(c: Choosable, key: number, taken: (v: Version) => boolean, seen: (v: Version) => number): Version | null {
    let best: Version | null = null;
    let low = Infinity;
    for (const v of c.versions) {
      const s = mix(key, v.hash) + seen(v);
      if (s < low && !taken(v)) [best, low] = [v, s];
    }
    return best;
  }

  /** The scenes of the day, for those who live there when it begins. */
  private *setScenes(): Generator<void> {
    const { people, date } = this.day;
    const here = people.map((_, i) => i).filter((i) => people[i].came === undefined);
    if (here.length < 2) return;
    this.memory.readTo(this.clock.ms(DAWN));
    const shared = this.built.filter((c) => c.act.people[1] > 1);
    const own: Stretch[][] = people.map(() => []);
    const free = (i: number, from: number, until: number): boolean =>
      this.awakeUntil(i, from) >= until && !own[i].some((b) => crosses(b, from, until));
    for (let slot = 480; slot < NEXT_DAWN - 60; slot += 45) for (let k = 0; k < Math.floor(here.length / 2); k++) {
      yield;
      const key = `with ${people[here[0]].id} ${date} ${slot} ${k}`;
      if (unit(key) > 0.3) continue;
      const from = slot + Math.floor(unit(`${key}f`) * 20);
      const until = from + 9 + Math.floor(unit(`${key}l`) * (SCENE_MOST - 8));
      const near = here.filter((i) => free(i, from, until)).sort((x, y) => hashOf(key + people[x].id) - hashOf(key + people[y].id));
      if (near.length < 2) continue;
      const h = hashOf(key);
      const list = shared
        .filter((c) => c.act.when.includes(partOf(from)) && c.act.people[0] <= near.length && (from < LATE || !isLoud(c.act)))
        .map((c) => ({ c, s: Math.log(mix(h, c.hash)) / (this.weight(near[0], c.act) + this.weight(near[1], c.act)) }))
        .sort((x, y) => y.s - x.s);
      let hit: Stretch | null = null;
      for (const strict of [true, false]) {
        for (const { c } of list) {
          const a = c.act;
          const fact = this.factFor(near[0], a, DAWN);
          if (fact === undefined || own.some((o) => o.some((b) => crosses(b, from, until) && b.c === c))) continue;
          const n = Math.min(near.length, a.people[0] + Math.floor(unit(`${key}n`) * (a.people[1] - a.people[0] + 1)));
          const g = near.filter((i) => canDo(a, people[i]) && !own[i].some((b) => b.c === c) && (!strict || (this.memory.rested(i, a.n) && this.hand(i, c)))).slice(0, n);
          if (g.length < a.people[0]) continue;
          const v = this.version(
            c, hashOf(key + a.id),
            (v) => !this.open(g, v.place, fact) || own.some((o) => o.some((b) => crosses(b, from, until) && b.c!.pose === c.pose && this.placeKey(b.group, b.v!.place) === this.placeKey(g, v.place))),
            (v) => Math.max(...g.map((i) => this.memory.picture(i, v))),
          );
          if (!v) continue;
          hit = { c, v, from, until, group: g, ...(fact ? { fact } : {}) };
          break;
        }
        if (hit) break;
      }
      if (!hit) continue;
      this.scenes.push(hit);
      for (const i of hit.group) {
        own[i].push(hit);
        this.times[i][hit.c!.act.n]++;
      }
    }
    this.scenes.sort((a, b) => a.from - b.from);
  }
  /** After the scenes: they are set in the morning, when nobody has left yet. */
  private share(): void {
    takeOver(this.day, this.clock, this.spans);
    this.mine = this.day.people.map((_, i) => this.scenes.filter((s) => s.group.includes(i)));
  }

  private lives(i: number, at: number): boolean {
    const { came, left } = this.day.people[i];
    return (came === undefined || this.clock.minute(came) <= at) && (left === undefined || this.clock.minute(left) > at);
  }
  /** The end of the span `from` lies in, or -1 while asleep. */
  private awakeUntil(i: number, from: number): number {
    return this.spans[i].find(([a, b]) => from >= a && from < b)?.[1] ?? -1;
  }
  /** Those of a scene who are there and can do it when it begins; null when they are too few, or it cannot be there any more. */
  private cast(s: Stretch): number[] | null {
    const a = s.c!.act;
    const g = s.group.filter((i) => this.lives(i, s.from) && canDo(a, this.day.people[i]));
    if (g.length < a.people[0] || g[0] !== s.group[0] || (s.v!.place === 'friend' && g[1] !== s.group[1])) return null;
    return this.open(g, s.v!.place, s.fact) && this.factFor(g[0], a, s.from) !== undefined ? g : null;
  }

  /** The next piece of what runs at `to` and before, in the order things begin. false: nothing is left to do. */
  step(to = Infinity): boolean {
    if (this.over) return false;
    if (this.setting) {
      if (this.setting.next().done) {
        this.setting = null;
        this.share();
      }
      return true;
    }
    const { at, ends, mine } = this;
    const { people } = this.day;
    let i = -1;
    for (let j = 0; j < at.length; j++) if (at[j] < ends[j] && (i < 0 || at[j] < at[i])) i = j;
    if (i < 0 || at[i] > (to === Infinity ? NEXT_DAWN : this.clock.minute(to))) return false;
    const from = at[i];
    const up = this.awakeUntil(i, from);
    let b: Stretch;
    if (up < 0) {
      const until = Math.min(ends[i], ...this.spans[i].map(([a]) => a).filter((a) => a > from));
      b = { c: null, v: null, from, until, group: [i] };
    } else {
      const scene = mine[i].find((s) => s.from === from);
      const group = scene && this.cast(scene);
      if (scene && group) b = { ...scene, group };
      else {
        const next = mine[i].find((s) => s.from > from);
        const end = Math.min(up, next?.from ?? NEXT_DAWN);
        let until = from + 9 + Math.floor(unit(`${people[i].id} ${this.day.date} ${from}len`) * 12);
        if (end - until < 7) until = end;
        b = this.solo(i, from, until, `${people[i].id} ${this.day.date} ${from}`, this.around(i, from, until));
      }
    }
    this.push(i, b);
    at[i] = b.until;
    return true;
  }
  /** Everything that is missing, in one go. */
  run(to = Infinity): this {
    while (this.step(to));
    return this;
  }
  /**
   * For somebody whose scene cannot be (the other one was called away, the thing is gone): something alone for the rest of that stretch.
   * `busy`: what the others do at that moment.
   */
  instead(id: string, was: TownChoice, now: number, busy: readonly TownChoice[]): TownChoice | null {
    const { people, date } = this.day;
    const i = people.findIndex((p) => p.id === id);
    if (i < 0) return null;
    const from = this.clock.minute(now);
    const around = busy.flatMap((b): Stretch[] => {
      const c = BY_NAME.get(b.act);
      const v = c?.versions[b.version];
      // Only who hosts it is of interest.
      return c && v ? [{ c, v, from, until: from + 1, group: [people.findIndex((p) => p.id === b.host)] }] : [];
    });
    const until = Math.max(from + 1, this.clock.minute(was.until - 1) + 1);
    const b = this.solo(i, from, until, `${id} ${date} ${was.from} alone`, around, was.act);
    return b.c ? this.choice(b, i, now, was.until) : null;
  }
  /** What the others do then: who is at something now, and scenes that are set. */
  private around(i: number, from: number, until: number): Stretch[] {
    const out: Stretch[] = [];
    // The scenes are in order, none is longer than this, and time only goes on.
    while (this.next < this.scenes.length && this.scenes[this.next].from < from - SCENE_MOST) this.next++;
    for (let k = this.next; k < this.scenes.length && this.scenes[k].from < until; k++) if (this.scenes[k].until > from) out.push(this.scenes[k]);
    this.done.forEach((d, j) => {
      const b = d[d.length - 1];
      if (j !== i && b?.c && crosses(b, from, until) && !(b.group.length > 1)) out.push(b);
    });
    return out;
  }

  /** One stretch alone. Rules go from the most wanted to the least; one is only dropped when nothing fits. */
  private solo(i: number, from: number, until: number, key: string, busy: readonly Stretch[], not?: string): Stretch {
    const p = this.day.people[i];
    const m = this.memory;
    m.readTo(this.clock.ms(from));
    const part = partOf(from);
    const pool = (this.pools[i][part] ??= poolOf(this.built, p, part, this.winter));
    const late = from >= LATE;
    const h = hashOf(key);
    const len = until - from;
    const mine = this.done[i];
    const last = mine[mine.length - 1];
    const { luck, level: levels, taken } = this;
    const times = this.times[i];
    const poses = new Map<string, number>();
    const mark = ++this.marks;
    for (const b of busy) {
      taken[b.c!.act.n] = mark;
      poses.set(b.c!.pose, (poses.get(b.c!.pose) ?? 0) + b.group.length);
    }
    let here = 0;
    for (let j = 0; j < this.day.people.length; j++) if (this.lives(j, from)) here++;
    const most = here > 2 ? Math.ceil(here / 3) : Infinity;

    // The first level that lets each of the pool through. 9: it cannot be at all.
    const facts = new Map<Choosable, DayFact>();
    for (let k = 0; k < pool.length; k++) {
      const { c, loud } = pool[k];
      const a = c.act;
      levels[k] = 9;
      if ((late && loud) || a.id === not) continue;
      if (a.needs !== null) {
        const fact = this.factFor(i, a, from);
        if (!fact) continue;
        facts.set(c, fact);
      }
      levels[k] =
        taken[a.n] === mark ? 5
        : !m.keeps && times[a.n] ? 4
        : !m.rested(i, a.n) ? 3
        : times[a.n] || (m.keeps ? m.onOthers(i, a.n) : !this.hand(i, c)) ? 2
        : len > a.minutes[1] + 4 || len < a.minutes[0] - 2 || (most !== Infinity && (poses.get(c.pose) ?? 0) >= most) ? 1
        : 0;
      luck[k] = 1;
    }
    for (let level = 0; level <= 5; level++) {
      for (let k = 0; k < pool.length; k++) {
        if (levels[k] > level) continue;
        const { c, w } = pool[k];
        // Below 0: the shuffled list, what is liked further in front.
        if (luck[k] > 0) luck[k] = Math.log(mix(h, c.hash)) / (w * (facts.get(c)?.fresh ? 3 : 1));
        // From here on what was not done today is first, and at the end the one seen longest ago.
        if (level === 2 || (level > 2 && levels[k] === level)) luck[k] -= 1e3 * times[c.act.n];
        if (m.keeps && (level === 3 || (level > 3 && levels[k] === level))) luck[k] -= 1e6 * Math.max(-100, m.act(i, c.act.n)) + 1e9;
      }
      const tried = new Set<number>();
      for (;;) {
        let best = -1;
        for (let k = 0; k < pool.length; k++) if (levels[k] <= level && (best < 0 || luck[k] > luck[best]) && !tried.has(k)) best = k;
        if (best < 0) break;
        tried.add(best);
        const { c } = pool[best];
        const fact = facts.get(c) ?? null;
        const v = this.version(
          c, hashOf(key + c.act.id),
          (v) => {
            if (!this.open([i], v.place, fact)) return true;
            if (level < 1 && m.picture(i, v) > 0) return true;
            const place = this.placeKey([i], v.place);
            return (level < 5 && busy.some((b) => b.c!.pose === c.pose && this.placeKey(b.group, b.v!.place) === place))
              || (level < 2 && !!last?.v && last.until === from && this.placeKey(last.group, last.v.place) === place);
          },
          (v) => m.picture(i, v),
        );
        if (!v) continue;
        times[c.act.n]++;
        return { c, v, from, until, group: [i], ...(fact ? { fact } : {}) };
      }
    }
    return { c: null, v: null, from, until, group: [i] };
  }

  /** As it is told to both sides. */
  private choice(b: Stretch, i: number, from = this.clock.ms(b.from), until = this.clock.ms(b.until)): TownChoice {
    const ids = b.group.map((j) => this.day.people[j].id);
    const role = b.group.indexOf(i);
    if (!b.c || !b.v) return { act: SLEEP.id, version: this.day.people[i].housed ? 0 : 1, from, until, with: [], role: 0 };
    const place = b.v.place;
    const host = place === 'friend' ? ids[1] : place === 'house' || place === 'garden' || b.c.act.steps.some((s) => s.to === 'house') ? ids[0] : undefined;
    return {
      act: b.c.act.id, version: b.v.i, from, until, with: ids.filter((_, j) => j !== role), role,
      ...(host !== undefined && b.group.length > 1 ? { host } : {}),
      ...(b.fact?.name !== undefined ? { about: { name: b.fact.name, ...(b.fact.spot !== undefined ? { spot: b.fact.spot } : {}) } } : {}),
    };
  }
}

/**
 * Everybody's day by id, oldest first and without a gap, asleep included. `note` null: nothing can be kept. `to`: only as far as what runs at
 * that moment; the same as the whole day would say, in less time.
 */
export const planDay = (day: TownDay, note: SeenNote | null, to = Infinity): Map<string, TownChoice[]> => new Map(new DayPlan(day, note).run(to).said);
export const choiceAt = (plan: readonly TownChoice[] | undefined, now: number): TownChoice | null => plan?.find((c) => c.from <= now && now < c.until) ?? null;

/** At somebody's house together with the one who lives there. */
const visits = (c: TownChoice): string | null =>
  c.host !== undefined && c.with.includes(c.host) && ['house', 'garden', 'friend'].includes(actById(c.act)?.versions[c.version]?.place ?? '') ? c.host : null;
/** The last time she visited somebody who was really there. `since`: from when on the plan is what somebody really did. */
export function lastVisit(plan: ReadonlyMap<string, readonly TownChoice[]>, self: string, since: (id: string) => number, now: number): { who: string; at: number } | null {
  for (const c of [...(plan.get(self) ?? [])].reverse()) {
    const who = c.until <= now ? visits(c) : null;
    if (who !== null && [self, ...c.with].every((id) => since(id) <= c.from)) return { who, at: c.until };
  }
  return null;
}

// ── from day to day ─────────────────────────────────────────────────────

/** Days since 1970. */
const numberOf = (date: string): number => {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY);
};
const dayBefore = (date: string): string => new Date(numberOf(date) * DAY - DAY).toISOString().slice(0, 10);
/** The same people the day after: nobody is new any more, whoever left is gone, and what was there still is. */
const goesOn = (d: TownDay, date: string): TownDay => ({
  date,
  people: d.people.filter((p) => p.left === undefined).map(({ came: _, left: __, ...p }) => p),
  facts: d.facts.filter((f) => f.to === undefined).map(({ from: _, ...f }) => f),
});
/**
 * The records of yesterday and today, from those of before. `who`: everybody who lives there now, in the order they moved in. Without a
 * record from before they have all been there since the morning.
 */
export function daysAt(now: number, who: readonly DayPerson[], old: readonly TownDay[]): TownDay[] {
  const date = islandDate(now);
  const last = old[old.length - 1];
  let days = old.slice(-2);
  if (last?.date !== date) {
    const today = last ? goesOn(last, date) : { date, people: who.map((p) => ({ ...p })), facts: [] };
    days = last ? [last.date === dayBefore(date) ? last : goesOn(last, dayBefore(date)), today] : [today];
  }
  const was = days[days.length - 1];
  const here = new Map(who.map((p) => [p.id, p]));
  const people = was.people.map((p): DayPerson => {
    const is = here.get(p.id);
    if (!is) return p.left === undefined ? { ...p, left: now } : p;
    // Somebody who was away and is back was never gone.
    const { left: _, ...rest } = p;
    return { ...rest, likes: is.likes, kind: is.kind, arms: is.arms, housed: is.housed };
  });
  for (const p of who) if (!was.people.some((x) => x.id === p.id)) people.push({ ...p, came: now });
  if (JSON.stringify(people) === JSON.stringify(was.people)) return days;
  return [...days.slice(0, -1), { ...was, people }];
}
const factKey = (f: DayFact): string => JSON.stringify([f.need, f.who ?? '', f.name ?? '', f.spot ?? '', f.fresh === true]);
/** What is really there from now on. The same record when that is nothing new. */
export function factsAt(day: TownDay, facts: readonly DayFact[], now: number): TownDay {
  const is = new Map(facts.map((f) => [factKey(f), f]));
  const open = new Set(day.facts.filter((f) => f.to === undefined).map(factKey));
  const gone = day.facts.some((f) => f.to === undefined && !is.has(factKey(f)));
  const more = [...is].filter(([k]) => !open.has(k));
  if (!gone && !more.length) return day;
  return { ...day, facts: [...day.facts.map((f) => (f.to === undefined && !is.has(factKey(f)) ? { ...f, to: now } : f)), ...more.map(([, f]) => ({ ...f, from: now }))] };
}
