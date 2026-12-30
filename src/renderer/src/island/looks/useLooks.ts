/**
 * The looks of the player's companions, read in the background from what is on this computer: their portrait, their Minecraft skin, what is
 * written about them, and the look they were given for Stardew Valley. Pictures are read once and only their colours are kept.
 */
import { useEffect, useRef, useState } from 'react';
import { effectiveMcUsername, type Character, type UserConfig } from '@shared/characterSchema';
import { libraryVoiceOf, ownVoiceOf } from '@shared/voiceIds';
import { sei } from '../../lib/ipcClient';
import { portraitSrc } from '../../lib/portraitSrc';
import type { Look } from '../figure/look';
import { OWN_FIGURES } from '../people';
import { looksFor, type Sources } from './looks';
import { readPortrait, shrink } from './portrait';
import type { Picture, Seen } from './seen';
import { readSkin } from './skin';
import { readStardew } from './stardew';
import { readDescription, readSheet, type Sheet } from './words';

/** A portrait in the cloud may be slow or away; the companion should not wait outside the town for it. */
const PICTURE_MS = 6000;

/** Bigger pictures are halved, which a browser does cleanly. */
const MOST_PX = 1100 * 1100;

/** The pixels of a picture. Null when it cannot be loaded or read. */
async function pixels(src: string): Promise<Picture | null> {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.decoding = 'async';
  img.src = src;
  const loaded = await Promise.race([
    img.decode().then(
      () => true,
      () => false,
    ),
    new Promise<boolean>((done) => setTimeout(() => done(false), PICTURE_MS)),
  ]);
  if (!loaded || !img.naturalWidth) return null;
  let w = img.naturalWidth,
    h = img.naturalHeight;
  // A strip is no portrait.
  if (h > w * 4 || w > h * 4) return null;
  while (w * h > MOST_PX) {
    w = Math.ceil(w / 2);
    h = Math.ceil(h / 2);
  }
  const x = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true });
  if (!x) return null;
  x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, w, h);
  try {
    return x.getImageData(0, 0, w, h);
  } catch {
    return null; // from another place, without permission to read it
  }
}

/** What each picture said, by its address. */
const read = new Map<string, Seen>();

async function seenIn(src: string | null, how: (src: string) => Promise<Seen | null>): Promise<Seen | null> {
  if (!src) return null;
  const old = read.get(src);
  if (old) return old;
  const seen = await how(src).catch(() => null);
  if (seen) {
    read.set(src, seen);
    if (read.size > 64) read.delete(read.keys().next().value!);
  }
  return seen;
}

let skinServer: Promise<string | null> | null = null;
const skinServerUrl = (): Promise<string | null> =>
  (skinServer ??= sei.getSkinServerUrl().then(
    (r) => r.baseUrl,
    () => {
      skinServer = null;
      return null;
    },
  ));

let voices: Promise<Map<string, string>> | null = null;
async function voiceOf(c: Character): Promise<'male' | 'female' | null> {
  const own = (ownVoiceOf(c.metadata) ?? libraryVoiceOf(c.metadata))?.gender;
  voices ??= sei
    .voiceListVoices()
    .then((list) => new Map(list.map((v) => [v.id, v.gender])))
    .catch(() => {
      voices = null; // asked again next time
      return new Map();
    });
  const id = c.metadata?.voiceId,
    gender = own ?? (typeof id === 'string' ? (await voices).get(id) : undefined);
  return gender === 'male' || gender === 'female' ? gender : null;
}

async function sourcesOf(c: Character, stardew: UserConfig['stardew_appearance']): Promise<Sources> {
  const portrait = await seenIn(portraitSrc(c.portrait_image), async (src) => {
    const p = await pixels(src);
    return p && readPortrait(shrink(p), p).seen;
  });
  const base = c.skin?.png_sha256 ? await skinServerUrl() : null;
  const skin = await seenIn(base && `${base}/skins/${encodeURIComponent(effectiveMcUsername(c))}.png?sha=${c.skin?.png_sha256}`, async (src) => {
    const p = await pixels(src);
    return p && readSkin(p);
  });
  const sheet = c.metadata?.soulcaster_sheet;
  const about = [c.metadata?.description, c.persona?.source, c.persona?.expanded].filter((v) => typeof v === 'string').join('\n');
  return {
    id: c.id,
    created: c.created,
    stardew: readStardew(stardew?.[c.id]),
    sheet: sheet && typeof sheet === 'object' ? readSheet(sheet as Sheet) : null,
    words: readDescription(about, !portrait || portrait.faceless === true),
    voice: await voiceOf(c),
    portrait,
    skin,
  };
}

const NONE: ReadonlyMap<string, Look> = new Map();

/**
 * Empty until the first ones are known. `onTown`: the town is in front; coming back to it looks again, since a companion may have got a
 * portrait, a skin or a Stardew Valley look meanwhile.
 */
export function useLooks(party: readonly Character[], onTown: boolean): ReadonlyMap<string, Look> {
  const [looks, setLooks] = useState(NONE);
  const now = useRef(party);
  now.current = party;
  const key = party
    .map((c) => `${c.id} ${c.portrait_image} ${portraitSrc(c.portrait_image)} ${c.skin?.png_sha256} ${c.persona?.source?.length}`)
    .sort()
    .join('\n');
  useEffect(() => {
    if (!onTown) return;
    let gone = false;
    void (async () => {
      const stardew = await sei.getConfig().then(
        (cfg) => cfg.stardew_appearance,
        () => undefined,
      );
      // One record that cannot be read is no reason for the others to go without.
      const all = await Promise.all(now.current.filter((c) => !OWN_FIGURES[c.id]).map((c) => sourcesOf(c, stardew).catch((): Sources => ({ id: c.id, created: c.created }))));
      if (gone) return;
      const next = looksFor(all);
      setLooks((old) => (JSON.stringify([...old]) === JSON.stringify([...next]) ? old : next));
    })().catch((err: unknown) => console.warn('[sei] companions without a look', err));
    return () => {
      gone = true;
    };
  }, [key, onTown]);
  return looks;
}
