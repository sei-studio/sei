/** How a day on the island is chosen (T845): the rules, the clock, who comes and goes, and that both sides read the same. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACT_PLACES, ACTS, actById, DRAWN_PLACES, isDrawn, playOf, sayAct, stepAt, type TownChoice } from './townActs';
import { canDo, choiceAt, daysAt, factsAt, islandDate, lastVisit, planDay, seenOf, type DayFact, type DayPerson, type Seen, type TownDay } from './townDay';
import { rosterOf } from './town';

// Whole days for many: more than a moment on a busy computer.
vi.setConfig({ testTimeout: 60_000 });
const MIN = 60_000, HOUR = 60 * MIN;
const LIKES = [['sea', 'calm'], ['study', 'night', 'lively'], ['machine', 'adventure', 'calm'], ['flowers', 'cosy', 'lively'], ['forest', 'snow', 'calm']];
const who = (n: number, o: Partial<DayPerson> = {}): DayPerson[] => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, likes: LIKES[i % 5], kind: 'person', arms: true, housed: i < 5, ...o }));
const day = (n: number | DayPerson[], date = '2026-06-10', facts: DayFact[] = []): TownDay => ({ date, people: typeof n === 'number' ? who(n) : n, facts });
const at = (h: number, m = 0, d = 10): number => new Date(2026, 5, d, h, m).getTime();
const awake = (c: TownChoice): boolean => c.act !== 'sleep';
const all = (plan: Map<string, TownChoice[]>): { id: string; c: TownChoice }[] => [...plan].flatMap(([id, cs]) => cs.map((c) => ({ id, c })));
const crosses = (a: TownChoice, b: TownChoice): boolean => a.from < b.until && a.until > b.from;
const EMPTY = new Map<string, Seen[]>();
/** Every so many of the things done until eleven, as if the player had looked then. */
const looked = (cs: TownChoice[], d: number, every: number): TownChoice[] => cs.filter((c) => awake(c) && c.from < new Date(2026, 4, d, 23).getTime()).filter((_, i) => i % every === 0);
const watched = (n: number, days: number, every = 1): { note: Map<string, Seen[]>; plans: Map<string, TownChoice[]>[] } => {
  const note = new Map<string, Seen[]>(who(n).map((p) => [p.id, []]));
  const plans = [];
  for (let d = 1; d <= days; d++) {
    const plan = planDay(day(n, `2026-05-${String(d).padStart(2, '0')}`), note);
    plans.push(plan);
    for (const [id, cs] of plan) for (const c of looked(cs, d, every)) note.get(id)!.push(seenOf(c, c.from + MIN)!);
  }
  return { note, plans };
};

