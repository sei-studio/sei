/**
 * A written description -> parts of a figure, by fixed word tables. Companions made in the app come with a sheet that says in plain
 * English what they look like (metadata.soulcaster_sheet.appearance); others have at most a word or two in their description.
 */
import { extraKind } from '../figure/look';
import type { Seen } from './seen';
import { restingFace } from './temper';

/**
 * How much of one field is read. These texts also come with other people's public companions, and the patterns below take four times as
 * long for twice the text. Nobody needs more to say what somebody looks like.
 */
const MOST = 2000,
  MOST_DESCRIPTION = 12_000;

type Table<T> = readonly (readonly [RegExp, T])[];
const first = <T>(t: string, table: Table<T>): T | undefined => table.find(([re]) => re.test(t))?.[1];

/** Colour words, the more exact ones first. */
const COLOURS: Table<string> = [
  [/platinum|silver-?blonde?|ash(y)?[- ]blonde?|pale blonde?/, '#f2dfa8'],
  [/strawberry[- ]blonde?/, '#e4a070'],
  [/blonde?|golden|honey|wheat|flaxen/, '#e3b45e'],
  [/rose[- ]?red|crimson|scarlet|ruby|blood[- ]red/, '#b03040'],
  [/auburn|copper|russet|rust|mahogany/, '#a04a2c'],
  [/ginger|orange|amber|tangerine/, '#e4703c'],
  [/burgundy|maroon|wine|plum/, '#5b2f3a'],
  [/chestnut|chocolate|brunette/, '#5e3d2a'],
  [/dark[- ]brown|espresso|umber/, '#3d2a24'],
  [/light[- ]brown|sandy|caramel|hazel|camel|tan\b/, '#b9783c'],
  [/brown|leather|earth/, '#6b442c'],
  [/jet[- ]black|raven|ebony|onyx|obsidian/, '#211d27'],
  [/silver|platinum/, '#d4d8e4'],
  [/snow|white|ivory|pearl/, '#f3f1ee'],
  [/cream|beige|linen|off-white/, '#e8dcc4'],
  [/charcoal|graphite|slate|gunmetal/, '#474c5a'],
  [/ash[- ]?gr[ae]y|gr[ae]y|steel/, '#8d8a92'],
  [/navy|midnight|indigo|dark[- ]blue/, '#2d3a70'],
  [/teal|turquoise|cyan|aqua/, '#3aa3a0'],
  [/sky[- ]blue|ice[- ]blue|pale[- ]blue|light[- ]blue|baby[- ]blue/, '#8ac0ea'],
  [/blue|cobalt|azure|sapphire|denim/, '#3f6fc0'],
  [/mint|sage|seafoam/, '#9ed0ac'],
  [/forest|olive|dark[- ]green|hunter|moss/, '#3f5c3a'],
  [/green|emerald|jade/, '#4e9a58'],
  [/lavender|lilac|mauve/, '#b9a2e0'],
  [/violet|purple|amethyst/, '#8059bc'],
  [/pink|rose|magenta|coral|blush/, '#ec8fb1'],
  [/\bred\b|cherry/, '#c23a38'],
  [/gold|yellow|mustard|lemon/, '#f2c14e'],
  [/\bblack\b/, '#26232d'],
];
/** The first colour named in a text, by where it stands. */
function colours(text: string): string[] {
  const hits: [number, number, string][] = [];
  COLOURS.forEach(([re, hex]) => {
    for (const m of text.matchAll(new RegExp(re.source, 'g'))) hits.push([m.index, m[0].length, hex]);
  });
  hits.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: string[] = [];
  let end = -1;
  for (const [at, len, hex] of hits) {
    if (at < end) continue;
    end = at + len;
    out.push(hex);
  }
  return out;
}

