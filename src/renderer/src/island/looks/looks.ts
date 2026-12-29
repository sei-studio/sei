/**
 * A figure for every companion that looks like them, from what the app already has. No model is asked.
 *
 * In this order: the look chosen for Stardew Valley, the written sheet of a companion made in the app, a word or two in the description,
 * then colours: the portrait for hair, skin and eyes, the Minecraft skin for clothes, trousers and shoes. What nobody knows is a fixed
 * choice from the companion's id, so it never changes. Two companions of one player never look the same.
 */
import { DEFAULT_CHARACTER_UUIDS } from '@shared/defaultCharacters';
import { lch2rgb, rgb2hex, rgb2lch } from '../figure/color';
import type { Look } from '../figure/look';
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
    eyes: told.eyes ?? oneOf(id, 'eyes', masc ? ['Calm', 'Sharp', 'Big'] : ['Big', 'Lashes', 'Calm']),
    eyeColor: told.eyeColor ?? head?.eyeColor ?? oneOf(id, 'eye colour', drawn ? PLAIN_EYES : EYES),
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

/** Close enough to be taken for each other from across the town. */
export function alike(a: Look, b: Look): boolean {
  if (a.being?.kind !== b.being?.kind) return false;
  const colour = (p: string | undefined, q: string | undefined): boolean => (p && q ? far(p, q) < 0.12 : p === q);
  if (a.being) return colour(a.topColor, b.topColor) && JSON.stringify({ ...a.being, fur: 0 }) === JSON.stringify({ ...b.being, fur: 0 });
  return a.hair === b.hair && a.top === b.top && colour(a.hairColor, b.hairColor) && colour(a.topColor, b.topColor) && a.hat === b.hat;
}

/** The first change that sets a look apart from everyone who was here before. */
function setApart(look: Look, others: readonly Look[]): Look {
  let next = look;
  for (let i = 0; others.some((o) => alike(o, next)); i++) {
    if (i >= CLOTHES.length * ONE.length) return next;
    const colour = CLOTHES[i % CLOTHES.length];
    next = look.being
      ? { ...look, topColor: colour, being: look.being.kind === 'animal' ? { ...look.being, fur: colour } : look.being }
      : { ...look, top: ONE[Math.floor(i / CLOTHES.length)], topColor: colour, topColor2: undefined };
  }
  return strip(next);
}

/**
 * Looks for a whole party. Whoever joined first keeps their look: a newcomer who would look the same gets other clothes, so nobody already
 * in the town changes when somebody joins.
 */
export function looksFor(party: readonly Sources[]): Map<string, Look> {
  const looks = new Map<string, Look>();
  const order = party.slice().sort((a, b) => (a.created ?? '').localeCompare(b.created ?? '') || a.id.localeCompare(b.id));
  for (const c of order) looks.set(c.id, setApart(lookFor(c), [...looks.values()]));
  return looks;
}
