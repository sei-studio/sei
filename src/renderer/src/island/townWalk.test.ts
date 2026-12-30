/**
 * The town's state and the walking figures together (T845): what a companion
 * reads about her place is where her figure is, at every step of a walk.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { rosterOf, type TownPlace } from '@shared/town';
import { TownState, type ActResult } from '../../../main/town/townState';
import { PLAYER_ID, standFor } from './people';
import { Crowd } from './scene/crowd';
import { DOORS, SPOTS } from './scene/layout';
import { WalkMap } from './scene/walkmap';
import type { Person } from './sceneFactory';

const map = new WalkMap();
const party = [{ id: 'sui', name: 'Sui', created: '1' }, { id: 'pip', name: 'Pip', created: '2' }];
let now: number;
let s: TownState;
let c: Crowd;

/** useTown.ts without React: hands the people over, and tells how their walks end. */
function show(): void {
  given = s.snapshot(now);
  c.set([{ id: PLAYER_ID, name: 'Mika', figure: 'kai', isPlayer: true, at: 'yourHouse' }, ...party.map((p): Person => ({ id: p.id, name: p.name, figure: 'kai', ...standFor(p.id, 'guild', null, given) }))]);
}
let given: ReturnType<TownState['snapshot']>;
function look(): void {
  const me = c.where(PLAYER_ID)!;
  const at = me.moving ? null : me.place;
  if (at !== s.playerPlace) s.view('open', at, now);
}
const run = (seconds: number): void => {
  for (let i = 0; i < seconds * 30; i++) { c.tick(1 / 30); now += 1000 / 30; look(); }
};
const ask = (id: string, d: string, what?: string): ActResult => s.act(id, { do: d, what }, 'player', now);
/** What she is told when she looks. */
const around = (id: string): string => ask(id, 'look').text;
const stamp = (id: string): string => s.stampFor(id, now).text;
const player = (to: TownPlace): void => { void c.walk(PLAYER_ID, to); look(); };
const body = (id: string): { x: number; y: number } => c.all.get(id)!;
const between = (a: string, b: string): number => Math.hypot(body(a).x - body(b).x, body(a).y - body(b).y);
const from = (id: string, place: TownPlace): number => { const [x, y] = place in SPOTS ? SPOTS[place as keyof typeof SPOTS].at : DOORS[place as keyof typeof DOORS]; return Math.hypot(body(id).x - x, body(id).y - y); };

beforeEach(() => {
  now = new Date(2026, 5, 10, 12, 0).getTime();
  c = new Crowd(map);
  s = new TownState({ changed: show, gesture() {}, ended() {} }, () => null);
  s.setRoster(rosterOf(party, 'Mika'));
  s.sync(now);
  s.view('open', 'yourHouse', now);
  show();
  c.onRest = (id, r) => {
    const f = given.figures[id];
    if (f && (f.walking || f.follow)) s.arrived(id, f.walk, r, c.where(id)!.place, now);
  };
  ask('sui', 'go', 'tower'); ask('pip', 'go', 'jetty');
  player('bridge');
  run(30);
  expect([c.where('sui')!.place, c.where('pip')!.place, s.playerPlace]).toEqual(['tower', 'jetty', 'bridge']);
});

