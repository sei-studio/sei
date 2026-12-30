/**
 * Where everybody is in the town of the island home (T845): the one true
 * state. The drawn island shows it and reports back what a figure did; the
 * chat turns read it; both can give an order.
 *
 * What wins, highest first: a real game (or a shared screen), what the player
 * asked for, what she decided herself, her own day (shared/townDay.ts).
 *
 * Her own day is chosen here and only here. What she has begun she goes on with
 * until it is over, whatever is learned meanwhile; the next thing is taken from
 * the plan. What the player really saw of it goes into the note, so it is not
 * chosen again for a while.
 *
 * No clock and no disk of its own, so it can be tested: the time comes in
 * with every call, the outside world through TownWorld.
 */
import {
  atPlace,
  homeOf,
  placeKind,
  PLAYER,
  placeList,
  resolveTown,
  toPlace,
  townAround,
  townStamp,
  TOWN_DOES,
  TOWN_GESTURES,
  TOWN_ICONS,
  TOWN_PLAYER,
  type Roster,
  type TownDo,
  type TownDoing,
  type TownFigure,
  type TownGesture,
  type TownIcon,
  type TownNews,
  type TownPlace,
  type TownSeen,
  type TownSnapshot,
  type TownStand,
} from '../../shared/town';
import type { Find, HousePlace } from '../../shared/grow';
import { actById, atWhere, playOf, SLEEP, type ActSpot, type TownChoice } from '../../shared/townActs';
import { aloneInstead, canDo, choiceAt, daysAt, factsAt, islandDate, lastVisit, planDay, seenOf, type DayFact, type Seen, type TownDay, type Traits } from '../../shared/townDay';

/** An order ends this long after the player last had anything to do with her. */
export const ORDER_MS = 20 * 60_000;
/** She does not wander off right after a talk. */
export const HOLD_MS = 5 * 60_000;
/** A walk across the whole island takes about 15 s. */
export const WALK_LIMIT_MS = 2 * 60_000;
/** How long she stands at the portal after a game. */
const BACK_HOLD_MS = 60_000;
const BACK_NEWS_MS = 10 * 60_000;
/** A walk that led nowhere is worth a word only right after it. */
export const NO_WAY_NEWS_MS = 5 * 60_000;
/** What is new on her house waits for the next talk, but not for ever. */
const BUILT_NEWS_MS = 14 * 24 * 60 * 60_000;
/** What they did together is told until this hour of the next day. */
const EVENING_FROM = 18;
const nextEvening = (at: number): number => new Date(at).setHours(24 + EVENING_FROM, 0, 0, 0);
/** After so long without a word her place is worth telling again. */
const TALK_GAP_MS = 10 * 60_000;
/** Time together that goes on is saved this often. */
const STILL_STEP_MS = 5 * 60_000;
/** A visit is worth a word only after a longer break. */
const VISIT_GAP_MS = 3 * 60 * 60_000;
const VISIT_NEWS_MS = 12 * 60 * 60_000;
/** So long after the player called her away she still knows from what. */
const BEFORE_MS = 20 * 60_000;
/** The note of what was seen: so long, so many for each companion, so many in all. */
const NOTE_DAYS = 31;
export const MOST_SEEN = 350;
export const MOST_SEEN_ALL = 6000;
const LASTS = { back: BACK_NEWS_MS, no_way: NO_WAY_NEWS_MS, visit: VISIT_NEWS_MS, built: BUILT_NEWS_MS, given: BUILT_NEWS_MS } as const;

/** One of each kind. */
export const MOST_NEWS = 5;

export type By = 'player' | 'self';
export type EndReason = 'arrived' | 'replaced' | 'game_started' | 'view_closed' | 'no_way' | 'timeout' | 'left';

export interface TownEvents {
  /** What the drawn island has to show changed. */
  changed(): void;
  gesture(characterId: string, gesture: TownGesture): void;
  /** A walk somebody ordered came to its end. For the numbers. */
  ended(e: { action: TownDo; by: By; outcome: EndReason; seconds: number }): void;
}

interface Walk {
  n: number;
  since: number;
  /** null: her own day, which nobody counts. */
  order: { action: TownDo; by: By } | null;
}
interface Order {
  do: TownDo;
  by: By;
  /** Last time the player spoke to her, looked at her or stood with her. */
  touched: number;
}
interface Being {
  stand: TownStand;
  walk: Walk | null;
  order: Order | null;
  /** The current game was really entered, so she can come back from it. */
  wasIn: string | null;
  hold: number;
  lastTalk: number;
  /** Where she is, as her last turn told her. null: it did not have to. */
  told: string | null;
  /** Since when she has had her own day again. null: a game, an order or a call goes on. */
  free: number | null;
  news: TownNews[];
  /** Where she and the player are together since the player asked her to come. */
  met: TownPlace | null;
  /** What she does by herself. Stays while the player talks to her, also when its time is over. */
  own: TownChoice | null;
  /** What the player called her away from, and when. */
  before: { own: TownChoice; at: number } | null;
}

