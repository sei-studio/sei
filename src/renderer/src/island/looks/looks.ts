/**
 * A figure for every companion that looks like them, from what the app already has. No model is asked.
 *
 * In this order: the look chosen for Stardew Valley, the written sheet of a companion made in the app, a word or two in the description,
 * then colours: the portrait for hair, skin and eyes (and a smile, when there is one), the Minecraft skin for clothes, trousers and shoes.
 * What nobody knows is a fixed choice from the companion's id, so it never changes. A newcomer who would look like somebody else gets a
 * small change; whoever was shown before stays the way they are (kept.ts).
 */
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { lch2rgb, rgb2hex, rgb2lch } from '../figure/color';
import { extraKind, type Look } from '../figure/look';
import { readCompanion, type Kept } from './kept';
import type { Seen } from './seen';
import { strip } from './words';

export interface Sources {
  id: string;
  created?: string | null;
  stardew?: Seen | null;
  sheet?: Seen | null;
  words?: Seen | null;
  /** A man's or a woman's voice, when one was chosen. */
  voice?: 'male' | 'female' | null;
  portrait?: Seen | null;
  /** Which picture `portrait` was read from. */
  mark?: string;
  skin?: Seen | null;
}

/** A number from 0 to 1 for this companion and this question. */
function pick(id: string, question: string): number {
  let h = 2166136261;
  for (const c of `${id}/${question}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}
const oneOf = <T>(id: string, question: string, list: readonly T[]): T => list[Math.floor(pick(id, question) * list.length)];

function lch(hex: string): [number, number, number] {
  return rgb2lch(...([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]));
}
function far(a: string, b: string): number {
  const [p, q] = [lch(a), lch(b)].map(([L, c, h]) => [L, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)]);
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
}

const SHORT_M = ['Side part', 'Messy', 'Swept back', 'Undercut', 'Curtains'],
  SHORT_F = ['Bob', 'Messy', 'Side part', 'Wolf cut'],
  CHIN_M = ['Messy', 'Curtains', 'Wolf cut'],
  CHIN_F = ['Bob', 'Shoulder length', 'Wolf cut'],
  LONG_M = ['Long, combed back', 'Low ponytail', 'Wolf cut'],
  LONG_F = ['Long, straight', 'Long, wavy', 'Long, blunt fringe'];
const HAIR_COLOURS = ['#211d27', '#3d2a24', '#5e3d2a', '#8a5a34', '#e3b45e', '#b8442e', '#8d8a92'],
  SKINS = ['#fbe3d2', '#f6d0b1', '#eebd94', '#dca273', '#c68750', '#87502e'],
  EYES = ['#4a3428', '#8a5f34', '#5b8a4a', '#4f8fd8'],
  /** With a portrait whose eyes could not be made out: nothing that would stand out as wrong. */
  PLAIN_EYES = ['#4a3428', '#8a5f34', '#5a6270'],
  CLOTHES = ['#d8473f', '#ee8247', '#f2c14e', '#6fae58', '#2f7d72', '#4f8fd8', '#8a62c0', '#ec8fb1', '#a9d3ee'],
  TROUSERS = ['#2f3144', '#474c5a', '#3b4369', '#4a3a3a', '#5b4338'],
  LEATHER = ['#5b4338', '#2f3144', '#8a5a3c', '#f3efe6'];
/** Tops that show the second colour, and those that do not need one. */
const TWO = ['Jacket', 'Collar shirt', 'Two-colour jacket', 'Waistcoat'],
  ONE = ['T-shirt', 'Jumper', 'Hoodie', 'Collar shirt'];

/** A pale face in the shade is grey, not brown: brown skin keeps its warmth in the dark. */
function inTheLight(skin: string | undefined): string | undefined {
  if (!skin) return undefined;
  const [L, c, h] = lch(skin);
  return L > 0.5 && L < 0.86 && c < 0.055 ? rgb2hex(lch2rgb(0.88, c * 0.8, h)) : skin;
}

/** Known without asking: the picture of a bundled companion cannot always be read back. */
const KNOWN: Record<string, Look> = {
  [DEFAULT_CHARACTER_UUIDS.marv]: { being: { kind: 'robot' }, topColor: '#9a2320', topColor2: '#f05d46', eyeColor: '#f0524a' },
};

/** The face at rest: what is written about them, then a smile that can be seen in the portrait. Not known is neutral. */
function mouthFor(s: Sources): NonNullable<Look['mouth']> {
  const told = s.sheet?.mouth ?? s.words?.mouth,
    drawn = s.portrait?.mouth;
  if (told) return told === 'smile' && drawn === 'grin' ? 'grin' : told;
  return drawn ?? s.sheet?.mouthGuess ?? s.words?.mouthGuess ?? 'neutral';
}

/** A look from everything known about one companion. */
export function lookFor(s: Sources): Look {
  const { id, portrait, skin } = s;
  if (KNOWN[id]) return KNOWN[id];
  const told: Seen = { ...(s.voice ? { masc: s.voice === 'male' } : null), ...s.words, ...s.sheet, ...s.stardew };
  // Both describe the whole outfit: half of one and half of the other would be nobody's.
  if (s.stardew?.top && s.sheet?.top) for (const k of ['top', 'topColor', 'topColor2'] as const) told[k] = s.sheet[k] ?? s.stardew[k];
  if (s.sheet?.extras?.length) told.extras = s.sheet.extras;

  if (told.being && (!portrait || portrait.faceless)) {
    const body = portrait?.topColor ?? skin?.topColor ?? told.topColor ?? oneOf(id, 'body', CLOTHES);
    if (told.being.kind === 'robot') return { being: told.being, topColor: body, topColor2: skin?.topColor2, eyeColor: told.eyeColor ?? '#f0524a', body: told.body };
    const fur = portrait?.topColor ?? told.hairColor ?? body;
    return strip({ being: { ...told.being, fur }, eyeColor: told.eyeColor, top: told.top, topColor: told.topColor, bottom: told.bottom, bottomColor: told.bottomColor });
  }

  // A skin the player put on somebody who looks quite different says nothing about them.
  const same = !skin?.hairColor || !portrait?.hairColor || far(skin.hairColor, portrait.hairColor) < 0.2;
  const dressed = same ? skin : null;
  const drawn = portrait?.faceless ? null : portrait;
  const head = drawn ?? skin;
  const length = drawn?.hairLength ?? skin?.hairLength,
    sure = told.masc !== undefined,
    masc = told.masc ?? (length === 'long' ? false : length === 'short' || length === 'none' ? true : pick(id, 'masc') < 0.5);
  const styles =
    length === 'none' ? ['Buzz cut'] : length === 'long' ? (masc ? LONG_M : LONG_F) : length === 'chin' ? (sure && masc ? CHIN_M : CHIN_F) : masc ? SHORT_M : SHORT_F;
  const spiky = drawn?.spiky && length !== 'long' && (told.masc ?? length === 'short');
  const mouth = mouthFor(s);
  const topColor = told.topColor ?? dressed?.topColor ?? drawn?.topColor ?? oneOf(id, 'top colour', CLOTHES);
  let topColor2 = told.top || told.topColor ? told.topColor2 : (dressed?.topColor2 ?? drawn?.topColor2);
  if (topColor2 && far(topColor2, topColor) < 0.09) topColor2 = undefined;
  // Legs the colour of the skin are bare legs.
  const bare = dressed?.bottomColor && dressed.skin && far(dressed.bottomColor, dressed.skin) < 0.08;
  return strip<Look>({
    masc,
    body: told.body,
    face: told.face,
    skin: told.skin ?? inTheLight(head?.skin) ?? oneOf(id, 'skin', SKINS),
    // Sharp eyes are half a frown: only for who has the face for it.
    eyes: told.eyes ?? (mouth === 'stern' ? 'Sharp' : oneOf(id, 'eyes', masc ? ['Calm', 'Big'] : ['Big', 'Lashes', 'Calm'])),
    eyeColor: told.eyeColor ?? head?.eyeColor ?? oneOf(id, 'eye colour', drawn ? PLAIN_EYES : EYES),
    mouth,
    hair: told.hair ?? (spiky ? 'Spiky' : oneOf(id, 'hair', styles)),
    hairColor: told.hairColor ?? head?.hairColor ?? oneOf(id, 'hair colour', HAIR_COLOURS),
    hairColor2: told.hairColor2,
    hairMix: told.hairMix,
    top: told.top ?? oneOf(id, 'top', topColor2 ? TWO : ONE),
    topColor,
    topColor2,
    bottom: told.bottom ?? (bare ? (masc ? 'Shorts' : 'Skirt') : oneOf(id, 'bottom', masc ? ['Trousers', 'Rolled jeans'] : ['Trousers', 'Skirt', 'Rolled jeans'])),
    bottomColor: told.bottomColor ?? (bare ? topColor : dressed?.bottomColor) ?? oneOf(id, 'bottom colour', TROUSERS),
    shoes: told.shoes ?? oneOf(id, 'shoes', ['Shoes', 'Boots', 'Trainers']),
    shoeColor: told.shoeColor ?? dressed?.shoeColor ?? oneOf(id, 'shoe colour', LEATHER),
    hat: told.hat,
    hatColor: told.hatColor,
    extras: told.extras,
    extraColor: told.extraColor,
  });
}

const close = (p: string | undefined, q: string | undefined): boolean => (p && q ? far(p, q) < 0.12 : p === q);
/** What somebody wears round the neck, the one thing besides clothes that an animal or a robot can be told by. */
const neck = (l: Look): string | undefined => l.extras?.find((x) => extraKind(x) === 'neck');

/** Close enough to be taken for each other from across the town. */
export function alike(a: Look, b: Look): boolean {
  if (a.being?.kind !== b.being?.kind) return false;
  if (a.being && b.being) {
    const kind = (l: Look): string | boolean | undefined => (l.being?.kind === 'animal' ? l.being.species : l.being?.box === true);
    const fur = (l: Look): string | undefined => (l.being?.kind === 'animal' ? l.being.fur : l.topColor);
    if (kind(a) !== kind(b) || !close(fur(a), fur(b))) return false;
    if (neck(a) !== neck(b) || (neck(a) && !close(a.extraColor, b.extraColor))) return false;
    return a.top === b.top && (!a.top || close(a.topColor, b.topColor));
  }
  return a.hair === b.hair && a.top === b.top && close(a.hairColor, b.hairColor) && close(a.topColor, b.topColor) && a.hat === b.hat;
}

/** Sui and Lyra are painted (people.ts OWN_FIGURES): long hair, its colour, and the colours they wear. */
const PAINTED = [
  { hair: '#dadeee', wears: ['#3a466d', '#cacbdd'] },
  { hair: '#794a3b', wears: ['#795545', '#4b3836'] },
];
const likePainted = (l: Look): boolean =>
  !l.being && /^(Long|Shoulder)/.test(l.hair ?? '') && PAINTED.some((p) => close(l.hairColor, p.hair) && p.wears.some((c) => close(l.topColor, c)));

/** The first small change that sets a look apart from everyone else: other clothes, or a scarf for who has none to change. */
function setApart(id: string, look: Look, others: readonly Look[]): Look {
  const taken = (l: Look): boolean => likePainted(l) || others.some((o) => alike(o, l));
  let next = look;
  // The fur is who an animal is, so it gets something round its neck, in a colour that can be seen on it.
  const body = look.being?.kind === 'animal' ? look.being.fur : look.topColor,
    colours = look.being ? CLOTHES.filter((c) => !close(c, body)) : CLOTHES,
    from = look.being ? Math.floor(pick(id, 'scarf') * colours.length) : 0,
    rest = look.extras?.filter((x) => extraKind(x) !== 'neck') ?? [];
  const kinds = look.being ? ['Scarf', 'Bow tie'] : ONE;
  for (let i = 0; taken(next) && i < colours.length * kinds.length; i++) {
    const colour = colours[(i + from) % colours.length],
      kind = kinds[Math.floor(i / colours.length)];
    next = look.being ? { ...look, extras: [...rest, kind], extraColor: colour } : { ...look, top: kind, topColor: colour, topColor2: undefined };
  }
  return strip(next);
}

export interface Known {
  /** Saved from before. */
  kept?: ReadonlyMap<string, Kept>;
  /** Shown since the app was started. */
  shown?: ReadonlyMap<string, Look>;
  /** Nobody may look like these either: the player's own figure. */
  others?: readonly Look[];
}

/**
 * Looks for a whole party. Whoever was shown before keeps their look (one saved without a mouth gets that), unless they have another
 * portrait now; only a newcomer who would look like somebody else gets a change. `fresh` is what has to be saved. Without a portrait that
 * could be read a look is for the time being: it stays while the app runs and is not saved, so that the real one takes its place.
 */
export function looksFor(party: readonly Sources[], { kept, shown, others = [] }: Known = {}): { looks: Map<string, Look>; fresh: Record<string, Kept> } {
  const looks = new Map<string, Look>(),
    fresh: Record<string, Kept> = {},
    open: Sources[] = [];
  for (const c of party) {
    const old = kept?.get(c.id);
    const stays = KNOWN[c.id] ?? (old && (!c.portrait || c.mark === old.portrait) ? old.look : !old && !c.portrait ? shown?.get(c.id) : undefined);
    if (!stays) open.push(c);
    else if (stays.mouth || stays.being) looks.set(c.id, stays);
    else {
      // From before faces were read: everybody smiled. The rest stays.
      const look = { ...stays, mouth: mouthFor(c) };
      looks.set(c.id, look);
      if (c.portrait) fresh[c.id] = { look, portrait: c.mark ?? '' };
    }
  }
  // Those who only have a look for the time being go around the others.
  open.sort((a, b) => Number(!a.portrait) - Number(!b.portrait) || (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
  for (const c of open) {
    // As it will be read back, so that it is the same figure after a restart.
    const look = readCompanion(setApart(c.id, lookFor(c), [...looks.values(), ...Object.values(KNOWN), ...others]))!;
    looks.set(c.id, look);
    if (c.portrait) fresh[c.id] = { look, portrait: c.mark ?? '' };
  }
  return { looks, fresh };
}
