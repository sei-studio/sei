/**
 * Where everybody is in the town of the island home (T845): the one true
 * state. The drawn island shows it and reports back what a figure did; the
 * chat turns read it; both can give an order.
 *
 * What wins, highest first: a real game (or a shared screen), what the player
 * asked for, what she decided herself, her own day (idlePlan).
 *
 * No clock and no disk of its own, so it can be tested: the time comes in
 * with every call, the outside world through TownWorld.
 */
import {
  atPlace,
  homeOf,
  idlePlan,
  lastVisit,
  placeKind,
  placeList,
  resolveTown,
  toPlace,
  TOWN_DOES,
  TOWN_GESTURES,
  TOWN_PLAYER,
  type Roster,
  type TownDo,
  type TownDoing,
  type TownFigure,
  type TownGesture,
  type TownNews,
  type TownPlace,
  type TownSeen,
  type TownSnapshot,
  type TownStand,
} from '../../shared/town';

/** An order ends this long after the player last had anything to do with her. */
export const ORDER_MS = 20 * 60_000;
/** She does not wander off right after a talk. */
export const HOLD_MS = 5 * 60_000;
/** A walk across the whole island takes about 15 s. */
export const WALK_LIMIT_MS = 2 * 60_000;
/** How long she stands at the portal after a game. */
const BACK_HOLD_MS = 60_000;
const BACK_NEWS_MS = 10 * 60_000;
const NEWS_MS = 24 * 60 * 60_000;
/** What they did together is no news while they are still talking. */
const TOGETHER_GAP_MS = 10 * 60_000;
/** A visit is worth a word only after a longer break. */
const VISIT_GAP_MS = 3 * 60 * 60_000;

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
  news: TownNews[];
}

/** What goes to the disk: only what cannot be worked out again. */
export interface SavedBeing {
  at: TownPlace | null;
  sit: boolean;
  order: Order | null;
  lastTalk: number;
  news: TownNews[];
}

export interface ActResult {
  ok: boolean;
  /** For the numbers. */
  code: 'walking' | 'there' | 'already' | 'following' | 'staying' | 'sitting' | 'gesture' | 'unknown_place' | 'bad_input' | 'in_game' | 'not_seen' | 'player_order' | 'not_here' | 'too_far';
  /** What the companion reads. */
  text: string;
  place: TownPlace | null;
}

export class TownState {
  private readonly beings = new Map<string, Being>();
  private roster: Roster = { player: null, members: [], houseOf: new Map() };
  private seen: TownSeen = 'closed';
  private playerAt: TownPlace | null = 'yourHouse';
  private walks = 0;
  /** Something that is stored changed since the last save. */
  dirty = false;

