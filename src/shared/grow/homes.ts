/**
 * How a companion changes their own house (T845): every few days one thing, always their own choice, never asked for. The rule is fixed,
 * so the same island on the same day makes the same choice.
 *
 * What they can choose from: what the island knows how to make, and everything the workshop could make one day, which they come by
 * themselves. What the player made is liked a little more, what stands on another house a lot less, and after some weeks they tire of a
 * thing. In between they make something of what the two of them brought home, and put things on the ground beside the house.
 */
import type { Person } from './facts';
import { COIN_PARTS, FIND_OF, madeId, PARTS, standsOnGround, type Slot, type Tag } from './parts';
import { partOf, startSlots, type Growth, type Home, type News, type Put } from './state';
import { fitOf, freeRoof, hash, paintsOf, tasteNow, topTag, sameRoof, versionFor, WEIGHT, type Taste } from './taste';
import type { Tuning } from './tuning';

/** Below this a part does not suit them, and the place rather stays as it is. */
const SUITS = 0.36;
/** What the player put up stays at least this long. */
const KEPT = 21;
const TREES: Record<string, { day: number; to: string }> = { sprout: { day: 21, to: 'young tree' }, 'young tree': { day: 75, to: 'old tree' } };
const GROWN = new Set(['young tree', 'old tree', 'sprout']);
/** Repairs and paint, by how long they have lived here. */
const REPAIRED = 11;
const PAINT = { door: 6, roof: 12, wall: 20, ground: 26 } as const;

/** A roof for somebody whose clothes have no colour, by what they like most. */
const ROOF_OF: Record<Tag, string[]> = {
  night: ['#5a4a90'], sea: ['#3f7f9a'], snow: ['#6f8fc0'], forest: ['#5f7f42'], flowers: ['#c06a86'], machine: ['#5c6f86'], cosy: ['#a8623f'], adventure: ['#a04a38'], study: ['#46705a'],
  festive: ['#b8565a'], treasure: ['#a88630'],
};

const nameOf = (p: Put): string => (p.find ? madeId(p.part, p.find) : p.part);

export function newHome(age: number, knew: number): Home {
  return { slots: startSlots(), paint: {}, yard: [], moved: age - Math.min(20, Math.max(0, Math.floor(knew))), next: age, turns: 0, had: [] };
}

interface Ctx {
  g: Growth;
  p: Person;
  home: Home;
  taste: Taste;
  /** The other houses here. */
  others: readonly Home[];
  t: Tuning;
  news: News[];
}

function score(c: Ctx, id: string): number {
  const made = PARTS.get(id)!.how.by;
  return fitOf(c.taste, id) + 0.34 * hash(c.p.id, id) + (made === 'coins' || made === 'start' || made === 'age' ? 0 : 0.2) + (id in c.g.owned && made === 'coins' ? c.t.likesMade : 0);
}
/** Two things of one sort, like two telescopes. */
const alike = (a: string, b: string): boolean => a.split(' ')[0] === b.split(' ')[0] || b.split(' ').includes(a.split(' ').at(-1)!);

function pool(c: Ctx): string[] {
  const ids = new Set([...Object.keys(c.g.owned).map(partOf), ...COIN_PARTS]);
  return [...ids].filter((id) => !GROWN.has(id) && PARTS.get(id)!.how.by !== 'start');
}

function place(c: Ctx, slot: Slot, put: Put): void {
  const was = c.home.slots[slot];
  if (was) c.home.had = [...c.home.had, nameOf(was)].slice(-12);
  c.home.slots[slot] = put;
  c.news.push({ kind: 'home', who: c.p.id, slot, part: put.part, ...(put.find ? { find: put.find } : {}) });
}

