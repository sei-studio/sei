/** Who is where, who may send whom, and what a walk comes to (T845). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { homeOf, rosterOf, type TownDoing, type TownFigure, type TownGesture, type TownPlace } from '../../shared/town';
import { actById, playOf, sayAct } from '../../shared/townActs';
import { choiceAt, DayPlan, type Seen, type TownDay, type Traits } from '../../shared/townDay';
import { HOLD_MS, MOST_SEEN, MOST_SEEN_ALL, NO_WAY_NEWS_MS, ORDER_MS, TownState, WALK_LIMIT_MS, type EndReason, type SavedTown } from './townState';

// Many days are played through here: more than a moment on a busy computer.
vi.setConfig({ testTimeout: 60_000 });
const T0 = new Date(2026, 5, 10, 12, 0).getTime();
const MIN = 60_000;
const party = [{ id: 'sui', name: 'Sui', created: '1' }, { id: 'pip', name: 'Pip', created: '2' }, { id: 'lyra', name: 'Lyra', created: '3' }];

let now: number;
let doing: Record<string, TownDoing | null>;
let ended: { action: string; by: string; outcome: EndReason }[];
let gestures: [string, TownGesture][];
let pushes: number;
let s: TownState;
const make = (saved = {}): TownState => {
  const t = new TownState({ changed: () => { pushes++; }, gesture: (id, g) => gestures.push([id, g]), ended: ({ seconds: _, ...e }) => ended.push(e) }, (id) => doing[id] ?? null, saved);
  t.setRoster(rosterOf(party, 'Mika'));
  t.sync(now);
  return t;
};
const fig = (id: string): TownFigure => s.snapshot().figures[id];
const act = (id: string, d: string, what?: string, by: 'player' | 'self' = 'player'): ReturnType<TownState['act']> => s.act(id, { do: d, what }, by, now);
/** The figure really gets there. */
const arrive = (id: string): void => { const f = fig(id); s.arrived(id, f.walk, 'arrived', f.at, now); };
const stamp = (id: string): string => s.stampFor(id, now).text;
/** A turn of hers was saved, with what it told her. */
const turn = (id: string): string => { const { text, told } = s.stampFor(id, now); s.talked(id, told, now); return text; };
/** What the plan of today says about somebody. */
const planned = (id: string, at = now): NonNullable<ReturnType<typeof choiceAt>> => choiceAt(new DayPlan(s.saved().days.at(-1)!, new Map(Object.entries(s.saved().note)), s.saved().plans.at(-1)).run().said.get(id), at)!;
const look = (id: string): string => act(id, 'look').text;
/** Out of the way: what they would do by themselves is another story. */
const away = (...ids: string[]): void => { for (const id of ids) { act(id, 'go', 'tower'); arrive(id); } };

beforeEach(() => {
  now = T0; doing = {}; ended = []; gestures = []; pushes = 0;
  s = make();
  s.view('open', 'yourHouse', now);
});

describe('orders', () => {
  it('go: she is on her way until the figure is there, and only then', () => {
    act('sui', 'go', 'bridge'); arrive('sui'); ended = [];
    const r = act('sui', 'go', 'the campfire');
    expect(r).toMatchObject({ ok: true, code: 'walking', text: 'You are walking to the campfire.', place: 'campfire' });
    expect(fig('sui')).toMatchObject({ at: 'campfire', walking: true, by: 'player' });
    expect(stamp('sui')).toBe('You are walking to the campfire and not there yet.');
    now += 8000;
    arrive('sui');
    expect(fig('sui')).toMatchObject({ at: 'campfire', walking: false, sit: true });
    expect(stamp('sui')).toMatch(/You are sitting at the campfire\b/);
    expect(ended).toEqual([{ action: 'go', by: 'player', outcome: 'arrived' }]);
  });
  it('a report about an older walk changes nothing', () => {
    act('sui', 'go', 'bridge');
    const old = fig('sui').walk;
    act('sui', 'go', 'jetty');
    s.arrived('sui', old, 'arrived', 'bridge', now);
    expect(fig('sui')).toMatchObject({ at: 'jetty', walking: true });
    expect(ended).toEqual([{ action: 'go', by: 'player', outcome: 'replaced' }]);
  });
  it('no way there: she is told, and is where she got to', () => {
    act('sui', 'go', 'bridge');
    s.arrived('sui', fig('sui').walk, 'stuck', null, now);
    expect(fig('sui')).toMatchObject({ at: null, walking: false });
    expect(stamp('sui')).toBe('You could not get to the bridge.');
    expect(ended.at(-1)?.outcome).toBe('no_way');
  });
  it('a walk that led nowhere is old news after a new order, at the next arrival and after a few minutes', () => {
    const stuck = (): void => { act('sui', 'go', 'bridge'); s.arrived('sui', fig('sui').walk, 'stuck', null, now); expect(s.newsFor('sui', now)?.kind).toBe('no_way'); };
    stuck();
    act('sui', 'go', 'jetty');
    expect(stamp('sui')).not.toContain('could not');
    arrive('sui');
    now += 60 * MIN; s.sync(now);
    expect(stamp('sui')).not.toContain('could not');
    stuck();
    act('sui', 'follow'); act('sui', 'stay');
    expect(stamp('sui')).not.toContain('could not');
    stuck();
    s.sync((now += HOLD_MS + 20 * MIN)); arrive('sui');
    expect(s.newsFor('sui', now)?.kind).not.toBe('no_way');
    stuck();
    now += NO_WAY_NEWS_MS + 1;
    expect(stamp('sui')).not.toContain('could not');
    // And not from a file either.
    stuck();
    act('sui', 'go', 'bridge'); arrive('sui');
    expect(JSON.stringify(s.saved())).not.toContain('no_way');
  });
  it('unknown places are refused with the list, and she does not move', () => {
    const before = fig('sui');
    const r = act('sui', 'go', 'cinema');
    expect(r).toMatchObject({ ok: false, code: 'unknown_place' });
    expect(r.text).toMatch(/^There is no such place here\. The places are: campfire, /);
    expect(fig('sui')).toEqual(before);
    for (const bad of [{}, { do: 'fly' }, { do: 'go' }, { do: 'gesture', what: 'salute' }, { do: 5 }, null]) expect(s.act('sui', (bad ?? {}) as never, 'player', now).ok).toBe(false);
    expect(act('nobody', 'go', 'bridge').code).toBe('not_here');
  });
  it('already there is no walk', () => {
    act('sui', 'go', 'bridge'); arrive('sui'); ended = [];
    expect(act('sui', 'go', 'bridge')).toMatchObject({ ok: true, code: 'already', text: 'You are already on the bridge.' });
    expect(fig('sui').walking).toBe(false);
    expect(ended).toEqual([]);
  });
  it('to a person: where that person is, or along with the player on open ground', () => {
    act('pip', 'go', 'jetty'); arrive('pip');
    expect(act('sui', 'go', 'Pip').place).toBe('jetty');
    s.view('open', 'bridge', now);
    expect(act('sui', 'go', 'Mika').place).toBe('bridge');
    s.view('open', null, now);
    expect(act('sui', 'go', 'Mika').code).toBe('following');
  });
  it('stay in the middle of a walk stops her there', () => {
    act('sui', 'go', 'bridge');
    expect(act('sui', 'stay')).toMatchObject({ ok: true, text: 'You are staying where you are.' });
    expect(fig('sui')).toMatchObject({ at: null, walking: false });
    expect(act('pip', 'stay').text).toMatch(/^You are staying (at|on|under|by) /);
  });
  it('sit where she is, or there', () => {
    act('sui', 'go', 'jetty'); arrive('sui');
    expect(act('sui', 'sit').text).toBe('You are sitting on the jetty.');
    expect(act('sui', 'sit', 'big tree')).toMatchObject({ code: 'walking' });
    expect(fig('sui')).toMatchObject({ at: 'bigTree', sit: true, walking: true });
  });
  it('only the one who was asked moves', () => {
    const [a, b] = [fig('sui'), fig('lyra')];
    act('pip', 'go', 'bridge');
    expect([fig('sui'), fig('lyra')]).toEqual([a, b]);
    expect(fig('pip')).toMatchObject({ at: 'bridge', walking: true });
  });
  it('gestures only when somebody sees them', () => {
    expect(act('sui', 'gesture', 'Wave')).toMatchObject({ ok: true, text: 'You are waving.' });
    s.view('covered', 'yourHouse', now);
    expect(act('sui', 'gesture', 'wave')).toMatchObject({ ok: false, code: 'not_seen' });
    expect(gestures).toEqual([['sui', 'wave']]);
  });
  it('a hug goes to the player first', () => {
    s.view('open', 'bridge', now);
    act('sui', 'go', 'jetty'); arrive('sui');
    expect(act('sui', 'gesture', 'hug').text).toBe('You are going over to the player for a hug.');
    expect(fig('sui')).toMatchObject({ at: 'bridge', walking: true });
  });
});

