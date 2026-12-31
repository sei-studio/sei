/** What "Your look" offers (T845), pure: the tabs, what each choice does to a look, and a look by chance. */
import { BODY, BOTTOM, CLOTH, EXTRA, extraKind, EYEC, EYES, FACE, HAIR, HAIRC, HAT, isWhole, SHOES, SKIN, TOP, type Look } from '../figure/look';

/** The figure of a player who has not made one, with every field, so that a look is written down the same way each time. */
export const START: Look = {
  body: 'Medium, slim',
  skin: '#dca273',
  face: 'Soft',
  masc: true,
  eyes: 'Big',
  eyeColor: '#5b8a4a',
  mouth: 'smile',
  hair: 'Messy',
  hairColor: '#3d2a24',
  top: 'Two-colour jacket',
  topColor: '#2f7d72',
  topColor2: '#f3efe6',
  bottom: 'Rolled jeans',
  bottomColor: '#34478c',
  shoes: 'Trainers',
  shoeColor: '#ee8247',
  hat: 'None',
  hatColor: '#d8473f',
  extras: [],
  extraColor: '#d8473f',
};

export type Tab = 'body' | 'face' | 'hair' | 'top' | 'bottom' | 'shoes' | 'hat' | 'extras';
export const TABS: { id: Tab; label: string }[] = [
  { id: 'body', label: 'Body' },
  { id: 'face', label: 'Face' },
  { id: 'hair', label: 'Hair' },
  { id: 'top', label: 'Top' },
  { id: 'bottom', label: 'Bottom' },
  { id: 'shoes', label: 'Shoes' },
  { id: 'hat', label: 'Hat' },
  { id: 'extras', label: 'Extras' },
];

/** The part of the figure a tile shows. */
export type Crop = 'cheek' | 'neck' | 'face' | 'head' | 'chest' | 'legs' | 'whole' | 'badge';
/** Where that is on the 32 x 48 figure. */
export const CROPS: Record<Crop, { x: number; y: number; w: number; h: number }> = {
  cheek: { x: 11, y: 12, w: 15, h: 12 },
  neck: { x: 8, y: 19, w: 15, h: 12 },
  face: { x: 6, y: 11, w: 20, h: 16 },
  head: { x: 0, y: 1, w: 32, h: 26 },
  chest: { x: 0, y: 19, w: 32, h: 26 },
  legs: { x: 0, y: 22, w: 32, h: 26 },
  whole: { x: 0, y: 0, w: 32, h: 48 },
  /** A square with the whole head, for the player's button in the town. */
  badge: { x: 4, y: 3, w: 24, h: 24 },
};
export interface Choice {
  id: string;
  /** English, for t(). */
  label: string;
  look: Look;
  /** The picture is of this one, where hair or a hat would hide the difference. */
  show?: Look;
  on: boolean;
  crop: Crop;
}
export interface Colour {
  hex: string;
  look: Look;
  on: boolean;
}
export type Row =
  | { kind: 'tiles'; label: string; many?: boolean; choices: Choice[] }
  /** `label` has {n}: a number is all a row of colours can say. */
  | { kind: 'colours'; label: string; each: string; colours: Colour[] };

/** Names that need more words, or that mean something else on their own. */
const LABELS: Record<string, Record<string, string>> = {
  face: { Soft: 'Soft face', Round: 'Round face', Lean: 'Lean face', Square: 'Square face', 'Lean, older': 'Lean face, older', 'Round, older': 'Round face, older' },
  eyes: { Big: 'Big eyes', Calm: 'Calm eyes', Sharp: 'Sharp eyes', Small: 'Small eyes', Dots: 'Dot eyes', Glowing: 'Glowing eyes', Lashes: 'Long lashes', Wide: 'Wide eyes' },
  hair: { None: 'No hair', Curtains: 'Middle part', 'Long, blunt fringe': 'Long, straight bangs' },
  top: { Jumper: 'Sweater', 'Vest top': 'Tank top', Waistcoat: 'Vest', Dungarees: 'Overalls', Armour: 'Armor', 'Two-colour jacket': 'Two-color jacket' },
  bottom: { Trousers: 'Pants', 'Wide trousers': 'Wide pants', Cropped: 'Cropped pants' },
  shoes: { Trainers: 'Sneakers' },
  hat: { None: 'No hat', Bow: 'Hair bow', Flower: 'Flower in the hair' },
  extras: { None: 'No extras', Moustache: 'Mustache', Plaster: 'Bandage on the cheek' },
};
export const labelOf = (kind: string, name: string): string => LABELS[kind]?.[name] ?? name;

