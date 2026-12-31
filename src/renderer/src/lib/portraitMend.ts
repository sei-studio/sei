/**
 * A portrait whose file is not on this computer (T900): its download failed,
 * or the card arrived before the picture. Main already has a way to fetch it
 * (`charsOpenPrepare`, which every opened chat runs), so the first face that
 * fails to load asks for it, and all faces of that companion try again after.
 *
 * Only the island home asks. In classic a missing file stays the pixel sprite
 * until the companion is opened.
 */
import { sei } from './ipcClient';
import { bumpPortraitRef } from './portraitSrc';
import { useDataStore } from './stores/useDataStore';

const AGAIN_MS = 60_000;
const OWN_FILE = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.png$/i;
const asked = new Map<string, number>();

/** `ref`: a character's `portrait_image`. At most one try a minute for each. */
export async function mendPortrait(ref: string | null | undefined, now = Date.now()): Promise<void> {
  const id = OWN_FILE.exec(ref ?? '')?.[1];
  if (!ref || !id || now - (asked.get(id) ?? -AGAIN_MS) < AGAIN_MS) return;
  asked.set(id, now);
  try {
    await sei.charsOpenPrepare(id);
    // The address stays the same when the file arrives, so a face that failed would never look again.
    bumpPortraitRef(ref);
    await useDataStore.getState().refreshCharacter(id);
  } catch (err) {
    console.warn(`[sei] portrait of ${id} is still missing: ${(err as Error).message}`);
  }
}