describe('following', () => {
  it('goes where the player goes until she is told to stay', () => {
    away('pip', 'lyra');
    act('sui', 'go', 'jetty'); arrive('sui');
    expect(act('sui', 'follow')).toMatchObject({ ok: true, code: 'following' });
    expect(fig('sui')).toMatchObject({ follow: true, walking: true, at: null });
    s.arrived('sui', fig('sui').walk, 'arrived', 'yourHouse', now);
    expect(fig('sui')).toMatchObject({ follow: true, walking: false, at: 'yourHouse' });
    s.view('open', null, now);
    expect(stamp('sui')).toContain('You are walking around with the player.');
    s.view('open', 'jetty', now);
    s.arrived('sui', 0, 'arrived', 'jetty', now);
    expect(stamp('sui')).toContain('You are on the jetty with the player.');
    act('sui', 'stay');
    s.view('open', 'bridge', now);
    expect(fig('sui')).toMatchObject({ follow: false, at: 'jetty' });
  });
  it('goes on under a covering screen and ends when the island closes', () => {
    act('sui', 'go', 'jetty'); arrive('sui');
    act('sui', 'follow');
    s.view('covered', 'bridge', now);
    expect(fig('sui')).toMatchObject({ follow: true, walking: false, at: 'bridge' });
    s.view('covered', 'tower', now);
    expect(fig('sui')).toMatchObject({ follow: true, at: 'tower' });
    s.view('closed', null, now);
    expect(fig('sui').follow).toBe(false);
    expect(act('sui', 'follow')).toMatchObject({ ok: false, code: 'not_seen' });
  });
});

describe('what a turn is told', () => {
  it('nothing while she has her own day and the player is somewhere else', () => {
    s.view('open', 'yourHouse', now);
    // A whole afternoon, with her own walks in it.
    for (let i = 0; i < 40; i++) { now += 6 * MIN; s.sync(now); expect(stamp('pip')).toBe(''); }
    s.view('covered', 'yourHouse', now);
    expect(stamp('pip')).toBe('');
  });
  it('a walk on every turn until it is over, then once where it brought her', () => {
    away('pip', 'lyra');
    act('sui', 'go', 'bridge'); arrive('sui');
    act('sui', 'go', 'jetty');
    expect([turn('sui'), turn('sui')]).toEqual(Array(2).fill('You are walking to the jetty and not there yet.'));
    arrive('sui');
    expect([turn('sui'), turn('sui')]).toEqual(['You are on the jetty.', '']);
  });
  it('that the player is beside her: once, again after a break, and again at another place', () => {
    away('lyra'); act('pip', 'go', 'campfire'); arrive('pip');
    act('sui', 'go', 'campfire'); arrive('sui'); turn('sui');
    s.view('open', 'campfire', now);
    // Read but never saved: she does not know it yet.
    stamp('sui');
    const here = 'You are sitting at the campfire with the player and Pip.';
    expect([turn('sui'), turn('sui')]).toEqual([here, '']);
    away('pip');
    now += 11 * MIN; s.sync(now);
    expect([turn('sui'), turn('sui')]).toEqual(['You are sitting at the campfire with the player.', '']);
    s.view('open', 'bridge', now); act('sui', 'go', 'bridge'); arrive('sui');
    expect([turn('sui'), turn('sui')]).toEqual(['You are on the bridge with the player.', '']);
  });
  it('look says where everybody is, on a call under its screen too, and moves nobody', () => {
    const did = sayAct(fig('sui').own!, 'sui', s.people).replace('You are', 'Before that you were');
    act('sui', 'go', 'jetty'); arrive('sui'); act('pip', 'go', 'jetty'); arrive('pip'); act('lyra', 'go', 'bridge'); arrive('lyra');
    const before = JSON.stringify(s.snapshot());
    const said = `You look around. You are on the jetty with Pip. ${did} The figure of the player is at their own house. Lyra is on the bridge.`;
    expect(act('sui', 'look', undefined, 'self')).toMatchObject({ ok: true, code: 'looked', text: said });
    s.view('covered', 'yourHouse', now);
    expect(look('sui')).toBe(said);
    expect(JSON.stringify(s.snapshot())).toBe(before);
    // An island that is gone has nobody of the player's on it.
    s.view('closed', null, now);
    expect(look('sui')).toBe(`You look around. You are on the jetty with Pip. ${did} Lyra is on the bridge.`);
  });
});

