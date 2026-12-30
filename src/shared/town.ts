/**
 * The town of the island home (T845), as both processes and the companions
 * know it: its places, who lives where, how a place is named in a sentence,
 * how a word becomes a place, and what a companion does when nobody asks
 * anything of her. Pure: no clock of its own, no disk, no drawing.
 *
 * The main process holds the one true state (src/main/town/); the drawn island
 * shows it (src/renderer/src/island/).
 */
import { DEFAULT_CHARACTER_UUIDS } from './defaultCharacters';
import type { Find } from './grow/parts';
import { houseLine, type HousePlace } from './grow/words';
import type { ActSpot, TownChoice } from './townActs';

export const TOWN_HOUSES = ['house1', 'house2', 'house3', 'house4', 'house5'] as const;
export type TownHouse = (typeof TOWN_HOUSES)[number];
export const TOWN_BUILDINGS = ['portal', 'guild', 'campfire', 'tower', 'terminal', 'workshop', 'yourHouse', ...TOWN_HOUSES] as const;
export type TownBuilding = (typeof TOWN_BUILDINGS)[number];
/** Spots worth going to that are no building. */
export const TOWN_SPOTS = ['bridge', 'jetty', 'bigTree'] as const;
export type TownSpot = (typeof TOWN_SPOTS)[number];
export type TownPlace = TownBuilding | TownSpot;
export const TOWN_PLACES: readonly TownPlace[] = [...TOWN_BUILDINGS, ...TOWN_SPOTS];

export function isTownPlace(v: unknown): v is TownPlace {
  return typeof v === 'string' && (TOWN_PLACES as readonly string[]).includes(v);
}
const isHouse = (p: TownPlace): p is TownHouse => (TOWN_HOUSES as readonly string[]).includes(p);

/** What kind of place, for the numbers: never whose house. */
export function placeKind(p: TownPlace | null): string {
  if (p === null) return 'path';
  return isHouse(p) ? 'house' : p === 'yourHouse' ? 'player_house' : p === 'bigTree' ? 'big_tree' : p;
}

// ── who lives here ──────────────────────────────────────────────────────

export interface TownMember {
  id: string;
  name: string;
  created?: string | null;
}

/** House 1 is drawn as Sui's: her cloak is the roof. */
const SUI_HOUSE: TownHouse = 'house1';
/** The order the others move in; hers comes last, so nobody has to leave it when she joins later. */
const FREE_HOUSES: readonly TownHouse[] = ['house2', 'house3', 'house4', 'house5', SUI_HOUSE];

export function byJoining<T extends TownMember>(party: readonly T[]): T[] {
  return party.slice().sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
}

/**
 * Whose house is whose. Follows who joined first, so nobody moves when
 * somebody chats. A party over the houses (an old import) leaves the
 * last ones without.
 */
export function housesOf<T extends TownMember>(party: readonly T[]): Map<TownBuilding, T> {
  const homes = new Map<TownBuilding, T>();
  const sui = party.find((c) => c.id === DEFAULT_CHARACTER_UUIDS.sui);
  if (sui) homes.set(SUI_HOUSE, sui);
  const free = FREE_HOUSES.filter((h) => !homes.has(h));
  byJoining(party.filter((c) => c !== sui)).forEach((c, i) => {
    if (free[i]) homes.set(free[i], c);
  });
  return homes;
}

/** Everyone in the town, with names safe to put in a sentence. */
export interface Roster {
  /** The player's name, or null when they never gave one. */
  player: string | null;
  /** In the order they joined. */
  members: readonly TownMember[];
  houseOf: ReadonlyMap<string, TownHouse>;
}

/** Names are the player's own text: one line, no control characters, no brackets, short. */
export function plainTownName(raw: string | null | undefined, max = 30): string {
  const s = (raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069[\]<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...s].slice(0, max).join('').trim();
}

export function rosterOf(party: readonly TownMember[], playerName: string | null | undefined): Roster {
  const members = byJoining(party).map((c) => ({ id: c.id, name: plainTownName(c.name) || 'Someone', created: c.created }));
  const houseOf = new Map([...housesOf(members)].map(([house, c]) => [c.id, house as TownHouse]));
  return { player: plainTownName(playerName) || null, members, houseOf };
}

/**
 * The player in every line she reads here, as in the rest of the prompt. With
 * the name in the facts she spoke of Mika to Mika: "Mika's right here with me."
 */
