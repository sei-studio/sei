/**
 * Plays the island's growth (src/shared/grow) with made-up players for 90 days and more, and prints how fast things come.
 *
 *   npx tsx scripts/island-sim.ts                 before and after tuning
 *   npx tsx scripts/island-sim.ts --now           only the numbers that ship
 *   npx tsx scripts/island-sim.ts --now --days 365
 *   npx tsx scripts/island-sim.ts --parts         without everything that goes beyond the house parts
 *   npx tsx scripts/island-sim.ts --tell talks    one player's days in words
 *
 * It says something about pace: how often there is something new, whether coins pile up, whether houses come out alike. It cannot say
 * whether any of it is fun, or whether somebody would do what these players do. No model, no network, no files.
 */
import {
  act, advance, dateOf, DAY, factsSince, GIFT_PARTS, hash, HOUR, isDone, isPlanted, landLeft, madeId, newGrowth, nextThings, PARTS, PLANTS, canPlant, priceOf, spotsOf, standsOnGround, TUNING, twins, FINDS,
  type Action, type Fact, type Growth, type Kind, type Person, type Tuning,
} from '../src/shared/grow';

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i < 0 ? undefined : (process.argv[i + 1] ?? '');
};
const DAYS = Number(arg('days') ?? 90);
const PER = Number(arg('per') ?? 28);
const MARKS = [1, 7, 30, 60, 90, 180, 365].filter((d) => d <= DAYS);

/** The numbers as they were first written down, before this script had run once. */
const BEFORE: Tuning = { ...TUNING, landFirst: 90, landStep: 1.12, landMost: 450, makeCoins: 25, turnAlone: 3, avoidsTwin: 0.6 };
/** Only the house parts, each learned once: no making of finds, nothing on the ground, no more land, presents that end. */
const PARTS_ONLY: Tuning = { ...TUNING, remakes: false, yard: 0, makeFinds: 1e9, findPrice: 1e9, landFirst: 1e9, landMost: 1e9, giftEvery: 1e9 };

// ── people ──────────────────────────────────────────────────────────────

const HATS = ['', '', '', 'Witch hat', 'Cap', 'Beanie', 'Straw hat', 'Beret', 'Crown', 'Headphones', 'Flower', 'Bow', 'Star clip', 'Helmet'];
const TOPS = ['Hoodie', 'Hoodie', 'Jumper', 'Robe', 'Kimono', 'Armour', 'Suit', 'Tunic', 'Dungarees', 'Striped shirt', 'Laced dress', 'T-shirt'];
const EXTRAS = ['', '', '', 'Round glasses', 'Scarf', 'Cape', 'Cat ears', 'Elf ears', 'Tie', 'Apron'];
const COLOURS = ['#303038', '#e8e4e0', '#8a8a92', '#4060a0', '#c04848', '#3a7a58', '#d8a040', '#7a50a8', '#e090b0', '#5a4638', '#40a0a8', '#22304a'];
const SPECIES = ['cat', 'fox', 'penguin', 'raccoon', 'rabbit', 'wolf', 'dragon', 'frog'];
const ABOUT = [
  '', '', 'A calm friend who listens and makes tea.', 'A sharp hacker who fixes every machine and drinks coffee.', 'A knight who wants adventure and tells of her sword.',
  'Reads books all night, plays chess, wants to be a professor.', 'Loves the sea, the beach and fishing.', 'A singer in a band who dances at every party.', 'A shy witch who watches the stars.',
  'A gardener with too many plants and a cat.', 'Collects gold and jewels, a merchant at heart.', 'Grew up in the forest, knows all animals.', 'A teasing big brother type, sarcastic, protective.', 'Your childhood friend. Loud and warm.',
];
interface Player {
  habit: Habit;
  id: string;
  rnd: () => number;
  people: Person[];
  /** Which of the coin's uses they like best. */
  buys: 'things' | 'land' | 'both' | 'little';
}
function player(habit: Habit, n: number): Player {
  const id = `${habit.id}-${n}`;
  let step = 0;
  const rnd = (): number => hash(id, step++);
  const of = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  const many = habit.companions ?? 1 + Math.floor(rnd() * rnd() * 5);
  const people = Array.from({ length: many }, (_, i): Person => {
    const animal = rnd() < 0.14;
    const extra = of(EXTRAS);
    const hat = of(HATS);
    return {
      id: `${id}-c${i}`, housed: i < 5, about: of(ABOUT),
      look: { ...(animal ? { being: { kind: 'animal', species: of(SPECIES), fur: of(COLOURS) } } : {}), top: of(TOPS), topColor: of(COLOURS), ...(hat ? { hat, hatColor: of(COLOURS) } : {}), extras: extra ? [extra] : [], extraColor: of(COLOURS), hairColor: of(COLOURS), eyeColor: of(COLOURS) },
    };
  });
  return { habit, id, rnd, people, buys: of(['things', 'things', 'both', 'land', 'little'] as const) };
}