describe('who wins', () => {
  it('a game beats an order, and takes her through the portal', () => {
    act('sui', 'go', 'bridge');
    doing.sui = { kind: 'game', game: 'Minecraft' };
    s.sync((now += 1000));
    expect(fig('sui')).toMatchObject({ at: 'portal', walking: false, by: 'idle' });
    expect(ended).toEqual([{ action: 'go', by: 'player', outcome: 'game_started' }]);
    expect(act('sui', 'go', 'bridge')).toMatchObject({ ok: false, code: 'in_game' });
    doing.sui = null;
    s.sync((now += 30 * MIN));
    expect(look('sui')).toContain('You are at the portal.');
    expect(stamp('sui')).toBe('You just came back from Minecraft with the player.');
    turn('sui');
    expect(stamp('sui')).not.toContain('came back');
  });
  it('a world she never got into is nothing to come back from', () => {
    doing.sui = { kind: 'game', game: 'Minecraft', waiting: true };
    s.sync(now);
    doing.sui = null;
    s.sync((now += MIN));
    expect(s.newsFor('sui', now)).toBeNull();
  });
  it('the player beats her own idea, and her own idea beats her day', () => {
    act('sui', 'go', 'bridge'); arrive('sui');
    const r = act('sui', 'go', 'jetty', 'self');
    expect(r).toMatchObject({ ok: false, code: 'player_order', text: 'You are on the bridge because the player asked you to.' });
    expect(act('sui', 'go', 'the bridge', 'self')).toMatchObject({ ok: true, code: 'already', text: 'You are on the bridge.' });
    expect(act('sui', 'stay', undefined, 'self').ok).toBe(true);
    expect(act('sui', 'follow', undefined, 'self').code).toBe('player_order');
    expect(fig('sui').by).toBe('player');
    expect(act('sui', 'gesture', 'laugh', 'self').ok).toBe(true);
    expect(act('pip', 'go', 'jetty', 'self').ok).toBe(true);
    arrive('pip');
    s.sync((now += 15 * MIN));
    expect(fig('pip')).toMatchObject({ at: 'jetty', by: 'self' });
  });
  it('an order ends 20 minutes after they last had to do with each other', () => {
    act('sui', 'go', 'bridge'); arrive('sui');
    now += ORDER_MS - MIN; s.talked('sui', null, now); s.sync(now);
    now += ORDER_MS - MIN; s.sync(now);
    expect(fig('sui').at).toBe('bridge');
    now += 2 * MIN; s.sync(now);
    expect(fig('sui')).toMatchObject({ at: playOf(planned('sui'), 'sui', s.people)!.where.place, by: 'idle', own: planned('sui') });
  });
  it('but not while the player stands there with her', () => {
    act('sui', 'go', 'bridge'); arrive('sui');
    s.view('open', 'bridge', now);
    s.sync((now += 2 * ORDER_MS));
    expect(fig('sui').at).toBe('bridge');
  });
  it('a call brings them to the fire; what is asked for later wins', () => {
    doing.sui = doing.pip = { kind: 'call' };
    s.sync(now);
    expect([fig('sui').at, fig('pip').at]).toEqual(['campfire', 'campfire']);
    act('pip', 'go', 'bridge'); arrive('pip');
    s.sync((now += 10 * MIN));
    expect([fig('sui').at, fig('pip').at]).toEqual(['campfire', 'bridge']);
  });
  it('she does not walk off right after a talk', () => {
    s.talked('sui', null, now);
    const at = fig('sui').at;
    for (let t = now; t < now + HOLD_MS; t += MIN) { s.sync(t); expect(s.snapshot().figures.sui.at).toBe(at); }
  });
});

describe('nobody looks', () => {
  beforeEach(() => s.view('closed', null, now));
  it('she is there at once, and nothing waits for a figure', () => {
    act('lyra', 'go', 'bridge'); act('pip', 'go', 'tower');
    expect(act('sui', 'go', 'bridge')).toMatchObject({ ok: true, code: 'there', text: 'You are on the bridge now.' });
    expect(fig('sui')).toMatchObject({ at: 'bridge', walking: false });
    expect(stamp('sui')).toBe('You are on the bridge with Lyra.');
  });
  it('whoever was on the way is there when the view closes', () => {
    s.view('open', 'yourHouse', now);
    act('sui', 'go', 'bridge');
    s.view('covered', 'yourHouse', now);
    expect(fig('sui')).toMatchObject({ at: 'bridge', walking: false });
    expect(ended.at(-1)?.outcome).toBe('view_closed');
  });
  it('her day goes on by the clock alone', () => {
    for (let m = 0; m < 600; m += 23) { s.sync(now + m * MIN); expect(s.snapshot().figures.pip.own).toEqual(planned('pip', now + m * MIN)); }
  });
});

