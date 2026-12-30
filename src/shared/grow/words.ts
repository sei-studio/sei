/**
 * What a companion is told about their own house (T845): one short sentence, once, in the clock stamp (shared/town.ts townStamp). English
 * and plain, as everything a model reads; the words the player reads are in the dictionaries.
 */
import { PARTS, SLOTS, type Find, type Slot } from './parts';

export type HousePlace = Slot | 'yard' | 'roof' | 'wall' | 'door' | 'ground';
export const isHousePlace = (v: unknown): v is HousePlace => ([...SLOTS, 'yard', 'roof', 'ground'] as readonly unknown[]).includes(v);

/** Names that are clear only next to their picture. */
const PLAIN: Record<string, string> = {
  'door home': 'a wooden door', 'door round': 'a round door', 'door double': 'a double door', 'door steel': 'a steel door', 'door shed': 'a shed door',
  'bunting party': 'colourful bunting', 'bunting sea': 'sea-blue bunting', 'bunting forest': 'green bunting', 'knitted band blue': 'a blue knitted band', dish: 'a satellite dish',
  'flower box pink': 'a box of pink flowers', 'flower box white': 'a box of white flowers', 'flower box red': 'a box of red flowers', 'flower box blue': 'a box of blue flowers',
  'axe and stump': 'a stump with an axe in it', clasp: 'a big gold clasp', checker: 'a chequered path', 'gold frame': 'a window with a gold frame', 'steel frame': 'a window with a steel frame',
  'white frame': 'a window with a white frame', 'star and feather': 'a star with a feather', 'snow brim': 'a brim of snow', 'gold hem': 'a gold hem', blossom: 'blossom', ivy: 'ivy', 'ivy in bloom': 'ivy in bloom',
  wisteria: 'wisteria', rope: 'a rope fence', compass: 'a compass', 'shell path': 'a path of shells', 'star path': 'a path of stars', planks: 'a path of planks', stones: 'a path of stones', 'ice stones': 'a path of ice', carpet: 'a carpet',
};
const MADE: Record<Find, string> = {
  ribbon: 'wrapped in pink ribbon', glass: 'made of blue glass', ore: 'made of copper', seed: 'made of green wood', amber: 'made of amber', marble: 'made of white marble', paint: 'painted violet',
};
const WHERE: Record<Exclude<HousePlace, 'roof' | 'ground'>, string> = {
  roof_top: 'on top of your house', roof_face: 'on the roof of your house', roof_edge: 'along the edge of your roof', chimney: 'on the roof of your house', door_top: 'over your door', door: 'at the front of your house',
  wall: 'on the wall of your house', window: 'at the front of your house', garden_left: 'in front of your house', garden_right: 'in front of your house', bed_left: 'by your door', bed_right: 'by your door',
  gate: 'at your gate', path: 'in front of your house', edge: 'around your garden', yard: 'beside your house',
};
/** "a fish vane made of amber" */
export function thingName(part: string, find?: Find): string {
  const name = PLAIN[part] ?? (part.endsWith('s') ? part : `${/^[aeiou]/.test(part) ? 'an' : 'a'} ${part}`);
  return find ? `${name} ${MADE[find]}` : name;
}

/** `when`: "earlier today", "yesterday". `player`: what the giver is called in the prompt. */
export function houseLine(n: { slot: HousePlace; part?: string; find?: Find }, when: string, player: string | null): string {
  const upper = when[0].toUpperCase() + when.slice(1);
  if (n.part === undefined || !PARTS.has(n.part)) return n.slot === 'ground' ? `${upper} you changed the ground around your house.` : `${upper} you painted the ${n.slot === 'roof' || n.slot === 'door' ? n.slot : 'walls'} of your house.`;
  if (n.slot === 'roof_top' && (n.part === 'young tree' || n.part === 'old tree') && player === null) return `The tree on top of your house has grown.`;
  const where = WHERE[n.slot === 'roof' || n.slot === 'ground' ? 'yard' : n.slot];
  const thing = thingName(n.part, n.find);
  return player === null ? `${upper} you put ${thing} ${where}.` : `${upper} ${player} gave you ${thing}, and it is now ${where}.`;
}
