/**
 * "Your look": the options of the maker, and a look (one choice per row) -> a figure. A look holds the names of the options, so a saved one
 * keeps working when the lists grow, and companions get theirs from the same lists (see island/looks).
 */
import './extra';
import { toSpec, type Form } from './spec';
import type { Spec } from './types';

/** What a figure looks like. Every field may be missing; colours are '#rrggbb'. */
export interface Look {
  /** Drawn with a man's hairline and brows. */
  masc?: boolean;
  body?: string;
  skin?: string;
  face?: string;
  eyes?: string;
  eyeColor?: string;
  hair?: string;
  hairColor?: string;
  /** A second hair colour, and where: left_right, tips, streak, inside. */
  hairColor2?: string;
  hairMix?: string;
  mouth?: 'smile' | 'neutral' | 'grin' | 'stern';
  top?: string;
  topColor?: string;
  topColor2?: string;
  trim?: string;
  bottom?: string;
  bottomColor?: string;
  shoes?: string;
  shoeColor?: string;
  hat?: string;
  hatColor?: string;
  hatColor2?: string;
  extras?: string[];
  extraColor?: string;
  /** Companions only: not a person. The maker does not offer these. */
  being?: { kind: 'robot'; box?: boolean; screen?: string } | { kind: 'animal'; species: string; fur?: string; fur2?: string };
}