describe('what is worth telling', () => {
  it('time together counts when she was already where the player asked her to come', () => {
    s.view('open', 'campfire', now);
    act('sui', 'go', 'campfire', 'self'); arrive('sui');
    expect(act('sui', 'go', 'campfire').code).toBe('already');
    now += 5 * 60 * MIN; s.sync(now);
    s.view('open', 'yourHouse', now);
    expect(s.newsFor('sui', now)).toMatchObject({ kind: 'together', place: 'campfire', sat: true });
  });
  it('time together ends when the player walks away, and not before', () => {
    now = new Date(2026, 11, 28, 14, 35).getTime();
    s.view('open', 'campfire', now); act('sui', 'go', 'campfire'); arrive('sui');
    now = new Date(2026, 11, 28, 19, 47).getTime(); s.view('open', 'yourHouse', now);
    now += 95 * MIN; s.sync(now);
    expect(turn('sui')).toMatch(/ together today until about 19:40\.$/);
    expect(turn('sui')).toMatch(/ together today until about 19:40\.$/);
  });
  it('a closed app has lost at most the last minutes of it', () => {
    now = new Date(2026, 11, 28, 14, 30).getTime();
    s.view('open', 'campfire', now); act('sui', 'go', 'campfire'); arrive('sui');
    now = new Date(2026, 11, 28, 16, 0).getTime(); s.sync(now);
    s = make(JSON.parse(JSON.stringify(s.saved()))); now += 60 * MIN; s.sync(now);
    expect(turn('sui')).toMatch(/ until about 16:00\.$/);
  });
  /** The player asks her there, both are there for five minutes, and the player goes home. */
  const meet = (place: TownPlace, id = 'sui'): void => {
    s.view('open', place, now); act(id, 'go', place); arrive(id);
    now += 5 * MIN; s.view('open', 'yourHouse', now); act(id, 'go', 'home'); arrive(id);
    now += 30 * MIN; s.sync(now); turn(id);
  };
  it('time together is in every turn once it is over, until the evening of the next day', () => {
    now = new Date(2026, 11, 28, 20, 0).getTime();
    s.view('open', 'bridge', now); act('sui', 'go', 'bridge'); arrive('sui');
    expect(s.newsFor('sui', now)).toBeNull();
    now += 5 * MIN; s.view('open', 'yourHouse', now);
    expect(s.newsFor('sui', now)).toMatchObject({ kind: 'together', place: 'bridge' });
    now += 60 * MIN; s.sync(now); turn('sui');
    const told = turn('sui');
    expect(told).toMatch(/^Sui(, | and )the player.* were on the bridge together today until about \d\d:\d0\.$/);
    for (let i = 0; i < 10; i++) { now += MIN; expect(turn('sui')).toBe(told); }
    s = make(JSON.parse(JSON.stringify(s.saved()))); s.sync(now);
    expect(turn('sui')).toBe(told);
    expect(s.newsFor('pip', now)?.kind).not.toBe('together');
    now = new Date(2026, 11, 29, 17, 59).getTime(); s.sync(now);
    expect(turn('sui')).toBe(told.replace('today', 'yesterday'));
    now += MIN; s.sync(now);
    expect(turn('sui')).toBe('');
  });
  it('the newest time together takes the place of the one before', () => {
    meet('campfire'); meet('jetty');
    expect(turn('sui')).toMatch(/^Sui(, | and )the player.* on the jetty together today until about \d\d:\d0\.$/);
  });
  it('a game or a walk that led nowhere is told once, then the time together again', () => {
    meet('bridge');
    const shared = turn('sui');
    expect(shared).toContain('on the bridge together');
    doing.sui = { kind: 'game', game: 'Minecraft' }; s.sync(now);
    now += 20 * MIN; doing = {}; s.sync(now);
    expect(turn('sui')).toBe('You just came back from Minecraft with the player.');
    expect(turn('sui')).toBe(shared);
  });
  it('names the companions who were there, also one who came later or went before the end', () => {
    s.view('open', 'bridge', now);
    act('sui', 'go', 'bridge'); arrive('sui');
    act('lyra', 'go', 'bridge'); arrive('lyra');
    now += MIN; act('lyra', 'go', 'jetty'); arrive('lyra');
    act('pip', 'go', 'bridge'); arrive('pip');
    now += MIN; s.view('open', 'yourHouse', now);
    const sui = s.newsFor('sui', now), pip = s.newsFor('pip', now);
    expect(sui?.kind === 'together' && [...sui.with!].sort()).toEqual(['lyra', 'pip']);
    expect(pip).toMatchObject({ kind: 'together', with: ['sui'] });
  });
  it('a visit is told only from the time that was really her own', () => {
    // Every day of two months: a long talk-free day, with a game in the middle of it for her or for Pip.
    let told = 0;
    for (const player of ['sui', 'pip', null]) for (let d = 0; d < 60; d++) {
      now = new Date(2026, 5, 1 + d, 9, 0).getTime();
      doing = {};
      s = make();
      for (const id of ['sui', 'pip', 'lyra']) s.talked(id, null, now);
      const from = now + 60 * MIN, to = from + 5 * 60 * MIN;
      if (player) doing[player] = { kind: 'game', game: 'Minecraft' };
      now = from; s.sync(now);
      doing = {};
      now = to; s.sync(now);
      now = to + 60 * MIN; s.sync(now);
      s.talked('sui', s.newsFor('sui', now)?.kind === 'back' ? { news: s.newsFor('sui', now), place: null } : null, player === 'sui' ? now - 4 * 60 * MIN : s.saved().beings.sui.lastTalk);
      const n = s.newsFor('sui', now);
      if (n?.kind !== 'visit') continue;
      told++;
      const b = planned('sui', n.at - 1);
      expect(b.host, `day ${d}`).toBe(n.who);
      const busy = (id: string): boolean => player === id && b.from < to && b.until > from;
      expect(busy('sui') || busy(n.who), `day ${d}, ${player} in a game`).toBe(false);
    }
    expect(told).toBeGreaterThan(10);
  });
  it('nor from a time in which the town was not shown, or from before it was started again in a game', () => {
    const visits = (): boolean => s.newsFor('sui', now)?.kind === 'visit';
    const day = (): void => { now = T0; s = make(); s.talked('sui', null, now); };
    let seen = 0;
    for (let d = 0; d < 40; d++) {
      day(); now += d * 24 * 60 * MIN; s.talked('sui', null, now);
      const start = now;
      now += 8 * 60 * MIN; s.sync(now); seen += Number(visits());
      s.lost(); s.sync(now);
      expect(visits()).toBe(false);
      now = start; doing.sui = { kind: 'game', game: 'Minecraft' }; s.sync(now);
      const saved = JSON.parse(JSON.stringify(s.saved()));
      doing = {}; now += 8 * 60 * MIN; s = make(saved);
      expect(visits()).toBe(false);
    }
    expect(seen).toBeGreaterThan(3);
  });
  it('what is new on her house is told once, the newest only, and what the player gave comes first', () => {
    s.built('sui', { slot: 'roof_top', part: 'moon vane' }, 'self', now);
    s.built('sui', { slot: 'garden_left', part: 'ball lamp', find: 'amber' }, 'self', now);
    s.built('sui', { slot: 'wall', part: 'ladder' }, 'player', now);
    s = make(JSON.parse(JSON.stringify(s.saved())) as never);
    now += 24 * 60 * MIN;
    expect(turn('sui')).toBe("Yesterday the player gave Sui a ladder, and it is now on the wall of Sui's house.");
    expect(turn('sui')).toBe("Yesterday Sui put a ball lamp made of amber in front of Sui's house.");
    expect(turn('sui')).toBe('');
    expect(stamp('pip')).toBe('');
    s.built('nobody', { slot: 'roof' }, 'self', now);
    s.built('sui', { slot: 'roof' }, 'self', now);
    now += 3 * 24 * 60 * MIN;
    expect(stamp('sui')).toBe("A few days ago Sui painted the roof of Sui's house.");
    now += 20 * 24 * 60 * MIN;
    expect(stamp('sui')).toBe('');
  });
  it('is forgotten with her memory', () => {
    s.view('open', 'campfire', now); act('sui', 'go', 'campfire'); arrive('sui');
    s.forget('sui');
    now += 60 * MIN; s.view('open', 'yourHouse', now);
    expect(s.newsFor('sui', now)).toBeNull();
    s = make(JSON.parse(JSON.stringify(s.saved()))); s.sync(now);
    expect(s.newsFor('sui', now)).toBeNull();
  });
});

