/**
 * What companions do on the island by themselves (T845): the list, and what one choice from it means. The list is data
 * (townActs.data.json). townDay.ts chooses; this file says for a choice where it happens, with which things, in which steps, and how it is
 * put in a sentence.
 *
 * The main process chooses, and sends a `TownChoice` only when somebody begins something new. Both sides read it with the same pure
 * functions (`playOf`, `stepAt`), so nothing is sent while it runs.
 */
import data from './townActs.data.json';
import { homeOf, atPlace, toPlace, type Roster, type TownPlace } from './town';

/** Poses a figure can be drawn in. `hop` and `spin` are moves of the scene and need no picture. */
export const ACT_POSES = [
  'stand', 'walk', 'sit', 'carry', 'hands', 'hold', 'sithold', 'crouch', 'armup', 'stick', 'swing', 'bothup', 'run', 'sitlow', 'lookout', 'strum', 'balance', 'dance', 'lie',
] as const;
export type ActPose = (typeof ACT_POSES)[number];
export type StepPose = ActPose | 'hop' | 'spin';
export const ACT_ICONS = [
  'note', 'heart', 'fish', 'zzz', 'wave', 'laugh',
  'cup', 'leaf', 'drop', 'spark', 'cloud', 'sun', 'star', 'bug', 'gear', 'scroll', 'flag', 'eye', 'hammer', 'book', 'knight', 'food', 'flower', 'paint', 'game', 'stone', 'snow', 'film',
] as const;
export type ActIcon = (typeof ACT_ICONS)[number];

/** Spots of an activity that nobody can be sent to: part of a place, or open ground. */
export const ACT_SPOTS = [
  'clearing', 'path', 'lantern', 'stairs', 'river', 'pool', 'stoneFace', 'stoneHand', 'garden',
  'arcade', 'pelicanPost', 'greenhouse', 'snowGlobe', 'magicLantern', 'threadSpool', 'bellGondola', 'shellMuseum', 'owlLibrary', 'wishingUmbrella',
  'newLand', 'shore', 'firs', 'ruins', 'cave', 'meadow',
] as const;
export type ActSpot = (typeof ACT_SPOTS)[number];
/** Places as the list names them: `house` is their own, `friend` somebody else's. */
export type ActPlace = Exclude<TownPlace, 'yourHouse' | `house${number}`> | ActSpot | 'house' | 'friend';

// ── what is drawn ───────────────────────────────────────────────────────
// The drawing side keeps these two. An activity is only chosen when all its poses are in the first one and one of its places in the second.

export const DRAWN_POSES: ReadonlySet<ActPose> = new Set(['stand', 'walk', 'sit', 'carry', 'hands', 'hold', 'sithold']);
/** Not here: the lands, where nobody can walk yet. A new building only counts while it stands, whatever is said here. */
export const DRAWN_PLACES: ReadonlySet<ActPlace> = new Set([
  'campfire', 'jetty', 'bigTree', 'bridge', 'guild', 'portal', 'tower', 'terminal', 'workshop', 'house', 'friend',
  'clearing', 'path', 'lantern', 'stairs', 'river', 'pool', 'stoneFace', 'stoneHand', 'garden',
  'arcade', 'pelicanPost', 'greenhouse', 'snowGlobe', 'magicLantern', 'threadSpool', 'bellGondola', 'shellMuseum', 'owlLibrary', 'wishingUmbrella',
]);

// ── the list ────────────────────────────────────────────────────────────

export type ThingAt = 'hand' | 'lap' | 'side' | 'ground' | 'air';
export type DayPart = 'morning' | 'day' | 'evening' | 'night';
export interface Act {
  /** Its number in the note of what was seen. Never given to another activity. */
  n: number;
  id: string;
  places: readonly ActPlace[];
  /** The main one first. */
  poses: readonly ActPose[];
  /** At most one of them has more than one version. */
  things: readonly { at: ThingAt; any: readonly string[] }[];
  minutes: readonly [number, number];
  people: readonly [number, number];
  when: readonly DayPart[];
  likes: readonly string[];
  /** Only for these, and never for those: robot, animal. */
  only: readonly string[];
  notFor: readonly string[];
  icon: ActIcon | null;
  say: string;
  /** The sentence of the others in it, about the one who leads. */
  sayOther: string | null;
  steps: readonly RawStep[];
  /** What has to be there: plant, grown, home, quest, land, part:, more:, find:, weather:, land:, building:. */
  needs: string | null;
  /** For the two painted figures and bodies without arms: as it is, in a simpler way, or not at all. */
  painted: 'yes' | 'simple' | 'no';
  /** Every place with every thing, in a fixed order. `TownChoice.version` counts in it. */
  versions: readonly { place: ActPlace; thing: string }[];
}
interface RawStep {
  pose: StepPose;
  /** '.' is the place of the activity, 'goal' the end of a race. Missing: where they are. */
  to?: ActPlace | '.' | 'goal';
  /** 0: only the way there. */
  seconds: number;
  icon?: ActIcon;
}

