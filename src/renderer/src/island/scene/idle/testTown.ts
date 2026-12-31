/** For tests: a town whose companions live their real day (T845), with the real choice of what they do and their real ways, on a clock of its own. */
import { playOf } from '../../../../../shared/townActs';
import { homeOf, rosterOf } from '../../../../../shared/town';
import { choiceAt, planDay, type DayPerson } from '../../../../../shared/townDay';
import { Crowd } from '../crowd';
import type { Person } from '../index';
import { ITEMS } from '../layout';
import { WalkMap } from '../walkmap';

const LIKES = [['sea', 'calm'], ['study', 'night', 'lively'], ['machine', 'adventure', 'calm'], ['flowers', 'cosy', 'lively'], ['forest', 'snow', 'calm']];
export function liveTown(n: number, hour = 14, day = 10): { crowd: Crowd; tick(dt: number): void } {
  const people = Array.from({ length: n }, (_, i): DayPerson => ({ id: `c${i}`, likes: LIKES[i % 5], kind: 'person', arms: true, housed: i < 5 }));
  const plan = planDay({ date: `2026-06-${day}`, people, facts: [] }, new Map()), roster = rosterOf(people.map((p, i) => ({ id: p.id, name: p.id, created: String(i + 10) })), 'Mika');
  const crowd = new Crowd(new WalkMap(ITEMS));
  let now = new Date(2026, 5, day, hour).getTime(), due = 0;
  crowd.clock = () => now;
  const tick = (dt: number): void => {
    if ((due -= dt) <= 0) {
      due = 1;
      crowd.set([{ id: 'me', name: 'me', figure: 'kai', isPlayer: true, at: 'yourHouse' }, ...people.map((p): Person => { const c = choiceAt(plan.get(p.id)!, now), own = c && playOf(c, p.id, roster); return { id: p.id, name: p.id, figure: 'kai', at: homeOf(roster, p.id), ...(own ? { own } : {}) }; })]);
    }
    now += dt * 1000;
    crowd.tick(dt);
  };
  tick(0);
  return { crowd, tick };
}