it('a figure that never reports does not walk for ever', () => {
  act('sui', 'go', 'bridge');
  s.sync((now += WALK_LIMIT_MS + 1));
  expect(fig('sui')).toMatchObject({ at: 'bridge', walking: false });
  expect(ended.at(-1)?.outcome).toBe('timeout');
});
it('an order survives a restart, following does not', () => {
  act('sui', 'go', 'bridge'); arrive('sui'); act('pip', 'follow');
  const saved = JSON.parse(JSON.stringify(s.saved()));
  s = make(saved);
  expect(fig('sui')).toMatchObject({ at: 'bridge', by: 'player' });
  expect(fig('pip')).toMatchObject({ follow: false, by: 'idle' });
});
it('whoever only could not be read is not in the town for a while, and keeps their order', () => {
  act('sui', 'go', 'bridge'); arrive('sui');
  s.unread = ['sui'];
  s.setRoster(rosterOf(party.slice(1), 'Mika'));
  s.sync(now);
  expect(Object.keys(s.snapshot().figures)).toEqual(['pip', 'lyra']);
  expect(s.saved().beings.sui).toMatchObject({ at: 'bridge', order: { do: 'go', by: 'player' } });
  s.unread = [];
  s.setRoster(rosterOf(party, 'Mika'));
  s.sync(now);
  expect(fig('sui')).toMatchObject({ at: 'bridge', by: 'player' });
  // Really gone while she was away.
  s.unread = ['sui'];
  s.setRoster(rosterOf(party.slice(1), 'Mika'));
  s.unread = [];
  s.setRoster(rosterOf(party.slice(1), 'Mika'));
  expect(s.saved().beings.sui).toBeUndefined();
});
it('and their day goes on as if they had been there', () => {
  s.setRoster(rosterOf(party, 'Mika')); s.sync(now);
  s.unread = ['sui'];
  s.setRoster(rosterOf(party.slice(1), 'Mika')); s.sync(now);
  expect(s.saved().days.at(-1)!.people.find((p) => p.id === 'sui')).not.toHaveProperty('left');
  now += 90 * MIN; s.sync(now);
  // Nobody does something with somebody who is not to be seen.
  for (const f of Object.values(s.snapshot().figures)) expect(f.own?.with ?? []).not.toContain('sui');
  s.unread = [];
  s.setRoster(rosterOf(party, 'Mika')); s.sync(now);
  const was = s.saved().days.at(-1)!.people.find((p) => p.id === 'sui')!;
  expect([was.came, was.left]).toEqual([undefined, undefined]);
});
it('whoever leaves the party leaves the town', () => {
  s.setRoster(rosterOf(party.slice(0, 2), 'Mika'));
  s.sync(now);
  expect(Object.keys(s.snapshot().figures)).toEqual(['sui', 'pip']);
});