describe('a day', () => {
  for (const n of [1, 3, 8, 15]) it(`has no gap and only what can be drawn, for ${n}`, () => {
    const plan = planDay(day(n), EMPTY);
    expect(plan.size).toBe(n);
    for (const [id, cs] of plan) {
      expect(cs[0].from).toBe(at(5));
      expect(cs.at(-1)!.until).toBe(at(5, 0, 11));
      cs.forEach((c, i) => {
        if (i) expect(c.from).toBe(cs[i - 1].until);
        const a = actById(c.act)!;
        expect(awake(c) ? isDrawn(a) && DRAWN_PLACES.has(a.versions[c.version].place) && a.needs === null : true, `${id} ${c.act}`).toBe(true);
        expect(c.until).toBeGreaterThan(c.from);
        if (awake(c)) expect(c.until - c.from, c.act).toBeLessThanOrEqual(27 * MIN);
      });
    }
  });
  for (const n of [1, 3, 8, 15]) it(`nobody does what somebody else does, nor stands at the same place in the same way, for ${n}`, () => {
    const cs = all(planDay(day(n), EMPTY)).filter(({ c }) => awake(c));
    let near = 0;
    for (const x of cs) for (const y of cs) {
      if (x.id >= y.id || x.c.with.includes(y.id) || !crosses(x.c, y.c)) continue;
      expect(x.c.act, `${x.id} ${y.id} ${new Date(x.c.from).toTimeString()}`).not.toBe(y.c.act);
      const [a, b] = [x, y].map(({ id, c }) => { const p = playOf(c, id, rosterOf(who(n).map((w, i) => ({ id: w.id, name: w.id, created: String(i + 10) })), null))!; return `${p.where.place} ${p.where.spot} ${actById(c.act)!.poses[0]}`; });
      if (a === b && !/clearing|path/.test(a)) near++;
    }
    // Two houses without a number are both at the guild; nothing else is shared.
    expect(near).toBeLessThanOrEqual(n > 5 ? 12 : 0);
  });
  it('nothing comes twice on one day while there is something else, and not at the same place right after', () => {
    for (const cs of planDay(day(3), EMPTY).values()) {
      const seen = cs.filter((c) => awake(c) && c.from < at(23)).map((c) => c.act);
      expect(new Set(seen).size).toBe(seen.length);
    }
  });
  it('what everybody in one scene has is the same, and each names the others', () => {
    const plan = planDay(day(8), EMPTY);
    let scenes = 0;
    for (const { id, c } of all(plan)) {
      if (!c.with.length) continue;
      scenes++;
      expect([...c.with, id].length).toBeGreaterThanOrEqual(actById(c.act)!.people[0]);
      for (const o of c.with) expect(plan.get(o)!.find((x) => x.from === c.from)).toMatchObject({ act: c.act, version: c.version, until: c.until });
      if (c.role > 0) expect(plan.get(c.with[0])!.find((x) => x.from === c.from)!.role).toBe(0);
    }
    expect(scenes / 8).toBeGreaterThan(3);
  });
  it('is the same every time, as far as it was asked for, and another one tomorrow and for others', () => {
    const { note } = watched(3, 30, 4);
    const whole = planDay(day(3), note);
    expect(planDay(day(3), note)).toEqual(whole);
    for (const h of [6, 9.3, 14, 22, 27]) for (const [id, cs] of planDay(day(3), note, at(h))) {
      expect(cs).toEqual(whole.get(id)!.slice(0, cs.length));
      expect(choiceAt(cs, at(h))).toEqual(choiceAt(whole.get(id), at(h)));
      expect(choiceAt(cs, at(h))).not.toBeNull();
    }
    const acts = (cs: TownChoice[]): string => cs.map((c) => c.act).join();
    expect(acts(whole.get('c0')!)).not.toBe(acts(planDay(day(3, '2026-06-11'), note).get('c0')!));
    expect(acts(whole.get('c0')!)).not.toBe(acts(whole.get('c1')!));
  });
  it('likes come more often, and what is not liked still comes', () => {
    const of = (likes: string[]): number => {
      const cs = [...planDay(day([{ ...who(1)[0], likes }]), EMPTY).values()].flat().filter(awake);
      return cs.filter((c) => actById(c.act)!.likes.includes('sea')).length / cs.length;
    };
    expect(of(['sea'])).toBeGreaterThan(of(['machine']));
    expect(of(['machine'])).toBeGreaterThan(0);
  });
});

