/**
 * What a companion likes, and the colours of their house (T845). A fixed rule over what is already saved: the figure's look
 * (UserConfig.island_looks), the words of their description, and what the two of them do together. No model is asked.
 */
import { FIND_COLOUR, KINDS, PARTS, TAGS, type Kind, type Slot, type Tag } from './parts';

/** 0 to 1, the same for the same words. */
export function hash(...of: (string | number)[]): number {
  let a = 2166136261;
  for (const ch of of.join('|')) a = Math.imul(a ^ ch.charCodeAt(0), 16777619) >>> 0;
  a = Math.imul(a ^ (a >>> 15), a | 1);
  a ^= a + Math.imul(a ^ (a >>> 7), a | 61);
  return ((a ^ (a >>> 14)) >>> 0) / 4294967296;
}

export type Taste = Record<Tag, number>;
type Likes = Partial<Taste>;

const SPECIES: Record<string, Likes> = {
  penguin: { snow: 4, sea: 2 }, raccoon: { forest: 3, treasure: 2 }, cat: { cosy: 3, night: 1 }, fox: { forest: 3 }, wolf: { forest: 2, snow: 2 },
  dog: { cosy: 2, adventure: 2 }, bear: { forest: 3, cosy: 1 }, rabbit: { flowers: 3 }, deer: { forest: 3, flowers: 1 }, mouse: { cosy: 2, treasure: 1 },
  owl: { night: 3, study: 2 }, dragon: { treasure: 3, adventure: 2 }, frog: { sea: 2, flowers: 2 }, fish: { sea: 4 }, crab: { sea: 4 }, insect: { flowers: 3 },
  tiger: { adventure: 3 }, lion: { adventure: 3 }, ghost: { night: 3 }, slime: { festive: 2 }, cow: { flowers: 2, cosy: 2 }, lizard: { adventure: 2 },
  chick: { flowers: 2, cosy: 1 }, panda: { forest: 2, cosy: 2 }, parrot: { sea: 2, festive: 2 }, eagle: { adventure: 2 },
};
/** By the names of the look's options (renderer island/figure/look.ts). A name that is not here says nothing. */
const WORN: Record<string, Likes> = {
  'Witch hat': { night: 3 }, 'Straw hat': { flowers: 2, sea: 1 }, Beanie: { cosy: 1, snow: 1 }, Cap: { festive: 1, machine: 1 }, Beret: { study: 2 },
  'Top hat': { festive: 2 }, Bowler: { study: 1, treasure: 1 }, Crown: { treasure: 3 }, Helmet: { adventure: 3 }, Headband: { adventure: 2 },
  Headphones: { machine: 2, festive: 2 }, Flower: { flowers: 3 }, 'Flower crown': { flowers: 3 }, Bow: { festive: 1, cosy: 1 }, 'Star clip': { night: 3 },
  Halo: { night: 2 }, Hood: { night: 1, forest: 1 }, Headscarf: { cosy: 2 }, 'Bucket hat': { sea: 2 },
  Robe: { night: 2, study: 1 }, Armour: { adventure: 2, machine: 1 }, Tunic: { adventure: 2, forest: 1 }, Kimono: { flowers: 2 }, 'Summer dress': { flowers: 2 },
  'Laced dress': { flowers: 1, night: 1 }, Hoodie: { cosy: 1 }, Jumper: { cosy: 2 }, Suit: { study: 2 }, 'Blazer and skirt': { study: 2 }, Waistcoat: { adventure: 1 },
  'Striped shirt': { sea: 1 }, 'Checked shirt': { forest: 1 }, Dungarees: { flowers: 1, machine: 1 }, 'Two-colour jacket': { festive: 1 },
  'Round glasses': { study: 2 }, 'Square glasses': { study: 2 }, 'Dark glasses': { festive: 2 }, 'Eye patch': { sea: 2, treasure: 1 }, Scarf: { cosy: 1 }, Tie: { study: 1 },
  Cape: { night: 1, adventure: 1 }, Cloak: { night: 2, adventure: 1 }, Apron: { flowers: 1, cosy: 1 }, 'Long beard': { sea: 1, forest: 1 },
  'Cat ears': { cosy: 2 }, 'Fox ears and tail': { forest: 2 }, 'Rabbit ears': { flowers: 2 }, 'Elf ears': { forest: 2, night: 1 }, 'Small horns': { adventure: 1, treasure: 1 },
  Mohawk: { festive: 3, machine: 1 }, 'Two buns': { festive: 1 },
};
/** Words of a description. Only things somebody can like, be or do; at most two tastes come from here. */
const WORDS: readonly (readonly [Tag, RegExp])[] = [
  ['night', /\b(stars?|moon|night|astronom\w*|witch|magic\w*|vampire|dreams?|galax\w*)\b/g],
  ['sea', /\b(sea|ocean|sail\w*|fish\w*|beach|pirate|swim\w*|island|surf\w*|mermaid)\b/g],
  ['snow', /\b(snow\w*|winter|ice|frost\w*|ski\w*|cold)\b/g],
  ['forest', /\b(forest|woods?|trees?|hik\w*|nature|animals?|wild\w*|camping)\b/g],
  ['flowers', /\b(flowers?|garden\w*|plants?|florist|botan\w*|bak(?:er|ing)|spring)\b/g],
  ['machine', /\b(engineer\w*|robots?|hack\w*|coding|programm\w*|comput\w*|machines?|mechanic\w*|tech\w*|inventor)\b/g],
  ['cosy', /\b(tea|coffee|cozy|cosy|knit\w*|cook\w*|cats?|blankets?|caf[eé]|gentle|homebody)\b/g],
  ['adventure', /\b(adventur\w*|explor\w*|warrior|knight|sword\w*|travel\w*|hero\w*|fight\w*|mountains?)\b/g],
  ['study', /\b(books?|read\w*|librar\w*|scholar\w*|scien\w*|histor\w*|teacher|professor|chess|philosoph\w*|student)\b/g],
  ['festive', /\b(music\w*|danc\w*|sing\w*|party|parties|band|idol|festival\w*|comed\w*|guitar\w*|concert\w*)\b/g],
  ['treasure', /\b(gold\w*|treasures?|jewel\w*|rich\w*|collect\w*|royal\w*|princ\w*|queen|king|merchant|antiques?)\b/g],
];
const MOST_WORDS = 6000;

