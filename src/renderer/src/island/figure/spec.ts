/**
 * A described appearance -> which parts to draw. The description says what is SEEN (where do the ends of the hair reach?), never which
 * part of the kit to use: the choice of parts is made here. Every missing answer ends in something plain that always draws.
 */
import type { Spec } from './types';

export interface Form {
  being: 'person' | 'animal' | 'robot';
  species: string;
  robot_head: 'round' | 'box';
  gender: 'feminine' | 'masculine' | 'unclear';
  age: 'young' | 'adult' | 'old';
  build: 'slim' | 'broad' | 'stout';
  hair_end: 'bald' | 'shaved' | 'ears' | 'chin' | 'shoulders' | 'chest' | 'waist';
  hair_shape: 'straight' | 'wavy' | 'curly' | 'messy' | 'spiky' | 'mohawk';
  fringe: 'straight_cut' | 'points' | 'side' | 'middle' | 'tufts' | 'up' | 'over_eye' | 'none';
  tied: 'loose' | 'high_tail' | 'low_tail' | 'two_tails' | 'half_tails' | 'two_buns' | 'bun' | 'one_braid' | 'two_braids';
  eyes: 'big' | 'calm' | 'stern' | 'small' | 'dots' | 'glowing';
  mouth: 'neutral' | 'smile' | 'grin' | 'stern';
  top: string;
  sleeve: 'long' | 'short' | 'puff' | 'wide' | 'none';
  neckline: 'round' | 'v' | 'high' | 'collar';
  pattern: 'plain' | 'stripes' | 'check' | 'emblem';
  bottom: 'trousers' | 'shorts' | 'skirt' | 'long_skirt';
  shoes: 'shoes' | 'boots' | 'high_boots' | 'sandals' | 'bare';
}
/** Colours of a Form, '#rrggbb'. */
export type FormColors = Partial<
  Record<'skin' | 'hair' | 'eye_left' | 'eye_right' | 'top' | 'top2' | 'sleeves' | 'bottom' | 'shoes' | 'trim' | 'fur' | 'fur2' | 'screen', string>
>;

const DEFAULTS: Form = {
  being: 'person',
  species: 'none',
  robot_head: 'round',
  gender: 'unclear',
  age: 'young',
  build: 'slim',
  hair_end: 'ears',
  hair_shape: 'straight',
  fringe: 'points',
  tied: 'loose',
  eyes: 'big',
  mouth: 'neutral',
  top: 'shirt',
  sleeve: 'long',
  neckline: 'round',
  pattern: 'plain',
  bottom: 'trousers',
  shoes: 'shoes',
};
const HEAD: Record<string, string> = {
  cat: 'cat',
  tiger: 'cat',
  lion: 'cat',
  fox: 'fox',
  wolf: 'wolf',
  dog: 'dog',
  bear: 'bear',
  panda: 'bear',
  raccoon: 'fox',
  rabbit: 'rabbit',
  mouse: 'bear',
  deer: 'dog',
  cow: 'dog',
  owl: 'owl',
  eagle: 'owl',
  parrot: 'owl',
  dragon: 'dragon',
  lizard: 'dragon',
  fish: 'dragon',
  frog: 'frog',
};
const NATURAL: Record<string, string> = {
  cat: 'cat',
  tiger: 'cat',
  lion: 'cat',
  fox: 'fox',
  wolf: 'fox',
  dog: 'cat',
  raccoon: 'fox',
  rabbit: 'puff',
  bear: 'puff',
  panda: 'puff',
  dragon: 'dragon',
  lizard: 'dragon',
  fish: 'dragon',
  mouse: 'demon',
  deer: 'puff',
  cow: 'cat',
};