describe('the note', () => {
  it('nothing is seen again within 8 days while there are others', () => {
    // Eleven looks a day. Each is in the note before the next thing is chosen, as in the app.
    const note = new Map<string, Seen[]>(who(3).map((p) => [p.id, []]));
    const last = new Map<string, number>();
    let again = 0, seen = 0;
    for (let d = 1; d <= 24; d++) {
      const today = day(3, `2026-05-${String(d).padStart(2, '0')}`);
      for (let k = 0; k < 11; k++) {
        const t = new Date(2026, 4, d, 8, 10 + k * 80 + ((d * 7) % 30)).getTime();
        for (const [id, cs] of planDay(today, note, t)) {
          const c = choiceAt(cs, t)!;
          if (!awake(c)) continue;
          seen++;
          if (d - (last.get(`${id} ${c.act}`) ?? -99) < 8) again++;
          last.set(`${id} ${c.act}`, d);
          note.get(id)!.push(seenOf(c, t)!);
        }
      }
    }
    expect(seen).toBeGreaterThan(700);
    expect(again / seen).toBeLessThan(0.01);
  });
  it('what is seen now changes nothing that runs, or ran, already', () => {
    const { note } = watched(3, 30, 4);
    const before = planDay(day(3), note);
    const t = at(15, 7);
    const more = new Map([...note].map(([id, rows]) => [id, [...rows, seenOf(choiceAt(before.get(id), t)!, t)!]]));
    const after = planDay(day(3), more);
    for (const [id, cs] of before) for (const c of cs) if (c.from <= t) expect(after.get(id)!.find((x) => x.from === c.from)).toEqual(c);
  });
  it('lines it does not know, and lines from the future, do no harm', () => {
    const plan = planDay(day(3), new Map([['c0', [[9999, 1, 0, 100], [5, 99, 99, at(1) / MIN], [5, 0, 99, at(2) / MIN], [6, 0, 0, at(12, 0, 30) / MIN]] as Seen[]], ['gone', [[1, 0, 0, 5]] as Seen[]]]));
    expect(plan.get('c0')!.length).toBeGreaterThan(40);
  });
  it('without one the day has a hand of its own: what came today does not come tomorrow', () => {
    const acts = (d: string): Set<string> => new Set(planDay(day(1, d), null).get('c0')!.filter((c) => awake(c) && c.from < at(20) + (Number(d.slice(-2)) - 10) * 24 * HOUR).map((c) => c.act));
    const [a, b] = [acts('2026-06-10'), acts('2026-06-11')];
    expect([...a].filter((x) => b.has(x)).length / a.size).toBeLessThan(0.4);
  });
});

describe('the body', () => {
  it('never does what it cannot', () => {
    for (const kind of ['person', 'animal', 'robot', 'ghost'] as const) for (const arms of [true, false]) {
      const people = who(3, { kind, arms });
      for (const { c } of all(planDay(day(people), EMPTY)).filter((x) => awake(x.c))) {
        const a = actById(c.act)!;
        expect(canDo(a, people[0]), `${kind} ${c.act}`).toBe(true);
        if (!arms) expect(a.painted, c.act).not.toBe('no');
        if (kind === 'robot' || kind === 'ghost') expect(a.notFor, c.act).not.toContain('robot');
        if (kind !== 'robot') expect(a.only, c.act).not.toContain('robot');
      }
      // Something can always be done, late at night too.
      for (const n of [1, 3]) for (const [id, cs] of planDay(day(who(n, { kind, arms })), EMPTY)) expect(cs.filter((c) => !awake(c)).length, `${id} ${kind} ${arms}`).toBeLessThanOrEqual(3);
    }
  });
});

describe('needs', () => {
  const facts: DayFact[] = [
    { need: 'plant', name: 'oak', spot: 'home:0' }, { need: 'grown', name: 'oak', spot: 'home:0', fresh: true }, { need: 'quest', fresh: true }, { need: 'home', who: 'c1', name: 'moon vane', fresh: true },
    { need: 'part:mailbox', who: 'c0' }, { need: 'part:cat', who: 'c2' }, { need: 'more:chess', who: 'c0', fresh: true }, { need: 'more:draw', who: 'c1', fresh: true }, { need: 'find:ore' },
  ];
  const seen = (fs: DayFact[]): { id: string; c: TownChoice }[] => Array.from({ length: 25 }, (_, d) => all(planDay(day(3, `2026-06-${String(d + 1).padStart(2, '0')}`, fs), EMPTY))).flat().filter(({ c }) => awake(c) && actById(c.act)!.needs !== null);
  it('without the thing it is never chosen', () => expect(seen([])).toEqual([]));
  it('with it everything comes, only for whom it is there, and named', () => {
    const cs = seen(facts);
    expect(new Set(cs.map(({ c }) => actById(c.act)!.needs))).toEqual(new Set(facts.map((f) => f.need)));
    const roster = rosterOf(who(3).map((p, i) => ({ id: p.id, name: `C${i}`, created: String(i) })), null);
    for (const { id, c } of cs) {
      const f = facts.find((x) => x.need === actById(c.act)!.needs)!;
      if (f.who) expect(id).toBe(f.who);
      if (f.spot) expect(c.about).toEqual({ name: 'oak', spot: 'home:0' });
      expect(sayAct(c, id, roster)).not.toMatch(/[{}]|garden\b.*garden/);
    }
    expect(cs.some(({ c, id }) => sayAct(c, id, roster) === 'You are looking at the oak.')).toBe(true);
    expect(cs.some(({ c, id }) => sayAct(c, id, roster) === 'You are looking at the new moon vane on your house.')).toBe(true);
  });
  it('no snow, no new building and no other land is ever claimed', () => {
    const bad = ['weather:snow', 'building:arcade', 'land', 'land:shore'];
    for (const { c } of seen(facts)) expect(bad).not.toContain(actById(c.act)!.needs);
  });
  it('a new thing counts from then on, and one that is gone not any more', () => {
    const d = factsAt(day(3), [facts[0]], at(12));
    expect(factsAt(d, [facts[0]], at(13))).toBe(d);
    const e = factsAt(d, [], at(14));
    expect(e.facts).toEqual([{ ...facts[0], from: at(12), to: at(14) }]);
    const [a, b] = [planDay(day(3), EMPTY), planDay(d, EMPTY)];
    for (const [id, cs] of a) for (const c of cs) if (c.from < at(12)) expect(b.get(id)!.find((x) => x.from === c.from)).toEqual(c);
  });
});