/** What goes to the disk: only what cannot be worked out again. */
export interface SavedBeing {
  at: TownPlace | null;
  sit: boolean;
  order: Order | null;
  lastTalk: number;
  /** null: she was busy when this was written, nobody knows until when. */
  free: number | null;
  news: TownNews[];
}

/** The whole file. */
export interface SavedTown {
  beings: Record<string, SavedBeing>;
  /** Yesterday and today: who lived here and what was there. The plan of a day is made from it. */
  days: TownDay[];
  /** What the player saw of whom, oldest first. */
  note: Record<string, Seen[]>;
}

/** What a turn told her, for talked() once the turn was saved. */
export interface Told {
  news: TownNews | null;
  place: string | null;
}

export interface ActResult {
  ok: boolean;
  /** For the numbers. */
  code: 'walking' | 'there' | 'already' | 'following' | 'staying' | 'sitting' | 'gesture' | 'looked' | 'unknown_place' | 'bad_input' | 'in_game' | 'not_seen' | 'player_order' | 'not_here' | 'too_far';
  /** What the companion reads. */
  text: string;
  place: TownPlace | null;
}

/** Two sides of one scene. */
const same = (a: TownChoice | null | undefined, b: TownChoice | null | undefined): boolean => !!a && !!b && a.act === b.act && a.version === b.version && a.from === b.from;
/** `now` in minutes. What a wrong clock put into the future goes first. */
function cut(rows: Seen[], now: number, most: number): Seen[] {
  let out = rows.filter((r) => r[3] > now - NOTE_DAYS * 1440);
  if (out.length > most) out = out.filter((r) => r[3] <= now);
  return out.slice(-most);
}

export class TownState {
  private readonly beings = new Map<string, Being>();
  private roster: Roster = { player: null, members: [], houseOf: new Map() };
  private seen: TownSeen = 'closed';
  private playerAt: TownPlace | null = 'yourHouse';
  private walks = 0;
  private days: TownDay[];
  private readonly note: Map<string, Seen[]>;
  private traits: ReadonlyMap<string, Traits> = new Map();
  /** What was worked out of each day's plan, as far as `to`. */
  private readonly plans = new Map<TownDay, { to: number; plan: Map<string, TownChoice[]> }>();
  /** Something that is stored changed since the last save. */
  dirty = false;

  constructor(
    private readonly events: TownEvents,
    private readonly doingOf: (characterId: string) => TownDoing | null,
    saved: Partial<SavedTown> = {},
    /** The note cannot be read or kept: then each day has a hand of its own. */
    private readonly keeps = true,
  ) {
    this.days = saved.days ?? [];
    this.note = new Map(Object.entries(saved.note ?? {}));
    for (const [id, s] of Object.entries(saved.beings ?? {})) {
      this.beings.set(id, {
        stand: { at: s.at, walking: false, sit: s.sit, follow: false, doing: null },
        walk: null,
        order: s.order,
        wasIn: null,
        hold: 0,
        lastTalk: s.lastTalk,
        told: null,
        free: s.free,
        news: s.news,
        met: null,
        own: null,
        before: null,
      });
    }
  }

  // ── reading ───────────────────────────────────────────────────────────

  get isOpen(): boolean {
    return this.seen === 'open';
  }
  get people(): Roster {
    return this.roster;
  }
  get playerPlace(): TownPlace | null {
    return this.playerAt;
  }

  stands(): Map<string, TownStand> {
    return new Map([...this.beings].map(([id, b]) => [id, b.stand]));
  }

  snapshot(): TownSnapshot {
    const figures: Record<string, TownFigure> = {};
    for (const [id, b] of this.beings) {
      const icon = b.own && !b.stand.walking ? actById(b.own.act)?.icon : undefined;
      figures[id] = {
        ...b.stand, walk: b.walk?.n ?? 0, by: b.order?.by ?? 'idle',
        icon: (TOWN_ICONS as readonly unknown[]).includes(icon) ? (icon as TownIcon) : null,
        ...(b.own ? { own: b.own } : {}),
      };
    }
    return { figures };
  }

  saved(): SavedTown {
    const beings = Object.fromEntries(
      [...this.beings].map(([id, b]) => [id, { at: b.stand.at, sit: b.stand.sit, order: b.order?.do === 'follow' ? null : b.order, lastTalk: b.lastTalk, free: b.free, news: b.news }]),
    );
    return { beings, days: this.days, note: Object.fromEntries(this.note) };
  }

  /** What the next turn of hers says about the town: most of the time ''. */
  stampFor(id: string, now: number): { text: string; told: Told } {
    const b = this.beings.get(id);
    if (!b) return { text: '', told: { news: null, place: null } };
    const news = this.newsFor(id, now);
    const { at, walking, follow } = b.stand;
    const withPlayer = !walking && (follow || this.together(b));
    const ordered = b.order !== null;
    // Walking along on open ground is one place, however far they go.
    const place = !walking && (withPlayer || ordered) ? `${at ?? 'path'}${withPlayer ? ' together' : ''}` : null;
    const known = place === b.told && now - b.lastTalk < TALK_GAP_MS;
    return {
      text: townStamp({ self: id, roster: this.roster, stands: this.stands(), playerAt: this.playerAt, ordered, withPlayer, known, news, now }),
      told: { news, place },
    };
  }

