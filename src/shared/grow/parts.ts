/**
 * Everything that can stand on the island (T845): the 112 house parts of the art kit, a few things for the open ground, what can be
 * planted, and the lands that can be added. Only names and how they are come by; pictures and places belong to the drawing side.
 */

/** Where a part sits on a house. One part per place. */
export const SLOTS = [
  'roof_top', 'roof_face', 'roof_edge', 'chimney', 'door_top', 'door', 'wall', 'window',
  'garden_left', 'garden_right', 'bed_left', 'bed_right', 'gate', 'path', 'edge',
] as const;
export type Slot = (typeof SLOTS)[number];
export const TAGS = ['night', 'sea', 'snow', 'forest', 'flowers', 'machine', 'cosy', 'adventure', 'study', 'festive', 'treasure'] as const;
export type Tag = (typeof TAGS)[number];

/** What two of them did together. The app writes all of these down already (main/town/growFacts.ts). */
export const KINDS = ['chat', 'call', 'watch', 'world', 'farm', 'wild', 'chess', 'draw', 'four', 'fleet'] as const;
export type Kind = (typeof KINDS)[number];

/** What is brought home from it. Each is a material things can be made of. */
export const FINDS = ['ribbon', 'glass', 'ore', 'seed', 'amber', 'marble', 'paint'] as const;
export type Find = (typeof FINDS)[number];
export const FIND_OF: Record<Kind, Find> = {
  chat: 'ribbon', call: 'ribbon', watch: 'glass', world: 'ore', farm: 'seed', wild: 'amber', chess: 'marble', draw: 'paint', four: 'marble', fleet: 'glass',
};
/** The colour the drawing side recolours a part to when it is made of this. */
export const FIND_COLOUR: Record<Find, string> = {
  ribbon: '#ec9fc0', glass: '#5f8fe0', ore: '#b9743f', seed: '#6fae58', amber: '#e8a83a', marble: '#e6e4ea', paint: '#8a62c0',
};

export type How =
  | { by: 'start' | 'coins' | 'gift' | 'quest' | 'winter' }
  | { by: 'age'; day: number }
  | { by: 'did'; kind: Kind; times: number };

export interface Part {
  id: string;
  /** null: stands on the open ground only. */
  slot: Slot | null;
  tags: readonly Tag[];
  how: How;
  /** Painted versions that come with it. */
  colours: readonly string[];
  /** Can be made of what was brought home. Not: living, knitted or many-coloured things. */
  hard: boolean;
  price: number;
}

const PRICE: Record<Slot | 'ground', number> = {
  roof_top: 90, roof_face: 60, roof_edge: 70, chimney: 60, door_top: 60, door: 50, wall: 35, window: 40,
  garden_left: 60, garden_right: 60, bed_left: 30, bed_right: 30, gate: 30, path: 45, edge: 75, ground: 40,
};