export type Option<T = object> = { name: string } & T;
interface HatParts {
  h?: string;
  d?: string;
  cover?: number;
}
interface ExtraParts {
  g?: string;
  fi?: string;
  beard?: string;
  neck?: string;
  cape?: string;
  ears?: string;
  tail?: string;
  horns?: string;
  apron?: string;
  freckles?: number;
  plaster?: number;
  d?: string;
}
const O = <T extends object>(name: string, v: T): Option<T> => ({ name, ...v });
export const SKIN = [
  '#fbe3d2',
  '#f6d0b1',
  '#eebd94',
  '#dca273',
  '#c68750',
  '#a86a3d',
  '#87502e',
  '#653a26',
  '#4c2c20',
  '#a9c4ee',
  '#a6d6a4',
  '#c7b2ea',
];
export const HAIRC = [
  '#211d27',
  '#3d2a24',
  '#5e3d2a',
  '#8a5a34',
  '#b9783c',
  '#e3b45e',
  '#f2dfa8',
  '#b8442e',
  '#e4703c',
  '#8d8a92',
  '#e6e9f2',
  '#f08cae',
  '#8a63c8',
  '#3f6fc0',
  '#3aa3a0',
  '#5fa552',
];
export const CLOTH = [
  '#f3efe6',
  '#2f3144',
  '#6d7488',
  '#d8473f',
  '#ee8247',
  '#f2c14e',
  '#6fae58',
  '#2f7d72',
  '#4f8fd8',
  '#34478c',
  '#8a62c0',
  '#ec8fb1',
  '#8a5a3c',
  '#d9bd94',
  '#5b2f3a',
  '#a9d3ee',
];
export const EYEC = ['#4a3428', '#8a5f34', '#5b8a4a', '#4f8fd8', '#7a7fb8', '#9a5ac0', '#5a6270', '#c8453c'];
export const BODY: Option<{ h: number; build: Form['build'] }>[] = (
  [
    ['Short', 2],
    ['Medium', 0],
    ['Tall', -2],
  ] as const
).flatMap(([size, h]) =>
  (
    [
      ['slim', 'slim'],
      ['broad', 'broad'],
      ['round', 'stout'],
    ] as const
  ).map(([shape, build]) => O(`${size}, ${shape}`, { h, build })),
);
export const FACE: Option<{ t: string; age: 'young' | 'adult' | 'old' }>[] = [
  O('Soft', { t: 'soft', age: 'young' }),
  O('Round', { t: 'round', age: 'young' }),
  O('Lean', { t: 'lean', age: 'adult' }),
  O('Square', { t: 'square', age: 'adult' }),
  O('Lean, older', { t: 'lean', age: 'old' }),
  O('Round, older', { t: 'round', age: 'old' }),
];
export const HAIR: Option<{ h: [string, string] | null }>[] = [
  O('None', { h: null }),
  O('Buzz cut', { h: ['buzz', 'buzz'] }),
  O('Side part', { h: ['sidepart', 'sidepart'] }),
  O('Swept back', { h: ['mancut', 'mancut'] }),
  O('Messy', { h: ['messy', 'messy'] }),
  O('Spiky', { h: ['spiky', 'spiky'] }),
  O('Curtains', { h: ['curtains', 'curtains'] }),
  O('Slicked back', { h: ['slickback', 'slickback'] }),
  O('Over one eye', { h: ['eyecover', 'eyecover'] }),
  O('Mohawk', { h: ['mohawk', 'mohawk'] }),
  O('Curly top', { h: ['wavymop', 'wavymop'] }),
  O('Afro', { h: ['afro', 'afro'] }),
  O('Bob', { h: ['bob', 'bob'] }),
  O('Shoulder length', { h: ['shoulder', 'shoulder'] }),
  O('Wolf cut', { h: ['wolfcut', 'wolfcut'] }),
  O('Long, straight', { h: ['longstraight', 'longstraight'] }),
  O('Long, wavy', { h: ['longwavy', 'longwavy'] }),
  O('Long, blunt fringe', { h: ['hime', 'hime'] }),
  O('Long, combed back', { h: ['combedlong', 'combedlong'] }),
  O('Ponytail', { h: ['ponytail', 'ponytail'] }),
  O('Low ponytail', { h: ['lowtail', 'lowtail'] }),
  O('Pigtails', { h: ['twintails', 'twintails'] }),
  O('Two buns', { h: ['buns', 'buns'] }),
  O('Top bun', { h: ['topbun', 'topbun'] }),
  O('Side braid', { h: ['braid', 'braid'] }),
  O('Two braids', { h: ['twobraids', 'twobraids'] }),
  O('Cornrows', { h: ['cornrows', 'cornrows'] }),
  O('Locs', { h: ['locs', 'locs'] }),
  O('Two puffs', { h: ['twopuffs', 'twopuffs'] }),
  O('High puff', { h: ['highpuff', 'highpuff'] }),
  O('Undercut', { h: ['undercut', 'undercut'] }),
  O('Half up', { h: ['halfup', 'halfup'] }),
];
export const EYES: Option<{ e: string }>[] = [
  O('Big', { e: 'round' }),
  O('Calm', { e: 'soft' }),
  O('Sharp', { e: 'sharp' }),
  O('Small', { e: 'narrow' }),
  O('Dots', { e: 'dot' }),
  O('Glowing', { e: 'glow' }),
  O('Lashes', { e: 'lashes' }),
  O('Wide', { e: 'wide' }),
];
const t = (top: string, x: Partial<Form> = {}): { f: Partial<Form> } => ({ f: { top, ...x } });
export const TOP: Option<{ f: Partial<Form>; whole?: number; bib?: number; check?: number; varsity?: number }>[] = [
  O('T-shirt', t('shirt', { sleeve: 'short' })),
  O('Striped shirt', t('shirt', { pattern: 'stripes' })),
  O('Collar shirt', t('shirt', { neckline: 'collar' })),
  O('Jumper', t('sweater', { neckline: 'high' })),
  O('Vest top', t('tank')),
  O('Hoodie', t('hoodie')),
  O('Jacket', t('jacket')),
  O('Long coat', t('coat')),
  O('Suit', t('suit')),
  O('Blazer and skirt', { f: { top: 'blazer', bottom: 'skirt' }, whole: 1 }),
  O('Waistcoat', t('vest')),
  O('Tunic', t('tunic')),
  O('Robe', { f: { top: 'robe' }, whole: 1 }),
  O('Kimono', { f: { top: 'kimono' }, whole: 1 }),
  O('Summer dress', { f: { top: 'dress', bottom: 'skirt', sleeve: 'short' }, whole: 1 }),
  O('Laced dress', { f: { top: 'laced_dress' }, whole: 1 }),
  O('Armour', t('armor')),
  O('Dungarees', { f: { top: 'shirt' }, bib: 1 }),
  O('Checked shirt', { f: { top: 'shirt', neckline: 'collar' }, check: 1 }),
  O('Two-colour jacket', { f: { top: 'jacket' }, varsity: 1 }),
];
export const BOTTOM: Option<{ b: string }>[] = [
  O('Trousers', { b: 'pants' }),
  O('Shorts', { b: 'shorts' }),
  O('Skirt', { b: 'skirt' }),
  O('Long skirt', { b: 'longskirt' }),
  O('Wide trousers', { b: 'wide' }),
  O('Rolled jeans', { b: 'cuffed' }),
  O('Cropped', { b: 'cropped' }),
];
export const SHOES: Option<{ s: string }>[] = [
  O('Shoes', { s: 'shoe' }),
  O('Boots', { s: 'boot' }),
  O('Tall boots', { s: 'high' }),
  O('Sandals', { s: 'sandal' }),
  O('Trainers', { s: 'sneaker' }),
];
export const HAT: Option<HatParts>[] = [
  O('None', {}),
  O('Witch hat', { h: 'witch' }),
  O('Cap', { h: 'cap' }),
  O('Beanie', { h: 'beanie' }),
  O('Straw hat', { h: 'straw' }),
  O('Bowler', { h: 'bowler' }),
  O('Top hat', { h: 'tophat' }),
  O('Beret', { h: 'beret' }),
  O('Crown', { h: 'crown' }),
  O('Helmet', { h: 'helmet' }),
  O('Hood', { h: 'hood' }),
  O('Headband', { d: 'headband' }),
  O('Hairband', { d: 'hairband' }),
  O('Headphones', { d: 'headphones' }),
  O('Flower', { d: 'flower' }),
  O('Bow', { d: 'bow' }),
  O('Star clip', { d: 'starclip' }),
  O('Halo', { d: 'halo' }),
  O('Headscarf', { h: 'headscarf', cover: 1 }),
  O('Bucket hat', { h: 'bucket' }),
  O('Flower crown', { d: 'flowercrown' }),
];
export const EXTRA: Option<ExtraParts>[] = [
  O('None', {}),
  O('Round glasses', { g: 'round' }),
  O('Square glasses', { g: 'square' }),
  O('Dark glasses', { g: 'shades' }),
  O('Eye patch', { fi: 'eyepatch' }),
  O('Face mask', { fi: 'mask' }),
  O('Stubble', { beard: 'stubble' }),
  O('Moustache', { beard: 'moustache' }),
  O('Short beard', { beard: 'short' }),
  O('Long beard', { beard: 'long' }),
  O('Scarf', { neck: 'scarf' }),
  O('Tie', { neck: 'tie' }),
  O('Bow tie', { neck: 'bowtie' }),
  O('Necklace', { neck: 'necklace' }),
  O('Cape', { cape: 'cape' }),
  O('Cloak', { cape: 'cloak' }),
  O('Cat ears', { ears: 'cat' }),
  O('Fox ears and tail', { ears: 'fox', tail: 'fox' }),
  O('Rabbit ears', { ears: 'bunny' }),
  O('Elf ears', { ears: 'elf' }),
  O('Small horns', { horns: 'small' }),
  O('Apron', { apron: 'full' }),
  O('Freckles', { freckles: 1 }),
  O('Plaster', { plaster: 1 }),
  O('Earrings', { d: 'earrings' }),
  O('Hearing aid', { d: 'hearing' }),
];