export const PLAYER = 'the player';
const upper = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const nameOf = (r: Roster, id: string): string => r.members.find((m) => m.id === id)?.name ?? 'someone';

/** Where a companion is when she is at home; without a house that is by the guild. */
export function homeOf(r: Roster, id: string): TownPlace {
  return r.houseOf.get(id) ?? 'guild';
}

// ── places in words ─────────────────────────────────────────────────────

const PLAIN: Record<Exclude<TownPlace, TownHouse | 'yourHouse'>, { name: string; at: string; alias: readonly string[] }> = {
  campfire: { name: 'campfire', at: 'at the campfire', alias: ['fire', 'camp', 'bonfire', 'fireplace', 'fire pit', 'firepit'] },
  guild: { name: 'guild', at: 'by the guild', alias: ['guild hall', 'guildhall', 'quest board', 'quests'] },
  portal: { name: 'portal', at: 'at the portal', alias: ['gate', 'game portal', 'games portal'] },
  tower: { name: 'lookout tower', at: 'at the lookout tower', alias: ['tower', 'lookout', 'watchtower', 'watch tower'] },
  terminal: { name: 'Terminal', at: 'at the Terminal', alias: ['computer', 'machine', 'old machine', 'big screen', 'screen'] },
  workshop: { name: 'workshop', at: 'at the workshop', alias: ['work shop', 'crafting table', 'workbench'] },
  bridge: { name: 'bridge', at: 'on the bridge', alias: ['river bridge', 'river'] },
  jetty: { name: 'jetty', at: 'on the jetty', alias: ['dock', 'pier', 'pond', 'lake', 'water', 'fishing spot'] },
  bigTree: { name: 'big tree', at: 'under the big tree', alias: ['tree', 'the tree', 'bigtree', 'old tree'] },
};
const NAMED = Object.keys(PLAIN) as (keyof typeof PLAIN)[];

const residentIn = (r: Roster, house: TownHouse): string | null => {
  for (const [id, h] of r.houseOf) if (h === house) return id;
  return null;
};

/** "at the campfire", "at your house", "at Pip's house", as `self` says it. `null`: out on the island. */
export function atPlace(place: TownPlace | null, r: Roster, self: string): string {
  if (place === null) return 'out on the island';
  if (place === 'yourHouse') return `at ${PLAYER}'s house`;
  if (!isHouse(place)) return PLAIN[place].at;
  const who = residentIn(r, place);
  if (who === null) return 'at an empty house';
  // Not "at home": her own story may have one somewhere else.
  return who === self ? 'at your house' : `at ${nameOf(r, who)}'s house`;
}

/** The same place as somewhere to go: "to the campfire", "to your house", "to Pip's house". */
export function toPlace(place: TownPlace, r: Roster, self: string): string {
  return `to ${atPlace(place, r, self).replace(/^(at|by|on|under) /, '')}`;
}
/** Another companion's place for whoever looks: her own house is "at home" for the one who lives there. */
const placeOf = (place: TownPlace | null, r: Roster, who: string, reader: string): string => {
  const lives = place === null ? null : residentAt(r, place);
  return lives === null ? atPlace(place, r, who) : lives === who ? 'at home' : lives === reader ? 'at your house' : atPlace(place, r, who);
};

/** The houses `self` can be told to go to, as the tool names them; the other places are in townText. */
export function houseList(r: Roster, self: string): string {
  const own = r.houseOf.has(self) ? ['your house'] : [];
  const others = r.members.filter((m) => m.id !== self && r.houseOf.has(m.id)).map((m) => `${m.name}'s house`);
  return [...own, `${PLAYER}'s house`, ...others].join(', ');
}

/** Every place `self` can be told to go to. */
export function placeList(r: Roster, self: string): string {
  return [...NAMED.map((p) => PLAIN[p].name), houseList(r, self)].join(', ');
}

// ── words into places ───────────────────────────────────────────────────

const plain = (s: string): string =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\u2019'`]s\b/g, 's')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/^(?:(?:to|at|by|on|under|near|over) )?(?:the )?/, '')
    .trim();

/** Letters to change, add or drop, up to a small limit. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** A place, or a person to go to (`'player'` or a companion's id). */
export type TownTarget = { place: TownPlace } | { person: string };
export const TOWN_PLAYER = 'player';