  /**
   * The one thing worth telling her now, or null. What they did together stays
   * in every turn until the evening of the next day: told once, she had lost it
   * a few lines later and made up a day. The rest is told once.
   */
  newsFor(id: string, now: number): TownNews | null {
    const b = this.beings.get(id);
    if (!b) return null;
    const fresh = b.news.filter((n) => now < (n.kind === 'together' ? nextEvening(n.at) : n.at + LASTS[n.kind]));
    const of = (kind: TownNews['kind']): TownNews | undefined => fresh.filter((n) => n.kind === kind).at(-1);
    const together = of('together');
    const still = together?.kind === 'together' && this.seen !== 'closed' && !b.stand.walking && b.stand.at === together.place && this.playerAt === together.place;
    const first = of('no_way') ?? of('back') ?? of('given') ?? of('built') ?? (still ? undefined : together);
    if (first) return first;
    if (!b.lastTalk || now - b.lastTalk < VISIT_GAP_MS) return null;
    const since = (who: string): number => Math.max(this.ownDaySince(who), now - VISIT_NEWS_MS);
    for (const day of [...this.days].reverse()) {
      const visit = lastVisit(this.planOf(day, now), id, since, now);
      if (visit) return this.beings.has(visit.who) ? { kind: 'visit', who: visit.who, at: visit.at } : null;
    }
    return null;
  }

  /** From when on the plan of her day is really what she did. */
  private ownDaySince(id: string): number {
    const b = this.beings.get(id);
    if (!b || b.free === null) return Infinity;
    return Math.max(b.free, b.hold, b.lastTalk && b.lastTalk + HOLD_MS);
  }

  /** Something new on her house. The newest of its kind counts. */
  built(id: string, what: { slot: HousePlace; part?: string; find?: Find }, by: By, now: number): void {
    const b = this.beings.get(id);
    if (b) this.addNews(b, { kind: by === 'player' ? 'given' : 'built', ...what, at: now });
  }

  /** The town was not shown for a while: what everybody did in that time is not known. */
  lost(): void {
    for (const b of this.beings.values()) Object.assign(b, { free: null, own: null, before: null });
    this.dirty = true;
  }

  /** When the next companion moves on by herself, for the one timer of the open view. */
  nextChange(now: number): number {
    let next = now + 60_000;
    for (const b of this.beings.values()) {
      if (b.stand.doing || b.order) continue;
      next = Math.min(next, b.hold > now ? b.hold : (b.own?.until ?? next));
    }
    return Math.max(next, now + 1000);
  }

  // ── time and the world ────────────────────────────────────────────────

  /** `traits`: what each of them likes and can do. Somebody without them can do everything. */
  setRoster(r: Roster, traits?: ReadonlyMap<string, Traits>): void {
    this.roster = r;
    if (traits) this.traits = traits;
    const ids = new Set(r.members.map((m) => m.id));
    for (const [id, b] of this.beings) {
      if (ids.has(id)) continue;
      this.end(b, 'left', 0);
      this.beings.delete(id);
      this.dirty = true;
    }
  }

  /** What is really there: a plant, a new part of a house. Growth says so (islandFacts.ts). */
  setFacts(facts: readonly DayFact[], now: number): void {
    this.keepDays(now);
    const today = this.days[this.days.length - 1];
    this.setDays([...this.days.slice(0, -1), factsAt(today, facts, now)]);
  }
  private traitsOf(id: string): Traits {
    return this.traits.get(id) ?? { likes: [], kind: 'person', arms: true };
  }
  private keepDays(now: number): void {
    const who = this.roster.members.map((m) => ({ id: m.id, ...this.traitsOf(m.id), housed: this.roster.houseOf.has(m.id) }));
    this.setDays(daysAt(now, who, this.days));
  }
  private setDays(days: TownDay[]): void {
    if (days.length === this.days.length && days.every((d, i) => d === this.days[i])) return;
    this.days = days;
    for (const d of this.plans.keys()) if (!days.includes(d)) this.plans.delete(d);
    this.dirty = true;
  }
  /** Nothing that was seen later changes what is in it already, so it only grows. */
  private planOf(day: TownDay, now: number): Map<string, TownChoice[]> {
    let p = this.plans.get(day);
    if (!p || now > p.to) {
      const to = day.date === islandDate(now) ? now : Infinity;
      this.plans.set(day, (p = { to, plan: planDay(day, this.keeps ? this.note : null, to) }));
    }
    return p.plan;
  }