const TOGETHER: Record<Kind, Likes> = {
  chat: { cosy: 1 }, call: { cosy: 1, festive: 1 }, watch: { night: 1, festive: 1 }, world: { adventure: 1, machine: 1 }, farm: { flowers: 1, sea: 1 },
  wild: { forest: 1, adventure: 1 }, chess: { study: 2 }, draw: { festive: 2 },
};

export interface Looks {
  look?: Record<string, unknown> | null;
  /** Their description as the player or the maker wrote it. */
  about?: string | null;
}

const rec = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/** What they like, from who they are. Stays the same for good, so a house keeps its character. */
export function tasteOf(id: string, l: Looks): Taste {
  const t = Object.fromEntries(TAGS.map((k) => [k, 0])) as Taste;
  const add = (likes: Likes | undefined, times = 1): void => {
    for (const [k, v] of Object.entries(likes ?? {})) t[k as Tag] += v * times;
  };
  const look = rec(l.look);
  const being = rec(look.being);
  if (being.kind === 'robot') add({ machine: 4, night: 1 });
  if (typeof being.species === 'string') add(SPECIES[being.species]);
  for (const k of ['hat', 'top', 'hair']) add(WORN[String(look[k])]);
  for (const e of Array.isArray(look.extras) ? look.extras.slice(0, 8) : []) add(WORN[String(e)]);
  // The words say more about somebody than a jumper does.
  const text = (l.about ?? '').slice(0, MOST_WORDS).toLowerCase();
  WORDS.map(([tag, re]) => ({ tag, n: new Set(text.match(re) ?? []).size }))
    .filter((w) => w.n > 0)
    .sort((a, b) => b.n - a.n || TAGS.indexOf(a.tag) - TAGS.indexOf(b.tag))
    .slice(0, 2)
    .forEach((w, i) => add({ [w.tag]: Math.min(3, 1 + w.n) - i * 0.5 }));
  // Somebody plain, with few words: two likings of their own, always the same ones.
  const known = Object.values(t).reduce((a, b) => a + b, 0);
  const gap = Math.max(0, 4 - known) / 4;
  const own = TAGS.slice().sort((a, b) => hash(id, 'likes', b) - hash(id, 'likes', a));
  t[own[0]] += 3 * gap + 0.6;
  t[own[1]] += 2 * gap + 0.4;
  return t;
}

/** The same with what the two of them have been doing: `did` is how often. Worth at most two points, so nobody becomes somebody else. */
export function tasteNow(own: Taste, did: Partial<Record<Kind, number>>): Taste {
  const t = { ...own };
  const all = KINDS.reduce((n, k) => n + (did[k] ?? 0), 0);
  if (all > 0) for (const k of KINDS) for (const [tag, v] of Object.entries(TOGETHER[k])) t[tag as Tag] += (v * (did[k] ?? 0)) / all;
  return t;
}

const FITS = new WeakMap<Taste, Map<string, number>>();
/** How well a part suits a taste: about 1 is their favourite thing. A taste is not changed once it is made, so this is worked out once. */
export function fitOf(t: Taste, part: string): number {
  let fits = FITS.get(t);
  if (!fits) FITS.set(t, (fits = new Map()));
  let fit = fits.get(part);
  if (fit === undefined) {
    const most = Math.max(...Object.values(t)) || 1;
    const v = (PARTS.get(part)?.tags ?? []).map((k) => t[k]).sort((x, y) => y - x);
    fits.set(part, (fit = v.length ? (v[0] + 0.45 * v.slice(1).reduce((x, y) => x + y, 0)) / most : 0));
  }
  return fit;
}

// ── colours ─────────────────────────────────────────────────────────────

