/**
 * The quests somebody was part of, as quiet lines between the messages of her chat (T904). They come from the book and are written nowhere
 * else: no transcript, and nothing a companion is told. Light on purpose, because the classic chat screen imports it too.
 */
import { useEffect, useMemo } from 'react';
import type { QuestBookView } from '@shared/quests';
import { QUEST_NAMES } from '@shared/quests/words';
import { useIslandOn, useIslandStore } from '../../lib/stores/useIslandStore';
import { readQuests, useQuestStore } from './useQuests';

export interface QuestRow {
  id: string;
  at: number;
  /** For t(). */
  name: string;
}
const NONE: readonly QuestRow[] = [];

/** From `since` on: what was counted from before the book is no news in an old conversation. */
export function questRows(view: QuestBookView | null, who: string, since: number | undefined): readonly QuestRow[] {
  if (!view || since === undefined) return NONE;
  return view.quests
    .flatMap((q) => (q.state === 'done' && q.at! >= since && q.who.includes(who) && QUEST_NAMES[q.id] ? [{ id: q.id, at: q.at!, name: QUEST_NAMES[q.id] }] : []))
    .sort((a, b) => a.at - b.at);
}
/** The rows that belong right before the message at `i`; `i` past the end: those after the last one. Nothing stands before the first message, older ones may not be loaded. */
export function rowsBefore(rows: readonly QuestRow[], messages: readonly { ts: number }[], i: number): readonly QuestRow[] {
  const from = messages[i - 1]?.ts;
  if (!rows.length || from === undefined) return NONE;
  return rows.filter((r) => r.at >= from && r.at < (messages[i]?.ts ?? Infinity));
}

export function useQuestRows(who: string): readonly QuestRow[] {
  const on = useIslandOn();
  const view = useQuestStore((s) => s.view);
  const since = useIslandStore((s) => s.seen?.quests?.since);
  useEffect(() => {
    if (on && !useQuestStore.getState().asked) void readQuests();
  }, [on]);
  return useMemo(() => (on ? questRows(view, who, since) : NONE), [on, view, who, since]);
}