describe('the night', () => {
  for (const n of [1, 2, 3, 8, 15]) it(`at least one and a third stay up, with something quiet, for ${n}`, () => {
    const turns = new Set<string>();
    for (let d = 1; d <= 12; d++) {
      const plan = planDay(day(n, `2026-06-${String(d).padStart(2, '0')}`), EMPTY);
      for (let m = 22 * 60; m < 29 * 60; m += 7) {
        const up = [...plan].filter(([, cs]) => awake(choiceAt(cs, at(0, m, d))!));
        expect(up.length, `day ${d}, minute ${m}`).toBeGreaterThanOrEqual(Math.ceil(n / 3));
        if (m >= 25 * 60) {
          expect(up.length).toBe(Math.ceil(n / 3));
          up.forEach(([id]) => turns.add(id));
        }
      }
      for (const { c } of all(plan)) if (awake(c) && c.from >= at(23, 0, d)) expect(actById(c.act)!.likes, c.act).not.toContain('lively');
    }
    // Everybody has a turn.
    expect(turns.size).toBe(n);
  });
  it('bedtime is different, and nobody gets up in the middle of the night', () => {
    const plan = planDay(day(15), EMPTY);
    const beds = new Set<number>();
    for (const cs of plan.values()) {
      const k = cs.findIndex((c, i) => i > 3 && !awake(c) && c.from > at(20));
      if (k < 0) continue;
      beds.add(cs[k].from);
      expect(cs[k].from).toBeGreaterThanOrEqual(at(22));
      expect(cs[k].from).toBeLessThanOrEqual(at(1, 0, 11));
      expect(k).toBe(cs.length - 1);
    }
    expect(beds.size).toBeGreaterThan(2);
  });
  it('midnight is nothing special: the day changes at five', () => {
    expect([islandDate(at(4, 59)), islandDate(at(5)), islandDate(at(0, 0, 11))]).toEqual(['2026-06-09', '2026-06-10', '2026-06-10']);
    expect(islandDate(new Date(2027, 0, 1, 3).getTime())).toBe('2026-12-31');
    let over = 0;
    for (let d = 1; d < 20; d++) for (const { c } of all(planDay(day(8, `2026-06-${String(d).padStart(2, '0')}`), EMPTY))) if (awake(c) && c.from < at(24, 0, d) && c.until > at(24, 0, d)) over++;
    expect(over).toBeGreaterThan(20);
  });
});