type LCH = [number, number, number];
export const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gam = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
/** OKLCH, as in the figures' drawing code. */
export function lch(hex: string): LCH {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
export function hexOf([L, C, H]: LCH): string {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return `#${[4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
    .map((v) => Math.round(255 * gam(Math.min(1, Math.max(0, v)))).toString(16).padStart(2, '0'))
    .join('')}`;
}
export const hueGap = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);
const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

export interface Paints {
  /** Best first. Empty: the roof keeps its wood. */
  roof: string[];
  wall: string | null;
  accent: string | null;
}
/** White and grey clothes say nothing: then the wall takes the tone of what they like most. The forest keeps the bare wood. */
const WALL: Record<Tag, LCH | null> = {
  night: [0.84, 0.055, 300], sea: [0.84, 0.065, 205], snow: [0.88, 0.045, 240], forest: null, flowers: [0.89, 0.05, 20], machine: [0.76, 0.012, 260],
  cosy: [0.89, 0.075, 88], adventure: [0.82, 0.06, 72], study: [0.84, 0.05, 150], festive: [0.86, 0.075, 55], treasure: [0.8, 0.09, 92],
};
export const topTag = (t: Taste): Tag => TAGS.reduce((a, b) => (t[b] > t[a] ? b : a));

export function paintsOf(l: Looks, t: Taste): Paints {
  const look = rec(l.look);
  const being = rec(look.being);
  const worn = [look.hatColor, look.extraColor, look.topColor, look.bottomColor, look.topColor2, look.hatColor2, being.fur, look.hairColor].filter(isHex);
  const roof = [...new Set(
    worn.map(lch)
      .filter(([L, C]) => C > 0.045 || (L < 0.42 && C > 0.02))
      .map(([L, C, H]) => hexOf([clamp(L, 0.42, 0.74), clamp(C, 0.085, 0.16), H])),
  )];
  const light = [look.topColor2, look.topColor, being.fur2, look.hairColor].filter(isHex).map(lch).find(([L, C]) => L > 0.72 && C > 0.035);
  const wall = light ?? WALL[topTag(t)];
  const main = roof[0] ? lch(roof[0])[2] : null;
  const accent = [look.extraColor, look.trim, look.hatColor2, look.topColor2, look.eyeColor, look.hairColor].filter(isHex).find((c) => {
    const [, C, H] = lch(c);
    return C > 0.07 && (main === null || hueGap(H, main) > 35);
  });
  return { roof, wall: wall ? hexOf([Math.min(wall[0], 0.9), clamp(wall[1], 0.012, 0.09), wall[2]]) : null, accent: accent ?? null };
}

/** Two roofs somebody would take for the same colour. */
export function sameRoof(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return !a && !b;
  const [p, q] = [lch(a), lch(b)];
  return hueGap(p[2], q[2]) < 24 && Math.abs(p[0] - q[0]) < 0.14;
}

/** A roof that no other house has: their own colours first, then their first one turned step by step round the wheel. */
export function freeRoof(own: readonly string[], taken: readonly (string | undefined)[]): string | null {
  const free = (c: string): boolean => !taken.some((q) => q !== undefined && sameRoof(c, q));
  const mine = own.find(free);
  if (mine || own.length === 0) return mine ?? null;
  const [L, C, H] = lch(own[0]);
  for (let step = 1; step < 14; step++) {
    const c = hexOf([L, C, (H + (step % 2 ? 1 : -1) * Math.ceil(step / 2) * 26 + 360) % 360]);
    if (free(c)) return c;
  }
  return own[0];
}

const NAMED: Record<string, string> = {
  red: '#d8453c', teal: '#4a9a92', gold: '#eab040', pink: '#f088a8', blue: '#4a7fc8', violet: '#8a62c0', green: '#5fa050', navy: '#3a4a90', sand: '#d8b47a',
  cream: '#e8dcc0', steel: '#8f98ac', grey: '#9aa0ac', white: '#eef3fa', silver: '#c3ccda', copper: '#b9743f', rose: '#f088a8', ...FIND_COLOUR,
};
/** The version of a part that comes closest to a colour they wear; undefined: as it is painted. */
export function versionFor(part: string, want: string | null): string | undefined {
  const cols = (PARTS.get(part)?.colours ?? []).filter((c) => NAMED[c]);
  if (!want || cols.length === 0) return undefined;
  const [L, C, H] = lch(want);
  const far = (c: string): number => {
    const [l, k, h] = lch(NAMED[c]);
    return (hueGap(H, h) / 60) * Math.min(C, k) * 8 + Math.abs(L - l) * 1.2 + Math.abs(C - k) * 3;
  };
  return cols.reduce((a, b) => (far(b) < far(a) ? b : a));
}

/** How much a change in this place is seen. */
export const WEIGHT: Record<Slot, number> = {
  roof_top: 1.6, roof_edge: 1.35, garden_right: 1.25, door_top: 1.2, garden_left: 1.15, roof_face: 1.1, path: 1, edge: 1, bed_left: 0.85, chimney: 0.85,
  bed_right: 0.8, wall: 0.75, window: 0.7, door: 0.6, gate: 0.5,
};
