/** The player's companions as a hook, for the town and for the dialogs over it (T845). */
import { useMemo } from 'react';
import type { Character } from '@shared/characterSchema';
import { isHomeCharacter, railParty } from './homeLibrary';
import { useAuthStore } from './stores/useAuthStore';
import { useDataStore } from './stores/useDataStore';
import { useLibraryStateStore } from './stores/useLibraryStateStore';

/** The same party the rail shows, most recently active first. */
export function useParty(): Character[] {
  const characters = useDataStore((s) => s.characters);
  const auth = useAuthStore((s) => s.state);
  const uid = auth.kind === 'signed_in' ? auth.user.id : null;
  const addedDefaultIds = useLibraryStateStore((s) => s.addedDefaultIds);
  const addedWorldIds = useLibraryStateStore((s) => s.addedWorldIds);
  return useMemo(
    () => railParty(characters.filter((c) => isHomeCharacter(c, uid, addedDefaultIds, addedWorldIds))),
    [characters, uid, addedDefaultIds, addedWorldIds],
  );
}