/** What somebody does on a day: undefined, not here. Kinds with minutes; for chat, lines. */
type Did = [Kind, number][];
interface Habit {
  id: string;
  says: string;
  companions?: number;
  day: (d: number, r: () => number) => Did | undefined;
  /** What the clock says instead of the right time, in ms. */
  clock?: (d: number, r: () => number) => number;
}
const some = (r: () => number, from: number, to: number): number => Math.round(from + r() * (to - from));
const mixed = (r: () => number): Did => [['chat', some(r, 2, 20)], ...(r() < 0.35 ? [['call', some(r, 5, 40)] as [Kind, number]] : []), ...(r() < 0.35 ? [[(['world', 'watch', 'chess', 'draw'] as const)[Math.floor(r() * 4)], some(r, 10, 70)] as [Kind, number]] : [])];
export const HABITS: Habit[] = [
  { id: 'short', says: 'one short visit a day', day: (_, r) => (r() < 0.9 ? [['chat', some(r, 1, 8)]] : undefined) },
  { id: 'weekend', says: 'weekends only', day: (d, r) => (d % 7 === 0 || d % 7 === 6 ? [['chat', some(r, 5, 30)], [r() < 0.6 ? 'world' : 'watch', some(r, 40, 150)]] : undefined) },
  { id: 'talks', says: 'only talks', day: (_, r) => (r() < 0.8 ? [['chat', some(r, 5, 40)], ...(r() < 0.5 ? [['call', some(r, 5, 45)] as [Kind, number]] : [])] : undefined) },
  { id: 'minecraft', says: 'Minecraft two hours a day', day: (_, r) => (r() < 0.93 ? [['world', some(r, 80, 150)]] : undefined) },
  { id: 'farm', says: 'only Stardew, every other day', day: (_, r) => (r() < 0.5 ? [['farm', some(r, 30, 120)]] : undefined) },
  { id: 'away', says: 'three weeks away, twice', day: (d, r) => ((d > 9 && d < 31) || (d > 45 && d < 67) ? undefined : r() < 0.85 ? mixed(r) : undefined) },
  { id: 'seven', says: 'seven companions', companions: 7, day: (_, r) => (r() < 0.8 ? mixed(r) : undefined) },
  { id: 'one', says: 'one companion', companions: 1, day: (_, r) => (r() < 0.8 ? mixed(r) : undefined) },
  { id: 'looks', says: 'only looks, says nothing', day: (_, r) => (r() < 0.6 ? [] : undefined) },
  { id: 'battery', says: 'clock a year ahead for one day', day: (_, r) => (r() < 0.9 ? [['chat', some(r, 1, 8)]] : undefined), clock: (d) => (d === 20 ? 365 * DAY : 0) },
  {
    id: 'cheats', says: 'one short visit, turns the clock', day: (_, r) => (r() < 0.9 ? [['chat', some(r, 1, 8)]] : undefined),
    clock: (d, r) => (d < 3 || r() < 0.4 ? 0 : (r() < 0.6 ? 1 : -1) * some(r, 1, 400) * DAY),
  },
];

// ── one player's days ───────────────────────────────────────────────────

interface Mark { owned: number; coins: number; used: number; quests: number; land: number; changes: number; finds: number; next: number; quiet: number; dry: number; dryOwn: number; stuck: number; visits: number; spare: number; twin: number; pairs: number; trait: number }
interface Life { marks: Map<number, Mark>; g: Growth; firstNew: number; most: number; news: Map<string, number>; twoTurns: number; told: string[] }

