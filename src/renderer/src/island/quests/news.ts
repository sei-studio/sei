/**
 * What was finished and not told yet (T904). It is kept with the settings (`island_seen.quests`), because it is told on the bare town only: a
 * game, a share or a page can be open for hours after it, or the app was closed.
 */
import { useCallback, useEffect, useState } from 'react';
import type { QuestsDone } from '@shared/quests';
import { useIslandStore, type IslandSeen } from '../../lib/stores/useIslandStore';
import { questApi, readQuests } from './useQuests';

type Kept = NonNullable<IslandSeen['quests']>;
/** One moment: a quest (with the title it brought), a title alone, or a number when it is too much to tell one by one. */
export type Moment = { kind: 'quest'; id: string; who: string[]; title?: string } | { kind: 'title'; title: string } | { kind: 'many' | 'past'; n: number; title?: string };

/** More than this at once is one sentence. */
const MOST = 2;
const KEEP = 20;

export function withDone(was: IslandSeen, d: QuestsDone, now: number): IslandSeen {
  const q: Kept = was.quests ?? { since: now };
  const next: Kept = d.past
    ? { ...q, past: (q.past ?? 0) + d.quests.length, titles: [...(q.titles ?? []), ...d.titles].slice(-KEEP) }
    : { ...q, done: [...(q.done ?? []), ...d.quests].slice(-KEEP), titles: [...(q.titles ?? []), ...d.titles].slice(-KEEP) };
  return { ...was, quests: next };
}
/** In the order they are told. A title is told with the quest that brought it, the highest one when there are several. */
export function momentsOf(q: Kept | undefined): Moment[] {
  const done = q?.done ?? [], title = q?.titles?.at(-1), n = done.length + (q?.past ?? 0);
  if (!n) return title ? [{ kind: 'title', title }] : [];
  const more = title ? { title } : {};
  if (q?.past) return [{ kind: 'past', n, ...more }];
  if (n > MOST) return [{ kind: 'many', n, ...more }];
  return done.map((d, i) => ({ kind: 'quest', ...d, ...(i === n - 1 ? more : {}) }));
}

/** For the whole island, once: hears what was finished wherever the player is, and looks again after a game or a call. */
export function useKeepQuests(ready: boolean, doing: string): void {
  const noteSeen = useIslandStore((s) => s.noteSeen);
  const seen = useIslandStore((s) => s.seen !== null);
  const scope = useIslandStore((s) => s.scope);
  useEffect(() => {
    if (!seen) return;
    noteSeen((was) => (was.quests ? was : { ...was, quests: { since: Date.now() } }));
    return questApi()?.onDone((d) => noteSeen((was) => withDone(was, d, Date.now())));
  }, [seen, scope, noteSeen]);
  useEffect(() => {
    if (!ready || !seen) return;
    // A game or a call that just ended is written down by then, and the town was on the screen first.
    const timer = window.setTimeout(() => void readQuests(), 2500);
    return () => window.clearTimeout(timer);
  }, [ready, seen, scope, doing]);
}

/** The moment to tell now. `free`: the player looks at the bare town. What was on the screen once counts as told. */
export function useQuestMoment(free: boolean): { now: Moment; close: () => void } | null {
  const kept = useIslandStore((s) => s.seen?.quests);
  const noteSeen = useIslandStore((s) => s.noteSeen);
  const scope = useIslandStore((s) => s.scope);
  const [queue, setQueue] = useState<readonly Moment[]>([]);
  const now = queue[0];
  useEffect(() => setQueue([]), [scope]);
  useEffect(() => {
    if (!free) return setQueue((was) => (was.length ? was.slice(1) : was));
    const all = momentsOf(kept);
    if (!all.length) return;
    setQueue((was) => [...was, ...all]);
    noteSeen((was) => ({ ...was, quests: { since: was.quests?.since ?? Date.now() } }));
  }, [free, kept, noteSeen]);
  const close = useCallback(() => setQueue((was) => was.slice(1)), []);
  return now && free ? { now, close } : null;
}
