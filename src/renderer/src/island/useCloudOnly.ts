/**
 * Companions of this account that are not on this computer (T845): their
 * download at sign-in failed. The classic home shows them as "Stored in
 * cloud" (screens/CharactersScreen.tsx); this is the same list for the town.
 */
import { useEffect, useMemo, useState } from 'react';
import { MAX_COMPANION_SLOTS } from '@shared/characterSchema';
import { sei } from '../lib/ipcClient';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useDataStore } from '../lib/stores/useDataStore';

export interface CloudOnly {
  id: string;
  name: string;
}

/** `asking`: the town is in sight. They only fill places the party leaves free, as in classic. */
export function useCloudOnly(asking: boolean, partySize: number): CloudOnly[] {
  const account = useAuthStore((s) => (s.state.kind === 'signed_in' ? s.state.user.id : null));
  const characters = useDataStore((s) => s.characters);
  const deleted = useDataStore((s) => s.recentlyDeletedIds);
  const [cloud, setCloud] = useState<{ account: string; list: CloudOnly[] } | null>(null);
  useEffect(() => {
    if (!asking || !account) return;
    let gone = false;
    const show = (list: CloudOnly[]): void => {
      if (!gone) setCloud({ account, list });
    };
    sei
      .charsListMerged()
      .then(({ characters: all }) => show(all.filter((c) => c.source === 'cloud').map(({ id, name }) => ({ id, name }))))
      .catch(() => show([]));
    return () => {
      gone = true;
    };
  }, [asking, account, characters]);
  return useMemo(() => {
    if (!cloud || cloud.account !== account) return [];
    return cloud.list
      .filter((c) => !deleted.has(c.id) && !characters.some((own) => own.id === c.id))
      .slice(0, Math.max(0, MAX_COMPANION_SLOTS - partySize));
  }, [cloud, account, characters, deleted, partySize]);
}
