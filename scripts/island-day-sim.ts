/**
 * How often does a player see the same thing again on the island (T845)? Runs the real chooser (src/shared/townDay.ts) over 51 made-up days
 * with made-up companions and looks at days 31 to 51, so the note of what was seen is full. Free: no model, no network, nothing random.
 *
 *   npx tsx scripts/island-day-sim.ts                   1, 3 and 8 companions, 3 and 10 looks a day, with the note and without one
 *   npx tsx scripts/island-day-sim.ts --painted         everybody is a painted figure
 *   npx tsx scripts/island-day-sim.ts --night           the player looks between 22:00 and 3:00
 *   npx tsx scripts/island-day-sim.ts --speed           how long one plan takes with a full note, in one go, in pieces, and to go on with it
 *   npx tsx scripts/island-day-sim.ts --who 3 --looks 10
 */
import { choiceAt, DayPlan, hashOf, planDay, seenOf, type DayPerson, type Seen, type TownDay } from '../src/shared/townDay';
import { actById, sayAct, type TownChoice } from '../src/shared/townActs';
import { rosterOf } from '../src/shared/town';
import { TAGS } from '../src/shared/grow';

const DAYS = 51, COUNT_FROM = 30, LOOK = 4, MIN = 60_000, DAY = 1440;
const flag = (n: string): boolean => process.argv.includes(`--${n}`);
const value = (n: string): number | null => (flag(n) ? Number(process.argv[process.argv.indexOf(`--${n}`) + 1]) : null);
const unit = (s: string): number => (hashOf(s) + 0.5) / 4294967296;
const dice = (s: string): (() => number) => {
  let a = hashOf(s);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
export const people = (town: number, n: number): DayPerson[] =>
  Array.from({ length: n }, (_, i) => {
    const r = dice(`who ${town} ${i}`);
    const tastes = [...TAGS].sort((a, b) => unit(`${town}${i}${a}`) - unit(`${town}${i}${b}`)).slice(0, 3);
    const k = r();
    return { id: `c${town}-${i}`, likes: [...tastes, r() < 0.5 ? 'calm' : 'lively'], kind: k < 0.1 ? 'robot' : k < 0.3 ? 'animal' : 'person', arms: !flag('painted'), housed: i < 5 };
  });
/** Minutes of the day the player opens the island: 8:00 to 23:00, more of them in the evening; or late. */
const looks = (town: number, day: number, n: number): number[] => {
  const r = dice(`look ${town} ${day}`);
  return Array.from({ length: n }, () => (flag('night') ? 1320 + r() * 300 : r() < 0.55 ? 1020 + r() * 360 : 480 + r() * 540)).sort((a, b) => a - b);
};
const dayOf = (day: number, who: DayPerson[]): TownDay => {
  const d = new Date(2026, 4, 1 + day);
  return { date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, people: who, facts: [] };
};

function run(n: number, perDay: number, keep: boolean): Record<string, string | number> {
  const towns = n > 3 ? 1 : n > 1 ? 2 : 5;
  const r = { sights: 0, act7: 0, act30: 0, pic7: 0, pic30: 0, far7: 0, any1: 0, moments: 0, alike: 0, same: 0, liked: 0, sit: 0, distinct: 0, weeks: 0, up: 0, upOf: 0, fewest: 99 };
  for (let town = 0; town < towns; town++) {
    const who = people(town, n);
    const note = new Map<string, Seen[]>(who.map((p) => [p.id, []]));
    const log = { act: who.map(() => new Map<string, number>()), pic: who.map(() => new Map<string, number>()), far: who.map(() => new Map<string, number>()) };
    const any = new Map<string, number>();
    const week = who.map(() => new Set<string>());
    for (let day = 0; day < DAYS; day++) {
      const today = dayOf(day, who);
      const midnight = new Date(2026, 4, 1 + day).getTime();
      const done = new Set<string>();
      const on = day >= COUNT_FROM;
      for (const minute of looks(town, day, perDay)) {
        const [t, end] = [midnight + Math.floor(minute * MIN), midnight + Math.floor((minute + LOOK) * MIN)];
        let plan = planDay(today, keep ? note : null, end);
        const now = who.map((p) => choiceAt(plan.get(p.id), t));
        const awake = now.filter((c): c is TownChoice => c !== null && c.act !== 'sleep');
        if (on) {
          r.up += awake.length;
          r.upOf += n;
          r.fewest = Math.min(r.fewest, awake.length);
        }
        if (on && awake.length > 1) {
          r.moments++;
          const of = (c: TownChoice): string => { const a = actById(c.act)!; return `${a.versions[c.version].place} ${a.poses[0]}`; };
          const pairs = now.flatMap((x, i) => now.slice(i + 1).map((y, j) => [x, y, who[i + 1 + j].id] as const)).filter(([x, y, id]) => x && y && x.act !== 'sleep' && y.act !== 'sleep' && !x.with.includes(id)) as [TownChoice, TownChoice, string][];
          if (pairs.some(([x, y]) => x.act === y.act)) r.alike++;
          if (pairs.some(([x, y]) => of(x) === of(y) && !/^(house|garden|friend) /.test(of(x)))) r.same++;
        }
        const anyNow: [string, number][] = [];
        // What runs while the window is open, one after the other: each thing seen may change what comes next.
        for (let again = true; again; ) {
          again = false;
          const next = who.flatMap((p, i) => plan.get(p.id)!.filter((c) => c.act !== 'sleep' && c.from < end && c.until > t && !done.has(`${i} ${c.from}`)).map((c) => ({ i, c }))).sort((x, y) => x.c.from - y.c.from);
          const first = next.filter((x) => Math.max(x.c.from, t) === Math.max(next[0].c.from, t));
          for (const { i, c } of first) {
            again = true;
            done.add(`${i} ${c.from}`);
            const a = actById(c.act)!;
            const v = a.versions[c.version];
            const pic = `${v.place}|${a.poses[0]}|${v.thing || a.id}`;
            const far = `${v.place}|${a.poses[0]}|${a.icon ?? ''}|${a.things.some((p) => p.at === 'ground' || p.at === 'air') ? v.thing : ''}`;
            const at = day + (c.from - midnight) / MIN / DAY;
            const own = ['house', 'garden', 'friend'].includes(v.place) ? ` ${c.host ?? who[i].id}` : '';
            if (on) {
              const since = (m: Map<string, number>, k: string): number => at - (m.get(k) ?? -999);
              r.sights++;
              if (since(log.act[i], c.act) < 7) r.act7++;
              if (since(log.act[i], c.act) < 30) r.act30++;
              if (since(log.pic[i], pic) < 7) r.pic7++;
              if (since(log.pic[i], pic) < 30) r.pic30++;
              if (since(log.far[i], far) < 7) r.far7++;
              if (since(any, pic + own) < 1) r.any1++;
              if (a.likes.some((l) => who[i].likes.includes(l))) r.liked++;
              if (/sit/.test(a.poses[0])) r.sit++;
              week[i].add(c.act);
            }
            log.act[i].set(c.act, at);
            log.pic[i].set(pic, at);
            log.far[i].set(far, at);
            anyNow.push([pic + own, at]);
            note.get(who[i].id)!.push(seenOf(c, Math.max(c.from, t))!);
          }
          if (again && keep) plan = planDay(today, note, end);
        }
        for (const [k, at] of anyNow) any.set(k, at);
      }
      for (const p of who) note.set(p.id, note.get(p.id)!.filter((s) => s[3] * MIN > midnight - 30 * DAY * MIN));
      if (on && (day - COUNT_FROM) % 7 === 6) for (const w of week) { r.distinct += w.size; r.weeks++; w.clear(); }
    }
  }
  const p = (x: number, y = r.sights): string => (y ? `${((100 * x) / y).toFixed(1)}%` : '');
  return {
    companions: n, looks: perDay, note: keep ? 'kept' : 'none', 'seen a week, each': Math.round((r.sights / towns / n / (DAYS - COUNT_FROM)) * 7), different: Math.round(r.distinct / r.weeks),
    'again 7 d': p(r.act7), 'again 30 d': p(r.act30), 'picture 7 d': p(r.pic7), 'picture 30 d': p(r.pic30), 'from afar 7 d': p(r.far7), 'anyone 24 h': n > 1 ? p(r.any1) : '', 'two alike': p(r.alike, r.moments),
    'same place+pose': p(r.same, r.moments), liked: p(r.liked), sitting: p(r.sit), awake: p(r.up, r.upOf), 'fewest awake': r.fewest,
  };
}

if (flag('speed')) {
  for (const n of [1, 3, 8, 15]) {
    const who = people(0, n);
    const note = new Map<string, Seen[]>(who.map((p) => [p.id, []]));
    for (let day = 0; day < 31; day++) {
      const plan = planDay(dayOf(day, who), note);
      // Every eleven a day, up to the most that is kept.
      for (const p of who) for (const c of plan.get(p.id)!.filter((x) => x.act !== 'sleep').filter((_, i) => i % 6 === 0)) note.get(p.id)!.push(seenOf(c, c.from + MIN)!);
    }
    // On open only what was up to now is planned.
    const today = dayOf(30, who);
    const at = (h: number): number => new Date(`${today.date}T00:00`).getTime() + h * 60 * MIN;
    const said: string[] = [];
    for (const [name, to] of [['at noon', at(12)], ['at 20:00', at(20)], ['the whole day', Infinity]] as const) {
      const times: number[] = [];
      for (let i = 0; i < 40; i++) {
        // The processor's time: the clock on the wall also counts what else runs on this computer.
        const t0 = process.cpuUsage();
        planDay(today, note, to);
        const t = process.cpuUsage(t0);
        times.push((t.user + t.system) / 1000);
      }
      times.sort((x, y) => x - y);
      said.push(`${name} median ${times[20].toFixed(1)} ms, fastest ${times[0].toFixed(1)}, slowest ${times[39].toFixed(1)}`);
    }
    // As the app does it: once in pieces, and then only what comes next.
    const pieces: number[] = [];
    const next: number[] = [];
    for (let i = 0; i < 20; i++) {
      const p = new DayPlan(today, note);
      for (let on = true; on; ) {
        const t0 = performance.now();
        on = p.step(at(20));
        pieces.push(performance.now() - t0);
      }
      const again = new DayPlan(today, note, p.kept()!);
      for (let m = 1; m <= 60; m++) {
        const t0 = performance.now();
        const before = again.step(at(20) + m * MIN);
        while (again.step(at(20) + m * MIN));
        if (before) next.push(performance.now() - t0);
      }
    }
    for (const [name, times] of [['one piece', pieces], ['what comes next', next]] as const) {
      times.sort((x, y) => x - y);
      const of = (q: number): string => times[Math.min(times.length - 1, Math.floor(times.length * q))].toFixed(2);
      said.push(`${name} median ${of(0.5)} ms, 99% ${of(0.99)}, slowest ${of(1)}`);
    }
    console.log(`${n} companions, ${[...note.values()].reduce((x, r) => x + r.length, 0)} lines in the note: ${said.join('; ')}`);
  }
} else if (flag('day')) {
  const who = people(0, value('who') ?? 3);
  const names = ['Ava', 'Pip', 'Kai', 'Mo', 'Lin', 'Zed', 'Uma', 'Rex'];
  const roster = rosterOf(who.map((p, i) => ({ id: p.id, name: names[i] ?? p.id, created: String(i) })), null);
  const plan = planDay(dayOf(40, who), new Map());
  for (const p of who) for (const c of plan.get(p.id)!) console.log(`${roster.members.find((m) => m.id === p.id)!.name.padEnd(4)} ${new Date(c.from).toTimeString().slice(0, 5)} ${c.act.padEnd(18)} ${sayAct(c, p.id, roster) || 'asleep'}`);
} else {
  const rows = [];
  for (const n of value('who') ? [value('who')!] : [1, 3, 8]) for (const l of value('looks') ? [value('looks')!] : [3, 10]) for (const keep of flag('kept') ? [true] : [false, true]) rows.push(run(n, l, keep));
  console.table(rows);
}