function live(p: Player, t: Tuning, tell = false): Life {
  const start = Date.UTC(2026, 9, 3, 17 + Math.floor(p.rnd() * 5));
  const tz = 60;
  let g = newGrowth(p.id, start, tz);
  const rows: Fact[] = [];
  const said = new Map<string, number>();
  const marks = new Map<number, Mark>();
  const news = new Map<string, number>();
  const told: string[] = [];
  let visits = 0, quiet = 0, dry = 0, dryOwn = 0, mostDry = 0, mostOwn = 0, stuck = 0, changes = 0, firstNew = 0, most = 0, id = 0;
  const size = (): number => Object.keys(g.owned).length + g.lands * 3 + g.stage + Object.values(g.ground).filter(isPlanted).length;
  const know = (a: Action): boolean => {
    // Asked a lot, and mostly in vain: the price first, for speed only.
    if (a.do === 'learn' && g.coins < priceOf(a.id, t)) return false;
    const r = act(g, a, p.people, t);
    g = r.g;
    return r.code === 'ok';
  };

  for (let d = 0; d < DAYS; d++) {
    const did = p.habit.day(d, p.rnd);
    const off = p.habit.clock?.(d, p.rnd) ?? 0;
    if (did) {
      visits += 1;
      const had = size();
      let shown = 0;
      let could = false;
      let now = start + d * DAY + Math.floor(p.rnd() * 3 * HOUR);
      const look = (at: number): void => {
        const since = factsSince(g, at);
        const r = advance(g, { now: at, tz: p.habit.clock && p.rnd() < 0.3 ? tz + 600 : tz, people: p.people, facts: rows.filter((f) => f.at >= since) }, t);
        g = r.g;
        // Enough for anything at all that is new and whole: a thing, or a stage of the land.
        could ||= g.coins + g.board.reduce((n, b) => n + (b && isDone(b) ? b.coins : 0), 0) >= Math.min(landLeft(g, t), ...g.shelf.map((x) => priceOf(x, t)));
        const seen = r.news.filter((n) => n.kind !== 'basket' && n.kind !== 'quest');
        shown += seen.length;
        changes += r.news.filter((n) => n.kind === 'home').length;
        most = Math.max(most, seen.length);
        for (const n of r.news) news.set(n.kind, (news.get(n.kind) ?? 0) + 1);
        if (tell) told.push(...r.news.filter((n) => n.kind !== "basket").map((n) => `day ${d + 1}: ${JSON.stringify(n)}`));
      };
      // Somebody who plays with the clock looks at the wrong time too, and then again at the right one.
      if (off) {
        look(now + off);
        spend(p, t);
      }
      look(now);
      spend(p, t);
      for (const [kind, n] of did) {
        const who = p.people[Math.floor(p.rnd() * p.people.length)].id;
        now += (kind === 'chat' ? n : n + 1) * 60_000;
        if (kind === 'chat') {
          const key = `chat:${who}:${dateOf(now, tz)}`;
          said.set(key, (said.get(key) ?? 0) + n);
          const row = rows.find((f) => f.id === key);
          if (row) Object.assign(row, { at: now, lines: said.get(key) });
          else rows.push({ id: key, who, kind, at: now, ms: 0, lines: n });
        } else rows.push({ id: `${who}:${id++}`, who, kind, at: now, ms: n * 60_000, ...(kind === 'call' ? { lines: n * 2 } : {}), ...(kind === 'chess' ? { finished: true, moves: 20, won: p.rnd() < 0.4 } : {}) });
      }
      look(now + 60_000);
      spend(p, t);
      const got = size() - had;
      if (visits === 1) firstNew = shown + got;
      dry = shown + got > 0 ? 0 : dry + 1;
      dryOwn = got > 0 ? 0 : dryOwn + 1;
      quiet += shown + got > 0 ? 0 : 1;
      mostDry = Math.max(mostDry, dry);
      mostOwn = Math.max(mostOwn, dryOwn);
      if (!could) stuck += 1;
      if (tell) told.push(`day ${d + 1}: ${g.coins} coins, ${Object.keys(g.owned).length} things, land ${g.lands}.${g.stage}, board ${g.board.map((q) => (q ? `${q.type}${q.kind ? ` ${q.kind}` : ''} ${Math.floor(q.have)}/${q.need}` : '-')).join(', ')}`);
    }
    if (MARKS.includes(d + 1)) {
      const homes = p.people.flatMap((q) => (g.homes[q.id] ? [g.homes[q.id]] : []));
      const used = new Set([...homes.flatMap((h) => [...Object.values(h.slots), ...h.yard]), ...Object.values(g.you.slots), ...Object.values(g.ground).flatMap((x) => (isPlanted(x) ? [] : [x]))].map((q) => (q.find ? madeId(q.part, q.find) : q.part)));
      let twin = 0, pairs = 0;
      homes.forEach((a, i) => homes.slice(i + 1).forEach((b) => ((pairs += 1), (twin += twins(a, b) ? 1 : 0))));
      const goals = nextThings(g, t);
      marks.set(d + 1, {
        owned: Object.keys(g.owned).length, coins: g.coins, used: used.size, quests: g.quests.done, land: g.lands + g.stage / 3, changes, finds: FINDS.reduce((n, f) => n + (g.finds[f] ?? 0), 0),
        next: new Set(goals.map((n) => n.kind)).size, quiet, dry: mostDry, dryOwn: mostOwn, stuck, visits, spare: g.coins / Math.max(1, g.earned), twin, pairs, trait: GIFT_PARTS.filter((x) => x in g.owned).length,
      });
    }
  }
  return { marks, g, firstNew, most, news, twoTurns: 0, told };

  /** People do not buy everything they can: at most two things at a time, some nothing for days. */
  function spend(q: Player, tt: Tuning): void {
    for (const b of g.board) if (b && isDone(b)) know({ do: 'claim', quest: b.id });
    if (q.buys === 'little' && q.rnd() < 0.6) return;
    let left = 2;
    for (const b of g.board) {
      if (!b || isDone(b) || left === 0 || q.rnd() < 0.4) continue;
      const free = spotsOf(g, tt).find((s) => !g.ground[s]);
      if (b.type === 'plant' && free && know({ do: 'plant', spot: free, plant: PLANTS.filter((x) => canPlant(g, x.id))[Math.floor(q.rnd() * 3)].id })) left -= 1;
      if (b.type === 'make' && makeOne(q)) left -= 1;
      if (b.type === 'give' && b.who) for (const x of some4(Object.keys(g.owned), q)) if (know({ do: 'give', who: b.who, id: x })) break;
      if (b.type === 'wish' && b.who && b.part && b.find) {
        if (!(madeId(b.part, b.find) in g.owned) && !know({ do: 'make', part: b.part, find: b.find })) continue;
        left -= 1;
        know({ do: 'give', who: b.who, id: madeId(b.part, b.find) });
      }
    }
    while (left-- > 0) {
      // Some give to the new land first, some only what is left when nothing else is to be had.
      const gives = { things: 0.1, little: 0.4, both: 0.5, land: 0.85 }[q.buys];
      if (g.coins > 0 && q.rnd() < gives && know({ do: 'land', coins: Math.min(g.coins, landLeft(g, tt)) })) continue;
      const room = spotsOf(g, tt).filter((s) => !g.ground[s]);
      if (room.length > 0 && q.rnd() < 0.25) {
        const plants = PLANTS.filter((x) => canPlant(g, x.id));
        if (know({ do: 'plant', spot: room[0], plant: plants[Math.floor(q.rnd() * plants.length)].id })) continue;
      }
      if (!makeOne(q)) break;
    }
    // Something of what is new goes up at home or on the ground.
    const last = Object.keys(g.owned).at(-1)!;
    const slot = PARTS.get(last.split('~')[0])!.slot;
    if (slot && q.rnd() < 0.7) know({ do: 'home', slot, id: last });
    else if (standsOnGround(last.split('~')[0])) {
      const free = spotsOf(g, tt).find((s) => !g.ground[s]);
      if (free && q.rnd() < 0.5) know({ do: 'put', spot: free, id: last });
    }
  }
  function some4(ids: string[], q: Player): string[] {
    return [0, 1, 2, 3].map(() => ids[Math.floor(q.rnd() * ids.length)]);
  }
  /** What is missing for it is bought when there is enough for all of it. */
  function buyFor(id: string): boolean {
    const find = id.split('~')[1] as (typeof FINDS)[number] | undefined;
    if (!find) return true;
    const miss = Math.max(0, t.makeFinds - (g.finds[find] ?? 0));
    if (g.coins < t.makeCoins + miss * t.findPrice) return false;
    for (let i = 0; i < miss; i++) know({ do: 'buy_find', find });
    return true;
  }
  function makeOne(q: Player): boolean {
    for (const x of g.coins < 30 ? [] : g.shelf.slice().sort((a, b) => hash(q.id, a) - hash(q.id, b))) if (buyFor(x) && know({ do: 'learn', id: x })) return true;
    const find = FINDS.filter((f) => (g.finds[f] ?? 0) >= t.makeFinds)[0];
    if (!find || g.coins < t.makeCoins || q.rnd() < 0.5) return false;
    const free = Object.keys(g.owned).filter((y) => PARTS.get(y)?.hard && !(madeId(y, find) in g.owned));
    const x = free[Math.floor(q.rnd() * free.length)];
    return x !== undefined && know({ do: 'make', part: x, find });
  }
}

