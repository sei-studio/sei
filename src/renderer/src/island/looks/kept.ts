/**
 * The looks companions were first shown with: UserConfig.island_looks, a row per companion. Once somebody was seen in the town they stay
 * the way they are, until they get another portrait.
 */
import { readLook, type Look } from '../figure/look';
import { strip } from './words';

export interface Kept {
  look: Look;
  /** Which portrait it was made from (`markOf`). */
  portrait: string;
}

const COLOUR = /^#[0-9a-f]{6}$/i;
const colour = (v: unknown): string | undefined => (typeof v === 'string' && COLOUR.test(v) ? v : undefined);

/** A companion's look without anything that cannot be drawn. Unlike the player's it may be no person. */
export function readCompanion(raw: unknown): Look | null {
  if (!raw || typeof raw !== 'object') return null;
  const being = (raw as { being?: unknown }).being as Record<string, unknown> | undefined,
    look: Look = { ...readLook(raw) };
  if (being && typeof being === 'object') {
    if (being.kind === 'robot') look.being = strip({ kind: 'robot' as const, box: being.box === true || undefined, screen: colour(being.screen) });
    else if (being.kind === 'animal' && typeof being.species === 'string' && /^[a-z]{2,12}$/.test(being.species))
      look.being = strip({ kind: 'animal' as const, species: being.species, fur: colour(being.fur), fur2: colour(being.fur2) });
    else return null;
  }
  const whole = strip(look);
  return Object.keys(whole).length ? whole : null;
}

/** What is saved, without the rows that say nothing. */
export function readKept(raw: unknown): Map<string, Kept> {
  const kept = new Map<string, Kept>();
  if (!raw || typeof raw !== 'object') return kept;
  for (const [id, row] of Object.entries(raw)) {
    const { look, portrait } = (row ?? {}) as { look?: unknown; portrait?: unknown },
      good = readCompanion(look);
    if (good && typeof portrait === 'string') kept.set(id, { look: good, portrait });
  }
  return kept;
}

/** A short name for the pixels of a picture: the same picture has the same one wherever it is stored. */
export function markOf(pixels: ArrayLike<number>): string {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < pixels.length; i++) {
    a = Math.imul(a ^ pixels[i], 16777619);
    b = (Math.imul(b, 33) + pixels[i]) | 0;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