function stepOf(s: string): RawStep {
  const m = /^([a-z]+)(?:@([A-Za-z.]+))?(?:\*(\d+))?(?:!([a-z]+))?$/.exec(s);
  if (!m) throw new Error(`step ${s}`);
  return { pose: m[1] as StepPose, ...(m[2] ? { to: m[2] as RawStep['to'] } : {}), seconds: Number(m[3] ?? 0), ...(m[4] ? { icon: m[4] as ActIcon } : {}) };
}
type Row = Omit<Act, 'things' | 'likes' | 'only' | 'notFor' | 'icon' | 'sayOther' | 'needs' | 'steps' | 'versions'> &
  Partial<Pick<Act, 'things' | 'likes' | 'only' | 'notFor' | 'icon' | 'sayOther' | 'needs'>> & { steps: string[] };
const actOf = (r: Row): Act => {
  const things = r.things ?? [];
  const choice = things.find((t) => t.any.length > 1)?.any ?? [things[0]?.any[0] ?? ''];
  return {
    ...r, things, likes: r.likes ?? [], only: r.only ?? [], notFor: r.notFor ?? [], icon: r.icon ?? null, sayOther: r.sayOther ?? null, needs: r.needs ?? null,
    steps: r.steps.map(stepOf), versions: r.places.flatMap((place) => choice.map((thing) => ({ place, thing }))),
  };
};

/** Asleep in front of the house. Not in the list: bedtime decides, not the choice. */
export const SLEEP: Act = actOf({
  n: 0, id: 'sleep', places: ['house', 'guild'], poses: ['stand'], minutes: [0, 0], people: [1, 1], when: ['night'], icon: 'zzz', say: '', steps: ['stand*60!zzz'], painted: 'yes',
});
export const ACTS: readonly Act[] = (data.activities as unknown as Row[]).map(actOf);
const BY_ID = new Map([...ACTS, SLEEP].map((a) => [a.id, a]));
export const actById = (id: string): Act | undefined => BY_ID.get(id);
/** Can be chosen in this version of the app. */
export const isDrawn = (a: Act): boolean => a.poses.every((p) => DRAWN_POSES.has(p)) && a.places.some((p) => DRAWN_PLACES.has(p));

interface PlaceRow { id: ActPlace; words: string; to: string; partOf?: ActPlace; building?: boolean }
/** In a fixed order: the note of what was seen counts in it, so new places go to the end. */
export const ACT_PLACES = data.places as unknown as readonly PlaceRow[];
const PLACE = new Map(ACT_PLACES.map((p) => [p.id, p]));
const isSpot = (p: string): p is ActSpot => (ACT_SPOTS as readonly string[]).includes(p);

// ── one choice ──────────────────────────────────────────────────────────

/** What one companion does now. Small, and all there is to send. */
export interface TownChoice {
  /** Id of the activity, or 'sleep'. */
  act: string;
  /** Counts in `Act.versions`: which place, which thing. */
  version: number;
  /** When it began and is over, ms. It may go on longer while somebody talks to them. */
  from: number;
  until: number;
  /** The others in it, by id; `role` 0 leads. */
  with: string[];
  role: number;
  /** Whose house it is about, for `house`, `garden` and `friend`. */
  host?: string;
  /** What is really there: the plant or the new part, in words, and on which spot of the ground (`home:0`). */
  about?: { name: string; spot?: string };
}
export interface Where {
  /** The place it counts as. null: open ground. */
  place: TownPlace | null;
  /** The exact spot when it is not the place itself. */
  spot: ActSpot | null;
}
export interface PlayStep {
  pose: StepPose;
  /** Go there first, in this pose. null: stay, or a few steps about for `walk`. */
  to: Where | null;
  seconds: number;
  icon: ActIcon | null;
}
export interface TownPlay {
  id: string;
  /** Another one for every new choice. */
  key: string;
  where: Where;
  things: { at: ThingAt; what: string }[];
  icon: ActIcon | null;
  steps: PlayStep[];
  /** After the last step it goes on with this one. */
  again: number;
  with: string[];
  role: number;
  from: number;
  until: number;
  about: TownChoice['about'] | null;
}

function whereOf(p: ActPlace, c: Pick<TownChoice, 'host'>, self: string, r: Roster): Where {
  const house = (): TownPlace => homeOf(r, c.host ?? self);
  if (p === 'house' || p === 'friend') return { place: house(), spot: null };
  if (p === 'garden') return { place: house(), spot: p };
  if (!isSpot(p)) return { place: p, spot: null };
  const part = PLACE.get(p)?.partOf;
  return { place: part && !isSpot(part) ? (part as TownPlace) : null, spot: p };
}
/** The end of a race: another place of the same list. */
const goalOf = (a: Act, place: ActPlace): ActPlace => a.places[(a.places.indexOf(place) + 1) % a.places.length];
const versionOf = (a: Act, c: TownChoice): Act['versions'][number] => a.versions[c.version] ?? a.versions[0];

