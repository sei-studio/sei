/** Who is where, who may send whom, and what a walk comes to (T845). */
import { beforeEach, describe, expect, it } from 'vitest';
import { rosterOf, idlePlan, type TownDoing, type TownFigure, type TownGesture, type TownPlace } from '../../shared/town';
import { HOLD_MS, NO_WAY_NEWS_MS, ORDER_MS, TownState, WALK_LIMIT_MS, type EndReason } from './townState';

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
const fig = (id: string): TownFigure => s.snapshot(now).figures[id];
const act = (id: string, d: string, what?: string, by: 'player' | 'self' = 'player'): ReturnType<TownState['act']> => s.act(id, { do: d, what }, by, now);
/** The figure really gets there. */
const arrive = (id: string): void => { const f = fig(id); s.arrived(id, f.walk, 'arrived', f.at, now); };
const stamp = (id: string): string => s.stampFor(id, now).text;
/** A turn of hers was saved, with what it told her. */
const turn = (id: string): string => { const { text, told } = s.stampFor(id, now); s.talked(id, told, now); return text; };
const look = (id: string): string => act(id, 'look').text;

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
    act('sui', 'go', 'bridge'); arrive('sui');
    act('sui', 'go', 'jetty');
    expect([turn('sui'), turn('sui')]).toEqual(Array(2).fill('You are walking to the jetty and not there yet.'));
    arrive('sui');
    expect([turn('sui'), turn('sui')]).toEqual(['You are on the jetty.', '']);
  });
  it('that the player is beside her: once, again after a break, and again at another place', () => {
    act('sui', 'go', 'campfire'); arrive('sui'); turn('sui');
    s.view('open', 'campfire', now);
    // Read but never saved: she does not know it yet.
    stamp('sui');
    const here = 'You are sitting at the campfire with the player and Pip.';
    expect([turn('sui'), turn('sui')]).toEqual([here, '']);
    // Pip has gone on with his own day by then.
    now += 11 * MIN; s.sync(now);
    expect([turn('sui'), turn('sui')]).toEqual(['You are sitting at the campfire with the player.', '']);
    s.view('open', 'bridge', now); act('sui', 'go', 'bridge'); arrive('sui');
    expect([turn('sui'), turn('sui')]).toEqual(['You are on the bridge with the player.', '']);
  });
  it('look says where everybody is, on a call under its screen too, and moves nobody', () => {
    act('sui', 'go', 'jetty'); arrive('sui'); act('pip', 'go', 'jetty'); arrive('pip'); act('lyra', 'go', 'bridge'); arrive('lyra');
    const before = JSON.stringify(s.snapshot(now));
    const said = "You look around. You are on the jetty with Pip. The figure of the player is at their own house. Lyra is on the bridge.";
    expect(act('sui', 'look', undefined, 'self')).toMatchObject({ ok: true, code: 'looked', text: said });
    s.view('covered', 'yourHouse', now);
    expect(look('sui')).toBe(said);
    expect(JSON.stringify(s.snapshot(now))).toBe(before);
    // An island that is gone has nobody of the player's on it.
    s.view('closed', null, now);
    expect(look('sui')).toBe('You look around. You are on the jetty with Pip. Lyra is on the bridge.');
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
    expect(fig('sui')).toMatchObject({ at: idlePlan('sui', now, s.people).at, by: 'idle' });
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
    for (let t = now; t < now + HOLD_MS; t += MIN) { s.sync(t); expect(s.snapshot(t).figures.sui.at).toBe(at); }
  });
});

describe('nobody looks', () => {
  beforeEach(() => s.view('closed', null, now));
  it('she is there at once, and nothing waits for a figure', () => {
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
    for (let m = 0; m < 600; m += 23) { s.sync(now + m * MIN); expect(s.snapshot(now + m * MIN).figures.pip.at).toBe(idlePlan('pip', now + m * MIN, s.people).at); }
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
      s.talked('sui', s.newsFor('sui', now)?.kind === 'back' ? { news: s.newsFor('sui', now), place: null } : null, player === 'sui' ? now - 4 * 60 * MIN : s.saved().sui.lastTalk);
      const n = s.newsFor('sui', now);
      if (n?.kind !== 'visit') continue;
      told++;
      const b = idlePlan('sui', n.at - 1, s.people);
      const busy = (id: string): boolean => player === id && b.from < to && b.until > from;
      expect(busy('sui') || busy(n.who), `day ${d}, ${player} in a game`).toBe(false);
    }
    expect(told).toBeGreaterThan(20);
  });
  it('nor from a time in which the town was not shown, or from before it was started again in a game', () => {
    const visits = (): boolean => s.newsFor('sui', now)?.kind === 'visit';
    const day = (): void => { now = T0; s = make(); s.talked('sui', null, now); };
    let seen = 0;
    for (let d = 0; d < 20; d++) {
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
  expect(Object.keys(s.snapshot(now).figures)).toEqual(['pip', 'lyra']);
  expect(s.saved().sui).toMatchObject({ at: 'bridge', order: { do: 'go', by: 'player' } });
  s.unread = [];
  s.setRoster(rosterOf(party, 'Mika'));
  s.sync(now);
  expect(fig('sui')).toMatchObject({ at: 'bridge', by: 'player' });
  // Really gone while she was away.
  s.unread = ['sui'];
  s.setRoster(rosterOf(party.slice(1), 'Mika'));
  s.unread = [];
  s.setRoster(rosterOf(party.slice(1), 'Mika'));
  expect(s.saved().sui).toBeUndefined();
});
it('whoever leaves the party leaves the town', () => {
  s.setRoster(rosterOf(party.slice(0, 2), 'Mika'));
  s.sync(now);
  expect(Object.keys(s.snapshot(now).figures)).toEqual(['sui', 'pip']);
});
