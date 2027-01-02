/**
 * The guild's page (T904): quests and titles. Everything a layout (layouts.ts) needs is put together here: the book, the companions, the
 * guild's ideas, the plan they made, and what each button does. Where one is in the book is part of the view, so the way back finds it.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { MAX_COMPANION_SLOTS } from '@shared/characterSchema';
import type { QuestView } from '@shared/quests';
import { useT } from '../../lib/i18n';
import { launchHomeNextStep, nameInSentence, nextStepButtonLabel, nextStepTarget, trackNextStepShown } from '../../lib/homeNextStep';
import { useDataStore } from '../../lib/stores/useDataStore';
import { useHomeNextStepStore } from '../../lib/stores/useHomeNextStepStore';
import { useUiStore, type View } from '../../lib/stores/useUiStore';
import { gameLockReason } from '../../lib/visionGate';
import { FirstHelp } from '../hud/FirstHelp';
import { trackPart } from '../hud/track';
import page from '../page.module.css';
import { PageBar } from '../PageBar';
import { byJoining, lastWith } from '../people';
import { useParty, useQuest } from '../useParty';
import { ideaWay, start, wayOf, type Way } from './go';
import { isDone, useIdeas } from './ideas';
import { Book, TitleWall } from './layouts';
import { GROUPS } from './model';
import type { At, IdeaRow, PlanRow } from './parts';
import { chapterName, groupName, ideaText } from './texts';
import { readQuests, resetQuest, useQuestBook, wearTitle } from './useQuests';
import { useWhoAreYou } from './WhoAreYou';
import styles from './quests.module.css';

export type QuestsView = Extract<View, { kind: 'quests' }>;

export function QuestsPage({ view: place }: { view: QuestsView }): React.ReactElement {
  const t = useT();
  const { view, asked } = useQuestBook();
  const members = useParty();
  const party = useMemo(() => byJoining(members), [members]);
  const who = members.find((c) => c.id === place.characterId) ?? lastWith(members);
  const all = useDataStore((s) => s.characters);
  const llmVision = useUiStore((s) => s.llmVision);
  const llmModel = useUiStore((s) => s.llmModel);
  const question = useWhoAreYou(view);
  const [note, setNote] = useState<string | null>(null);
  const titles = place.tab === 'titles';
  const at: At = { group: place.group, chapter: place.chapter, quest: place.quest };
  const group = GROUPS.find((g) => g.id === (at.group ?? GROUPS.find((x) => at.chapter && x.chapters.includes(at.chapter))?.id));
  const failed = asked && view === null;
  const partyFull = members.length >= MAX_COMPANION_SLOTS;

  useEffect(() => trackPart('quests', 'opened', { what: titles ? 'titles' : 'quests' }), [titles]);
  const go = useCallback((to: Partial<QuestsView>): void => {
    setNote(null);
    useUiStore.getState().navigate({ ...place, ...to });
  }, [place]);
  const open = (to: At): void => go({ group: undefined, chapter: undefined, quest: undefined, ...to });
  const back = useCallback((): void => go({ group: undefined, chapter: undefined, quest: undefined }), [go]);

  // Before the page's own Escape (escape.ts), which leaves the book: inside a chapter it goes back to the front.
  const inside = group !== undefined && !titles;
  useEffect(() => {
    if (!inside) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' || e.isComposing || useUiStore.getState().modal || document.querySelector('[aria-modal="true"]')) return;
      e.preventDefault();
      back();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [inside, back]);

  const nameOf = useCallback((id: string): string | null => all.find((c) => c.id === id)?.name ?? null, [all]);
  const run = (way: Way | null, id: string | null, what: string): void => {
    if (!way) return;
    trackPart('quests', 'used', { what });
    setNote(start(way, id, partyFull));
  };

  const asks = useIdeas();
  const ideas = asks
    ? asks.flatMap((q): IdeaRow[] => {
        const text = ideaText(t, q, q.who ? nameOf(q.who) : null);
        if (!text) return [];
        const way = ideaWay(q);
        return [{ key: `${q.id}`, text, way, have: Math.floor(q.have), need: q.need, done: isDone(q), go: () => run(way, q.who ?? who?.id ?? null, `idea_${q.type}`) }];
      })
    : null;

  const plan = usePlan(members);
  return (
    <div className={page.page} data-quests={titles ? 'titles' : (group?.id ?? 'all')}>
      <PageBar title={inside ? groupName(t, group.id) : titles ? t('Titles') : t('Quests')} back={inside ? { word: t('Quests'), go: back } : null}>
        {inside ? (
          group.chapters.length > 1 ? (
            <div className={styles.tabs} role="tablist" aria-label={groupName(t, group.id)}>
              {group.chapters.map((c) => (
                <button key={c} type="button" role="tab" aria-selected={c === (at.chapter ?? group.chapters[0])} onClick={() => open({ group: group.id, chapter: c })} data-quest-chapter={c}>
                  {chapterName(t, c)}
                </button>
              ))}
            </div>
          ) : (
            <b>{groupName(t, group.id)}</b>
          )
        ) : (
          <div className={styles.tabs} role="tablist" aria-label={t('Guild')}>
            {(['quests', 'titles'] as const).map((tab) => (
              <button key={tab} type="button" role="tab" aria-selected={titles === (tab === 'titles')} onClick={() => go({ tab: tab === 'titles' ? tab : undefined })} data-quest-tab={tab}>
                {tab === 'titles' ? t('Titles') : t('Quests')}
              </button>
            ))}
          </div>
        )}
      </PageBar>
      {titles ? (
        <TitleWall
          view={view}
          failed={failed}
          chosen={place.title ?? null}
          nameOf={nameOf}
          onChoose={(title) => go({ title })}
          onWear={(title) => {
            trackPart('quests', 'used', { what: title ? 'wear' : 'take_off' });
            void wearTitle(title);
          }}
          onRetry={() => void readQuests()}
        />
      ) : (
        <Book
          view={view}
          failed={failed}
          at={at}
          party={party}
          who={who}
          nameOf={nameOf}
          ideas={ideas}
          plan={plan}
          help={<FirstHelp id="questbook">{t('You never tick anything off here: the games tell when a quest is done. Each one brings you points with whoever was there.')}</FirstHelp>}
          question={question}
          note={note}
          wayOf={(q) => wayOf(q, members.length)}
          lockOf={(w) => (w?.lock ? gameLockReason(t, w.lock, llmVision, llmModel) : null)}
          onOpen={open}
          onPick={(characterId) => go({ characterId })}
          onStart={(q: QuestView) => run(wayOf(q, members.length), who?.id ?? null, q.chapter)}
          onAgain={(q) => {
            trackPart('quests', 'used', { what: 'again' });
            void resetQuest(q.id);
          }}
          onRetry={() => void readQuests()}
        />
      )}
    </div>
  );
}

/** What the two of them planned: the same line the classic home calls "up next". */
function usePlan(party: ReturnType<typeof useParty>): PlanRow | null {
  const t = useT();
  const step = useQuest(party);
  const dismiss = useHomeNextStepStore((s) => s.dismiss);
  const who = step ? party.find((c) => c.id === step.characterId) : undefined;
  const shown = who ? step : null;
  useEffect(() => {
    if (shown) trackNextStepShown(shown);
  }, [shown]);
  if (!shown || !who) return null;
  const name = nameInSentence(who.name);
  return { who, title: t('Up next with {name}', { name }), text: shown.text, word: nextStepButtonLabel(nextStepTarget(shown), name, t), go: () => launchHomeNextStep(shown), dismiss: () => dismiss(shown) };
}