  /** Brings everybody up to date: games that started or ended, orders that ran out, her own day. */
  sync(now: number): void {
    let changed = false;
    this.stillTogether(now);
    this.keepDays(now);
    const fresh = new Set<string>();
    for (const m of this.roster.members) {
      let b = this.beings.get(m.id);
      if (!b) {
        b = { stand: { at: homeOf(this.roster, m.id), walking: false, sit: false, follow: false, doing: null }, walk: null, order: null, wasIn: null, hold: 0, lastTalk: 0, told: null, free: now, news: [], met: null, own: null, before: null };
        this.beings.set(m.id, b);
        fresh.add(m.id);
        changed = true;
      }
      changed = this.world(b, this.doingOf(m.id), now) || changed;
      if (b.walk && now - b.walk.since > WALK_LIMIT_MS) {
        this.end(b, 'timeout', now);
        b.stand.walking = false;
        changed = true;
      }
      if (b.stand.to !== undefined && !this.beings.has(b.stand.to)) {
        // The one she was walking to is gone.
        this.end(b, 'left', now);
        b.stand.walking = false;
        changed = true;
      }
      if (b.order && now - b.order.touched > ORDER_MS && !this.together(b)) {
        b.order = null;
        b.stand.follow = false;
        this.dirty = true;
        changed = true;
      }
      const busy = b.stand.doing !== null || b.order !== null;
      if (busy !== (b.free === null)) {
        b.free = busy ? null : now;
        this.dirty = true;
      }
    }
    changed = this.ownDays(now, fresh) || changed;
    this.noteSeen(now);
    if (changed) this.events.changed();
  }

  // ── her own day ───────────────────────────────────────────────────────

  private isFree(b: Being | undefined, now: number): b is Being {
    return b !== undefined && !b.stand.doing && !b.order && b.hold <= now;
  }
  private runs(b: Being, now: number): boolean {
    return b.own !== null && b.own.from <= now && now < b.own.until;
  }
  /** `fresh`: just came into the town, so there is no way to walk. */
  private ownDays(now: number, fresh: ReadonlySet<string>): boolean {
    let changed = false;
    for (const [id, b] of this.beings) {
      if (!b.own) continue;
      // The other one was called away, or this body cannot do it after all.
      const alone = b.own.with.some((o) => !same(this.beings.get(o)?.own, b.own));
      const a = actById(b.own.act);
      if (!alone && a && (a === SLEEP || canDo(a, this.traitsOf(id)))) continue;
      b.own = null;
      changed = true;
    }
    let plan: Map<string, TownChoice[]> | null = null;
    const today = this.days[this.days.length - 1];
    for (const { id } of this.roster.members) {
      const b = this.beings.get(id);
      if (!this.isFree(b, now) || this.runs(b, now)) continue;
      plan ??= this.planOf(today, now);
      let next = choiceAt(plan.get(id), now);
      if (!next) continue;
      const ready = (o: string): boolean => {
        const other = this.beings.get(o);
        return other !== undefined && (same(other.own, next) || (this.isFree(other, now) && !this.runs(other, now)));
      };
      if (!next.with.every(ready)) {
        const busy = [...this.beings].flatMap(([o, x]) => (o !== id && x.own ? [x.own] : []));
        next = aloneInstead(today, this.keeps ? this.note : null, id, next, now, busy);
        if (!next) continue;
      }
      this.start(b, id, next, now, fresh.has(id));
      changed = true;
    }
    return changed;
  }
  private start(b: Being, id: string, own: TownChoice, now: number, fresh: boolean): void {
    const p = playOf(own, id, this.roster);
    if (!p) return;
    const { place, spot } = p.where;
    const sit = actById(own.act)!.poses[0].startsWith('sit');
    this.leave(b, now);
    if (fresh) Object.assign(b.stand, { at: place, sit });
    else this.move(b, place, sit, null, now, spot ?? undefined);
    if (spot) b.stand.spot = spot;
    else delete b.stand.spot;
    b.own = own;
    b.before = null;
  }
  /** The player wants something else of her. */
  private callAway(b: Being, now: number): void {
    if (b.own && b.own.act !== SLEEP.id && !b.stand.walking) b.before = { own: b.own, at: now };
    b.own = null;
  }

  /** What the player sees now goes into the note, once for each thing, as soon as she is there. */
  private noteSeen(now: number): void {
    if (this.seen !== 'open' || !this.keeps) return;
    for (const [id, b] of this.beings) {
      if (!b.own || b.stand.walking) continue;
      const row = seenOf(b.own, now);
      if (!row) continue;
      const rows = this.note.get(id) ?? [];
      const began = Math.floor(b.own.from / 60_000);
      if (rows.some((r) => r[0] === row[0] && r[3] >= began && r[3] <= row[3])) continue;
      // In order also after the computer's clock was wrong for a while.
      let k = rows.length;
      while (k > 0 && rows[k - 1][3] > row[3]) k--;
      this.note.set(id, cut([...rows.slice(0, k), row, ...rows.slice(k)], row[3], MOST_SEEN));
      this.dirty = true;
    }
    for (let all = [...this.note.values()].reduce((n, r) => n + r.length, 0); all > MOST_SEEN_ALL; all--) {
      // The one whose oldest line is the oldest: also somebody who does not live here any more.
      const [id, rows] = [...this.note].reduce((a, b) => (b[1][0][3] < a[1][0][3] ? b : a));
      if (rows.length > 1) this.note.set(id, rows.slice(1));
      else this.note.delete(id);
    }
  }

