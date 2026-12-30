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
/** `h`: whose house it is, "Sui's house". */
const WHERE: Record<Exclude<HousePlace, 'roof' | 'ground'>, (h: string) => string> = {
  roof_top: (h) => `on top of ${h}`, roof_face: (h) => `on the roof of ${h}`, roof_edge: (h) => `along the edge of the roof of ${h}`, chimney: (h) => `on the roof of ${h}`, door_top: (h) => `over the door of ${h}`, door: (h) => `at the front of ${h}`,
  wall: (h) => `on the wall of ${h}`, window: (h) => `at the front of ${h}`, garden_left: (h) => `in front of ${h}`, garden_right: (h) => `in front of ${h}`, bed_left: (h) => `by the door of ${h}`, bed_right: (h) => `by the door of ${h}`,
  gate: (h) => `at the gate of ${h}`, path: (h) => `in front of ${h}`, edge: (h) => `around the garden of ${h}`, yard: (h) => `beside ${h}`,
};
/** "a fish vane made of amber" */
export function thingName(part: string, find?: Find): string {
  const name = PLAIN[part] ?? (part.endsWith('s') ? part : `${/^[aeiou]/.test(part) ? 'an' : 'a'} ${part}`);
  return find ? `${name} ${MADE[find]}` : name;
}

/**
 * `when`: "earlier today", "yesterday". `player`: what the giver is called in the prompt. By her own name and never "you": the stamp
 * ends the player's message, and there "you" is the player to her.
 */
export function houseLine(n: { slot: HousePlace; part?: string; find?: Find }, name: string, when: string, player: string | null): string {
  const Upper = when[0].toUpperCase() + when.slice(1), house = `${name}'s house`;
  if (n.part === undefined || !PARTS.has(n.part)) return n.slot === 'ground' ? `${Upper} ${name} changed the ground around ${house}.` : `${Upper} ${name} painted the ${n.slot === 'roof' || n.slot === 'door' ? n.slot : 'walls'} of ${house}.`;
  if (n.slot === 'roof_top' && (n.part === 'young tree' || n.part === 'old tree') && player === null) return `The tree on top of ${house} has grown.`;
  const where = WHERE[n.slot === 'roof' || n.slot === 'ground' ? 'yard' : n.slot](house), thing = thingName(n.part, n.find);
  return player === null ? `${Upper} ${name} put ${thing} ${where}.` : `${Upper} ${player} gave ${name} ${thing}, and it is now ${where}.`;
}