// ── tables ──────────────────────────────────────────────────────────────

const mid = (a: number[]): number => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)] ?? 0;
const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
const top = (a: number[]): number => Math.max(0, ...a);
const pad = (s: string | number, n: number): string => String(s).padStart(n);

function run(name: string, t: Tuning): void {
  const from = Date.now();
  console.log(`\n== ${name}: ${HABITS.length * PER} players, ${DAYS} days\n`);
  console.log(`${'habit'.padEnd(34)}${['day', 'things', 'a week', 'land', 'house', 'quests', 'coins', 'coins', 'short', 'visits', 'nothing', 'longest', 'same, own', 'parts', 'kinds of', 'twin'].map((h) => pad(h, 9)).join('')}`);
  console.log(`${''.padEnd(34)}${['', 'learned', '', '', 'changes', 'done', 'left', 'most', 'visits', '', 'new', 'dry', 'things', 'in use', 'next', 'houses %'].map((h) => pad(h, 9)).join('')}`);
  const all: Life[] = [];
  for (const h of HABITS) {
    const lives = Array.from({ length: PER }, (_, n) => live(player(h, n), t));
    all.push(...lives);
    for (const d of MARKS) {
      const m = lives.map((l) => l.marks.get(d)!);
      const g = (k: keyof Mark): number[] => m.map((x) => x[k]);
      const pairs = g('pairs').reduce((a, b) => a + b, 0);
      console.log(
        `${(d === 1 ? h.says : '').padEnd(34)}${[d, mid(g('owned')), (mean(g('owned').map((x, i) => x - (d === MARKS[0] ? x : lives[i].marks.get(MARKS[MARKS.indexOf(d) - 1])!.owned))) / Math.max(1, (d - (MARKS[MARKS.indexOf(d) - 1] ?? 0)) / 7)).toFixed(1), mean(g('land')).toFixed(1), mid(g('changes')), mid(g('quests')), mid(g('coins')), top(g('coins')), `${Math.round((100 * mean(g('stuck'))) / Math.max(1, mean(g('visits'))))}%`, mid(g('visits')), mean(g('quiet')).toFixed(1), top(g('dry')), top(g('dryOwn')), mid(g('used')), `${mid(g('next'))}/${Math.min(...g('next'))}`, pairs ? ((100 * g('twin').reduce((a, b) => a + b, 0)) / pairs).toFixed(1) : '-'].map((v) => pad(v, 9)).join('')}`,
      );
    }
  }
  console.log(`\nfewest new things in the first session: ${Math.min(...all.map((l) => l.firstNew))}; most news at once: ${top(all.map((l) => l.most))}; ${((Date.now() - from) / 1000).toFixed(0)} s`);
}

if (arg('tell') !== undefined) {
  const h = HABITS.find((x) => x.id === arg('tell')) ?? HABITS[0];
  console.log(live(player(h, Number(arg('n') ?? 0)), TUNING, true).told.join('\n'));
} else {
  if (arg('parts') !== undefined) run('house parts only', PARTS_ONLY);
  else {
    if (arg('now') === undefined) run('before tuning', BEFORE);
    run('after tuning', TUNING);
  }
}