  private world(b: Being, next: TownDoing | null, now: number): boolean {
    const was = b.stand.doing;
    if (next?.kind === 'game' && !next.waiting) b.wasIn = next.game;
    if (JSON.stringify(was) === JSON.stringify(next)) return false;
    b.stand.doing = next;
    const away = next !== null && next.kind !== 'call';
    const wasAway = was !== null && was.kind !== 'call';
    if (away) {
      b.own = b.before = null;
      delete b.stand.spot;
      this.leave(b, now);
      this.end(b, 'game_started', now);
      this.dropNoWay(b);
      b.order = null;
      Object.assign(b.stand, { at: next.kind === 'share' ? 'tower' : 'portal', walking: false, sit: false, follow: false });
    } else if (next?.kind === 'call') {
      // Everybody on a call meets at the fire; what is asked for later wins.
      this.callAway(b, now);
      this.leave(b, now);
      this.end(b, 'replaced', now);
      b.order = null;
      this.move(b, 'campfire', true, null, now);
      b.hold = now + HOLD_MS;
    } else if (wasAway) {
      b.hold = now + BACK_HOLD_MS;
    } else {
      b.hold = Math.max(b.hold, now + BACK_HOLD_MS);
    }
    if (wasAway && !away && b.wasIn !== null) {
      this.addNews(b, { kind: 'back', game: b.wasIn, at: now });
      b.wasIn = null;
    }
    this.dirty = true;
    return true;
  }

  // ── the drawn island ──────────────────────────────────────────────────

  view(seen: TownSeen, playerAt: TownPlace | null, now: number): void {
    // Before the player goes: it lasted until now, and "until about" is what she is told.
    this.stillTogether(now);
    const was = this.seen;
    this.seen = seen;
    let changed = false;
    // An island that closes has nothing to say about the player.
    if (seen !== 'closed' && playerAt !== this.playerAt) {
      this.playerAt = playerAt;
      for (const b of this.beings.values()) {
        // Her place is known again when her figure is there.
        if (b.stand.follow && b.stand.at !== playerAt) Object.assign(b.stand, { at: null, sit: false });
      }
    }
    if (seen !== 'open') {
      // Nobody watches the last steps: whoever was on the way is there.
      const onTheWay = [...this.beings.values()].filter((b) => b.stand.walking);
      const ends = onTheWay.map((b) => ({ b, at: this.goalOf(b), beside: this.besideOf(b) }));
      for (const { b, at, beside } of ends) {
        this.end(b, 'view_closed', now);
        this.rest(b, at, beside);
        changed = true;
      }
      for (const b of this.beings.values()) if (b.stand.follow) this.rest(b, this.playerAt);
    }
    if (seen === 'closed') {
      this.playerAt = 'yourHouse';
      for (const b of this.beings.values()) {
        if (!b.stand.follow) continue;
        b.stand.follow = false;
        b.order = null;
        changed = true;
      }
    }
    this.noteTogether(now);
    this.noteSeen(now);
    if (changed) this.events.changed();
  }

  /** Where a walk ends when nobody watches it. Two can be on the way to a third. */
  private goalOf(b: Being, deep = 0): TownPlace | null {
    if (b.stand.follow) return this.playerAt;
    const other = this.besideOf(b);
    return other && deep < this.beings.size ? this.goalOf(other, deep + 1) : b.stand.at;
  }

  /** She stands there now, next to the player or to `beside`, and sits down when they do. */
  private rest(b: Being, at: TownPlace | null, beside?: Being): void {
    if (b.stand.follow || beside) delete b.stand.spot;
    if (beside?.stand.spot && beside.stand.at === at && !beside.stand.walking) b.stand.spot = beside.stand.spot;
    if (b.stand.follow) b.stand.sit = at === 'campfire';
    else if (beside) b.stand.sit = b.order?.do === 'sit' || (beside.stand.sit && at !== null && beside.stand.at === at);
    b.stand.at = at;
    b.stand.walking = false;
  }
  private besideOf(b: Being): Being | undefined {
    return b.stand.to === undefined ? undefined : this.beings.get(b.stand.to);
  }

  /** A figure came to the end of a walk, or found no way. */
  arrived(id: string, walk: number, outcome: 'arrived' | 'stuck', at: TownPlace | null, now: number): void {
    const b = this.beings.get(id);
    // Whoever walks along rests again and again after the first time, without a walk of their own.
    if (!b || (b.walk ? b.walk.n !== walk : !b.stand.follow)) return;
    const target = b.stand.at;
    const beside = this.besideOf(b);
    const personal = b.stand.follow || beside !== undefined;
    const first = b.walk !== null;
    this.end(b, outcome === 'stuck' ? 'no_way' : 'arrived', now);
    if (outcome === 'arrived') {
      if (personal) this.rest(b, at, beside);
      else b.stand.walking = false;
      this.dirty = true;
    } else if (first) {
      Object.assign(b.stand, { at, walking: false, sit: false, follow: false });
      delete b.stand.spot;
      b.own = null;
      if (b.order && target !== null) this.addNews(b, { kind: 'no_way', place: target, at: now });
      // She stays where she got to; a new try comes with the next order or her own day.
      b.order = null;
      b.hold = now + HOLD_MS;
    }
    this.noteTogether(now);
    this.noteSeen(now);
    if (first) this.events.changed();
  }

  /** The player opened her box: she waits where she is. */
  attend(id: string, now: number): void {
    const b = this.beings.get(id);
    if (!b) return;
    this.touch(b, now);
  }