describe('come with me', () => {
  it('she is on the way until her figure is there, not at once where the player is', () => {
    expect(ask('sui', 'follow').text).toBe('You are on the way to Mika, and then you walk along.');
    run(1);
    expect(from('sui', 'bridge')).toBeGreaterThan(5);
    expect(stamp('sui')).toBe('[on the island: You are on the way to Mika and not there yet.]');
    expect(around('pip')).toContain('Sui is on the way to Mika.');
    run(25);
    expect(between('sui', PLAYER_ID)).toBeLessThan(2);
    expect(stamp('sui')).toMatch(/^\[on the island: You are on the bridge with Mika\./);
  });
  it('"stay" on the way there stops her where she is, and she says no place', () => {
    ask('sui', 'follow');
    run(1);
    const { x, y } = body('sui');
    expect(ask('sui', 'stay').text).toBe('You are staying where you are.');
    run(20);
    expect(Math.hypot(body('sui').x - x, body('sui').y - y)).toBeLessThan(0.6);
    expect(around('sui')).toMatch(/^You look around\. You are out on the island\. Mika is the one you are talking to, and their figure is on the bridge\./);
  });
  it('"stay" after a walk together leaves her standing beside the player', () => {
    ask('sui', 'follow');
    run(25);
    const { x, y } = body('sui');
    expect(ask('sui', 'stay').text).toBe('You are staying on the bridge.');
    run(5);
    expect(Math.hypot(body('sui').x - x, body('sui').y - y)).toBeLessThan(0.05);
  });
  it('the player walks on: her place is open again until they rest', () => {
    ask('sui', 'follow');
    run(25);
    player('guild');
    run(2);
    expect(stamp('sui')).toMatch(/^\[on the island: You are walking around with Mika\./);
    run(25);
    expect(stamp('sui')).toMatch(/^\[on the island: You are by the guild with Mika\./);
  });
  it('who stands with the player already is there at once', () => {
    ask('sui', 'go', 'bridge');
    run(25);
    expect(ask('sui', 'follow').text).toBe('You are walking along with Mika.');
    expect(stamp('sui')).toMatch(/^\[on the island: You are on the bridge with Mika\./);
  });
  it('a new order on the way wins, and the old walk says nothing any more', () => {
    ask('sui', 'follow');
    run(1);
    expect(ask('sui', 'go', 'campfire').text).toBe('You are walking to the campfire.');
    run(1);
    expect(stamp('sui')).toMatch(/^\[on the island: You are walking to the campfire and not there yet\./);
    run(25);
    expect(c.where('sui')).toEqual({ place: 'campfire', moving: false });
    expect(stamp('sui')).toMatch(/^\[on the island: You are sitting at the campfire\./);
    ask('sui', 'go', 'tower');
    run(1);
    ask('sui', 'follow');
    expect(stamp('sui')).toMatch(/^\[on the island: You are on the way to Mika and not there yet\./);
    run(25);
    expect(stamp('sui')).toMatch(/^\[on the island: You are on the bridge with Mika\./);
  });
  it('two in one sentence: each is there when their own figure is', () => {
    ask('pip', 'go', 'guild');
    run(25);
    ask('sui', 'follow'); ask('pip', 'follow');
    let both = 0;
    for (let i = 0; i < 25 * 10; i++) {
      run(0.1);
      for (const id of ['sui', 'pip']) {
        const there = /You are on the bridge with Mika/.test(stamp(id));
        expect(there, `${id} after ${i / 10} s`).toBe(!c.where(id)!.moving);
        if (there) expect(between(id, PLAYER_ID)).toBeLessThan(2);
      }
      both += Number(c.where('sui')!.moving !== c.where('pip')!.moving);
    }
    expect(both).toBeGreaterThan(0);
    expect(around('sui')).toContain('You are on the bridge with Mika and Pip.');
  });
});

describe('go to Pip', () => {
  it('who walks with the player: up to Pip, not to an empty house', () => {
    ask('pip', 'follow');
    player('guild');
    run(1);
    expect(ask('sui', 'go', 'Pip')).toMatchObject({ ok: true, code: 'walking', text: 'You are walking to Pip.', place: null });
    expect(stamp('sui')).toMatch(/^\[on the island: You are walking to Pip and not there yet\./);
    expect(around('pip')).toContain('Sui is walking to you.');
    run(40);
    expect(between('sui', 'pip')).toBeLessThan(2);
    expect(around('sui')).toMatch(/^You look around\. You are by the guild with Mika and Pip\./);
    // She came to Pip; she does not walk along from then on.
    player('bridge');
    run(25);
    expect(c.where('sui')!.place).toBe('guild');
  });
  it('who stands on open ground', () => {
    ask('pip', 'go', 'tower');
    run(3);
    ask('pip', 'stay');
    expect(s.stands().get('pip')!.at).toBeNull();
    expect(ask('sui', 'go', 'Pip').ok).toBe(true);
    run(30);
    expect(between('sui', 'pip')).toBeLessThan(2);
    expect(s.stands().get('sui')).toMatchObject({ walking: false });
    expect(around('sui')).not.toMatch(/You are [^.]*house/);
  });
  it('who is walking to her already: one of them waits', () => {
    ask('pip', 'go', 'guild'); run(2); ask('pip', 'stay');
    ask('sui', 'go', 'bridge'); run(1); ask('sui', 'stay');
    ask('sui', 'go', 'Pip');
    expect(ask('pip', 'go', 'Sui').text).toBe('Sui is already on the way to you.');
    run(30);
    expect(c.moving).toBe(false);
    expect(between('sui', 'pip')).toBeLessThan(2);
  });
  it('who leaves the island meanwhile: she stops', () => {
    ask('pip', 'follow'); run(1);
    ask('sui', 'go', 'Pip'); run(1);
    s.setRoster(rosterOf(party.slice(0, 1), 'Mika'));
    s.sync(now);
    expect(s.stands().get('sui')).toMatchObject({ walking: false, at: null });
    expect(s.stands().get('sui')!.to).toBeUndefined();
  });
});
