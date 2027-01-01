/**
 * The quest book in the page and in the town (T904): `window.sei.quests`, in a store of its own, so the page, the card and her chat show the
 * same book. Read when something shows it, and again whenever it changed.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { QuestBookView, QuestsApi } from '@shared/quests';
import { sei } from '../../lib/ipcClient';
import { isIslandOn, useIslandStore } from '../../lib/stores/useIslandStore';

interface State {
  /** Null: not read yet, or there is none now. */
  view: QuestBookView | null;
  /** The first answer came, whatever it is. */
  asked: boolean;
}
const NOTHING: State = { view: null, asked: false };
export const useQuestStore = create<State>(() => NOTHING);

/** The harness pages and older windows have no such thing. */
export const questApi = (): QuestsApi | undefined => (sei as { quests?: QuestsApi }).quests;

/** Keeps an answer unless somebody else signed in meanwhile. Something that failed leaves what is there. */
async function take<A>(ask: () => Promise<A | null> | undefined, view: (a: A) => QuestBookView): Promise<A | null> {
  const { scope } = useIslandStore.getState();
  let a: A | null = null;
  try {
    a = (await ask()) ?? null;
  } catch {
    /* the book goes on without it */
  }
  if (useIslandStore.getState().scope !== scope) return null;
  useQuestStore.setState(a ? { view: view(a), asked: true } : { asked: true });
  return a;
}

let reading: Promise<unknown> | null = null;
let once = false;
/** Several who ask at the same time are one question, and one more after it when something changed meanwhile. */
export function readQuests(): Promise<unknown> {
  if (reading) {
    once = true;
    return reading;
  }
  reading = take(() => questApi()?.look(), (v) => v).finally(() => {
    reading = null;
    if (once) {
      once = false;
      void readQuests();
    }
  });
  return reading;
}
export const resetQuest = (id: string): Promise<unknown> => take(() => questApi()?.reset(id), (a) => a.view);
export const wearTitle = (id: string | null): Promise<unknown> => take(() => questApi()?.wear(id), (a) => a.view);
export const iAm = (name: string | null): Promise<unknown> => take(() => questApi()?.iAm(name), (v) => v);

/** Keeps the book fresh while something that shows it is open. */
export function useQuestBook(on = true): State {
  const state = useQuestStore();
  const scope = useIslandStore((s) => s.scope);
  useEffect(() => {
    if (!on || !isIslandOn()) return;
    void readQuests();
    return (sei as { islandAccount?: typeof sei.islandAccount }).islandAccount?.onChanged(() => void readQuests());
  }, [on, scope]);
  return state;
}

/** Another account: nothing of the one before stays. */
useIslandStore.subscribe((s, was) => {
  if (s.scope !== was.scope) useQuestStore.setState(NOTHING);
});