// name | place | tastes | how it is come by | colours | soft
const TABLE = `
  sprout|roof_top|forest start|start||soft
  young tree|roof_top|forest|day 21||soft
  old tree|roof_top|forest|day 75|green blossom autumn frost|soft
  great telescope|roof_top|night study|quest|
  star and feather|roof_top|night|gift|
  flag|roof_top|adventure|quest|gold red blue violet
  giant pickaxe|roof_top|adventure machine|world 1|
  map rolls|roof_top|adventure study|quest|
  shell horn|roof_top|sea|gift|
  fish vane|roof_top|sea snow|coins|blue gold red
  moon vane|roof_top|night cosy|coins|
  two dormers|roof_face|cosy|day 30|red blue green violet
  boards|roof_face|start|start||soft
  cloth patch|roof_face|treasure|start|red blue green|soft
  round gold window|roof_face|night study|coins|gold steel copper
  compass|roof_face|adventure|quest|
  painted stars|roof_face|night festive|coins|gold white pink|soft
  moon sign|roof_face|night|coins|
  sun panels|roof_face|machine|coins|
  clasp|roof_face|treasure night|gift|
  snow brim|roof_edge|snow|winter||soft
  gold hem|roof_edge|night treasure|coins|gold silver red
  paper lanterns|roof_edge|festive cosy|watch 1||soft
  bunting party|roof_edge|festive adventure|draw 1||soft
  bunting sea|roof_edge|festive sea|watch 12||soft
  bunting forest|roof_edge|festive forest|wild 4||soft
  ivy|roof_edge|forest|coins||soft
  ivy in bloom|roof_edge|flowers|day 30||soft
  knitted band|roof_edge|cosy snow|gift||soft
  knitted band blue|roof_edge|cosy sea|gift||soft
  wisteria|roof_edge|flowers night|day 60||soft
  stove pipe|chimney|start machine|start|
  brick chimney|chimney|cosy|coins|red sand grey
  acorn room|chimney|forest treasure|gift||soft
  crystal|chimney|night treasure|quest|teal violet rose|soft
  dish|chimney|machine|coins|
  awning|door_top|cosy|day 7|red blue green violet gold pink
  striped awning|door_top|festive sea adventure|coins|red blue green violet gold pink
  blossom|door_top|flowers night|day 30||soft
  door home|door|start|start|teal red blue green violet pink cream
  door round|door|snow cosy|coins|
  door double|door|treasure study|coins|
  door steel|door|machine|coins|steel red
  door shed|door|forest|coins|
  iron lantern|wall|night adventure|coins|
  climbing vine|wall|forest flowers|day 14||soft
  hung fish|wall|sea snow|farm 10||soft
  ladder|wall|treasure forest|coins|
  spade|wall|flowers adventure|coins|
  fuse box|wall|machine|coins|
  window|window|start|start|warm moon rose green
  gold frame|window|night treasure|coins|warm moon
  steel frame|window|machine|coins|warm red
  white frame|window|snow sea cosy|coins|warm
  flower box pink|window|flowers|day 14||soft
  flower box white|window|flowers|day 14||soft
  flower box red|window|flowers cosy|day 14||soft
  flower box blue|window|flowers night|day 14||soft
  ball lamp|garden_left|night|coins|navy red green
  lamp post|garden_left|forest cosy|coins|
  star lamp|garden_left|night|gift|
  quest board|garden_left|adventure|quest|
  plan sign|garden_left|study machine start|start|
  planter|garden_left|flowers start|start||soft
  small fir|garden_left|forest snow|coins|green frost|soft
  snowman|garden_right|snow|winter||soft
  fishing rod|garden_right|sea snow|farm 3|
  bonfire|garden_right|adventure cosy festive|wild 1||soft
  telescope|garden_right|night study|quest|
  star globe|garden_right|study night treasure|quest|
  axe and stump|garden_right|forest|coins||soft
  rose bush|garden_right|flowers|coins|pink white violet|soft
  crates|garden_right|treasure machine|coins|
  bucket|bed_left|snow sea|farm 6|
  bluebells|bed_left|night flowers|coins|blue red gold pink|soft
  white flowers|garden_left|flowers snow|coins||soft
  mushroom seat|bed_left|forest|gift|red blue violet|soft
  kettle|bed_left|cosy adventure|call 1|
  berries|bed_left|forest treasure|coins||soft
  stool|bed_left|cosy festive night|call 4|violet pink green gold
  barrel|bed_right|treasure sea adventure|coins|
  watering can|bed_right|flowers|coins|
  stump seat|bed_right|forest|coins||soft
  cushion box|bed_right|cosy festive|gift|pink blue green|soft
  apples|bed_right|treasure forest|farm 1||soft
  chess knight|bed_right|study|chess 1|
  toy boat|bed_right|sea|watch 5|
  dragon egg|bed_right|treasure adventure|world 12|violet teal
  ore block|bed_right|adventure machine|world 4||soft
  cat|bed_right|cosy|gift||soft
  bricks|bed_right|start machine|start||soft
  backpack|bed_right|adventure|quest|
  mailbox|gate|start cosy|start|red blue green violet gold
  small lamp|gate|machine night|coins|
  flower pot|gate|flowers|coins||soft
  red toadstool|gate|forest|coins||soft
  stones|path|start forest|start|
  planks|path|sea adventure|coins|
  checker|path|study machine|coins|
  carpet|path|treasure festive cosy|coins|
  star path|path|night|coins|
  shell path|path|sea flowers|coins||soft
  ice stones|path|snow|winter||soft
  white pickets|edge|cosy flowers|coins|
  hedge|edge|forest|coins||soft
  rose hedge|edge|flowers|coins||soft
  rope|edge|adventure sea festive|coins|
  stone wall|edge|treasure study|coins|
  ice wall|edge|snow|coins|
  garden lights|edge|night machine|coins|
  log rail|edge|forest adventure|coins|
  steel rail|edge|machine|coins|
  tree|ground|forest|coins||soft
  fir|ground|forest snow|coins||soft
  bush|ground|flowers|coins||soft
  fern|ground|forest|coins||soft
  boulder|ground|adventure|coins||
  broken pillar|ground|treasure study|coins||
  tall pillar|ground|study|coins||
  old wall|ground|adventure treasure|coins||
  hanging lamp|ground|night machine|land cave||
  mine cart|ground|machine adventure|land cave||
  big fossil|ground|study|land cave||
  rowing boat|ground|sea|land shore||
  basket|ground|sea cosy|land shore||
  carved stone hand|ground|treasure|land ruins||
  stone face|ground|study adventure|land ruins||
  plank pile|ground|forest machine|land firs||soft
`;

function howOf(s: string): How | { by: 'land'; land: string } {
  const [a, b] = s.split(' ');
  if (a === 'day') return { by: 'age', day: Number(b) };
  if (a === 'land') return { by: 'land', land: b };
  if ((KINDS as readonly string[]).includes(a)) return { by: 'did', kind: a as Kind, times: Number(b) };
  return { by: a as 'start' };
}