const MOUTHS = [
  ['smile', 'Smile'],
  ['neutral', 'Neutral mouth'],
  ['grin', 'Grin'],
  ['stern', 'Serious mouth'],
] as const;

function tiles(look: Look, field: 'body' | 'face' | 'eyes' | 'hair' | 'top' | 'bottom' | 'shoes' | 'hat', list: readonly { name: string }[], label: string, crop: Crop): Row {
  return {
    kind: 'tiles',
    label,
    choices: list.map(({ name }) => ({ id: name, label: labelOf(field, name), look: { ...look, [field]: name }, on: look[field] === name, crop })),
  };
}
function colours(look: Look, field: 'skin' | 'eyeColor' | 'hairColor' | 'topColor' | 'topColor2' | 'bottomColor' | 'shoeColor' | 'hatColor' | 'extraColor', list: readonly string[], label: string, each: string): Row {
  return { kind: 'colours', label, each, colours: list.map((hex) => ({ hex, look: { ...look, [field]: hex }, on: look[field] === hex })) };
}

/** Puts an extra on or takes it off; it takes the place of another of its kind. */
export function withExtra(look: Look, name: string): Look {
  const have = look.extras ?? [];
  if (name === 'None') return { ...look, extras: [] };
  if (have.includes(name)) return { ...look, extras: have.filter((x) => x !== name) };
  return { ...look, extras: [...have.filter((x) => extraKind(x) !== extraKind(name)), name] };
}
const EXTRA_CROP: Record<string, Crop> = {
  Cape: 'whole',
  Cloak: 'whole',
  'Fox ears and tail': 'whole',
  Apron: 'whole',
  'Round glasses': 'face',
  'Square glasses': 'face',
  'Dark glasses': 'face',
  'Eye patch': 'face',
  'Face mask': 'face',
  Stubble: 'cheek',
  Moustache: 'face',
  'Short beard': 'face',
  'Elf ears': 'face',
  Freckles: 'cheek',
  Plaster: 'cheek',
  Earrings: 'cheek',
  'Hearing aid': 'cheek',
  Scarf: 'neck',
  Tie: 'neck',
  'Bow tie': 'neck',
  Necklace: 'neck',
};
/** The face on its own: short hair, nothing over it. */
const bare = (look: Look): Look => ({ ...look, hair: 'Swept back', hat: 'None', extras: [] });

