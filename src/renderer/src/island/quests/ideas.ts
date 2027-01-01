/**
 * What the guild asks for today (T904), from the growth of the island (shared/grow). An idea that is done is handed in as soon as the page shows
 * it, so that tomorrow brings a new one; it stays in the list, done, until then.
 */
import { useEffect } from 'react';
import { create } from 'zustand';
import type { Quest as Idea } from '@shared/grow';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { growAct, growLook, useGrowthStore } from '../growth/useGrowth';

/** Handed in today, in this session. */
const useDone = create<{ day: string; ideas: readonly Idea[] }>(() => ({ day: '', ideas: [] }));
useIslandStore.subscribe((s, was) => {
  if (s.scope !== was.scope) useDone.setState({ day: '', ideas: [] });
});
const today = (): string => new Date().toDateString();
export const isDone = (q: Idea): boolean => q.have >= q.need;

/** Null: the guild did not answer yet. */
export function useIdeas(): readonly Idea[] | null {
  const board = useGrowthStore((s) => s.growth?.board);
  const done = useDone();
  useEffect(() => void growLook(), []);
  const ready = board?.find((q) => q && isDone(q)) ?? null;
  useEffect(() => {
    if (!ready) return;
    useDone.setState((s) => ({ day: today(), ideas: [...(s.day === today() ? s.ideas : []).filter((q) => q.id !== ready.id), ready] }));
    void growAct({ do: 'claim', quest: ready.id });
  }, [ready]);
  if (!board) return null;
  const open = board.filter((q): q is Idea => q !== null);
  const before = done.day === today() ? done.ideas.filter((q) => !open.some((o) => o.id === q.id)) : [];
  return [...open, ...before];
}
