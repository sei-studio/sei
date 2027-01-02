import type { Character } from '../../shared/characterSchema';

/**
 * Made by the player, as in the workshop (profileKind): neither one of ours, nor somebody else's, nor the one that was written for them
 * in the onboarding.
 */
export function madeByPlayer(c: Pick<Character, 'id' | 'is_default' | 'kind' | 'owner'>, me: string | null, added: readonly string[]): boolean {
  return !c.is_default && (c.kind ?? 'custom') === 'custom' && !added.includes(c.id) && (!c.owner || !me || c.owner === me);
}