/** What is to choose on a tab. Empty: the clothes in `top` cover it. */
export function rowsOf(tab: Tab, look: Look): Row[] {
  const color = 'Color {n}';
  switch (tab) {
    case 'body':
      return [tiles(look, 'body', BODY, 'Body', 'whole'), colours(look, 'skin', SKIN, 'Skin color', 'Skin color {n}')];
    case 'face': {
      const rows: Row[] = [
        tiles(look, 'face', FACE, 'Face', 'face'),
        {
          kind: 'tiles',
          label: 'Eyebrows',
          choices: [false, true].map((masc) => ({ id: String(masc), label: masc ? 'Thick eyebrows' : 'Thin eyebrows', look: { ...look, masc }, on: !!look.masc === masc, crop: 'face' })),
        },
        {
          kind: 'tiles',
          label: 'Mouth',
          choices: MOUTHS.map(([mouth, label]) => ({ id: mouth, label, look: { ...look, mouth }, on: (look.mouth ?? 'smile') === mouth, crop: 'face' })),
        },
        tiles(look, 'eyes', EYES, 'Eyes', 'face'),
        colours(look, 'eyeColor', EYEC, 'Eye color', 'Eye color {n}'),
      ];
      return rows.map((row) => (row.kind === 'tiles' ? { ...row, choices: row.choices.map((c) => ({ ...c, show: bare(c.look) })) } : row));
    }
    case 'hair':
      return [tiles(look, 'hair', HAIR, 'Hair', 'head'), colours(look, 'hairColor', HAIRC, 'Hair color', 'Hair color {n}')];
    case 'top':
      return [
        tiles(look, 'top', TOP, 'Top', 'chest'),
        colours(look, 'topColor', CLOTH, 'Color', color),
        colours(look, 'topColor2', CLOTH, 'Second color', 'Second color {n}'),
      ];
    case 'bottom':
      if (isWhole(look.top)) return [];
      return [tiles(look, 'bottom', BOTTOM, 'Bottom', 'legs'), colours(look, 'bottomColor', CLOTH, 'Color', color)];
    case 'shoes':
      return [tiles(look, 'shoes', SHOES, 'Shoes', 'legs'), colours(look, 'shoeColor', CLOTH, 'Color', color)];
    case 'hat':
      return [tiles(look, 'hat', HAT, 'Hat', 'head'), colours(look, 'hatColor', CLOTH, 'Color', color)];
    case 'extras':
      return [
        {
          kind: 'tiles',
          label: 'Extras',
          many: true,
          choices: EXTRA.map(({ name }) => {
            const on = name === 'None' ? !look.extras?.length : !!look.extras?.includes(name);
            // The picture shows it worn, also when a click would take it off.
            const crop = EXTRA_CROP[name] ?? 'head',
              worn = on ? look : withExtra(look, name);
            // Small things close up, without hair or a hat over them.
            const show = /cheek|face|neck/.test(crop) ? { ...bare(look), extras: [name] } : undefined;
            return { id: name, label: labelOf('extras', name), look: worn, show, on, crop };
          }),
        },
        colours(look, 'extraColor', CLOTH, 'Color', color),
      ];
  }
}

/** What a click on a choice makes of the look. */
export function choose(row: Row, choice: Choice, look: Look): Look {
  return row.kind === 'tiles' && row.many ? withExtra(look, choice.id) : choice.look;
}

/** A look by chance. Mostly plain clothes with one or two things that stand out, which is how the townspeople were made too. */
export function surprise(rnd: () => number = Math.random): Look {
  const of = <T>(list: readonly T[]): T => list[Math.min(list.length - 1, Math.floor(rnd() * list.length))];
  const name = (list: readonly { name: string }[]): string => of(list.slice(list[0].name === 'None' ? 1 : 0)).name;
  const masc = rnd() < 0.5,
    topColor = of(CLOTH);
  const other = (not: string): string => of(CLOTH.filter((c) => c !== not));
  let look: Look = {
    ...START,
    body: name(BODY),
    // Skin like people have it; the blue, green and violet ones are for who picks them.
    skin: of(SKIN.slice(0, 9)),
    face: rnd() < 0.8 ? of(FACE.slice(0, 4)).name : name(FACE),
    masc,
    eyes: name(EYES),
    eyeColor: of(EYEC),
    mouth: rnd() < 0.6 ? 'smile' : of(MOUTHS)[0],
    hair: name(HAIR),
    hairColor: rnd() < 0.65 ? of(HAIRC.slice(0, 11)) : of(HAIRC),
    top: name(TOP),
    topColor,
    topColor2: other(topColor),
    bottom: name(BOTTOM),
    bottomColor: other(topColor),
    shoes: name(SHOES),
    shoeColor: of(CLOTH),
    hat: rnd() < 0.35 ? name(HAT) : 'None',
    hatColor: of(CLOTH),
    extraColor: other(topColor),
  };
  for (let n = rnd() < 0.5 ? 1 : 0; n > 0; n--) {
    const extra = name(EXTRA);
    if (!/beard|Moustache|Stubble/.test(extra) || masc) look = withExtra(look, extra);
  }
  return look;
}
