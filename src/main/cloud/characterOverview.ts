/**
 * characterOverview — the cloud facts behind a profile's Overview (product
 * call 261110: someone else's companion opens on an Overview, not on
 * settings rows).
 *
 *   - creatorName: the author's public display name (profiles.preferred_name,
 *     the same read that makes World cards say "by <name>"). Null for your
 *     own companions, built-ins (the renderer says "by Sei") and authors with
 *     no name.
 *   - addCount: how many accounts have it in their library (the World
 *     card's number, `character_library_counts`). Null when unknown, and
 *     not read at all while the counts are hidden (shared/addCounts.ts).
 *   - sampleVoiceId: the curated-pool voice a sample of it plays (its
 *     assigned voice, the stand-in for someone else's own voice, or the
 *     deterministic fallback), so the renderer can play the bundled clip
 *     with no TTS call. Null for "no voice" and for an own ElevenLabs voice
 *     you may hear (that one is synthesized through voicePreview).
 *
 *   - share: your own companion's picture is being looked at, or cannot be
 *     shown to others (and why), from `my_picture_states`.
 *
 * Never throws: every part is best-effort and an unknown reads as null, so the Overview just leaves that line out.
 */

import type { Character } from '../../shared/characterSchema';
import { SHARE_BLOCK_REASONS, type CharacterOverviewInfo, type ShareBlockReason, type ShareState } from '../../shared/ipc';

export interface OverviewDeps {
  getCharacter: (id: string) => Promise<Character | null>;
  currentUserId: () => string | null;
  profileNames: (ids: string[]) => Promise<Map<string, string>>;
  /** Omitted (null) while the counts are hidden (shared/addCounts.ts): no read, addCount null. */
  addCounts: ((ids: string[]) => Promise<Map<string, number> | null>) | null;
  /** The pool voice a sample plays, or null (see sampleVoiceId above). */
  sampleVoiceId: (c: Character) => string | null;
  /** The cloud's word on your own companion's picture (`my_picture_states`). */
  pictureState: (id: string) => Promise<{ state: string; reason: string | null } | null>;
}

const NONE: CharacterOverviewInfo = { creatorName: null, addCount: null, sampleVoiceId: null, share: null };

async function settle<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

export async function characterOverviewInfo(id: string, deps: OverviewDeps): Promise<CharacterOverviewInfo> {
  const character = await settle(deps.getCharacter(id), null);
  if (!character) return NONE;
  const owner = character.owner ?? null;
  const foreignAuthor = !character.is_default && owner !== null && owner !== deps.currentUserId();
  const own = !character.is_default && owner !== null && owner === deps.currentUserId();
  const [names, counts, picture] = await Promise.all([
    foreignAuthor ? settle(deps.profileNames([owner]), new Map<string, string>()) : Promise.resolve(new Map<string, string>()),
    deps.addCounts ? settle(deps.addCounts([id]), null) : Promise.resolve(null),
    own ? settle(deps.pictureState(id), null) : Promise.resolve(null),
  ]);
  return {
    creatorName: foreignAuthor && owner ? (names.get(owner) ?? null) : null,
    addCount: counts?.get(id) ?? null,
    sampleVoiceId: sampleOf(deps, character),
    share: shareOf(picture, character.shared === true),
  };
}

function shareOf(p: { state: string; reason: string | null } | null, shared: boolean): ShareState | null {
  if (p?.state === 'blocked') {
    const reason = SHARE_BLOCK_REASONS.find((r): r is ShareBlockReason => r === p.reason) ?? null;
    return { state: 'blocked', reason };
  }
  // A private companion's picture is never looked at, so "waiting" means nothing there.
  return p?.state === 'waiting' && shared ? { state: 'waiting' } : null;
}

function sampleOf(deps: OverviewDeps, character: Character): string | null {
  try {
    return deps.sampleVoiceId(character);
  } catch {
    return null;
  }
}