const HAIR: Table<string> = [
  [/\bbald\b|shaved head|no hair/, 'None'],
  [/buzz|crew cut|shaved close|cropped close/, 'Buzz cut'],
  [/mohawk/, 'Mohawk'],
  [/cornrow/, 'Cornrows'],
  [/dreadlock|\blocs\b/, 'Locs'],
  [/afro\b/, 'Afro'],
  [/hime/, 'Long, blunt fringe'],
  [/twin[- ]?tails?|pig-?tails?|two (high |low )?tails/, 'Pigtails'],
  [/(two|twin|double|pair of|space) (small |high |low )?buns/, 'Two buns'],
  [/(two|twin|double|pair of) (long |loose |thick )?braids/, 'Two braids'],
  [/half[- ]up/, 'Half up'],
  [/top[- ]?knot|\bbun\b/, 'Top bun'],
  [/braid|plait/, 'Side braid'],
  [/low (pony)?tail|tied (back|at the nape)/, 'Low ponytail'],
  [/pony ?tail/, 'Ponytail'],
  [/undercut|shaved sides/, 'Undercut'],
  [/slicked|combed back/, 'Slicked back'],
  [/swept back/, 'Swept back'],
  [/wolf cut|\bmullet|shaggy/, 'Wolf cut'],
  [/over one eye/, 'Over one eye'],
  [/spik/, 'Spiky'],
  [/pixie/, 'Side part'],
  [/\bbob\b|chin[- ]length/, 'Bob'],
  [/curly shoulder|shoulder[- ]length.*(curl|wav)/, 'Long, wavy'],
  [/shoulder[- ]length|medium[- ]length/, 'Shoulder length'],
  [/long.*(wav|curl)|(wav|curl).*(long|waist|back)/, 'Long, wavy'],
  [/long|waist|down (her|his|their|the) back/, 'Long, straight'],
  [/curl|coil/, 'Curly top'],
  [/curtain/, 'Curtains'],
  [/mess|tousl|unruly|dishevel|unkempt/, 'Messy'],
  [/side[- ]part|neat|short/, 'Side part'],
];
const SKIN: Table<string> = [
  [/ebony|deep brown|very dark|dark brown/, '#4c2c20'],
  [/\bdark\b|mahogany|rich brown/, '#653a26'],
  [/\bbrown|umber/, '#87502e'],
  [/bronze|caramel|copper/, '#a86a3d'],
  [/olive|\btan|sun-?kissed|golden|honey|warm beige/, '#dca273'],
  [/porcelain|pale|ivory|alabaster|fair|snow/, '#fbe3d2'],
  [/\bblue/, '#a9c4ee'],
  [/\bgreen/, '#a6d6a4'],
  [/lavender|purple|violet/, '#c7b2ea'],
  [/light|peach|rosy|cream/, '#f6d0b1'],
];
const EYES: Table<string> = [
  [/glow|lumin/, 'Glowing'],
  [/sharp|narrow|piercing|fierce|almond|hooded/, 'Sharp'],
  [/calm|soft|sleepy|half-lidded|tired|gentle/, 'Calm'],
  [/lash/, 'Lashes'],
  [/big|large|wide|round/, 'Big'],
];
/** Tops, from what lies on top to what lies under it. */
const TOPS: Table<string> = [
  [/armou?r|breastplate|chainmail|pauldron/, 'Armour'],
  [/kimono|yukata|haori/, 'Kimono'],
  [/\brobes?\b|cassock/, 'Robe'],
  [/dungarees|overalls/, 'Dungarees'],
  [/trench ?coat|long coat|overcoat|lab coat|duster|\bcoat\b|parka/, 'Long coat'],
  [/bodice|corset|laced dress|ball ?gown|gothic dress/, 'Laced dress'],
  [/\bdress\b|sundress|\bgown\b/, 'Summer dress'],
  [/(blazer|uniform).*skirt|skirt.*(blazer|uniform)/, 'Blazer and skirt'],
  [/\bsuit\b|tuxedo/, 'Suit'],
  [/varsity|letterman|two-tone jacket/, 'Two-colour jacket'],
  [/hoodie|hooded sweat/, 'Hoodie'],
  [/jacket|blazer|cardigan|bomber/, 'Jacket'],
  [/waistcoat|\bvest\b/, 'Waistcoat'],
  [/tunic/, 'Tunic'],
  [/sweater|jumper|turtleneck|pullover|knit/, 'Jumper'],
  [/flannel|plaid|checked|checkered/, 'Checked shirt'],
  [/tank ?top|crop ?top|camisole|sleeveless|halter/, 'Vest top'],
  [/striped/, 'Striped shirt'],
  [/button|collar|dress shirt|blouse/, 'Collar shirt'],
  [/t-?shirt|\btee\b|shirt|\btop\b/, 'T-shirt'],
];
const BOTTOMS: Table<string> = [
  [/long skirt|maxi skirt|ankle-length skirt/, 'Long skirt'],
  [/skirt/, 'Skirt'],
  [/shorts/, 'Shorts'],
  [/wide[- ]leg|baggy|hakama|loose (trousers|pants)/, 'Wide trousers'],
  [/cropped (trousers|pants|jeans)/, 'Cropped'],
  [/(rolled|cuffed)/, 'Rolled jeans'],
  [/trousers|pants|jeans|slacks|leggings|breeches/, 'Trousers'],
];
const SHOES: Table<string> = [
  [/(knee|thigh)[- ]high boots|tall boots|riding boots/, 'Tall boots'],
  [/boots/, 'Boots'],
  [/sneakers|trainers|high-?tops/, 'Trainers'],
  [/sandals|geta/, 'Sandals'],
  [/shoes|loafers|heels|flats|oxfords/, 'Shoes'],
];
const HATS: Table<string> = [
  [/witch('s)? hat|wizard hat|pointed hat/, 'Witch hat'],
  [/baseball cap|\bcap\b/, 'Cap'],
  [/beanie|knit hat/, 'Beanie'],
  [/straw hat|sun ?hat/, 'Straw hat'],
  [/bowler/, 'Bowler'],
  [/top hat/, 'Top hat'],
  [/beret/, 'Beret'],
  [/crown|tiara/, 'Crown'],
  [/flower crown|wreath/, 'Flower crown'],
  [/headscarf|hijab|kerchief/, 'Headscarf'],
  [/bucket hat/, 'Bucket hat'],
  [/headphones|headset/, 'Headphones'],
  [/hair ?band|maid headpiece|alice band/, 'Hairband'],
  [/headband|bandana|goggles/, 'Headband'],
  [/flower|blossom/, 'Flower'],
  [/hair ?(clip|pin)|barrette/, 'Star clip'],
  [/(hair|big) bow|\bbow\b(?! tie)|ribbon/, 'Bow'],
  [/halo/, 'Halo'],
];
const EXTRAS: Table<string> = [
  [/sunglasses|dark glasses|shades|tinted glasses/, 'Dark glasses'],
  [/(square|rectangular|thick|black)[^,.;]{0,20}(glasses|frames)/, 'Square glasses'],
  [/glasses|spectacles|monocle/, 'Round glasses'],
  [/eye ?patch/, 'Eye patch'],
  [/face mask|surgical mask|half-mask|mask over (his|her|their) (mouth|nose)/, 'Face mask'],
  [/stubble|five o'clock/, 'Stubble'],
  [/moustache|mustache/, 'Moustache'],
  [/(long|full|bushy|flowing) beard/, 'Long beard'],
  [/beard|goatee/, 'Short beard'],
  [/\bscarf/, 'Scarf'],
  [/bow ?tie/, 'Bow tie'],
  [/\b(neck)?tie\b/, 'Tie'],
  [/necklace|pendant|amulet|locket/, 'Necklace'],
  [/\bcloak|mantle|shawl/, 'Cloak'],
  [/\bcape\b/, 'Cape'],
  [/apron/, 'Apron'],
  [/freckle/, 'Freckles'],
  [/\bear ?rings?\b|ear cuffs?|\bstuds\b/, 'Earrings'],
  [/hearing aid/, 'Hearing aid'],
  [/plaster|band-?aid|bandage on/, 'Plaster'],
];
const EARS: Table<string> = [
  [/cat[- ]?(ears|girl|boy|folk)|feline ears|\bneko\b|nekomimi|tiger ears/, 'Cat ears'],
  [/fox[- ]?(ears|girl|boy|folk)|kitsune|wolf[- ]?(ears|girl|boy)|dog ears/, 'Fox ears and tail'],
  [/(bunny|rabbit)[- ]?(ears|girl|boy)/, 'Rabbit ears'],
  [/\b(half-)?el(f|ven|vish)\b|pointed ears|long tapered ears/, 'Elf ears'],
];
const SPECIES = 'cat|tiger|lion|fox|wolf|dog|bear|panda|raccoon|rabbit|mouse|deer|owl|dragon|frog|penguin|chick';
const MALE = /\b(he|his|him|man|boy|male|guy|husband|father|dad|brother|king|prince|swordsman|gentleman|lord|uncle|grandfather)\b/g;
const FEMALE = /\b(she|hers?|woman|girl|catgirl|female|lady|wife|mother|mom|sister|queen|princess|goddess|maid|witch|aunt|grandmother)\b/g;

/** Clauses about one piece of clothing, so a colour goes with the piece it stands before. */
const clauses = (t: string): string[] => t.split(/[,.;]|\b(?:over|under|with|and|paired|atop|above|beneath)\b/).filter(Boolean);
function colourOf(text: string, piece: RegExp): string | undefined {
  for (const c of clauses(text)) {
    const at = c.search(piece);
    if (at < 0) continue;
    const before = colours(c.slice(0, at));
    return before.at(-1) ?? colours(c)[0];
  }
  return undefined;
}
const pieceOf = (table: Table<string>, name: string): RegExp => table.find(([, n]) => n === name)![0];

export function genderWords(text: string): boolean | undefined {
  const t = text.toLowerCase(),
    m = (t.match(MALE) ?? []).length,
    f = (t.match(FEMALE) ?? []).length;
  return m > f * 1.5 ? true : f > m * 1.5 ? false : undefined;
}

export interface Sheet {
  gender?: unknown;
  age?: unknown;
  background?: unknown;
  appearance?: unknown;
  personality?: unknown;
  card_line?: unknown;
}

/** The appearance block of a companion made in the app. */
export function readSheet(sheet: Sheet): Seen {
  const a = (sheet.appearance && typeof sheet.appearance === 'object' ? sheet.appearance : {}) as Record<string, unknown>;
  const text = (...keys: string[]): string =>
    keys
      .map((k) => (Array.isArray(a[k]) ? (a[k] as unknown[]).slice(0, 40).map((v) => (typeof v === 'string' ? v.slice(0, MOST) : '')).join(', ') : typeof a[k] === 'string' ? a[k] : '').slice(0, MOST))
      .join('. ')
      .toLowerCase();
  const seen: Seen = {};
  if (sheet.gender === 'male' || sheet.gender === 'female') seen.masc = sheet.gender === 'male';
  const hair = text('hair'),
    outfit = text('outfit'),
    bits = text('accessories', 'distinguishing_features'),
    eyes = text('eyes'),
    whole = text('overall', 'outfit', 'accessories', 'distinguishing_features', 'hair');
  if (hair) {
    const [c1, c2] = colours(hair);
    seen.hair = first(hair, HAIR);
    seen.hairColor = c1;
    if (c2 && c2 !== c1 && /ombre|tips|streak|two[- ]?tone|split|underlayer|inner|highlights|fading|roots/.test(hair)) {
      seen.hairColor2 = c2;
      seen.hairMix = /streak|highlights/.test(hair) ? 'streak' : /two[- ]?tone|split/.test(hair) ? 'left_right' : /under|inner/.test(hair) ? 'inside' : 'tips';
    }
  }
  if (eyes) {
    seen.eyeColor = colours(eyes)[0];
    seen.eyes = first(eyes, EYES);
  }
  seen.skin = first(text('skin'), SKIN);
  const age = typeof sheet.age === 'number' ? sheet.age : null;
  if (age !== null && age >= 58) seen.face = 'Lean, older';
  else if (age !== null && age >= 32) seen.face = 'Lean';
  const size = /towering|\btall/.test(text('height')) ? 'Tall' : /petite|short|small|tiny/.test(text('height')) ? 'Short' : 'Medium';
  const build = /stocky|stout|heavy|plump|chubby|round/.test(text('build')) ? 'round' : /broad|muscular|burly|brawny/.test(text('build')) ? 'broad' : 'slim';
  if (a.height || a.build) seen.body = `${size}, ${build}`;
  if (outfit) {
    seen.top = first(outfit, TOPS);
    if (seen.top) {
      const piece = pieceOf(TOPS, seen.top);
      seen.topColor = colourOf(outfit, piece) ?? colours(outfit)[0];
      const under = TOPS.find(([re, n]) => n !== seen.top && re.test(outfit) && TOPS.findIndex((r) => r[1] === n) > TOPS.findIndex((r) => r[1] === seen.top));
      if (under) seen.topColor2 = colourOf(outfit, under[0]);
    }
    seen.bottom = first(outfit, BOTTOMS);
    if (seen.bottom) seen.bottomColor = colourOf(outfit, pieceOf(BOTTOMS, seen.bottom));
    seen.shoes = first(outfit, SHOES);
    if (seen.shoes) seen.shoeColor = colourOf(outfit, pieceOf(SHOES, seen.shoes));
  }
  const dressed = `${hair}. ${outfit}. ${bits}`;
  seen.hat = first(dressed, HATS);
  if (seen.hat) seen.hatColor = colourOf(dressed, pieceOf(HATS, seen.hat));
  const extras = EXTRAS.filter(([re]) => re.test(`${outfit}. ${bits}`)).map(([, n]) => n);
  const ears = first(whole, EARS) ?? (sheet.background === 'elf' ? 'Elf ears' : undefined);
  if (ears) extras.unshift(ears);
  if (/\bhorns?\b/.test(whole)) extras.unshift('Small horns');
  seen.extras = tidyExtras(extras);
  const coloured = seen.extras.find((x) => /Scarf|Tie|tie|Necklace|Cloak|Cape|Apron/.test(x));
  if (coloured) seen.extraColor = colourOf(`${outfit}. ${bits}`, pieceOf(EXTRAS, coloured));
  const tone = sheet.personality && typeof sheet.personality === 'object' ? (sheet.personality as { tone?: unknown }).tone : undefined;
  Object.assign(seen, restingFace([tone, sheet.card_line].filter((v) => typeof v === 'string').join('. '), text('overall', 'distinguishing_features')));
  if (sheet.background === 'robot') seen.being = { kind: 'robot' };
  return strip(seen);
}

/** One pair of glasses, one beard, one thing round the neck; four at most, or a small figure is all extras. */
function tidyExtras(names: string[]): string[] {
  const used = new Set<string>();
  return names
    .filter((n) => {
      const kind = extraKind(n);
      if (used.has(kind)) return false;
      used.add(kind);
      return true;
    })
    .slice(0, 4);
}

/**
 * The little that a description or persona says. Those texts are about character, not looks, so only words that can hardly mean anything
 * else count. `faceless`: the portrait shows no human face, which is what makes a "robot" in the text a robot to look at.
 */
export function readDescription(text: string, faceless: boolean): Seen {
  const t = text.slice(0, MOST_DESCRIPTION).toLowerCase(),
    seen: Seen = { masc: genderWords(t) };
  const ears = first(t, EARS);
  if (ears && !(ears === 'Elf ears' && !/\b(an?|the|half-|high|wood|dark) ?el(f|ven)\b/.test(t))) seen.extras = [ears];
  const hair = /\b([a-z-]{1,24}(?: [a-z-]{1,24})?) hair\b/.exec(t);
  if (hair && !/no hair/.test(hair[0])) seen.hairColor = colours(hair[1])[0];
  if (faceless) {
    if (/\b(robot|android|droid|cyborg|automaton|mech|machine)\b/.test(t)) seen.being = { kind: 'robot' };
    else {
      const animal = new RegExp(`\\b(?:an?|the|your|talking|little|small|big) (?:[a-z-]{1,24} ){0,2}(${SPECIES})\\b`).exec(t);
      if (animal) seen.being = { kind: 'animal', species: animal[1] };
    }
  }
  return strip(seen);
}

/** Without the fields nothing is known about, so that merging does not wipe out what another source knows. */
export function strip<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && !(Array.isArray(v) && !v.length))) as T;
}
export { colours as coloursIn };