/** The option of that name, or the row's plain one: a name from a newer version must not break the figure. */
const find = <T extends { name: string }>(list: T[], name: string | undefined, plain: string): T =>
  list.find((o) => o.name === name) ?? list.find((o) => o.name === plain)!;

/** Tops that are the whole outfit: trousers and skirts are not seen with them. */
export const isWhole = (top: string | undefined): boolean => !!TOP.find((o) => o.name === top)?.whole;

export function specOf(a: Look): Spec {
  const body = find(BODY, a.body, 'Medium, slim'),
    face = find(FACE, a.face, 'Soft'),
    hair = find(HAIR, a.hair, 'Messy'),
    top = find(TOP, a.top, 'T-shirt'),
    bottom = find(BOTTOM, a.bottom, 'Trousers'),
    shoes = find(SHOES, a.shoes, 'Shoes'),
    hat = find(HAT, a.hat, 'None');
  const form: Partial<Form> = {
    gender: a.masc ? 'masculine' : 'feminine',
    age: face.age,
    build: body.build,
    hair_shape: 'messy',
    fringe: 'tufts',
    mouth: a.mouth ?? 'smile',
    ...top.f,
  };
  const colors = {
    skin: a.skin ?? '#f6d0b1',
    hair: a.hairColor ?? '#3d2a24',
    eye_left: a.eyeColor ?? '#4a3428',
    eye_right: a.eyeColor ?? '#4a3428',
    top: a.topColor ?? '#4f8fd8',
    top2: a.topColor2,
    bottom: a.bottomColor ?? '#34478c',
    shoes: a.shoeColor ?? '#5b4338',
    trim: a.trim,
  };
  if (a.being?.kind === 'robot') {
    const s = toSpec(
      { being: 'robot', build: body.build, robot_head: a.being.box ? 'box' : 'round' },
      { fur: a.topColor, top: a.topColor, fur2: a.topColor2, screen: a.being.screen, eye_left: a.eyeColor },
    );
    s.h = body.h;
    return roundTheNeck(s, a);
  }
  if (a.being) {
    const { species, fur, fur2 } = a.being;
    const s = toSpec({ ...form, being: 'animal', species }, { ...colors, skin: undefined, fur, fur2, top: a.top ? colors.top : undefined });
    if (a.top) {
      s.bottom = bottom.b;
      s.shoes = shoes.s;
    }
    s.h = body.h;
    return roundTheNeck(s, a);
  }
  const s = toSpec(form, colors);
  const deco: string[] = [];
  s.h = body.h;
  s.head_type = face.t;
  s.brows = face.age !== 'young' || !!a.masc;
  s.eyes = find(EYES, a.eyes, 'Big').e;
  [s.hair, s.hairBack] = hair.h ?? [];
  if (a.hairColor2) {
    s.hairMix = a.hairMix ?? 'tips';
    s.c.hair2 = a.hairColor2;
  }
  if (!top.whole) {
    s.bottom = bottom.b;
    if (bottom.b === 'longskirt') s.hem = 0;
  }
  if (top.bib) {
    s.bib = 1;
    s.neck = 'round';
  }
  if (top.check) s.check = 1;
  if (top.varsity) {
    s.sleeveMat = 'sleeve';
    s.varsity = 1;
    s.c.sleeve = a.topColor2 ?? '#f3efe6';
  }
  s.shoes = shoes.s;
  if (hat.h) {
    s.hat = hat.h;
    s.c.hat = a.hatColor ?? (hat.h === 'crown' ? '#f2c14e' : '#8a5a3c');
    s.c.hat2 = a.hatColor2 ?? '#f3efe6';
    if (hat.h === 'hood') s.c.cape = a.hatColor ?? colors.top;
    if (hat.cover) s.hair = s.hairBack = undefined;
  }
  if (hat.d) {
    deco.push(hat.d);
    s.c.band = a.hatColor ?? '#d8473f';
    s.c.clip = hat.d === 'starclip' ? '#f2c14e' : (a.hatColor ?? '#ec8fb1');
  }
  for (const name of a.extras ?? []) {
    const x = find(EXTRA, name, 'None');
    if (x.g) s.glasses = x.g;
    if (x.fi) s.faceItem = x.fi;
    if (x.neck) s.neckItem = x.neck;
    if (x.cape) s.cape = x.cape;
    if (x.ears) s.ears = x.ears;
    if (x.tail) s.tail = x.tail;
    if (x.horns) s.horns = x.horns;
    if (x.beard) s.beard = x.beard;
    if (x.apron) s.apron = x.apron;
    if (x.freckles) s.freckles = 1;
    if (x.plaster) s.plaster = 1;
    if (x.d) deco.push(x.d);
    if (x.cape) s.c.cape = a.extraColor ?? '#34478c';
    if (x.neck) s.c.acc = a.extraColor ?? '#d8473f';
    if (x.apron) s.c.apron = a.extraColor ?? '#efeae0';
    if (x.d === 'hearing') s.c.band = '#4f9be0';
    if (x.fi === 'mask') s.c.maskc = a.extraColor ?? '#e8eef4';
    if (x.fi === 'eyepatch') s.c.frame = '#2b2b33';
  }
  s.deco = deco;
  s.c.ear = s.c.tail = s.c.beard = colors.hair;
  // The frame ends at 48 pixels: a tall person stands lower under something high.
  if (s.h < 0 && (/tophat|crown|witch|bowler|straw|bucket|beanie|cap|beret/.test(s.hat ?? '') || s.ears || s.horns || /halo|bow/.test(deco.join()))) s.h = 0;
  else if (s.h < 0 && /mohawk|spiky|puff|afro/.test(s.hair ?? '')) s.h = -1;
  return s;
}