  /** A turn with her was saved. `told`: what stampFor gave for it. */
  talked(id: string, told: Told | null, now: number): void {
    this.attend(id, now);
    const b = this.beings.get(id);
    if (!b) return;
    b.lastTalk = now;
    b.told = told?.place ?? null;
    const news = told?.news;
    if (news && news.kind !== 'together') b.news = b.news.filter((n) => n.at > news.at || n.kind !== news.kind);
    this.dirty = true;
  }

  /** Deleted, or her memory was reset: nothing of what they did here is left. */
  forget(id: string): void {
    if (this.note.delete(id)) this.dirty = true;
    const b = this.beings.get(id);
    if (!b) return;
    b.news = [];
    b.met = null;
    b.lastTalk = 0;
    this.dirty = true;
  }

  // ── orders ────────────────────────────────────────────────────────────

  act(id: string, raw: { do?: unknown; what?: unknown }, by: By, now: number): ActResult {
    const b = this.beings.get(id);
    const r = this.roster;
    const p = PLAYER;
    const say = (ok: boolean, code: ActResult['code'], text: string, place: TownPlace | null = b?.stand.at ?? null): ActResult => ({ ok, code, text, place });
    if (!b) return say(false, 'not_here', 'You are not on the island right now.');
    const what = typeof raw.what === 'string' ? raw.what.trim() : '';
    if (!(TOWN_DOES as readonly unknown[]).includes(raw.do)) return say(false, 'bad_input', `do is one of ${TOWN_DOES.join(', ')}.`);
    const action = raw.do as TownDo;
    const d = b.stand.doing;
    if (d && d.kind !== 'call') return say(false, 'in_game', d.kind === 'share' ? `You are watching the screen with ${p} right now.` : 'You are in a game right now, not on the island.');

    if (action === 'look') {
      const before = b.before && now - b.before.at < BEFORE_MS ? b.before.own : undefined;
      return say(true, 'looked', townAround({ self: id, roster: r, stands: this.stands(), playerAt: this.seen === 'closed' ? null : this.playerAt }, { ...(b.own ? { now: b.own } : {}), ...(before ? { before } : {}) }));
    }
    if (action === 'gesture') {
      const g = what.toLowerCase() as TownGesture;
      if (!(TOWN_GESTURES as readonly string[]).includes(g)) return say(false, 'bad_input', `For a gesture, what is one of ${TOWN_GESTURES.join(', ')}.`);
      if (this.seen !== 'open') return say(false, 'not_seen', `${p === 'the player' ? 'The player' : p} is not looking at the island right now, so nobody saw it.`);
      if (g === 'hug' && b.stand.follow && b.stand.walking) {
        this.events.gesture(id, g);
        this.touch(b, now);
        return say(true, 'gesture', `You are going over to ${p} for a hug.`);
      }
      // For a hug she goes over to the player, unless that would undo what the player asked for.
      if (g === 'hug' && !b.stand.follow && b.stand.at !== this.playerAt) {
        if (this.playerAt === null || (by === 'self' && b.order?.by === 'player')) return say(false, 'too_far', `${p === 'the player' ? 'The player' : p} is too far away for a hug right now.`);
        this.go(b, id, this.playerAt, this.playerAt === 'campfire', action, by, now, say);
        this.events.gesture(id, g);
        return say(true, 'gesture', `You are going over to ${p} for a hug.`);
      }
      this.events.gesture(id, g);
      this.touch(b, now);
      return say(true, 'gesture', { wave: 'You are waving.', dance: 'You are dancing.', laugh: 'You are laughing.', hug: `You are giving ${p} a hug.` }[g]);
    }
    if (by === 'self' && b.order?.by === 'player') {
      // Wanting what is so already undoes nothing.
      const goal = action === 'go' || action === 'sit' ? resolveTown(what, r, id) : null;
      const so = action === 'follow' ? b.stand.follow : action === 'stay' ? !b.stand.follow && !b.stand.walking : goal !== null && 'place' in goal && goal.place === b.stand.at && b.stand.spot === undefined && !b.stand.follow;
      if (so) return say(true, 'already', `You are ${this.doingNow(b, id)}.`);
      return say(false, 'player_order', `You are ${this.doingNow(b, id)} because ${p} asked you to.`);
    }
    if (action === 'stay') return this.stay(b, id, by, now, say);
    if (action === 'follow') return this.follow(b, by, p, now, say);

    if (action === 'sit' && !what) {
      if (b.stand.walking || b.stand.follow) this.stay(b, id, by, now, say);
      this.begin(b, action, by, now);
      b.stand.sit = true;
      this.events.changed();
      return say(true, 'sitting', `You are sitting ${this.here(b, id)}.`);
    }
    if (!what) return say(false, 'bad_input', `Say where in what. The places are: ${placeList(r, id)}.`);
    const target = resolveTown(what, r, id);
    if (!target) return say(false, 'unknown_place', `There is no such place here. The places are: ${placeList(r, id)}.`);
    let place: TownPlace | null;
    if ('place' in target) place = target.place;
    else if (target.person === TOWN_PLAYER) {
      // On open ground there is no place to name: she walks along instead.
      if (this.playerAt === null) return this.follow(b, by, p, now, say);
      place = this.playerAt;
    } else {
      const other = this.beings.get(target.person);
      if (other?.stand.doing && other.stand.doing.kind !== 'call') return say(false, 'not_here', `${r.members.find((m) => m.id === target.person)?.name ?? 'That companion'} is busy with ${p} right now.`);
      if (other && (other.stand.at === null || other.stand.spot !== undefined || other.stand.walking)) return this.goTo(b, id, target.person, action, by, now, say);
      place = other?.stand.at ?? homeOf(r, target.person);
    }
    return this.go(b, id, place, action === 'sit' || place === 'campfire', action, by, now, say);
  }

