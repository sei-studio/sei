/**
 * The Home companion slot count, split out of uniqueGeneration.ts (T780,
 * launch speed): ipc.ts needs it for the slot guard, and importing it from
 * uniqueGeneration put the whole cast/portrait pipeline in main's import,
 * in front of the first window. uniqueGeneration re-exports it.
 */
import type { Character } from '../shared/characterSchema';
import { countsAsHomeSlot } from '../shared/characterSchema';

/**
 * Number of Home companion slots the user currently occupies. MUST mirror the
 * renderer's Home/IconRail library filter, or the slot guard rejects on a
 * visibly non-full grid (and vice versa):
 *
 *   - bundled defaults (is_default) occupy a slot only when invited
 *     (config.added_default_ids);
 *   - FOREIGN-owned characters (owner set, !== current user) occupy a slot
 *     only when explicitly added from the World tab (config.added_world_ids).
 *     This matters because merely hovering/opening a World card caches the
 *     foreign row locally (charsOpenPrepare → ensureLocallyCached), so a bare
 *     `!is_default` count would inflate with every browse;
 *   - everything else (own + legacy null-owner local chars) always counts.
 */
export function libraryCharacterCount(
  characters: Pick<Character, 'id' | 'is_default' | 'owner'>[],
  config: { added_default_ids?: string[] | null; added_world_ids?: string[] | null },
  currentUserId: string | null = null,
): number {
  // ONE rule, shared with the renderer's isHomeCharacter via countsAsHomeSlot
  // (src/shared/characterSchema.ts) — the count and the visible Home grid must
  // agree. In particular, when signed out (currentUserId null) an owner-stamped
  // cached World row does NOT count (isHomeCharacter hides it), so browsing the
  // World tab can never inflate the slot count against an empty-looking grid.
  const addedDefaultIds = new Set(config.added_default_ids ?? []);
  const addedWorldIds = new Set(config.added_world_ids ?? []);
  let n = 0;
  for (const c of characters) {
    if (countsAsHomeSlot(c, { currentUserId, addedDefaultIds, addedWorldIds })) n += 1;
  }
  return n;
}