/** Parts a finished land brings along. */
export const LAND_PARTS = new Map<string, string[]>();
export const PARTS: ReadonlyMap<string, Part> = new Map(
  TABLE.trim().split('\n').filter((l) => l.trim()).map((l): [string, Part] => {
    const [id, slot, tags, how, colours, soft] = l.trim().split('|');
    const h = howOf(how);
    if (h.by === 'land') LAND_PARTS.set(h.land, [...(LAND_PARTS.get(h.land) ?? []), id]);
    return [id, {
      id,
      slot: slot === 'ground' ? null : (slot as Slot),
      tags: tags.split(' ').filter((t): t is Tag => (TAGS as readonly string[]).includes(t)),
      // A land hands its parts over itself, like a present.
      how: h.by === 'land' ? { by: 'gift' } : h,
      colours: colours ? colours.split(' ') : [],
      hard: soft !== 'soft',
      price: PRICE[slot as Slot | 'ground'],
    }];
  }),
);
const landPart = new Set([...LAND_PARTS.values()].flat());
const by = (how: How['by']): string[] => [...PARTS.values()].filter((p) => p.how.by === how && !landPart.has(p.id)).map((p) => p.id);
export const START_PARTS = by('start');
export const COIN_PARTS = by('coins');
export const GIFT_PARTS = by('gift');
export const QUEST_PARTS = by('quest');
export const WINTER_PARTS = by('winter');
export const AGE_PARTS = [...PARTS.values()].flatMap((p) => (p.how.by === 'age' ? [{ id: p.id, day: p.how.day }] : [])).sort((a, b) => a.day - b.day);
export const DID_PARTS = [...PARTS.values()].flatMap((p) => (p.how.by === 'did' ? [{ id: p.id, kind: p.how.kind, times: p.how.times }] : [])).sort((a, b) => a.times - b.times);

/** Small enough to stand anywhere: what belongs in a garden, a bed or by the gate, and everything for the ground. */
const LOOSE: readonly (Slot | null)[] = [null, 'garden_left', 'garden_right', 'bed_left', 'bed_right', 'gate'];
export const standsOnGround = (id: string): boolean => PARTS.has(id) && LOOSE.includes(PARTS.get(id)!.slot);

/** A thing in a material: "ball lamp" of "ore". */
export const madeId = (part: string, find: Find): string => `${part}~${find}`;

// ── what grows ──────────────────────────────────────────────────────────

export interface Plant {
  id: string;
  /** Pictures that exist, and the day after planting each is reached. */
  stages: readonly { art: string; day: number }[];
  /** Only once this land is there. */
  land?: string;
}
export const PLANTS: readonly Plant[] = [
  { id: 'flower bed', stages: [{ art: 'flower pot', day: 0 }, { art: 'bluebells', day: 2 }, { art: 'rose bush', day: 6 }] },
  { id: 'oak', stages: [{ art: 'sprout', day: 0 }, { art: 'young tree', day: 4 }, { art: 'old tree', day: 18 }] },
  { id: 'fir tree', stages: [{ art: 'sprout', day: 0 }, { art: 'small fir', day: 3 }, { art: 'fir', day: 12 }] },
  { id: 'glow mushrooms', land: 'cave', stages: [{ art: 'bed-mushroom-1', day: 0 }, { art: 'bed-mushroom-2', day: 4 }, { art: 'bed-mushroom-3', day: 10 }] },
  { id: 'crystal bed', land: 'cave', stages: [{ art: 'bed-crystal-1', day: 0 }, { art: 'bed-crystal-2', day: 14 }] },
];
export const plantOf = (id: string): Plant | undefined => PLANTS.find((p) => p.id === id);
export const stageOf = (p: Plant, days: number): number => p.stages.reduce((n, s, i) => (days >= s.day ? i : n), 0);

// ── more land ───────────────────────────────────────────────────────────

export interface Land {
  id: string;
  /** Free places on it for things and plants. */
  spots: number;
  /** What it is mostly made of, for the drawing side. */
  theme: Tag;
}
/** Built from pieces that are already painted: rock, grass, stairs, bridge, jetty, firs, pillars, ruin, cave things. */
const NAMED_LANDS: readonly Land[] = [
  { id: 'meadow', spots: 8, theme: 'flowers' },
  { id: 'firs', spots: 8, theme: 'forest' },
  { id: 'shore', spots: 8, theme: 'sea' },
  { id: 'ruins', spots: 8, theme: 'treasure' },
  { id: 'cave', spots: 10, theme: 'night' },
];
/** The n-th land, counted from 0. After the named ones come small islets, without an end: the same pieces in another order. */
export function landAt(n: number): Land {
  return NAMED_LANDS[n] ?? { id: `islet ${n - NAMED_LANDS.length + 1}`, spots: 6, theme: TAGS[(n * 7) % TAGS.length] };
}
export const isLand = (id: string): boolean => NAMED_LANDS.some((l) => l.id === id) || /^islet [1-9]\d{0,3}$/.test(id);
/** Way there, ground, finished. */
export const LAND_STAGES = 3;