/**
 * What the word means here, or null. A name that is spelled a little wrong
 * still counts when only one place comes that close; nothing is guessed.
 */
export function resolveTown(what: string, r: Roster, self: string): TownTarget | null {
  const word = plain(what.slice(0, 80));
  if (!word) return null;
  const known: [string, TownTarget][] = [];
  const add = (names: readonly string[], t: TownTarget): void => {
    for (const n of names) if (plain(n)) known.push([plain(n), t]);
  };
  for (const p of NAMED) add([p, PLAIN[p].name, ...PLAIN[p].alias], { place: p });
  add(['home', 'your house', 'your home', 'my house', 'my home', 'my place', 'own house', 'your own house', 'house'], { place: homeOf(r, self) });
  const house = (n: string): string[] => [`${n}'s house`, `${n} house`, `${n}'s home`, `${n}'s place`, `${n}'s`, `house of ${n}`];
  const playerNames = [...(r.player ? [r.player] : []), 'player'];
  for (const n of playerNames) add(house(n), { place: 'yourHouse' });
  add(playerNames, { person: TOWN_PLAYER });
  for (const m of r.members) {
    if (m.id === self) continue;
    add(house(m.name), { place: homeOf(r, m.id) });
    add([m.name], { person: m.id });
  }
  const exact = known.find(([n]) => n === word);
  if (exact) return exact[1];
  const allowed = word.length >= 8 ? 2 : word.length >= 5 ? 1 : 0;
  if (!allowed) return null;
  const close = known.map(([n, t]) => ({ t, d: n.length >= 5 ? distance(word, n) : 3 })).filter((k) => k.d <= allowed);
  const best = Math.min(...close.map((k) => k.d));
  const found = new Set(close.filter((k) => k.d === best).map((k) => JSON.stringify(k.t)));
  return found.size === 1 ? (JSON.parse([...found][0]) as TownTarget) : null;
}

// ── her own day ─────────────────────────────────────────────────────────

/** Small pictures over a head. Never words. */
export const TOWN_ICONS = ['note', 'heart', 'fish', 'zzz', 'wave', 'laugh'] as const;
export type TownIcon = (typeof TOWN_ICONS)[number];

export interface IdleBlock {
  at: TownPlace;
  sit: boolean;
  icon: TownIcon | null;
  /** The companion whose house she is at. */
  visits?: string;
  /** From and until when, ms since 1970. */
  from: number;
  until: number;
}

