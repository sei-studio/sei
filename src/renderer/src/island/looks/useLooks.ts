/**
 * The looks of the player's companions, read in the background from what is on this computer: their portrait, their Minecraft skin, what is
 * written about them, and the look they were given for Stardew Valley. Pictures are read once and only their colours are kept.
 */
import { useEffect, useRef, useState } from 'react';
import { effectiveMcUsername, type Character, type UserConfig } from '@shared/characterSchema';
import { libraryVoiceOf, ownVoiceOf } from '@shared/voiceIds';
import { sei } from '../../lib/ipcClient';
import { portraitSrc } from '../../lib/portraitSrc';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { readLook, type Look } from '../figure/look';
import { START } from '../look/maker';
import { OWN_FIGURES } from '../people';
import { markOf, readKept, type Kept } from './kept';
import { looksFor, type Sources } from './looks';
import { readPortrait, shrink } from './portrait';
import type { Picture, Seen } from './seen';
import { readSkin } from './skin';
import { readStardew } from './stardew';
import { restingFace } from './temper';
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

/** What a picture said, and which picture it was. */
interface Read {
  seen: Seen;
  mark: string;
}
/** By address, account and the time of the last change in the cloud: the same address may show another picture later. */
const read = new Map<string, Read>();

async function readOnce(src: string | null, version: string, how: (p: Picture) => Read): Promise<Read | null> {
  if (!src) return null;
  // The window keeps pictures by their address too. Our own ones do not mind a longer one (portraitProtocol.ts reads only the path).
  const from = src.startsWith('sei-portrait:') ? `${src}${src.includes('?') ? '&' : '?'}of=${encodeURIComponent(version)}` : src,
    key = `${from} ${version}`,
    old = read.get(key);
  if (old) return old;
  const p = await pixels(from).catch(() => null);
  if (!p) return null;
  const now = how(p);
  read.set(key, now);
  if (read.size > 64) read.delete(read.keys().next().value!);
  return now;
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

/** As long as a few sentences about somebody are, in characters. */
const SHORT = 600;

async function sourcesOf(c: Character, stardew: UserConfig['stardew_appearance'], scope: number): Promise<Sources> {
  const face = await readOnce(portraitSrc(c.portrait_image), `${scope} ${c.cloud_updated_at ?? ''}`, (p) => {
    const small = shrink(p);
    return { seen: readPortrait(small, p).seen, mark: markOf(small.data) };
  });
  const portrait = face?.seen ?? null;
  const base = c.skin?.png_sha256 ? await skinServerUrl() : null;
  const skin = await readOnce(base && `${base}/skins/${encodeURIComponent(effectiveMcUsername(c))}.png?sha=${c.skin?.png_sha256}`, '', (p) => ({ seen: readSkin(p), mark: '' }));
  const sheet = c.metadata?.soulcaster_sheet;
  const texts = [c.metadata?.description, c.persona?.source, c.persona?.expanded].map((v) => (typeof v === 'string' ? v : '')),
    // What somebody wrote themselves can be a whole card too.
    short = texts[1].length > SHORT ? 1 : 2;
  return {
    id: c.id,
    created: c.created,
    stardew: readStardew(stardew?.[c.id]),
    sheet: sheet && typeof sheet === 'object' ? readSheet(sheet as Sheet) : null,
    words: { ...readDescription(texts.join('\n'), !portrait || portrait.faceless === true), ...restingFace(texts.slice(0, short).join('.\n'), texts.slice(short).join('\n')) },
    voice: await voiceOf(c),
    portrait,
    mark: face?.mark,
    skin: skin?.seen,
  };
}

const NONE: ReadonlyMap<string, Look> = new Map();

/** What is known since the app was started, of one account. */
interface Session {
  scope: number;
  shown: ReadonlyMap<string, Look>;
  /** Handed over to be saved, and not seen in the settings yet. */
  fresh: ReadonlyMap<string, Kept>;
}

/**
 * Empty until the first ones are known. `onTown`: the town is in front; coming back to it looks again, since a companion may have got a
 * portrait meanwhile. Who was shown once stays that way (looksFor), also after a restart.
 */
export function useLooks(party: readonly Character[], onTown: boolean): ReadonlyMap<string, Look> {
  const scope = useIslandStore((s) => s.scope);
  const [shown, setShown] = useState<{ scope: number; looks: ReadonlyMap<string, Look> }>({ scope, looks: NONE });
  const session = useRef<Session>({ scope, shown: NONE, fresh: new Map() });
  const now = useRef(party);
  now.current = party;
  const key = party
    .map((c) => `${c.id} ${c.portrait_image} ${portraitSrc(c.portrait_image)} ${c.cloud_updated_at} ${c.skin?.png_sha256} ${c.persona?.source?.length}`)
    .sort()
    .join('\n');
  useEffect(() => {
    if (!onTown) return;
    let gone = false;
    // The account can change before the page hears about its companions.
    const over = (): boolean => gone || useIslandStore.getState().scope !== scope;
    void (async () => {
      const cfg = await sei.getConfig().catch(() => null);
      if (over()) return;
      // One record that cannot be read is no reason for the others to go without.
      const all = await Promise.all(
        now.current.filter((c) => !OWN_FIGURES[c.id]).map((c) => sourcesOf(c, cfg?.stardew_appearance, scope).catch((): Sources => ({ id: c.id, created: c.created }))),
      );
      if (over()) return;
      if (session.current.scope !== scope) session.current = { scope, shown: NONE, fresh: new Map() };
      const before = session.current,
        kept = new Map([...readKept(cfg?.island_looks), ...before.fresh]);
      const { looks: next, fresh } = looksFor(all, { kept, shown: before.shown, others: [readLook(useIslandStore.getState().look) ?? START] });
      // Settings that could not be read may have looks in them: nothing is written over those.
      if (cfg) session.current = { scope, shown: next, fresh: new Map([...before.fresh, ...Object.entries(fresh)].filter(([id]) => next.has(id))) };
      setShown((old) => (old.scope === scope && JSON.stringify([...old.looks]) === JSON.stringify([...next]) ? old : { scope, looks: next }));
      if (cfg && Object.keys(fresh).length) await sei.islandKeepLooks?.(fresh);
    })().catch((err: unknown) => console.warn('[sei] companions without a look', err));
    return () => {
      gone = true;
    };
  }, [key, onTown, scope]);
  return shown.scope === scope ? shown.looks : NONE;
}