/** The change they want most, or false when they like it as it is. */
function decorate(c: Ctx, least: number): boolean {
  const { g, home, t } = c;
  const age = g.clock.age;
  let best: { gain: number; id: string; slot: Slot } | null = null;
  for (const id of pool(c)) {
    const slot = PARTS.get(id)!.slot;
    if (!slot) continue;
    const now = home.slots[slot];
    if (now?.part === id || home.had.includes(id) || fitOf(c.taste, id) < SUITS) continue;
    if (now?.by === 'player' && age - now.since < KEPT) continue;
    // The forest grows its own tree.
    if (now && slot === 'roof_top' && GROWN.has(now.part) && topTag(c.taste) === 'forest' && now.part !== 'old tree') continue;
    const nextDoor = (part: string): number => c.others.filter((h) => h.slots[slot]?.part === part).length * t.avoidsTwin * (slot === 'roof_top' ? 1.5 : 1);
    const worth = now ? (now.by === 'start' ? 0.12 : score(c, now.part) + 0.3 - t.tires * (age - now.since)) : 0;
    const twice = Object.entries(home.slots).some(([k, q]) => k !== slot && alike(id, q.part)) ? 0.5 : 0;
    const gain = (score(c, id) - worth - twice - nextDoor(id) + (now && now.by !== 'start' ? nextDoor(now.part) : 0)) * WEIGHT[slot];
    if (gain > least && (!best || gain > best.gain)) best = { gain, id, slot };
  }
  if (!best) return false;
  const paint = paintsOf(c.p, c.taste);
  const colour = versionFor(best.id, paint.accent ?? paint.roof[0] ?? null);
  place(c, best.slot, { part: best.id, ...(colour ? { colour } : {}), since: age, by: 'self' });
  return true;
}

/** Something they have already, made again of what the two of them brought home lately. */
function remake(c: Ctx): boolean {
  const { g, home } = c;
  const lately = (g.bonds[c.p.id]?.lately ?? []).filter((l) => g.clock.age - l.age <= 21).map((l) => FIND_OF[l.kind]);
  const find = lately.sort((a, b) => hash(c.p.id, home.turns, a) - hash(c.p.id, home.turns, b))[0];
  if (!find) return false;
  const free = Object.entries(home.slots)
    // Not what just went up, and not what the neighbours have like that.
    .filter(([k, q]) => g.clock.age - q.since >= 5 && !c.others.some((h) => h.slots[k as Slot]?.part === q.part && h.slots[k as Slot]?.find === find))
    .filter(([, q]) => PARTS.get(q.part)!.hard && q.find !== find && !(q.by === 'player' && g.clock.age - q.since < KEPT) && !home.had.includes(madeId(q.part, find)))
    .sort(([a], [b]) => hash(c.p.id, home.turns, a) - hash(c.p.id, home.turns, b))[0];
  if (!free) return false;
  const [slot, q] = free as [Slot, Put];
  place(c, slot, { part: q.part, find, since: g.clock.age, by: 'self' });
  return true;
}

function onTheGround(c: Ctx): boolean {
  const { g, home, t } = c;
  const age = g.clock.age;
  const full = home.yard.length >= t.yard;
  // The oldest of their own makes room after a while.
  const old = full ? home.yard.findIndex((q) => q.by === 'self' && age - q.since > 30) : -1;
  if (full && old < 0) return false;
  const has = new Set([...home.yard.map((q) => q.part), ...Object.values(home.slots).map((q) => q.part)]);
  const id = pool(c)
    .filter((p) => standsOnGround(p) && !has.has(p) && !home.had.includes(p) && fitOf(c.taste, p) >= SUITS)
    .sort((a, b) => score(c, b) - score(c, a))[0];
  if (!id) return false;
  if (old >= 0) home.had = [...home.had, nameOf(home.yard.splice(old, 1)[0])].slice(-12);
  home.yard.push({ part: id, since: age, by: 'self' });
  c.news.push({ kind: 'home', who: c.p.id, slot: 'yard', part: id });
  return true;
}

/** One turn. When nothing is wanted much, something small is changed all the same. */
function turn(c: Ctx): void {
  const n = c.home.turns;
  c.home.turns += 1;
  if (c.t.remakes && n > 5 && n % 4 === 3 && remake(c)) return;
  if (c.t.yard > 0 && n > 3 && n % 4 === 1 && onTheGround(c)) return;
  if (decorate(c, 0.05)) return;
  if (c.t.remakes && (remake(c) || onTheGround(c))) return;
  if (!c.t.remakes || decorate(c, -Infinity)) return;
  // They have had everything they like: then something from before may come back.
  c.home.had = c.home.had.slice(-3);
  decorate(c, -Infinity);
}