/** mulberry32: the same seed, the same day. */
function dice(seed: string): () => number {
  let a = 2166136261;
  for (const c of seed) a = Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MIN = 60_000;
const NIGHT_FROM = 23;
const NIGHT_TO = 7;

/**
 * What a companion does at `now` when nobody asked for anything: 5 to 15
 * minutes at one place, then the next. The same companion on the same day
 * always gives the same day, so it needs no storage and no timer. At night
 * she is at home.
 */
export function idlePlan(self: string, now: number, r: Roster): IdleBlock {
  const day = new Date(now);
  const midnight = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const roll = dice(`${self} ${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`);
  const home = homeOf(r, self);
  const friends = r.members.filter((m) => m.id !== self && r.houseOf.has(m.id));
  let from = midnight;
  for (;;) {
    const until = from + (5 + Math.floor(roll() * 11)) * MIN;
    const pick = roll();
    const who = roll();
    if (until > now) {
      const hour = new Date(from).getHours();
      if (hour >= NIGHT_FROM || hour < NIGHT_TO) return { at: home, sit: false, icon: 'zzz', from, until };
      const spot = (at: TownPlace, icon: TownIcon | null, sit = false): IdleBlock => ({ at, sit, icon, from, until });
      if (pick < 0.36) return spot(home, null);
      if (pick < 0.56) return spot('campfire', 'note', true);
      if (pick < 0.68) return spot('jetty', 'fish', true);
      if (pick < 0.8) return spot('bigTree', 'note', true);
      if (pick < 0.88 || friends.length === 0) return spot('bridge', null);
      const visits = friends[Math.floor(who * friends.length)].id;
      return { ...spot(homeOf(r, visits), 'heart'), visits };
    }
    from = until;
  }
}

/**
 * The last time she stood at somebody's door and that companion was home too.
 * `since`: from when on somebody's own day is what they really did.
 */
export function lastVisit(self: string, since: (id: string) => number, now: number, r: Roster): { who: string; at: number } | null {
  const mine = since(self);
  let t = now - 1;
  for (let i = 0; i < 300 && t > mine; i++) {
    const b = idlePlan(self, t, r);
    if (b.visits && b.from >= mine && b.until <= now) {
      const mid = (b.from + b.until) / 2;
      if (since(b.visits) <= b.from && idlePlan(b.visits, mid, r).at === homeOf(r, b.visits)) return { who: b.visits, at: b.until };
    }
    t = b.from - 1;
  }
  return null;
}

// ── what the companion is told ──────────────────────────────────────────

/** The fixed text at the end of the cached persona block. The same bytes every turn. */
export function townText(r: Roster, self: string): string {
  const p = PLAYER;
  const homes = r.houseOf.has(self) ? 'Each of you has a small house there, and every few days you add something to yours. ' : '';
  return (
    // Where they also meet, not where she is from: her own story stays true next to it.
    `You and ${p} also meet on a small floating island in Sei, as small figures. ` +
    'You are on it right now, even without a game, and you can walk, wave, dance and look around there. ' +
    // Named here: from the tool's own list alone she took the guild for a place in Minecraft.
    `It has a ${NAMED.map((n) => PLAIN[n].name).join(', ').replace(/, ([^,]*)$/, ' and a $1')}. ` +
    `${homes}${upper(p)}'s real life is outside it.`
  );
}

/** What keeps a companion from the town. `waiting`: at the portal, not in the world yet. */
export type TownDoing = { kind: 'game'; game: string; waiting?: boolean } | { kind: 'chess' } | { kind: 'draw' } | { kind: 'share' } | { kind: 'call' };

export interface TownStand {
  /** Where she is, or is walking to. null: somewhere between the places. */
  at: TownPlace | null;
  /** The exact spot of what she does by herself (townActs.ts): the river bank, beside a house. */
  spot?: ActSpot;
  walking: boolean;
  sit: boolean;
  /** Walks along with the player. Together with `walking`: is still on the way to them. */
  follow: boolean;
  /** Is walking up to this companion, wherever that one goes. */
  to?: string;
  doing: TownDoing | null;
}

export type TownNews =
  | { kind: 'back'; game: string; at: number }
  /** `with`: the other companions the player asked there. */
  | { kind: 'together'; place: TownPlace; sat: boolean; with?: string[]; at: number }
  | { kind: 'visit'; who: string; at: number }
  | { kind: 'no_way'; place: TownPlace; at: number }
  /** The last thing new on her own house: her own idea, or from the player. */
  | { kind: 'built'; slot: HousePlace; part?: string; find?: Find; at: number }
  | { kind: 'given'; slot: HousePlace; part?: string; find?: Find; at: number };

/** The town as she can know it. */
export interface TownView {
  self: string;
  roster: Roster;
  stands: ReadonlyMap<string, TownStand>;
  /** Where the player's own figure stands. null: on open ground, or not there. */
  playerAt: TownPlace | null;
}
export interface StampInput extends TownView {
  /** Somebody wanted her where she is or goes: not her own day. */
  ordered: boolean;
  /** Beside the player's own figure, or walking along with it. */
  withPlayer: boolean;
  /** Her last turn said so already. */
  known: boolean;
  news: TownNews | null;
  now: number;
}

const MAX_OTHERS = 4;
const list = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

function busyLine(name: string, d: TownDoing | null, r: Roster): string | null {
  if (d === null || d.kind === 'call') return null;
  const p = PLAYER;
  if (d.kind === 'chess') return `${name} is playing chess with ${p}.`;
  if (d.kind === 'draw') return `${name} is drawing with ${p}.`;
  if (d.kind === 'share') return `${name} is watching the screen with ${p}.`;
  return d.waiting ? `${name} is waiting at the portal.` : `${name} is away playing ${d.game}.`;
}

/** Only what is new on her house can be older than yesterday. */
const whenWas = (at: number, now: number): string => {
  const days = Math.round((new Date(now).setHours(12, 0, 0, 0) - new Date(at).setHours(12, 0, 0, 0)) / 86_400_000);
  return days <= 0 ? 'earlier today' : days === 1 ? 'yesterday' : 'a few days ago';
};

/** Down to ten minutes: from "19:43" she gave the minute back like a log. */
const clockOf = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${Math.floor(d.getMinutes() / 10)}0`;
};
function newsLine(n: TownNews, r: Roster, self: string, now: number): string {
  const p = PLAYER;
  if (n.kind === 'back') return `You just came back from ${n.game} with ${p}.`;
  if (n.kind === 'built' || n.kind === 'given') return houseLine(n, nameOf(r, self), whenWas(n.at, now), n.kind === 'given' ? p : null);
  if (n.kind === 'visit') return `${upper(whenWas(n.at, now))} you visited ${nameOf(r, n.who)}.`;
  if (n.kind === 'no_way') return `You could not get ${toPlace(n.place, r, self)}.`;
  const others = r.members.filter((m) => m.id !== self && n.with?.includes(m.id)).map((m) => ({ name: m.name }));
  // By her own name: the stamp ends the player's message, and there she took "you" for the player ("you sat by the
  // fire without me"). With its end: from "earlier today" alone she told it as waiting for the player to come.
  const day = whenWas(n.at, now) === 'yesterday' ? 'yesterday' : 'today';
  return `${list([nameOf(r, self), p, ...named(others)])} ${n.sat ? 'sat' : 'were'} ${atPlace(n.place, r, self)} together ${day} until about ${clockOf(n.at)}.`;
}

const meOf = (v: TownView): TownStand => v.stands.get(v.self) ?? { at: homeOf(v.roster, v.self), walking: false, sit: false, follow: false, doing: null };

const othersOf = (v: TownView): { name: string; id: string; s: TownStand }[] =>
  v.roster.members.filter((m) => m.id !== v.self && v.stands.has(m.id)).map((m) => ({ name: m.name, id: m.id, s: v.stands.get(m.id)! }));
/** Who stands where she stands, and is not in a game. */
const besideOf = (v: TownView, me: TownStand): ReturnType<typeof othersOf> =>
  othersOf(v).filter((o) => !me.walking && me.at !== null && !o.s.walking && o.s.at === me.at && busyLine('', o.s.doing, v.roster) === null);
/** A few by name, the rest as a number. */
const named = (who: readonly { name: string }[]): string[] => [...who.slice(0, MAX_OTHERS).map((o) => o.name), ...(who.length > MAX_OTHERS ? [`${who.length - MAX_OTHERS} more`] : [])];
function withWhom(player: boolean, beside: readonly { name: string }[]): string {
  const names = [...(player ? [PLAYER] : []), ...named(beside)];
  return names.length ? ` with ${list(names)}` : '';
}

/** Where she is or goes, without who else is there. */
function placeLine(v: TownView, me: TownStand): string {
  const { self, roster: r } = v;
  if (me.follow && me.walking) return `You are on the way to ${PLAYER}`;
  if (me.to !== undefined) return `You are walking to ${nameOf(r, me.to)}`;
  if (me.follow && (me.at === null || v.playerAt !== me.at)) return 'You are walking around';
  if (me.walking && me.at !== null) return `You are walking ${toPlace(me.at, r, self)}`;
  return `You are ${me.sit ? 'sitting ' : ''}${atPlace(me.at, r, self)}`;
}

/**
 * Behind the last cache breakpoint, and mostly nothing: only a walk somebody
 * wanted, where it has brought her or that the player is beside her now (once),
 * and one piece of news (TownState.newsFor says for how long). With everybody's place in every
 * message she talked about the island all evening, made up what the others were
 * doing there, and took "Mika is outside Mika's house" for where the player
 * really was. Where everybody is she gets from look, when it comes up.
 */
export function townStamp(i: StampInput): string {
  const me = meOf(i);
  const lines: string[] = [];
  if (me.walking) {
    if (i.ordered) lines.push(`${placeLine(i, me)} and not there yet.`);
  } else if (!i.known && (i.ordered || i.withPlayer)) lines.push(`${placeLine(i, me)}${withWhom(i.withPlayer, besideOf(i, me))}.`);
  if (i.news) lines.push(newsLine(i.news, i.roster, i.self, i.now));
  return lines.join(' ');
}

/** What look answers: where she is and who else is about. */
export function townAround(v: TownView): string {
  const { self, roster: r } = v;
  const me = meOf(v);
  const p = PLAYER;
  const others = othersOf(v);
  const withPlayer = !me.walking && (me.follow || (me.at !== null && v.playerAt === me.at));
  const beside = besideOf(v, me);
  const lines = [`${placeLine(v, me)}${withWhom(withPlayer, beside)}.`];
  // The figure, by that word: the player is somewhere else.
  if (!withPlayer && v.playerAt !== null) lines.push(`The figure of ${p} is ${v.playerAt === 'yourHouse' ? 'at their own house' : atPlace(v.playerAt, r, self)}.`);
  const rest = others
    .filter((o) => !beside.some((b) => b.id === o.id))
    .map((o) => {
      const busy = busyLine(o.name, o.s.doing, r);
      if (busy) return busy;
      if (o.s.follow) return `${o.name} is ${o.s.walking ? 'on the way to' : 'walking around with'} ${p}.`;
      if (o.s.to !== undefined) return `${o.name} is walking to ${o.s.to === self ? 'you' : nameOf(r, o.s.to)}.`;
      if (o.s.walking && o.s.at !== null) return `${o.name} is walking ${placeOf(o.s.at, r, o.id, self).replace(/^at home$/, 'home').replace(/^(at|by|on|under) /, 'to ')}.`;
      return `${o.name} is ${placeOf(o.s.at, r, o.id, self)}.`;
    });
  const named = rest.slice(0, Math.max(0, MAX_OTHERS - beside.length));
  lines.push(...named);
  if (rest.length > named.length) {
    const more = others.length - beside.length - named.length;
    lines.push(`There ${more === 1 ? 'is 1 more companion' : `are ${more} more companions`}.`);
  }
  return `You look around. ${lines.join(' ')}`;
}
const residentAt = (r: Roster, p: TownPlace): string | null => (isHouse(p) ? residentIn(r, p) : null);

// ── the tool ────────────────────────────────────────────────────────────

/** Said aloud now and then on a call, so it is the word she knows the place by. */
export const TOWN_TOOL_NAME = 'island';
export const TOWN_DOES = ['go', 'follow', 'stay', 'sit', 'gesture', 'look'] as const;
export type TownDo = (typeof TOWN_DOES)[number];
export const TOWN_GESTURES = ['wave', 'dance', 'laugh', 'hug'] as const;
export type TownGesture = (typeof TOWN_GESTURES)[number];

export function townTool(r: Roster, self: string): {
  name: string;
  description: string;
  input_schema: { type: 'object'; properties: Record<string, unknown>; required: string[] };
} {
  const p = PLAYER;
  return {
    name: TOWN_TOOL_NAME,
    description:
      `Move around the island. Use it when ${p} asks you to go or come somewhere and you want to, and say your line in the same turn. ` +
      `go and sit take a place or a name in what. follow walks along with ${p} until you do something else. stay stops where you are. ` +
      `gesture takes ${TOWN_GESTURES.slice(0, -1).join(', ')} or ${TOWN_GESTURES[TOWN_GESTURES.length - 1]} in what. ` +
      `Only look tells you who else is around, so when ${p} asks where you are or who is there, look first, then tell them. ` +
      `Houses: ${houseList(r, self)}.`,
    input_schema: {
      type: 'object',
      properties: { do: { type: 'string', enum: [...TOWN_DOES] }, what: { type: 'string' } },
      required: ['do'],
    },
  };
}

// ── between the two processes ───────────────────────────────────────────

/** One companion as the drawn island needs her. */
export interface TownFigure extends TownStand {
  /** Changes with every new walk; an arrival names the walk it ends. */
  walk: number;
  icon: TownIcon | null;
  /** Why she is there. */
  by: 'player' | 'self' | 'idle';
  /**
   * What she does by herself, for `playOf` and `stepAt` (townActs.ts). Missing in a game, on a call, after an order, and while she only
   * stands there. It stays until a snapshot says something else, also after its `until`: somebody who is talked to does not walk off.
   */
  own?: TownChoice;
}
export interface TownSnapshot {
  figures: Record<string, TownFigure>;
}
/** `open`: the player sees the town. `covered`: it is there, under a screen or resting. `closed`: gone. */
export type TownSeen = 'open' | 'covered' | 'closed';
export interface TownViewReport {
  seen: TownSeen;
  playerAt: TownPlace | null;
}
export interface TownOrder {
  characterId: string;
  do: Extract<TownDo, 'go' | 'follow' | 'stay'>;
  /** The place, for go. */
  place?: TownPlace;
}
export interface TownArrival {
  characterId: string;
  walk: number;
  outcome: 'arrived' | 'stuck';
  at: TownPlace | null;
}
export interface TownGestureEvent {
  characterId: string;
  gesture: TownGesture;
}