  private go(b: Being, id: string, place: TownPlace, sit: boolean, action: TownDo, by: By, now: number, say: (ok: boolean, code: ActResult['code'], text: string, place?: TownPlace | null) => ActResult): ActResult {
    const r = this.roster;
    if (b.stand.at === place && b.stand.spot === undefined && !b.stand.follow) {
      const n = b.walk;
      const also = b.stand.sit !== sit && !b.stand.walking;
      this.begin(b, action, by, now, n !== null);
      if (n) n.order = { action, by };
      b.stand.sit = sit;
      this.noteTogether(now);
      if (also) this.events.changed();
      if (b.stand.walking) return say(true, 'walking', `You are walking ${toPlace(place, r, id)}.`, place);
      return say(true, 'already', `You are ${sit ? 'sitting ' : 'already '}${atPlace(place, r, id)}.`, place);
    }
    this.leave(b, now);
    this.begin(b, action, by, now);
    this.move(b, place, sit, { action, by }, now);
    this.events.changed();
    return b.stand.walking
      ? say(true, 'walking', `You are walking ${toPlace(place, r, id)}.`, place)
      : say(true, 'there', `You are ${sit ? 'sitting ' : ''}${atPlace(place, r, id)} now.`, place);
  }

  /** To somebody who is on the way or on open ground: the figure walks up to them, wherever they are by then. */
  private goTo(b: Being, id: string, person: string, action: TownDo, by: By, now: number, say: (ok: boolean, code: ActResult['code'], text: string, place?: TownPlace | null) => ActResult): ActResult {
    const name = this.roster.members.find((m) => m.id === person)?.name ?? 'That companion';
    if (b.stand.to === person) {
      b.order = { do: action, by, touched: now };
      this.touch(b, now);
      return say(true, 'walking', `You are walking to ${name}.`, null);
    }
    // Two who walk to each other would never meet.
    for (let o = this.beings.get(person), i = 0; o?.stand.to !== undefined && i < this.beings.size; o = this.beings.get(o.stand.to), i++) {
      if (o.stand.to === id) return say(true, 'already', `${name} is already on the way to you.`);
    }
    this.leave(b, now);
    this.begin(b, action, by, now);
    const to = this.beings.get(person)!;
    if (this.seen !== 'open') {
      this.rest(b, this.goalOf(to), to);
      this.events.changed();
      return say(true, 'there', `You are with ${name} now.`);
    }
    Object.assign(b.stand, { at: null, sit: false, walking: true, to: person });
    delete b.stand.spot;
    b.walk = { n: ++this.walks, since: now, order: { action, by } };
    this.events.changed();
    return say(true, 'walking', `You are walking to ${name}.`);
  }

  private follow(b: Being, by: By, p: string, now: number, say: (ok: boolean, code: ActResult['code'], text: string, place?: TownPlace | null) => ActResult): ActResult {
    if (this.seen === 'closed') return say(false, 'not_seen', `${p === 'the player' ? 'The player' : p} is not on the island right now, so there is nobody to walk with.`);
    if (b.stand.follow) {
      b.order = { do: 'follow', by, touched: now };
      this.touch(b, now);
    } else {
      const there = this.seen !== 'open' || (!b.stand.walking && b.stand.at !== null && b.stand.at === this.playerAt);
      this.leave(b, now);
      this.begin(b, 'follow', by, now);
      Object.assign(b.stand, { follow: true, walking: !there, sit: false, at: there ? this.playerAt : null });
      delete b.stand.spot;
      // Where she is stays open until her figure has reached the player.
      if (!there) b.walk = { n: ++this.walks, since: now, order: { action: 'follow', by } };
      this.events.changed();
    }
    return say(true, 'following', b.stand.walking ? `You are on the way to ${p}, and then you walk along.` : `You are walking along with ${p}.`);
  }

  private stay(b: Being, id: string, by: By, now: number, say: (ok: boolean, code: ActResult['code'], text: string, place?: TownPlace | null) => ActResult): ActResult {
    const onTheWay = b.stand.walking;
    this.begin(b, 'stay', by, now);
    b.stand.follow = false;
    if (onTheWay) {
      // The figure stops in the middle of the island.
      b.stand.walking = false;
      b.stand.at = null;
      b.stand.sit = false;
      delete b.stand.spot;
    }
    this.events.changed();
    return say(true, 'staying', `You are staying ${b.stand.at === null && !b.stand.spot ? 'where you are' : this.here(b, id)}.`);
  }