/** Paint, repairs and trees come with the days they live here, besides their turns. Returns whether something was to be seen. */
function settle(c: Ctx): boolean {
  const { home, g } = c;
  const lived = g.clock.age - home.moved;
  const seen = c.news.length;
  const top = home.slots.roof_top;
  const grow = top && TREES[top.part];
  if (grow && lived >= grow.day) {
    home.slots.roof_top = { ...top, part: lived >= 75 ? 'old tree' : grow.to };
    c.news.push({ kind: 'home', who: c.p.id, slot: 'roof_top', part: home.slots.roof_top.part });
  }
  if (lived >= REPAIRED && home.slots.bed_right?.part === 'bricks') delete home.slots.bed_right;
  if (lived >= REPAIRED + 5 && home.slots.roof_face?.part === 'boards') delete home.slots.roof_face;
  const paint = paintsOf(c.p, c.taste);
  const say = (slot: 'roof' | 'wall' | 'door' | 'ground'): void => void c.news.push({ kind: 'home', who: c.p.id, slot });
  if (lived >= PAINT.door && !home.paint.door && (paint.accent ?? paint.roof[0])) {
    home.paint.door = paint.accent ?? paint.roof[0];
    say('door');
  }
  if (lived >= PAINT.roof && !home.paint.roof) {
    const taken = c.others.map((h) => h.paint.roof);
    // Nothing they wear has a colour: bare wood, but only one house here has that.
    const own = paint.roof.length || !taken.includes(undefined) ? paint.roof : ROOF_OF[topTag(c.taste)];
    const roof = freeRoof(own, taken);
    if (roof) {
      home.paint.roof = roof;
      say('roof');
    }
  }
  if (lived >= PAINT.wall && !home.paint.wall && paint.wall) {
    home.paint.wall = paint.wall;
    say('wall');
  }
  const ground = ({ snow: 'snow', sea: 'sand' } as const)[topTag(c.taste) as 'snow' | 'sea'];
  if (lived >= PAINT.ground && !home.paint.ground && ground) {
    home.paint.ground = ground;
    say('ground');
  }
  return c.news.length > seen;
}

export const homeTaste = (g: Growth, id: string, own: Taste): Taste => tasteNow(own, g.bonds[id]?.did ?? {});

/** Everybody's changes up to today. Changes `g`, returns what there is to tell. */
export function liveOn(g: Growth, people: readonly Person[], tastes: ReadonlyMap<string, Taste>, t: Tuning, first = false): News[] {
  const news: News[] = [];
  const housed = people.filter((p) => p.housed && g.homes[p.id]);
  for (const p of housed) {
    const home = g.homes[p.id];
    const c: Ctx = { g, p, home, taste: homeTaste(g, p.id, tastes.get(p.id)!), others: housed.filter((q) => q !== p).map((q) => g.homes[q.id]), t, news };
    settle(c);
    const most = first ? 1 + Math.floor((g.clock.age - home.moved) / 5) : t.turnsAtOnce;
    for (let i = 0; i < most && home.next <= g.clock.age; i++) {
      turn(c);
      const wait = home.turns < 4 ? t.turnEarly : housed.length === 1 ? t.turnAlone : home.turns < 20 ? t.turn : t.turnLate;
      home.next = Math.max(home.next + wait, first ? home.next : 0);
      if (first && i + 1 < most) home.next = g.clock.age;
    }
    // What they did not get to while the player was away, they leave: nobody comes home to twenty changes.
    if (home.next <= g.clock.age) home.next = g.clock.age + 1 + Math.floor(hash(p.id, home.turns) * 2);
  }
  return news;
}

/** The player gives them something: it goes up at once and stays a while. */
export function giveTo(g: Growth, who: string, put: Put): News | null {
  const home = g.homes[who];
  const slot = PARTS.get(put.part)?.slot;
  if (!home) return null;
  if (slot) {
    const was = home.slots[slot];
    if (was) home.had = [...home.had, nameOf(was)].slice(-12);
    home.slots[slot] = put;
    return { kind: 'home', who, slot, part: put.part, ...(put.find ? { find: put.find } : {}) };
  }
  home.yard = [...home.yard, put].slice(-6);
  return { kind: 'home', who, slot: 'yard', part: put.part, ...(put.find ? { find: put.find } : {}) };
}

/** Whether two houses would be taken for the same one: the same thing on a roof of the same colour, or mostly the same things. */
export function twins(a: Home, b: Home): boolean {
  const own = (h: Home): [Slot, string][] => Object.entries(h.slots).filter(([, q]) => q.by !== 'start').map(([k, q]) => [k as Slot, q.part]);
  const [p, q] = [own(a), own(b)];
  const same = p.filter(([k, part]) => b.slots[k]?.part === part).length;
  const top = a.slots.roof_top;
  return (top?.by !== 'start' && top?.part === b.slots.roof_top?.part && sameRoof(a.paint.roof, b.paint.roof)) || (same >= 3 && same >= 0.6 * Math.min(p.length, q.length));
}