describe('her own day', () => {
  /** Time passes, and every figure gets where it goes. */
  const pass = (min: number): void => { for (let i = 0; i < min; i++) { now += MIN; s.sync(now); for (const id of Object.keys(s.snapshot().figures)) if (fig(id).walking) arrive(id); } };
  const settle = (): void => { for (const id of Object.keys(s.snapshot().figures)) if (fig(id).walking) arrive(id); };
  const noted = (id: string): Seen[] => s.saved().note[id] ?? [];
  /** On to the moment a scene for two begins, with everybody free. Returns the two. */
  const scene = (): [string, string] => {
    for (let i = 0; i < 3000; i++) { pass(1); const f = Object.entries(s.snapshot().figures).find(([, x]) => x.own?.with.length === 1 && x.own.role === 0); if (f) return [f[0], f[1].own!.with[0]]; }
    throw new Error('no scene');
  };

  it('goes from one thing to the next, and stays with what she began when the plan is told more', () => {
    const own = fig('sui').own!;
    pass(1);
    s.setFacts([{ need: 'plant', name: 'oak', spot: 'home:0' }], now);
    s.setRoster(rosterOf([...party, { id: 'new', name: 'New', created: '4' }], 'Mika'));
    s.sync(now);
    expect(fig('sui').own).toEqual(own);
    expect(fig('new').walking).toBe(false);
    expect(fig('new').own!.with).toEqual([]);
    const seen = new Set<string>();
    for (let i = 0; i < 180; i++) { pass(1); const f = fig('sui'); expect(f.own!.from).toBeLessThanOrEqual(now); expect(f.own!.until).toBeGreaterThan(now); seen.add(f.own!.act); }
    expect(seen.size).toBeGreaterThan(7);
  });
  it('is where the play is, sits when the play sits, and is on her way first', () => {
    for (let i = 0; i < 300; i++) {
      now += MIN; s.sync(now);
      for (const id of ['sui', 'pip', 'lyra']) {
        const f = fig(id), p = playOf(f.own!, id, s.people)!;
        expect([f.at, f.spot ?? null, f.sit]).toEqual([p.where.place, p.where.spot, actById(p.id)!.poses[0].startsWith('sit')]);
        // Around the island is no way to somewhere.
        if (f.spot === 'path') expect(f.walking).toBe(false);
        if (f.walking) arrive(id);
      }
    }
  });
  it('says what she does when she is there, and that she is walking before', () => {
    let walked = 0, did = 0;
    for (let i = 0; i < 200; i++) {
      now += MIN; s.sync(now);
      const f = fig('sui');
      if (f.walking) { walked++; expect(look('sui')).toMatch(/^You look around\. You are walking /); arrive('sui'); }
      for (const o of f.own!.with) if (fig(o).walking) arrive(o);
      did++;
      expect(look('sui')).toContain(sayAct(fig('sui').own!, 'sui', s.people));
      // Nothing of it in a normal message.
      expect(stamp('sui')).toBe('');
    }
    expect(walked).toBeGreaterThan(5);
    expect(did).toBe(200);
  });
  it('an order goes first, she knows for 20 minutes from what it took her, and then goes on with her day', () => {
    settle();
    const was = fig('sui').own!;
    act('sui', 'go', 'bridge'); arrive('sui');
    expect(fig('sui').own).toBeUndefined();
    const past = sayAct(was, 'sui', s.people).replace('You are', 'Before that you were');
    expect(look('sui')).toContain(past);
    act('sui', 'go', 'jetty'); arrive('sui');
    now += 19 * MIN;
    expect(look('sui')).toContain(past);
    now += 2 * MIN;
    expect(look('sui')).not.toContain('Before that');
    now += ORDER_MS; s.sync(now);
    expect(fig('sui').own).toBeDefined();
    settle();
    expect(look('sui')).not.toContain('Before that');
  });
  it('her own idea, and a way she was still on, are nothing she was called away from', () => {
    settle();
    act('sui', 'go', 'bridge', 'self'); arrive('sui');
    expect(look('sui')).not.toContain('Before that');
    while (!fig('pip').walking) { now += MIN; s.sync(now); }
    act('pip', 'go', 'bridge'); arrive('pip');
    expect(look('pip')).not.toContain('Before that');
  });
  it('a call and a game go first too', () => {
    settle();
    const says = sayAct(fig('sui').own!, 'sui', s.people);
    doing.sui = { kind: 'call' }; s.sync(now);
    expect(fig('sui').own).toBeUndefined(); arrive('sui');
    expect(look('sui')).toContain(says.replace('You are', 'Before that you were'));
    doing.sui = { kind: 'game', game: 'Minecraft' }; s.sync(now);
    expect(fig('sui')).toMatchObject({ at: 'portal' });
    expect(fig('sui').own).toBeUndefined();
    expect(fig('sui').spot).toBeUndefined();
    doing.sui = null; s.sync((now += MIN));
    expect(look('sui')).not.toContain('Before that');
    pass(3);
    expect(fig('sui').own).toBeDefined();
  });
  it('when one of two is called away the other goes on alone, and the scene does not come back', () => {
    let alone = 0;
    for (let k = 0; k < 6; k++) {
      const [a, b] = scene();
      settle();
      const was = fig(a).own!;
      expect(look(a)).toContain(sayAct(was, a, s.people));
      act(b, 'go', 'bridge'); s.sync(now);
      expect(fig(a).own).toMatchObject({ with: [], from: now, until: was.until });
      expect(fig(a).own!.act).not.toBe(was.act);
      if (fig(a).own!.act !== 'sleep') alone++;
      arrive(b); settle();
      expect(look(a)).not.toContain(sayAct(was, a, s.people));
      act(b, 'stay');
      pass(ORDER_MS / MIN + 2);
      expect(fig(b).own).toBeDefined();
    }
    expect(alone).toBeGreaterThan(4);
  });
  it('talking to one of two keeps both there', () => {
    const [a, b] = scene();
    settle();
    const own = fig(a).own!;
    now = own.until - MIN; s.sync(now);
    s.attend(b, now);
    now += 4 * MIN; s.sync(now);
    expect([fig(a).own, fig(b).own?.from]).toEqual([own, own.from]);
    expect(look(b)).toContain(sayAct(fig(b).own!, b, s.people));
    now += 2 * MIN; s.sync(now);
    expect(fig(a).own!.from).toBeGreaterThan(own.from);
  });
  it('one who is held somewhere else is not waited for', () => {
    for (let k = 0; k < 3; k++) {
      // A scene of the plan begins while the other one is asked for something.
      const plan = new DayPlan(s.saved().days.at(-1)!, new Map(Object.entries(s.saved().note)), s.saved().plans.at(-1)).run().said;
      const c = plan.get('sui')!.find((x) => x.from > now + 6 * MIN && x.with.length === 1);
      if (!c) { pass(60); continue; }
      while (now < c.from - MIN) pass(1);
      act(c.with[0], 'go', 'bridge');
      pass(2);
      if (fig('sui').own!.from >= c.from) expect(fig('sui').own!.with).toEqual([]);
      pass(30);
    }
  });
  it('a body that cannot do it after all does something else', () => {
    const only = (arms: boolean): Map<string, { likes: string[]; kind: 'person'; arms: boolean }> => new Map(party.map((p) => [p.id, { likes: [], kind: 'person', arms }]));
    for (let i = 0; i < 400; i++) {
      pass(1);
      const own = fig('sui').own!;
      if (actById(own.act)!.painted !== 'no') continue;
      s.setRoster(rosterOf(party, 'Mika'), only(false)); s.sync(now);
      expect(fig('sui').own!.act).not.toBe(own.act);
      expect(actById(fig('sui').own!.act)!.painted).not.toBe('no');
      return;
    }
    throw new Error('never');
  });

  it('the note has what was really on the screen, once, when she is there', () => {
    s = make(); // closed
    for (let i = 0; i < 60; i++) { now += MIN; s.sync(now); }
    expect(s.saved().note).toEqual({});
    s.view('covered', 'yourHouse', now); pass(20);
    expect(s.saved().note).toEqual({});
    s.view('open', 'yourHouse', now);
    for (const id of ['sui', 'pip', 'lyra']) expect(noted(id)).toHaveLength(1);
    let before = 1;
    for (;;) {
      const own = fig('sui').own;
      do { now += MIN; s.sync(now); } while (fig('sui').own === own);
      if (fig('sui').walking) break;
      // The next thing is where she stands already.
      before++;
    }
    expect(noted('sui')).toHaveLength(before);
    arrive('sui');
    expect(noted('sui')).toHaveLength(before + 1);
    expect(noted('sui').at(-1)![0]).toBe(actById(fig('sui').own!.act)!.n);
    s.view('closed', null, now); s.view('open', 'yourHouse', now);
    // Started again in the middle of it.
    s = make(JSON.parse(JSON.stringify(s.saved()))); s.view('open', 'yourHouse', now);
    expect(noted('sui')).toHaveLength(before + 1);
  });
  it('an order and sleep are nothing for the note', () => {
    settle();
    act('sui', 'go', 'bridge'); arrive('sui');
    const n = noted('sui').length;
    s.sync(now); s.view('open', 'bridge', now);
    expect(noted('sui')).toHaveLength(n);
    now = new Date(2026, 5, 11, 3).getTime(); s = make(s.saved()); s.view('open', 'yourHouse', now);
    const slept = ['sui', 'pip', 'lyra'].filter((id) => fig(id).own?.act === 'sleep');
    expect(slept.length).toBeGreaterThan(0);
    expect(slept.every((id) => fig(id).icon === 'zzz')).toBe(true);
    expect(Object.values(s.saved().note).flat().every((r) => r[0] > 0)).toBe(true);
  });
  it('stays small: a month, so many for each and in all, and in order after a wrong clock', () => {
    const start = now;
    const minute = (t: number): number => Math.floor(t / MIN);
    const old = Array.from({ length: MOST_SEEN }, (_, i): Seen => [1 + (i % 200), 0, 0, minute(now) - 40 * 1440 + i * 150]);
    const many = Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`old${k}`, Array.from({ length: 300 }, (_, i): Seen => [1 + i, 0, 0, minute(now) - 20 * 1440 + i])]));
    s = make({ beings: {}, days: [], note: { sui: old, ...many } }); s.view('open', 'yourHouse', now);
    expect(noted('sui').every((r) => r[3] > minute(now) - 31 * 1440)).toBe(true);
    const all = Object.values(s.saved().note).flat().length;
    expect(all).toBeLessThanOrEqual(MOST_SEEN_ALL);
    expect(noted('sui').at(-1)![3]).toBe(minute(now));
    expect(JSON.stringify(s.saved()).length).toBeLessThan(200 * 1024);
    // Two days ahead by mistake, and back.
    s = make({}); s.view('open', 'yourHouse', now);
    now += 2 * 24 * 60 * MIN; s.sync(now); settle();
    now = start + 60 * MIN; s.sync(now); settle();
    pass(30);
    const times = noted('sui').map((r) => r[3]);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(fig('sui').own!.from).toBeLessThanOrEqual(now);
    expect(new Set(times.filter((t) => t <= minute(now))).size).toBeGreaterThan(2);
  });
  it('deleted: no line is left, and the others go on', () => {
    settle(); pass(60);
    const own = fig('sui').own!;
    s.forget('pip', true);
    expect(JSON.stringify([s.snapshot().figures, s.saved().beings, s.saved().note])).not.toContain('"pip":');
    s.setRoster(rosterOf(party.filter((p) => p.id !== 'pip'), 'Mika')); s.sync(now);
    expect(Object.keys(s.saved().note)).not.toContain('pip');
    if (!own.with.includes('pip')) expect(fig('sui').own).toEqual(own);
    pass(24 * 60);
    expect(JSON.stringify([s.snapshot(), s.saved().note])).not.toContain('"pip"');
    pass(24 * 60);
    expect(JSON.stringify(s.saved())).not.toContain('"pip"');
  });
  it('somebody with another name does the same things', () => {
    pass(10);
    const own = fig('sui').own!;
    s.setRoster(rosterOf([{ ...party[0], name: 'Suzu' }, ...party.slice(1)], 'Mika')); s.sync(now);
    expect(fig('sui').own).toEqual(own);
  });
  it('late in the evening somebody is always up, and opening the window wakes nobody', () => {
    for (let h = 22; h < 29; h++) {
      now = new Date(2026, 5, 10, h, 20).getTime();
      s = make(s.saved()); s.view('closed', null, now); s.sync(now);
      const before = JSON.stringify(Object.values(s.snapshot().figures).map((f) => f.own));
      s.view('open', 'yourHouse', now); s.sync(now);
      expect(JSON.stringify(Object.values(s.snapshot().figures).map((f) => f.own))).toBe(before);
      expect(Object.values(s.snapshot().figures).some((f) => f.own && f.own.act !== 'sleep')).toBe(true);
    }
  });
  describe('a file that cannot be read at first', () => {
    const later = (): void => {
      s = new TownState({ changed() {}, gesture() {}, ended() {} }, (id) => doing[id] ?? null, {}, false);
      s.setRoster(rosterOf(party, 'Mika')); s.sync(now); s.view('open', 'yourHouse', now);
    };
    const minute = (t: number): number => Math.floor(t / MIN);
    const from = (): SavedTown => JSON.parse(JSON.stringify(s.saved())) as SavedTown;
    it('both come together: what was there, and what happened since', () => {
      pass(120);
      act('sui', 'go', 'campfire'); arrive('sui'); s.view('open', 'campfire', now); pass(2); s.view('open', 'yourHouse', now);
      act('pip', 'go', 'jetty'); arrive('pip');
      s.built('lyra', { slot: 'roof_top', part: 'moon vane' }, 'self', now);
      const saved = from();
      expect(saved.beings.sui.news.map((n) => n.kind)).toContain('together');
      later(); pass(20);
      // Nothing is chosen with half of a note, but it is written down.
      expect(noted('sui').length).toBeGreaterThan(0);
      s.built('lyra', { slot: 'garden_left', part: 'ball lamp' }, 'player', now);
      act('sui', 'go', 'bridge'); arrive('sui');
      const mine = from();
      s.join(saved, new Set(), now); s.sync(now);
      const all = from();
      for (const id of ['sui', 'pip', 'lyra']) for (const r of [...saved.note[id], ...(mine.note[id] ?? [])]) expect(all.note[id]).toContainEqual(r);
      expect(all.beings.sui.news.map((n) => n.kind)).toContain('together');
      expect(all.beings.lyra.news.map((n) => n.kind).sort()).toEqual(['built', 'given']);
      // What the player asked last counts; whoever was asked for nothing since does what was asked before.
      expect(fig('sui')).toMatchObject({ at: 'bridge', by: 'player' });
      expect(fig('pip')).toMatchObject({ at: 'jetty', by: 'player' });
      expect(all.days.map((d) => d.date)).toEqual(saved.days.map((d) => d.date));
      // It goes on, and knows again what was seen.
      const seen = new Set(all.note.lyra.map((r) => r[0]));
      const own = fig('lyra').own!.act;
      for (let i = 0; i < 90; i++) { pass(1); const o = fig('lyra').own!; if (o.act !== own) expect(seen).not.toContain(actById(o.act)!.n); }
    });
    it('whoever could not be read either is still there when both can be', () => {
      pass(60);
      act('pip', 'go', 'jetty'); arrive('pip');
      const saved = from();
      later();
      s.unread = ['pip'];
      s.setRoster(rosterOf(party.filter((p) => p.id !== 'pip'), 'Mika')); s.sync(now);
      s.join(saved, new Set(), now); s.sync(now);
      expect(from().beings.pip).toEqual({ ...saved.beings.pip, free: now });
      for (const r of saved.note.pip) expect(noted('pip')).toContainEqual(r);
      s.unread = [];
      s.setRoster(rosterOf(party, 'Mika')); s.sync(now);
      expect(fig('pip')).toMatchObject({ at: 'jetty', by: 'player' });
    });
    it('whoever was deleted or reset in the meantime does not come back', () => {
      pass(60);
      const saved = from();
      later();
      s.forget('pip', true); s.forget('sui');
      s.join(saved, new Set(['pip', 'sui']), now); s.sync(now);
      expect(Object.keys(s.saved().beings)).toEqual(['sui', 'lyra']);
      expect(noted('pip')).toEqual([]);
      expect(noted('sui').filter((r) => r[3] < minute(now))).toEqual([]);
      expect(noted('lyra').length).toBeGreaterThan(3);
    });
  });
  describe('a clock that is wrong for a while', () => {
    const minute = (t: number): number => Math.floor(t / MIN);
    const DAY = 24 * 60 * MIN;
    const rows = (n: number, step: number): Seen[] => Array.from({ length: n }, (_, i): Seen => [1 + (i % 200), 0, 0, minute(now) - (n - i) * step]);
    const at = (t: number, note: Record<string, Seen[]>): void => { const right = now; now = t; s = make({ note }); s.view('open', 'yourHouse', now); pass(60); now = right; s.sync(now); };
    it('ahead: no line is lost', () => {
      const old = rows(50, 700);
      at(now + 40 * DAY, { sui: old });
      expect(noted('sui').length).toBeGreaterThan(50);
      for (const r of old) expect(noted('sui')).toContainEqual(r);
    });
    it('behind, with a full note: only as many go as came', () => {
      const old = rows(MOST_SEEN, 100);
      at(new Date(2020, 0, 1, 12).getTime(), { sui: old });
      expect(old.filter((r) => noted('sui').some((x) => x[0] === r[0] && x[3] === r[3])).length).toBeGreaterThan(MOST_SEEN - 12);
    });
    it('what is really old goes, as soon as the player looked on three days', () => {
      const old = rows(50, 700);
      s = make({ note: { sui: old } });
      now += 45 * DAY;
      for (const left of [50, 50, 0]) {
        s.view('open', 'yourHouse', now); s.sync(now); settle();
        expect(noted('sui').filter((r) => old.some((o) => o[3] === r[3]))).toHaveLength(left);
        s.view('closed', null, now); now += DAY;
      }
    });
  });
  it('what happened today stays when more is learned about them, also after a restart', () => {
    const with_ = (likes: string[], arms: boolean): Map<string, Traits> => new Map(party.map((p) => [p.id, { likes, kind: 'person', arms }]));
    let told = 0;
    for (let d = 0; d < 40; d++) {
      now = new Date(2026, 5, 1 + d, 9).getTime();
      s = make(); s.setRoster(rosterOf(party, 'Mika'), with_([], false)); s.sync(now);
      s.talked('sui', null, now);
      now = new Date(2026, 5, 1 + d, 18).getTime(); s.sync(now);
      const visit = s.newsFor('sui', now), own = fig('sui').own;
      if (visit) told++;
      const later = (): void => { s.setRoster(rosterOf(party, 'Mika'), with_(['sea', 'machine', 'lively'], true)); s.sync(now); };
      later();
      expect(s.newsFor('sui', now), `day ${d}`).toEqual(visit);
      expect(fig('sui').own).toEqual(own);
      s = make(JSON.parse(JSON.stringify(s.saved()))); later();
      expect(s.newsFor('sui', now), `day ${d}, started again`).toEqual(visit);
      expect(fig('sui').own).toEqual(own);
    }
    expect(told).toBeGreaterThan(5);
  });
  it('and what comes next is chosen with it', () => {
    s.view('closed', null, now);
    const traits = (arms: boolean): void => { s.setRoster(rosterOf(party, 'Mika'), new Map(party.map((p) => [p.id, { likes: [], kind: 'person', arms }]))); s.sync(now); };
    const needsArms = (hours: number): number => { let n = 0; for (let i = 0; i < hours * 60; i++) { pass(1); n += ['sui', 'pip', 'lyra'].filter((id) => actById(fig(id).own!.act)!.painted === 'no').length; } return n; };
    traits(true); expect(needsArms(3)).toBeGreaterThan(20);
    traits(false); expect(needsArms(3)).toBe(0);
    traits(true); expect(needsArms(3)).toBeGreaterThan(20);
  });
  it('the day is worked out once, in small pieces, and then only what comes next', () => {
    const steps = vi.spyOn(DayPlan.prototype, 'step');
    try {
      now = new Date(2026, 5, 10, 20).getTime(); s = new TownState({ changed() {}, gesture() {}, ended() {} }, () => null);
      s.setRoster(rosterOf(party, 'Mika'));
      let pieces = 0;
      while (s.ahead(now)) pieces++;
      expect(pieces).toBeGreaterThan(100);
      steps.mockClear();
      s.sync(now); s.view('open', 'yourHouse', now);
      expect(steps.mock.calls.length).toBeLessThan(3);
      for (let i = 0; i < 120; i++) { steps.mockClear(); pass(1); expect(steps.mock.calls.length).toBeLessThan(12); }
      // Neither a plant nor a new look makes it all begin again.
      steps.mockClear();
      s.setFacts([{ need: 'plant', name: 'oak', spot: 'home:0' }], now); s.setRoster(rosterOf(party, 'Mika'), new Map(party.map((p) => [p.id, { likes: ['sea'], kind: 'person', arms: false }]))); pass(1);
      expect(steps.mock.calls.length).toBeLessThan(24);
    } finally { steps.mockRestore(); }
  });
  it('a record from long ago or from the future does not stop the day', () => {
    for (const date of ['2020-01-01', '2031-01-01', '2026-06-10']) {
      const days: TownDay[] = [{ date, people: [{ id: 'x', likes: [], kind: 'person', arms: true, housed: true }], facts: [] }];
      s = make({ days }); s.view('open', 'yourHouse', now);
      expect(Object.values(s.snapshot().figures).every((f) => f.own)).toBe(true);
      expect(homeOf(s.people, 'sui')).toBe('house2');
    }
  });
});