// ---- hair: length, shape, fringe and tie -> [front part, back part]
/** The fringe a tied hairstyle was painted with. */
const FRONT_OF_TIE: Record<string, string> = {
  ponytail: 'side',
  braid: 'side',
  topbun: 'side',
  lowtail: 'points',
  twobraids: 'straight_cut',
  twintails: 'straight_cut',
  buns: 'points',
};
const LONG: Record<string, string> = { straight: 'longstraight', wavy: 'longwavy', curly: 'longwavy', messy: 'longwavy', spiky: 'wolfcut' };
export function hairParts(form: Pick<Form, 'hair_end' | 'hair_shape' | 'fringe' | 'tied'>, masc: boolean): [string | null, string | null] {
  const { hair_end: L, fringe: F } = form;
  let S = form.hair_shape;
  if (S === 'mohawk') return ['mohawk', 'mohawk'];
  if (L === 'bald') return [null, null];
  if (L === 'shaved') return ['buzz', 'buzz'];
  const short = L === 'ears';
  const tie: string | undefined = {
    loose: undefined,
    high_tail: 'ponytail',
    low_tail: 'lowtail',
    two_tails: 'twintails',
    half_tails: 'twintails',
    two_buns: 'buns',
    bun: 'topbun',
    one_braid: 'braid',
    two_braids: 'twobraids',
  }[form.tied];
  // what the forehead shows
  let front =
    {
      straight_cut: 'bob',
      points: 'longstraight',
      side: 'braid',
      middle: 'curtains',
      tufts: 'messy',
      up: 'slickback',
      over_eye: 'eyecover',
      none: 'slickback',
    }[F];
  if (tie) {
    if (F === 'up' || F === 'none') return [tie === 'topbun' || tie === 'buns' ? tie : 'slickback', tie];
    if (
      FRONT_OF_TIE[tie] === F
    )
      front = tie;
    return [front, tie];
  }
  if (short) {
    if (S === 'spiky') S = 'messy';
    if (S === 'curly') return ['wavymop', 'wavymop'];
    if (S === 'wavy') return F === 'up' || F === 'none' ? ['mancut', 'mancut'] : ['wavymop', 'wavymop'];
    if (F === 'up' || F === 'none') return masc ? ['mancut', 'mancut'] : ['slickback', 'slickback'];
    if (S === 'messy' || F === 'tufts') return F === 'over_eye' ? ['eyecover', 'messy'] : ['messy', 'messy'];
    if (F === 'side') return masc ? ['sidepart', 'sidepart'] : ['shoulder', 'sidepart'];
    if (F === 'middle') return ['curtains', 'curtains'];
    if (F === 'over_eye') return ['eyecover', 'eyecover'];
    return masc ? ['messy', 'sidepart'] : [F === 'straight_cut' ? 'bob' : 'shoulder', 'sidepart'];
  }
  if (L === 'chin') {
    if (masc && S !== 'curly' && S !== 'straight') return ['messy', 'wolfcut'];
    if (S === 'curly') return ['afro', 'afro'];
    if (S === 'spiky') return ['spiky', 'spiky'];
    if (S === 'messy') return [F === 'points' || F === 'tufts' ? 'wolfcut' : front, 'wolfcut'];
    if (F === 'straight_cut' && S === 'straight') return ['bob', 'bob'];
    return [front, 'bob'];
  }
  if (L === 'shoulders') {
    if (S === 'curly') return [front === 'slickback' ? 'afro' : front, 'longwavy'];
    if (S === 'messy' || S === 'spiky') return [F === 'points' || F === 'tufts' ? 'wolfcut' : front, 'wolfcut'];
    return [F === 'points' ? 'shoulder' : front, 'shoulder'];
  }
  // chest, waist
  if (F === 'up' || F === 'none' || F === 'middle') {
    if (S === 'straight' || F !== 'middle') return ['combedlong', S === 'straight' ? 'combedlong' : 'longwavy'];
    return ['longwavy', 'longwavy'];
  }
  const b = LONG[S] || 'longstraight';
  if (b === 'longstraight' && F === 'straight_cut') return ['hime', 'hime'];
  if (b === 'longstraight' && F === 'points') return [b, b];
  return [front, b];
}

/** Name of a garment -> the drawn one. */
const TOPS: Record<string, string> = {
  tank: 'tank',
  hoodie: 'hoodie',
  jacket: 'jacket',
  coat: 'coat',
  blazer: 'blazer',
  suit: 'suit',
  armor: 'armor',
  kimono: 'kimono',
  tunic: 'tunic',
  laced_dress: 'peasant',
};

