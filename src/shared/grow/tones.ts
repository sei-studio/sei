/**
 * What may be painted on each of the painted houses (T845, product call 261231). The hat stays navy, the pot terracotta, the penguin
 * navy and white, the acorn brown and the stones grey: only a door gets another colour, and the roof where it is no part of the
 * character. All in soft tones of the island. Whoever paints has a colour in mind, and gets the tone that is nearest to it.
 */
import { apart } from './taste';
import type { Home } from './state';

export type Painted = 'roof' | 'wall' | 'door';
const DOORS = ['#588587', '#647da2', '#7c6b98', '#b78a96', '#a0604f', '#b6945a', '#728a66', '#8d6646'] as const;
/** Beside the red of the guild: bark, moss and heather. */
const ROOFS = ['#8a6a5c', '#757c66', '#7f7490'] as const;
/** By house, not by who lives there (renderer island/scene/layout.ts says which painting each is). */
const ROOFED: readonly string[] = ['house4', 'house5'];

export const tonesOf = (house: string | undefined, what: Painted): readonly string[] =>
  what === 'door' ? DOORS : what === 'roof' && house !== undefined && ROOFED.includes(house) ? ROOFS : [];
/** The nearest ones first. */
export const tonesFor = (house: string | undefined, what: Painted, wish: string): string[] => [...tonesOf(house, what)].sort((a, b) => apart(wish, a) - apart(wish, b));

/** What is saved as this house shows it. Files from before these tones have any colour, on roofs and walls too. */
export function paintOn(house: string | undefined, p: Home['paint']): Home['paint'] {
  const out: Home['paint'] = p.ground ? { ground: p.ground } : {};
  for (const k of ['roof', 'door'] as const) {
    const tone = p[k] && tonesFor(house, k, p[k])[0];
    if (tone) out[k] = tone;
  }
  return out;
}