  // ── inside ────────────────────────────────────────────────────────────

  /** Whoever does something with her waits too. */
  private touch(b: Being, now: number): void {
    b.hold = Math.max(b.hold, now + HOLD_MS);
    for (const o of b.own?.with ?? []) {
      const other = this.beings.get(o);
      if (other && same(other.own, b.own)) other.hold = Math.max(other.hold, b.hold);
    }
    if (b.order) b.order.touched = now;
  }

  /** "walking to the bridge", "on the jetty": for a sentence with her in it. */
  private doingNow(b: Being, id: string): string {
    const p = PLAYER;
    if (b.stand.follow) return b.stand.walking ? `on the way to ${p}` : `walking around with ${p}`;
    if (b.stand.to !== undefined) return `walking to ${this.roster.members.find((m) => m.id === b.stand.to)?.name ?? 'somebody'}`;
    return b.stand.walking && b.stand.at !== null ? `walking ${toPlace(b.stand.at, this.roster, id)}` : this.here(b, id);
  }

  private here(b: Being, id: string): string {
    return atWhere({ place: b.stand.at, spot: b.stand.spot ?? null }, this.roster, id);
  }

  private dropNoWay(b: Being): void {
    b.news = b.news.filter((n) => n.kind !== 'no_way');
  }

  /** A new order takes the place of the old one. */
  private begin(b: Being, action: TownDo, by: By, now: number, sameWalk = false): void {
    if (!sameWalk) this.end(b, 'replaced', now);
    this.dropNoWay(b);
    if (by === 'player') this.callAway(b, now);
    else b.own = b.before = null;
    b.order = { do: action, by, touched: now };
    b.hold = Math.max(b.hold, now + HOLD_MS);
    b.stand.follow = false;
    this.dirty = true;
  }

  /** Sends her there: on foot while somebody watches, at once otherwise. */
  private move(b: Being, at: TownPlace | null, sit: boolean, order: Walk['order'], now: number, spot?: ActSpot): void {
    const far = b.stand.at !== at || b.stand.spot !== spot || spot === 'clearing' || b.stand.walking;
    this.end(b, 'replaced', now);
    // A way around the island has no end to walk to.
    Object.assign(b.stand, { at, sit, follow: false, walking: this.seen === 'open' && far && spot !== 'path' });
    delete b.stand.spot;
    b.walk = { n: ++this.walks, since: now, order };
    if (!b.stand.walking) this.end(b, 'arrived', now);
    this.dirty = true;
  }

  private end(b: Being, outcome: EndReason, now: number): void {
    const w = b.walk;
    b.walk = null;
    delete b.stand.to;
    if (outcome === 'arrived') this.dropNoWay(b);
    if (w?.order) this.events.ended({ ...w.order, outcome, seconds: Math.max(0, Math.round((now - w.since) / 1000)) });
  }

  private together(b: Being): boolean {
    return this.seen === 'open' && !b.stand.walking && b.stand.at !== null && b.stand.at === this.playerAt;
  }

  /** The player asked her where they are both now. */
  private asked(b: Being): boolean {
    return b.order?.by === 'player' && this.together(b);
  }

  /**
   * Something to remember. The others are those the player asked to come too:
   * with one who only sat there on her own day in it, most answers
   * made up what that one had done.
   */
  private noteTogether(now: number): void {
    for (const b of this.beings.values()) {
      if (!this.together(b)) {
        b.met = null;
        continue;
      }
      if (!this.asked(b)) continue;
      const place = b.stand.at!;
      b.order!.touched = now;
      const had = b.met === place ? this.sharedOf(b) : undefined;
      const here = [...this.beings].filter(([, o]) => o !== b && this.asked(o)).map(([id]) => id);
      const others = [...new Set([...(had?.with ?? []), ...here])];
      this.addNews(b, { kind: 'together', place, sat: b.stand.sit || had?.sat === true, ...(others.length ? { with: others } : {}), at: now });
      b.met = place;
    }
  }

  /** Those who are still where they met: it has lasted until now. Kept on disk in steps, for an app that is just closed. */
  private stillTogether(now: number): void {
    for (const b of this.beings.values()) {
      const last = this.sharedOf(b);
      if (!last || b.met === null || b.met !== b.stand.at || !this.together(b)) continue;
      if (Math.floor(last.at / STILL_STEP_MS) !== Math.floor(now / STILL_STEP_MS)) this.dirty = true;
      last.at = now;
    }
  }

  /** The time they spent together ends now. */
  private leave(b: Being, now: number): void {
    const last = this.sharedOf(b);
    if (last && b.met === b.stand.at && this.together(b)) last.at = now;
    b.met = null;
  }

  private sharedOf(b: Being): Extract<TownNews, { kind: 'together' }> | undefined {
    return b.news.find((n) => n.kind === 'together');
  }

  private addNews(b: Being, n: TownNews): void {
    b.news = [...b.news.filter((o) => o.kind !== n.kind), n].slice(-MOST_NEWS);
    this.dirty = true;
  }

  /** For the numbers. */
  kindOf(place: TownPlace | null): string {
    return placeKind(place);
  }
}
