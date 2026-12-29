/**
 * The look a companion got for Stardew Valley -> the parts of a figure, by a fixed table. That look was chosen from the portrait, so it is
 * the best thing the app knows about most companions. The numbers are the game's; what each one looks like is in shared/stardewAppearance.
 */
import { STARDEW_APPEARANCE_VERSION, STARDEW_SHIRT_LEGEND } from '@shared/stardewAppearance';
import { coloursIn, strip } from './words';
import type { Seen } from './seen';

const HAIR: Record<number, string> = {
  0: 'Messy', 1: 'Side part', 3: 'Afro', 5: 'Undercut', 6: 'Bob', 7: 'Buzz cut', 8: 'Spiky', 9: 'Over one eye', 11: 'Buzz cut', 12: 'Low ponytail',
  13: 'Spiky', 16: 'Ponytail', 17: 'Shoulder length', 21: 'Two buns', 22: 'Top bun', 24: 'Long, wavy', 26: 'Long, straight', 27: 'Bob', 28: 'Ponytail',
  30: 'Pigtails', 33: 'Two braids', 34: 'Pigtails', 35: 'Ponytail', 37: 'Two puffs', 38: 'Bob', 39: 'Long, straight', 40: 'Curly top', 47: 'Shoulder length',
  48: 'Wolf cut', 52: 'None', 100: 'Long, blunt fringe', 101: 'Long, wavy', 102: 'Long, combed back', 103: 'Side braid', 104: 'Side braid', 105: 'Long, wavy',
  107: 'Bob', 108: 'Messy', 110: 'Long, straight', 115: 'Long, straight', 118: 'Long, wavy', 120: 'Long, straight',
};
const SKIN: Record<number, string> = {
  0: '#f6d0b1', 1: '#dca273', 2: '#eebd94', 3: '#f6d0b1', 4: '#a86a3d', 5: '#87502e', 6: '#653a26', 7: '#dca273', 8: '#a86a3d', 9: '#fbe3d2', 10: '#e8dcd8',
  11: '#dca273', 12: '#fbe3d2', 13: '#f4c4b8', 14: '#4c2c20', 15: '#c68750', 16: '#a9c4ee', 17: '#a6d6a4', 18: '#d98a7a', 19: '#c7b2ea', 20: '#f0d080', 21: '#c4c8d0',
  22: '#f6d0b1', 23: '#fbe3d2',
};
const BOTTOM = ['Trousers', 'Shorts', 'Long skirt', 'Skirt'];
const EXTRA: Record<number, string> = {
  0: 'Short beard', 1: 'Moustache', 3: 'Short beard', 5: 'Long beard', 6: 'Earrings', 7: 'Earrings', 8: 'Round glasses', 10: 'Round glasses', 13: 'Square glasses',
  15: 'Dark glasses', 16: 'Scarf',
};
/** Kinds of shirt by the words of the legend, and the colour nothing in the words tells. */
const TOP: [RegExp, string][] = [
  [/overalls/, 'Dungarees'],
  [/suit jacket/, 'Suit'],
  [/uniform jacket|jacket/, 'Jacket'],
  [/vest/, 'Waistcoat'],
  [/tunic/, 'Tunic'],
  [/checked/, 'Checked shirt'],
  [/strip/, 'Striped shirt'],
  [/button|blouse|collar|sailor|suspenders/, 'Collar shirt'],
];

/** A row of UserConfig.stardew_appearance. */
export interface StardewRow {
  gender: string;
  skin: number;
  hair: number;
  hairColor: string;
  eyeColor: string;
  shirt: number;
  pants: number;
  pantsColor: string;
  accessory: number;
  source?: 'auto' | 'user';
  version?: number;
}

const hex = (s: string): string | undefined => (/^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : undefined);

/** Null for the first version's rows: those were guessed from the personality, without looking at the portrait. */
export function readStardew(row: StardewRow | undefined): Seen | null {
  if (!row || (row.source !== 'user' && (row.version ?? 1) < STARDEW_APPEARANCE_VERSION)) return null;
  const shirt = STARDEW_SHIRT_LEGEND.find((s) => s.id === row.shirt)?.look ?? '',
    [c1, c2] = coloursIn(shirt);
  const extra = EXTRA[row.accessory];
  return strip({
    masc: row.gender === 'male',
    skin: SKIN[row.skin],
    hair: HAIR[row.hair],
    hairColor: hex(row.hairColor),
    eyeColor: hex(row.eyeColor),
    top: shirt ? (TOP.find(([re]) => re.test(shirt))?.[1] ?? 'T-shirt') : undefined,
    topColor: c1,
    topColor2: c2,
    bottom: BOTTOM[row.pants],
    bottomColor: hex(row.pantsColor),
    hat: row.hair === 38 || row.hair === 39 ? 'Hairband' : undefined,
    extras: extra ? [extra] : undefined,
  });
}