/** The one extra that anybody can wear, with fur or of metal: what tells two foxes apart. */
function roundTheNeck(s: Spec, a: Look): Spec {
  const neck = (a.extras ?? []).map((name) => find(EXTRA, name, 'None').neck).find(Boolean);
  if (neck) {
    s.neckItem = neck;
    s.c.acc = a.extraColor ?? '#d8473f';
  }
  return s;
}

/** What an extra takes the place of: one pair of glasses, one beard, one thing round the neck. */
export function extraKind(name: string): string {
  const x = find(EXTRA, name, 'None');
  if (x.g || x.fi === 'eyepatch') return 'eyes';
  if (x.beard || x.fi === 'mask') return 'mouth';
  return x.neck ? 'neck' : x.cape ? 'back' : x.ears ? 'ears' : name;
}

const COLOURS = ['skin', 'eyeColor', 'hairColor', 'hairColor2', 'topColor', 'topColor2', 'trim', 'bottomColor', 'shoeColor', 'hatColor', 'hatColor2', 'extraColor'] as const;
const NAMES = ['body', 'face', 'eyes', 'hair', 'hairMix', 'top', 'bottom', 'shoes', 'hat'] as const;
const MOUTHS = ['smile', 'neutral', 'grin', 'stern'] as const;

/** A saved look, without anything this version cannot draw. Null when nothing is left. */
export function readLook(raw: unknown): Look | null {
  if (!raw || typeof raw !== 'object') return null;
  const from = raw as Record<string, unknown>,
    look: Look = {};
  for (const k of COLOURS) if (typeof from[k] === 'string' && /^#[0-9a-f]{6}$/i.test(from[k])) look[k] = from[k];
  for (const k of NAMES) if (typeof from[k] === 'string' && from[k].length < 40) look[k] = from[k];
  if (typeof from.masc === 'boolean') look.masc = from.masc;
  const mouth = MOUTHS.find((m) => m === from.mouth);
  if (mouth) look.mouth = mouth;
  if (Array.isArray(from.extras)) look.extras = from.extras.filter((x): x is string => typeof x === 'string' && EXTRA.some((o) => o.name === x)).slice(0, 8);
  return Object.keys(look).length ? look : null;
}
