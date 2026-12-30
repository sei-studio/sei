/**
 * One made-up player's island after 1, 7, 30 and 90 days (T845), as the app would have saved it: for pictures and for trying things.
 *
 *   npx tsx scripts/island-grow.ts <folder> [--ids a,b,c,d,e] [--days 1,7,30,90]
 *
 * day-N.json is a growth.json whose clock stands at now, view-N.json what the scene is given. All days are of the same life. No model,
 * no network. scripts/island-grow-app.mjs opens the built app with them.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { act, advance, canPlant, dateOf, DAY, factsSince, hash, HOUR, isDone, landLeft, newGrowth, PARTS, PLANTS, priceOf, SLOTS, spotsOf, standsOnGround, type Action, type Fact, type Growth, type Kind, type Person } from '../src/shared/grow';
import type { TownBuilding } from '../src/shared/town';
import { growthView } from '../src/renderer/src/island/growth/view';

const [out = 'island-grow'] = process.argv.slice(2), arg = (n: string, d: string): string => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const ids = arg('ids', 'sui,lyra,pip,juno,moss').split(','), marks = arg('days', '1,7,30,90').split(',').map(Number), most = Math.max(...marks);
const LOOKS: Partial<Person>[] = [
  { about: 'A shy witch who watches the stars.', look: { top: 'Robe', topColor: '#3a466d', hairColor: '#dadeee', hat: 'Star clip', hatColor: '#e8b84a', extras: ['Cloak'] } },
  { about: 'Loves the sea, the beach and fishing.', look: { top: 'Tunic', topColor: '#795545', hairColor: '#794a3b', extras: [] } },
  { about: 'A sharp hacker who fixes every machine and drinks coffee.', look: { top: 'Hoodie', topColor: '#3a7a58', hairColor: '#5a4638', hat: 'Headphones', hatColor: '#c04848', extras: [] } },
  { about: 'A gardener with too many plants and a cat.', look: { top: 'Laced dress', topColor: '#e090b0', hairColor: '#c87850', hat: 'Flower', hatColor: '#e090b0', extras: ['Apron'] } },
  { about: 'A knight who wants adventure and tells of her sword.', look: { top: 'Armour', topColor: '#8a8a92', hairColor: '#303038', extras: ['Cape'] } },
];
const people: Person[] = ids.map((id, i) => ({ id, housed: true, house: `house${i + 1}`, ...LOOKS[i % LOOKS.length] }));
const HOUSES = ['house1', 'house2', 'house3', 'house4', 'house5'] as const satisfies readonly TownBuilding[];
const homes = new Map(HOUSES.flatMap((h, i) => (people[i] ? [[h, people[i]] as const] : [])));

const tz = -new Date().getTimezoneOffset(), end = Date.now() - HOUR, start = end - (most - 1) * DAY;
let g = newGrowth('one-player', start, tz), step = 0;
const rnd = (): number => hash('player', step++);
const rows: Fact[] = [];
const look = (now: number): void => { const since = factsSince(g, now); g = advance(g, { now, tz, people, facts: rows.filter((f) => f.at >= since) }).g; };
const ask = (a: Action): boolean => { const r = act(g, a, people); g = r.g; return r.code === 'ok'; };

/** Buys two things a visit at most, half of the coins go to the land, and what is new goes up at home or on the ground. */
function spend(): void {
  for (const b of g.board) if (b && isDone(b)) ask({ do: 'claim', quest: b.id });
  for (let n = 0; n < 2; n++) {
    if (g.coins > 0 && rnd() < 0.5 && ask({ do: 'land', coins: Math.min(g.coins, landLeft(g)) })) continue;
    const x = g.shelf.filter((q) => priceOf(q) <= g.coins)[0];
    if (x) ask({ do: 'learn', id: x });
  }
  const known = Object.keys(g.owned).filter((x) => PARTS.has(x)), free = spotsOf(g).filter((s) => !g.ground[s]);
  for (const slot of SLOTS) { const x = known.filter((y) => PARTS.get(y)!.slot === slot).at(-1); if (x && g.you.slots[slot]?.part !== x && rnd() < 0.5) ask({ do: 'home', slot, id: x }); }
  if (free.length && rnd() < 0.6) ask({ do: 'plant', spot: free[0], plant: PLANTS.filter((p) => canPlant(g, p.id))[Math.floor(rnd() * 5) % PLANTS.filter((p) => canPlant(g, p.id)).length].id });
  const thing = known.filter(standsOnGround);
  if (free.length > 1 && thing.length && rnd() < 0.5) ask({ do: 'put', spot: free[1], id: thing[Math.floor(rnd() * thing.length)] });
  if (rnd() < 0.12 && thing.length) ask({ do: 'give', who: people[Math.floor(rnd() * people.length)].id, id: known[Math.floor(rnd() * known.length)] });
}

/** The same island, saved that many days later. */
function moved(s: Growth, days: number): Growth {
  const by = days * DAY, date = (d: string): string => (/^\d{4}-\d\d-\d\d$/.test(d) ? new Date(Date.parse(`${d}T00:00:00Z`) + by).toISOString().slice(0, 10) : d);
  return { ...s, clock: { ...s.clock, anchor: s.clock.anchor + by, last: s.clock.last + by, born: s.clock.born + by, date: date(s.clock.date) }, bonds: Object.fromEntries(Object.entries(s.bonds).map(([k, b]) => [k, { ...b, date: date(b.date) }])), news: [] };
}

mkdirSync(out, { recursive: true });
for (let d = 1; d <= most; d++) {
  const at = start + (d - 1) * DAY;
  look(at - HOUR / 2);
  spend();
  for (let n = 0; n < 2; n++) {
    const who = people[Math.floor(rnd() * people.length)].id, kind = (['chat', 'world', 'call', 'watch', 'farm', 'chess'] as Kind[])[Math.floor(rnd() * 6)], t = at - (20 - n * 10) * 60_000;
    if (kind === 'chat') rows.push({ id: `chat:${who}:${dateOf(t, tz)}:${n}`, who, kind, at: t, ms: 0, lines: 12 });
    else rows.push({ id: `row${d}-${n}`, who, kind, at: t, ms: 45 * 60_000, lines: 20, ...(kind === 'chess' ? { finished: true, moves: 24, won: true } : {}) });
  }
  look(at);
  spend();
  if (!marks.includes(d)) continue;
  const view = growthView(g, homes)!;
  writeFileSync(path.join(out, `day-${d}.json`), JSON.stringify(moved(g, most - d)));
  writeFileSync(path.join(out, `view-${d}.json`), JSON.stringify(view));
  console.log(`day ${d}: ${g.coins} coins, ${Object.keys(g.owned).length} things known, ${g.lands} lands and ${g.stage} stages, ${Object.keys(g.ground).length} on the ground; parts on the houses: ${Object.entries(view.houses).map(([h, v]) => `${h} ${Object.keys(v.slots).length}+${v.yard?.length ?? 0}`).join(', ')}`);
}