describe('the clock is put forward or back', () => {
  const tz = process.env.TZ;
  afterEach(() => { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; });
  for (const [zone, spring, autumn] of [['Europe/Berlin', '2027-03-28', '2026-10-25'], ['America/Los_Angeles', '2027-03-14', '2026-11-01'], ['Asia/Tokyo', '2027-03-28', '2026-10-25'], ['Australia/Lord_Howe', '2026-10-04', '2027-04-04'], ['America/Santiago', '2026-09-06', '2027-04-04']]) it(zone, () => {
    process.env.TZ = zone;
    for (const date of [spring, autumn]) for (const back of [0, 1]) {
      const [y, m, d] = date.split('-').map(Number);
      const key = islandDate(new Date(y, m - 1, d - back, 12).getTime());
      const [from, to] = [new Date(y, m - 1, d - back, 5).getTime(), new Date(y, m - 1, d - back + 1, 5).getTime()];
      const plan = planDay(day(3, key), EMPTY);
      for (const cs of plan.values()) {
        expect([cs[0].from, cs.at(-1)!.until]).toEqual([from, to]);
        cs.forEach((c, i) => { expect(c.until).toBeGreaterThanOrEqual(c.from); if (i) expect(c.from).toBe(cs[i - 1].until); });
      }
      // Asked at any moment there is one answer, and as far as asked it is the same.
      for (let t = from; t < to; t += 47 * MIN) {
        expect(islandDate(t)).toBe(key);
        const part = planDay(day(3, key), EMPTY, t);
        for (const [id, cs] of plan) { expect(choiceAt(cs, t), `${new Date(t)}`).not.toBeNull(); expect(choiceAt(part.get(id), t)).toEqual(choiceAt(cs, t)); }
      }
    }
  });
});

describe('who comes and goes', () => {
  const started = (plan: Map<string, TownChoice[]>, id: string, t: number): TownChoice[] => plan.get(id)!.filter((c) => c.from <= t);
  for (const n of [1, 3, 8]) it(`somebody new changes nothing for the ${n} who were there, and is up alone until the morning`, () => {
    const t = at(14, 13);
    const [today] = daysAt(at(9), who(n), []);
    const days = daysAt(t, who(n + 1), [today]);
    const [before, after] = [planDay(today, EMPTY), planDay(days.at(-1)!, EMPTY)];
    for (const { id } of who(n)) expect(started(after, id, t)).toEqual(started(before, id, t));
    // Their scenes stay too.
    for (const { id } of who(n)) expect(after.get(id)!.filter((c) => c.with.length)).toEqual(before.get(id)!.filter((c) => c.with.length));
    const mine = after.get(`c${n}`)!;
    expect(mine[0].from).toBeLessThanOrEqual(t);
    expect(mine[0].from).toBeGreaterThan(t - MIN);
    expect(mine.every((c) => awake(c) && c.with.length === 0)).toBe(true);
    // From the next morning on it is one of them.
    const next = daysAt(at(9, 0, 11), who(n + 1), days);
    expect(next.map((d) => d.date)).toEqual(['2026-06-10', '2026-06-11']);
    expect(next[1].people.every((p) => p.came === undefined)).toBe(true);
    expect(planDay(next[1], EMPTY).get(`c${n}`)!.some((c) => c.with.length > 0)).toBe(true);
  });
  for (const n of [2, 3, 8]) it(`somebody who leaves changes nothing that runs for the others of ${n}`, () => {
    let broken = 0;
    for (let k = 0; k < n; k++) for (const t of [at(10, 5), at(16, 31), at(21, 50), at(2, 0, 11)]) {
      const [today] = daysAt(at(9), who(n), []);
      const rest = who(n).filter((_, i) => i !== k);
      const now = daysAt(t, rest, [today]).at(-1)!;
      const [before, after] = [planDay(today, EMPTY), planDay(now, EMPTY)];
      for (const { id } of rest) {
        // Only what was already on its way: whoever takes over the night stays up instead of going to bed.
        for (const c of started(before, id, t)) if (c.until <= at(22) || awake(c)) expect(after.get(id)!.find((x) => x.from === c.from), `${id} ${new Date(c.from)}`).toMatchObject({ act: c.act, version: c.version });
        for (const c of after.get(id)!) if (c.from > t) { expect(c.with).not.toContain(`c${k}`); expect(c.host).not.toBe(`c${k}`); }
        broken += before.get(id)!.filter((c) => c.from > t && c.with.includes(`c${k}`)).length;
      }
      if (t < at(21)) for (let m = 25 * 60; m < 29 * 60; m += 20) expect(rest.filter(({ id }) => awake(choiceAt(after.get(id), at(0, m))!)).length).toBeGreaterThanOrEqual(Math.ceil(rest.length / 3));
    }
    expect(broken).toBeGreaterThan(0);
  });
  it('the record is only written again when something is different', () => {
    const days = daysAt(at(9), who(3), []);
    expect(daysAt(at(10), who(3), days)).toEqual(days);
    expect(daysAt(at(10), who(3), days).at(-1)).toBe(days.at(-1));
    const back = daysAt(at(12), who(3), daysAt(at(11), who(2), days));
    expect(back.at(-1)!.people).toEqual(who(3));
    // Away for a week: yesterday is told from what was known.
    expect(daysAt(at(9, 0, 17), who(3), days).map((d) => d.date)).toEqual(['2026-06-16', '2026-06-17']);
    // The computer's clock went back.
    expect(daysAt(at(9, 0, 3), who(3), days).at(-1)!.date).toBe('2026-06-03');
  });
});