/** Everything the scene needs to play it. null: an activity this version does not know. */
export function playOf(c: TownChoice, self: string, r: Roster): TownPlay | null {
  const a = BY_ID.get(c.act);
  if (!a) return null;
  const v = versionOf(a, c);
  const steps = a.steps.map((s): PlayStep => {
    const to = s.to === '.' ? v.place : s.to === 'goal' ? goalOf(a, v.place) : s.to;
    return { pose: s.pose, to: to ? whereOf(to, c, self, r) : null, seconds: s.seconds, icon: s.icon ?? null };
  });
  // Where they end up: somebody who fetches wood at the workshop belongs to the fire. A walk around belongs nowhere.
  const last = v.place === 'path' ? null : [...steps].reverse().find((s) => s.to)?.to;
  const again = a.steps.findIndex((s) => !(s.pose === 'walk' && s.to));
  return {
    id: a.id, key: `${a.id} ${c.version} ${c.from}`, where: last ?? whereOf(v.place, c, self, r),
    things: a.things.map((t) => ({ at: t.at, what: t.any.length > 1 ? v.thing : t.any[0] })), icon: a.icon, steps, again: Math.max(0, again),
    with: c.with, role: c.role, from: c.from, until: c.until, about: c.about ?? null,
  };
}

/** A way counts this long in `stepAt`, however far it is. */
export const WAY_SECONDS = 12;
/**
 * The step that runs at `now` when it began at `since`: the first round has the ways of the start in it, the later ones do not. For whoever
 * comes in the middle (the town was covered, the page was loaded again); two in one scene get the same step.
 */
export function stepAt(p: TownPlay, now: number, since = p.from): { step: number; round: number; left: number } {
  const long = (s: PlayStep): number => s.seconds + (s.to ? WAY_SECONDS : 0) || 1;
  let t = Math.max(0, (now - since) / 1000);
  for (let i = 0; i < p.steps.length; i++) {
    const l = long(p.steps[i]);
    if (t < l) return { step: i, round: 0, left: l - t };
    t -= l;
  }
  const loop = p.steps.slice(p.again);
  const all = loop.reduce((n, s) => n + long(s), 0);
  const round = 1 + Math.floor(t / all);
  t %= all;
  for (let i = 0; i < loop.length; i++) {
    const l = long(loop[i]);
    if (t < l) return { step: p.again + i, round, left: l - t };
    t -= l;
  }
  return { step: p.again, round, left: long(p.steps[p.again]) };
}

// ── in words ────────────────────────────────────────────────────────────

const article = (t: string): string => {
  const head = t.split(' of ')[0].split(' on ')[0];
  if (/^(two|three)\b/.test(t) || (/s$/.test(head) && !/glass$/.test(head))) return t;
  return `${/^[aeiou]/i.test(t) ? 'an' : 'a'} ${t}`;
};
const list = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** "by the river", "beside your house": the exact spot, as `self` says it. */
export function atWhere(w: Where, r: Roster, self: string): string {
  const row = w.spot && PLACE.get(w.spot);
  if (!row) return atPlace(w.place, r, self);
  return w.spot === 'garden' ? atPlace(w.place, r, self).replace(/^at /, 'beside ') : row.words;
}
/** "to the river" */
export function toWhere(w: Where, r: Roster, self: string): string {
  const row = w.spot && PLACE.get(w.spot);
  if (!row) return w.place === null ? 'around' : toPlace(w.place, r, self);
  return w.spot === 'garden' ? toPlace(w.place!, r, self) : row.to;
}

/** The verbs of a second half ("while Pip dances"), as something that is over. townActs.test.ts says when one is missing. */
const PAST: Readonly<Record<string, string>> = { draws: 'drew', dances: 'danced', plays: 'played', stops: 'stopped' };
/** "You are waiting until the rain stops." as something that is over. Before the names are in it, so nobody's name is changed. */
const pastOf = (say: string): string =>
  say
    .replace(/^You are /, 'you were ')
    .replace(/^\{who\} is /, '{who} was ')
    .replace(/\b(while|until)( .*)$/, (_, w: string, rest: string) => w + rest.replace(/[a-z]+/g, (v) => PAST[v] ?? v));

/** "You are fishing on the jetty." '' while asleep: then only the place is told, as before. `past`: "you were fishing on the jetty." */
export function sayAct(c: TownChoice, self: string, r: Roster, past = false): string {
  const a = BY_ID.get(c.act);
  if (!a || !a.say) return '';
  const v = versionOf(a, c);
  const nameOf = (id: string | undefined): string => r.members.find((m) => m.id === id)?.name ?? 'someone';
  const other = c.role > 0 && a.sayOther !== null;
  const w = whereOf(v.place, c, self, r);
  const say = other ? a.sayOther! : a.say;
  return (past ? pastOf(say) : say)
    .replace('{at}', () => atWhere(w, r, self))
    .replace('{to}', () => toWhere(w, r, self))
    .replace('{thing}', () => article(v.thing))
    .replace(/\{(?:plant|part)\}/, () => c.about?.name ?? 'garden')
    .replace('{goal}', () => atWhere(whereOf(goalOf(a, v.place), c, self, r), r, self).replace(/^\w+ /, ''))
    // The leader stands first in `with` of the others.
    .replaceAll('{who}', () => (other ? nameOf(c.with[0]) : list(c.with.map(nameOf))));
}