  constructor(
    private readonly events: TownEvents,
    private readonly doingOf: (characterId: string) => TownDoing | null,
    saved: Record<string, SavedBeing> = {},
  ) {
    for (const [id, s] of Object.entries(saved)) {
      this.beings.set(id, {
        stand: { at: s.at, walking: false, sit: s.sit, follow: false, doing: null },
        walk: null,
        order: s.order,
        wasIn: null,
        hold: 0,
        lastTalk: s.lastTalk,
        news: s.news,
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

  snapshot(now: number): TownSnapshot {
    const figures: Record<string, TownFigure> = {};
    for (const [id, b] of this.beings) {
      const plan = b.order || b.stand.doing || b.stand.walking ? null : idlePlan(id, now, this.roster);
      figures[id] = { ...b.stand, walk: b.walk?.n ?? 0, icon: plan && plan.at === b.stand.at ? plan.icon : null, by: b.order?.by ?? 'idle' };
    }
    return { figures };
  }

  saved(): Record<string, SavedBeing> {
    return Object.fromEntries(
      [...this.beings].map(([id, b]) => [id, { at: b.stand.at, sit: b.stand.sit, order: b.order?.do === 'follow' ? null : b.order, lastTalk: b.lastTalk, news: b.news }]),
    );
  }

  /** The one thing worth telling her now, or null. */
  newsFor(id: string, now: number): TownNews | null {
    const b = this.beings.get(id);
    if (!b) return null;
    const fresh = b.news.filter((n) => now - n.at < (n.kind === 'back' ? BACK_NEWS_MS : NEWS_MS));
    const of = (kind: TownNews['kind']): TownNews | undefined => fresh.filter((n) => n.kind === kind).at(-1);
    const together = of('together');
    // Not while they are still there.
    const over = together?.kind === 'together' && now - b.lastTalk > TOGETHER_GAP_MS && (together.place !== b.stand.at || this.playerAt !== together.place || b.stand.walking) ? together : undefined;
    const first = of('no_way') ?? of('back') ?? over;
    if (first) return first;
    if (!b.lastTalk || now - b.lastTalk < VISIT_GAP_MS) return null;
    const visit = lastVisit(id, Math.max(b.lastTalk, now - NEWS_MS / 2), now, this.roster);
    return visit && { kind: 'visit', who: visit.who, at: visit.at };
  }

  /** When the next companion moves on by herself, for the one timer of the open view. */
  nextChange(now: number): number {
    let next = now + 60_000;
    for (const [id, b] of this.beings) {
      if (b.stand.doing || b.order) continue;
      next = Math.min(next, b.hold > now ? b.hold : idlePlan(id, now, this.roster).until);
    }
    return Math.max(next, now + 1000);
  }

  // ── time and the world ────────────────────────────────────────────────

  setRoster(r: Roster): void {
    this.roster = r;
    const ids = new Set(r.members.map((m) => m.id));
    for (const [id, b] of this.beings) {
      if (ids.has(id)) continue;
      this.end(b, 'left', 0);
      this.beings.delete(id);
      this.dirty = true;
    }
  }

  /** Brings everybody up to date: games that started or ended, orders that ran out, her own day. */
  sync(now: number): void {
    let changed = false;
    for (const m of this.roster.members) {
      let b = this.beings.get(m.id);
      if (!b) {
        const plan = idlePlan(m.id, now, this.roster);
        b = { stand: { at: plan.at, walking: false, sit: plan.sit, follow: false, doing: null }, walk: null, order: null, wasIn: null, hold: 0, lastTalk: 0, news: [] };
        this.beings.set(m.id, b);
        changed = true;
      }
      changed = this.world(b, this.doingOf(m.id), now) || changed;
      if (b.walk && now - b.walk.since > WALK_LIMIT_MS) {
        this.end(b, 'timeout', now);
        b.stand.walking = false;
        changed = true;
      }
      if (b.order && now - b.order.touched > ORDER_MS && !this.together(b)) {
        b.order = null;
        b.stand.follow = false;
        this.dirty = true;
        changed = true;
      }
      if (!b.stand.doing && !b.order && b.hold <= now) {
        const plan = idlePlan(m.id, now, this.roster);
        if (plan.at !== b.stand.at || plan.sit !== b.stand.sit) {
          this.leave(b, now);
          this.move(b, plan.at, plan.sit, null, now);
          changed = true;
        }
      }
    }
    if (changed) this.events.changed();
  }

  private world(b: Being, next: TownDoing | null, now: number): boolean {
    const was = b.stand.doing;
    if (next?.kind === 'game' && !next.waiting) b.wasIn = next.game;
    if (JSON.stringify(was) === JSON.stringify(next)) return false;
    b.stand.doing = next;
    const away = next !== null && next.kind !== 'call';
    const wasAway = was !== null && was.kind !== 'call';
    if (away) {
      this.leave(b, now);
      this.end(b, 'game_started', now);
      b.order = null;
      Object.assign(b.stand, { at: next.kind === 'share' ? 'tower' : 'portal', walking: false, sit: false, follow: false });
    } else if (next?.kind === 'call') {
      // Everybody on a call meets at the fire; what is asked for later wins.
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
    const was = this.seen;
    this.seen = seen;
    let changed = false;
    if (playerAt !== this.playerAt) {
      this.playerAt = playerAt;
      for (const b of this.beings.values()) {
        if (b.stand.follow && playerAt === null) b.stand.at = null;
      }
    }
    if (seen !== 'open' && was === 'open') {
      // Nobody watches the last steps: whoever was on the way is there.
      for (const b of this.beings.values()) {
        if (!b.walk) continue;
        this.end(b, 'view_closed', now);
        b.stand.walking = false;
        changed = true;
      }
    }
    if (seen === 'closed') {
      this.playerAt = 'yourHouse';
      for (const b of this.beings.values()) {
        this.leave(b, now);
        if (!b.stand.follow) continue;
        b.stand.follow = false;
        b.order = null;
        changed = true;
      }
    }
    this.noteTogether(now);
    if (changed) this.events.changed();
  }

  /** A figure came to the end of a walk, or found no way. */
  arrived(id: string, walk: number, outcome: 'arrived' | 'stuck', at: TownPlace | null, now: number): void {
    const b = this.beings.get(id);
    if (!b) return;
    if (b.stand.follow) {
      b.stand.at = at;
      b.stand.sit = at === 'campfire';
      this.noteTogether(now);
      return;
    }
    if (!b.walk || b.walk.n !== walk) return;
    const target = b.stand.at;
    this.end(b, outcome === 'stuck' ? 'no_way' : 'arrived', now);
    b.stand.walking = false;
    if (outcome === 'stuck') {
      b.stand.at = at;
      b.stand.sit = false;
      if (b.order && target !== null) this.addNews(b, { kind: 'no_way', place: target, at: now });
      // She stays where she got to; a new try comes with the next order or her own day.
      b.order = null;
      b.hold = now + HOLD_MS;
    }
    this.noteTogether(now);
    this.events.changed();
  }

  /** The player opened her box: she waits where she is. */
  attend(id: string, now: number): void {
    const b = this.beings.get(id);
    if (!b) return;
    b.hold = Math.max(b.hold, now + HOLD_MS);
    if (b.order) b.order.touched = now;
  }

  /** A turn with her was saved. `told`: the news that was in its stamp. */
  talked(id: string, told: TownNews | null, now: number): void {
    this.attend(id, now);
    const b = this.beings.get(id);
    if (!b) return;
    b.lastTalk = now;
    if (told) b.news = b.news.filter((n) => n.at > told.at || n.kind !== told.kind);
    this.dirty = true;
  }

  /** Deleted, or her memory was reset: nothing of what they did here is left. */
  forget(id: string): void {
    const b = this.beings.get(id);
    if (!b) return;
    b.news = [];
    b.lastTalk = 0;
    this.dirty = true;
  }

  // ── orders ────────────────────────────────────────────────────────────

  act(id: string, raw: { do?: unknown; what?: unknown }, by: By, now: number): ActResult {
    const b = this.beings.get(id);
    const r = this.roster;
    const p = r.player ?? 'the player';
    const say = (ok: boolean, code: ActResult['code'], text: string, place: TownPlace | null = b?.stand.at ?? null): ActResult => ({ ok, code, text, place });
    if (!b) return say(false, 'not_here', 'You are not on the island right now.');
    const what = typeof raw.what === 'string' ? raw.what.trim() : '';
    if (!(TOWN_DOES as readonly unknown[]).includes(raw.do)) return say(false, 'bad_input', `do is one of ${TOWN_DOES.join(', ')}.`);
    const action = raw.do as TownDo;
    const d = b.stand.doing;
    if (d && d.kind !== 'call') return say(false, 'in_game', d.kind === 'share' ? `You are watching the screen with ${p} right now.` : 'You are in a game right now, not on the island.');

    if (action === 'gesture') {
      const g = what.toLowerCase() as TownGesture;
      if (!(TOWN_GESTURES as readonly string[]).includes(g)) return say(false, 'bad_input', `For a gesture, what is one of ${TOWN_GESTURES.join(', ')}.`);
      if (this.seen !== 'open') return say(false, 'not_seen', `${p === 'the player' ? 'The player' : p} is not looking at the island right now, so nobody saw it.`);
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
      return say(false, 'player_order', b.stand.follow ? `You are walking around with ${p} right now, because ${p} asked you to.` : `You are ${atPlace(b.stand.at, r, id)} because ${p} asked you to.`);
    }
    if (action === 'stay') return this.stay(b, id, by, now, say);
    if (action === 'follow') return this.follow(b, by, p, now, say);

    if (action === 'sit' && !what) {
      if (b.stand.walking || b.stand.follow) this.stay(b, id, by, now, say);
      this.begin(b, action, by, now);
      b.stand.sit = true;
      this.events.changed();
      return say(true, 'sitting', `You are sitting ${atPlace(b.stand.at, r, id)}.`);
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
      place = other?.stand.at ?? homeOf(r, target.person);
    }
    return this.go(b, id, place, action === 'sit' || place === 'campfire', action, by, now, say);
  }

  private go(b: Being, id: string, place: TownPlace, sit: boolean, action: TownDo, by: By, now: number, say: (ok: boolean, code: ActResult['code'], text: string, place?: TownPlace | null) => ActResult): ActResult {
    const r = this.roster;
    if (b.stand.at === place && !b.stand.follow) {
      const n = b.walk;
      const also = b.stand.sit !== sit && !b.stand.walking;
      this.begin(b, action, by, now, n !== null);
      if (n) n.order = { action, by };
      b.stand.sit = sit;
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

  private follow(b: Being, by: By, p: string, now: number, say: (ok: boolean, code: ActResult['code'], text: string, place?: TownPlace | null) => ActResult): ActResult {
    if (this.seen === 'closed') return say(false, 'not_seen', `${p === 'the player' ? 'The player' : p} is not on the island right now, so there is nobody to walk with.`);
    const already = b.stand.follow;
    if (!already) this.leave(b, now);
    this.begin(b, 'follow', by, now);
    b.stand.follow = true;
    b.stand.walking = false;
    b.stand.sit = false;
    b.stand.at = this.playerAt;
    if (!already) this.events.changed();
    return say(true, 'following', `You are walking along with ${p}.`);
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
    }
    this.events.changed();
    return say(true, 'staying', `You are staying ${b.stand.at === null ? 'where you are' : atPlace(b.stand.at, this.roster, id)}.`);
  }

  // ── inside ────────────────────────────────────────────────────────────

  private touch(b: Being, now: number): void {
    b.hold = Math.max(b.hold, now + HOLD_MS);
    if (b.order) b.order.touched = now;
  }

  /** A new order takes the place of the old one. */
  private begin(b: Being, action: TownDo, by: By, now: number, sameWalk = false): void {
    if (!sameWalk) this.end(b, 'replaced', now);
    b.order = { do: action, by, touched: now };
    b.hold = Math.max(b.hold, now + HOLD_MS);
    b.stand.follow = false;
    this.dirty = true;
  }

  /** Sends her there: on foot while somebody watches, at once otherwise. */
  private move(b: Being, at: TownPlace, sit: boolean, order: Walk['order'], now: number): void {
    const far = b.stand.at !== at || b.stand.walking;
    this.end(b, 'replaced', now);
    Object.assign(b.stand, { at, sit, follow: false, walking: this.seen === 'open' && far });
    b.walk = { n: ++this.walks, since: now, order };
    if (!b.stand.walking) this.end(b, 'arrived', now);
    this.dirty = true;
  }

  private end(b: Being, outcome: EndReason, now: number): void {
    const w = b.walk;
    b.walk = null;
    if (w?.order) this.events.ended({ ...w.order, outcome, seconds: Math.max(0, Math.round((now - w.since) / 1000)) });
  }

  private together(b: Being): boolean {
    return this.seen === 'open' && !b.stand.walking && b.stand.at !== null && b.stand.at === this.playerAt;
  }

  /** The player asked her somewhere and they are both there now: something to remember. */
  private noteTogether(now: number): void {
    for (const b of this.beings.values()) {
      if (!b.order || b.order.by !== 'player' || !this.together(b)) continue;
      const place = b.stand.at!;
      b.order.touched = now;
      const last = b.news.at(-1);
      if (last?.kind === 'together' && last.place === place) last.at = now;
      else this.addNews(b, { kind: 'together', place, sat: b.stand.sit, at: now });
      this.dirty = true;
    }
  }

  /** The time they spent together ends now. */
  private leave(b: Being, now: number): void {
    const last = b.news.at(-1);
    if (last?.kind === 'together' && last.place === b.stand.at && this.together(b)) last.at = now;
  }

  private addNews(b: Being, n: TownNews): void {
    b.news = [...b.news.filter((o) => o.kind !== n.kind), n].slice(-4);
    this.dirty = true;
  }

  /** For the numbers. */
  kindOf(place: TownPlace | null): string {
    return placeKind(place);
  }
}