describe('both sides', () => {
  it('read the same play from a choice that went through a message', () => {
    const roster = rosterOf(who(8).map((p, i) => ({ id: p.id, name: `C${i}`, created: String(i) })), 'Mika');
    const other = rosterOf(who(8).reverse().map((p) => ({ id: p.id, name: `C${p.id.slice(1)}`, created: p.id.slice(1) })), 'Mika');
    for (const { id, c } of all(planDay(day(8), EMPTY))) {
      const sent = JSON.parse(JSON.stringify(c)) as TownChoice;
      const p = playOf(c, id, roster)!;
      expect(playOf(sent, id, other)).toEqual(p);
      expect(sayAct(sent, id, other)).toBe(sayAct(c, id, roster));
      for (const t of [0, 61_000, 400_000]) expect(stepAt(playOf(sent, id, other)!, c.from + t)).toEqual(stepAt(p, c.from + t));
      // Those in one scene are at one place, in one step.
      for (const o of c.with) expect(stepAt(playOf({ ...c, role: 1, with: [id] }, o, roster)!, c.from + 90_000).step).toBe(stepAt(p, c.from + 90_000).step);
    }
  });
  it('a line of the note is small and finds its way back', () => {
    for (const a of ACTS) a.versions.forEach((v, version) => {
      const row = seenOf({ act: a.id, version, from: 0, until: 1, with: [], role: 0 }, 60_000 * 7)!;
      expect(row[0]).toBe(a.n);
      expect(ACT_PLACES[row[1]].id).toBe(v.place);
      expect(row[3]).toBe(7);
      expect(a.places.indexOf(v.place) * (a.versions.length / a.places.length) + row[2]).toBe(version);
    });
    expect(new Set(ACTS.map((a) => a.n)).size).toBe(ACTS.length);
  });
});

it('a visit it tells of really was one', () => {
  let told = 0;
  for (let d = 1; d < 25; d++) {
    const plan = planDay(day(3, `2026-06-${String(d).padStart(2, '0')}`), EMPTY);
    const [from, now] = [at(8, 0, d), at(23, 0, d)];
    const v = lastVisit(plan, 'c0', () => from, now);
    if (!v) continue;
    told++;
    const c = choiceAt(plan.get('c0'), v.at - 1)!;
    expect(c.host).toBe(v.who);
    expect(c.with).toContain(v.who);
    expect(c.from).toBeGreaterThanOrEqual(from);
    // Busy at that time, she or the friend: no visit.
    expect(lastVisit(plan, 'c0', (id) => (id === v.who ? v.at : from), now)?.at ?? 0).toBeLessThan(v.at);
    expect(lastVisit(plan, 'c0', (id) => (id === 'c0' ? v.at : from), v.at + 1)).toBeNull();
  }
  expect(told).toBeGreaterThan(3);
});
it('a whole month of 15 with a full note is quick', () => {
  const { note } = watched(15, 30, 6);
  expect([...note.values()].reduce((n, r) => n + r.length, 0)).toBeGreaterThan(3500);
  const times = Array.from({ length: 15 }, () => { const t = process.cpuUsage(); planDay(day(15), note); const u = process.cpuUsage(t); return (u.user + u.system) / 1000; }).sort((a, b) => a - b);
  // Measured far below; this only catches a plan that became many times slower.
  expect(times[7]).toBeLessThan(200);
}, 30_000);
