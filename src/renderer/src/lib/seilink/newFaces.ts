/** Whether new moving faces can be had at all right now (270102, T905): the plan cards mention them only then. */
import { useEffect, useState } from 'react';
import { sei } from '../ipcClient';

export function useNewFacesOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let dead = false;
    void sei.seilinkNewFace?.(null).then(
      (i) => {
        if (!dead) setOn(i?.offer.on === true);
      },
      () => {},
    );
    return () => {
      dead = true;
    };
  }, []);
  return on;
}

const KEY = 'sei.worldlink.newFaceAsked';
/** How long moving her in waits for the answer. */
const WAIT_MS = 1_500;
/** The cloud said that none can be had: nobody waits for that answer again until the next start. */
let offThisSession = false;

/**
 * Her room is saved, so moving her in would skip the move-in page, where a
 * new face is offered. Show that page once per companion to someone who can
 * have one made right now: they may have subscribed since she moved in.
 */
export async function newFaceToOffer(characterId: string): Promise<boolean> {
  if (offThisSession) return false;
  try {
    const asked = (localStorage.getItem(KEY) ?? '').split(',').filter(Boolean);
    if (asked.includes(characterId)) return false;
    const answer = sei.seilinkNewFace?.(characterId).then((i) => {
      // Also when it comes too late for this time.
      if (i?.offer.answered && !i.offer.on) offThisSession = true;
      return i;
    });
    const info = await Promise.race([answer, new Promise<undefined>((r) => setTimeout(r, WAIT_MS))]);
    if (!info || info.look !== 'none' || !info.offer.on || !info.offer.subscribed || !info.offer.enough || !info.offer.mayOrder) return false;
    localStorage.setItem(KEY, [...asked, characterId].slice(-200).join(','));
    return true;
  } catch {
    return false;
  }
}