/** The spec of a described figure. `c` is copied, never changed. */
export function toSpec(form: Partial<Form>, colors: FormColors = {}): Spec {
  const v: Form = { ...DEFAULTS, ...form };
  const c = { ...colors };
  const { being, species: sp } = v;
  const person = being === 'person',
    masc = v.gender === 'masculine',
    fem = v.gender === 'feminine';
  const s: Spec = { c: {}, masc, age: v.age, build: v.build, mouth: v.mouth, deco: [] };
  // face
  s.eyes = { big: 'round', calm: 'soft', stern: 'sharp', small: 'narrow', dots: 'dot', glowing: 'glow' }[v.eyes];
  if (person && v.age !== 'young' && masc && s.eyes !== 'sharp' && s.eyes !== 'glow') s.eyes = 'narrow';
  if (person && v.age === 'old' && s.eyes === 'round') s.eyes = 'soft';
  s.head_type = v.build === 'stout' ? 'round' : masc && v.build === 'broad' ? 'square' : v.age !== 'young' ? 'lean' : 'soft';
  s.brows = masc || v.age !== 'young' || v.eyes === 'stern';
  if (person) {
    const [a, b] = hairParts(v, masc);
    if (a) ((s.hair = a), (s.hairBack = b));
    if (v.tied === 'half_tails') s.halfLoose = 1;
    if (/braid|two_tails/.test(v.tied) && /ears|chin|shoulders|chest/.test(v.hair_end) && !(/braid/.test(v.tied) && v.hair_end === 'chest'))
      s.shortTie = 1; // tails that end at the chest stop there
  }
  // clothes
  const t = v.top;
  let sl: string = v.sleeve,
    neck: string = { round: 'round', v: 'v', high: 'turtle', collar: 'collar' }[v.neckline],
    bt: string = { trousers: 'pants', shorts: 'shorts', skirt: 'skirt', long_skirt: 'longskirt' }[v.bottom];
  const dressy = bt === 'skirt' || bt === 'longskirt';
  s.top = TOPS[t] ?? 'plain';
  if (t === 'vest') {
    c.sleeves = c.sleeves || c.top2 || '#efeae0';
    neck = neck === 'v' ? 'v' : 'collar';
  }
  if (t === 'robe') {
    bt = 'longskirt';
    c.bottom = c.top;
    s.wide = 1;
    s.belt = 1;
    s.hem = !!c.trim;
  }
  if (t === 'dress') {
    bt = bt === 'longskirt' ? bt : 'skirt';
    c.bottom = c.top;
    s.hem = !!c.trim;
    s.belt = 1;
  }
  if (t === 'tank') sl = 'none';
  if (sl === 'wide') {
    s.wide = 1;
    sl = 'long';
  }
  if (t === 'blazer' && !dressy) s.top = 'jacket';
  if (t === 'suit' && dressy) s.top = 'blazer';
  if (/^(blazer|peasant|kimono)$/.test(s.top)) {
    if (s.top === 'blazer' && c.bottom) s.ownSkirt = 1;
    s.trousers = 0;
    bt = 'none';
  }
  if (/tunic|armor|coat/.test(s.top) && dressy) bt = 'none';
  s.bottom = bt;
  s.sleeve = sl;
  s.neck = neck;
  s.print = { plain: undefined, stripes: 'stripes', check: 'check', emblem: 'mark' }[v.pattern];
  s.shoes = { shoes: 'shoe', boots: 'boot', high_boots: 'high', sandals: 'sandal', bare: 'bare' }[v.shoes];
  if (s.shoes === 'bare' && person) ((s.shoes = 'shoe'), (c.shoes = undefined));
  if (c.sleeves && c.sleeves !== c.top) s.sleeveMat = 'sleeve';
  // not a person
  const bare = !c.top;
  if (being === 'robot') {
    s.head = v.robot_head === 'box' ? 'boxbot' : 'android';
    s.boxy = v.robot_head === 'box';
    s.top = s.head;
    s.bottom = 'pants';
    s.shoes = 'bare';
  }
  if (being === 'animal') {
    if (sp === 'penguin' || sp === 'chick') s.whole = sp;
    else if (sp === 'dragon' && bare) s.whole = 'drake';
    else if (sp === 'owl' && bare) s.whole = 'owl';
    else {
      s.head = HEAD[sp] ?? 'dog';
      if (bare) {
        s.top = s.head;
        s.bottom = 'pants';
        s.shoes = 'bare';
        s.neck = 'round';
      }
      s.tail = s.head === 'owl' || s.head === 'frog' ? undefined : NATURAL[sp];
      if (sp === 'raccoon') ((s.marking = 'mask'), (s.tail = 'fox'), (s.tailRings = 1));
      if (sp === 'tiger') s.marking = 'stripes';
      if (sp === 'panda') s.marking = 'panda';
      if (sp === 'lion') s.mane = 1;
      if (sp === 'deer') s.horns = 'antlers';
    }
  }
  // colours by material
  const animal = !!s.head && being === 'animal',
    own = !!s.head && s.top === s.head,
    fur = c.fur || (person ? undefined : c.hair || c.top || c.skin || '#9aa4b4');
  const bodyC = being === 'robot' ? c.top || fur : fur;
  s.c = {
    skin: c.skin,
    skin0: person ? c.skin : undefined,
    hair: c.hair || (person ? '#5a4a48' : undefined),
    hair2: c.hair,
    beard: c.hair || '#8a8078',
    eyeR: c.eye_left,
    eyeL: c.eye_right || c.eye_left,
    top: own ? bodyC : c.top || '#7d8fb5',
    top2: own ? c.fur2 || (being === 'robot' ? '#4a4e5a' : '#f0e4d0') : c.top2 || (near(c.top || '#7d8fb5', '#e9e4da') ? '#6a7390' : '#e9e4da'),
    sleeve: c.sleeves,
    trim: c.trim || (s.top === 'jacket' ? c.top : '#d9ad4e'),
    bottom: own ? bodyC : c.bottom || '#4b4f66',
    shoe: own ? bodyC : c.shoes || '#5b4338',
    cape: c.top,
    hat: c.top,
    hat2: c.trim,
    mark: sp === 'panda' ? '#2e2c36' : undefined,
    tail2: /bear|panda|mouse/.test(sp) && being === 'animal' ? fur : undefined,
    ear: animal ? fur : c.hair,
    earIn: animal ? c.fur2 || '#f4e8d8' : '#e9a99b',
    wing: '#f4f2f4',
    acc: '#26242e',
    acc2: c.trim || '#4f8ee0',
    clip: '#d9ad4e',
    clip2: '#e8c860',
    band: '#e8e4f0',
    glass: c.screen || '#23232c',
    maskc: '#3a3a44',
    body: person ? undefined : fur,
    body2: c.fur2,
    beak: '#f0a83c',
    tail: being === 'animal' ? fur : c.hair,
    hood: c.top,
  };
  return s;
}
function near(a: string, b: string): boolean {
  const p = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 48;
}
