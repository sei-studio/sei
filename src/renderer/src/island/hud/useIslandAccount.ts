/**
 * What the account remembers of this island (T904), for the card, the letters and the hearts: `window.sei.islandAccount`, read when the town
 * comes to the front and whenever something new arrives. See docs/agents/island-account.md.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { AnswerResult, IslandAccountView, Letter, PlayerAction } from '@shared/islandAccount';
import { sei } from '../../lib/ipcClient';
import { bumpPortraitRef, portraitSrc } from '../../lib/portraitSrc';
import { useIslandStore } from '../../lib/stores/useIslandStore';

interface State {
  /** Null: not read yet, or there is none (the island is not the home, a file is held). */
  view: IslandAccountView | null;
  letters: readonly Letter[] | null;
  /** The player's picture, ready for an <img>. */
  picture: string | null;
  /** The first question has an answer, whatever it is. */
  asked: boolean;
}
const NOTHING: State = { view: null, letters: null, picture: null, asked: false };

export const useIslandAccount = create<State>(() => NOTHING);
const { setState: set, getState: get } = useIslandAccount;

const api = (): typeof sei.islandAccount | undefined => (sei as { islandAccount?: typeof sei.islandAccount }).islandAccount;
const same = (scope: number): boolean => useIslandStore.getState().scope === scope;
/** Something that failed is as good as nothing: the island goes on without it. */
const quiet = async <T>(f: () => Promise<T> | undefined): Promise<T | null> => {
  try {
    return (await f()) ?? null;
  } catch {
    return null;
  }
};

export async function readAccount(): Promise<void> {
  const { scope } = useIslandStore.getState();
  const [view, letters, profile] = await Promise.all([quiet(() => api()?.look()), quiet(() => api()?.letters()), quiet(() => sei.userGetProfile())]);
  if (same(scope)) set({ view, letters, picture: portraitSrc(profile?.profilePicture ?? null), asked: true });
}

/** The picture was changed here. It keeps its name, so what was shown has to be asked for again. */
export function pictureChanged(ref: string | null): void {
  bumpPortraitRef(ref);
  set({ picture: portraitSrc(ref) });
}

export async function actOnAccount(a: PlayerAction): Promise<void> {
  const { scope } = useIslandStore.getState();
  const done = await quiet(() => api()?.act(a));
  if (done && same(scope)) set({ view: done.view });
}

export async function readLetter(id: string): Promise<void> {
  const { letters, view } = get();
  if (!letters?.some((l) => l.id === id && !l.read)) return;
  set({ letters: letters.map((l) => (l.id === id ? { ...l, read: true } : l)), view: view && { ...view, unread: Math.max(0, view.unread - 1) } });
  await quiet(() => api()?.read(id));
}

export async function takeGift(id: string): Promise<boolean> {
  const ok = (await quiet(() => api()?.take(id))) === true;
  await readAccount();
  return ok;
}

/** Null: it could not even be written down. */
export async function answerLetter(id: string, body: string): Promise<AnswerResult | null> {
  const done = await quiet(() => api()?.answer(id, body));
  await readAccount();
  return done;
}

/** For the town, once. `shown`: it is in front. */
export function useKeepAccount(shown: boolean): void {
  const scope = useIslandStore((s) => s.scope);
  useEffect(() => set(NOTHING), [scope]);
  useEffect(() => {
    if (shown) void readAccount();
  }, [shown, scope]);
  useEffect(
    () =>
      api()?.onChanged(({ card }) => {
        void readAccount();
        if (!card) return;
        // Name, figure or picture came from another computer.
        const before = useIslandStore.getState().scope;
        void quiet(() => sei.getConfig()).then(async (cfg) => {
          if (!cfg || !same(before)) return;
          useIslandStore.setState({ look: cfg.island_look ? { ...cfg.island_look } : null });
          bumpPortraitRef((await quiet(() => sei.userGetProfile()))?.profilePicture);
          await readAccount();
        });
      }),
    [],
  );
}

/** The player's picture, when they show it and there is one. Null: their pixel figure. */
export function useShownPicture(): string | null {
  return useIslandAccount((s) => (s.view?.book.card.show.is === 'pixel' ? null : s.picture));
}
