/**
 * The quest book, look "next" (T904): one picture shows what comes next. Around it: what the guild asks for today, and every game below. A
 * game opens as the same picture with all of its quests beside it and its titles on the way.
 */
import React, { useEffect, useMemo, useRef } from 'react';
import type { Character } from '@shared/characterSchema';
import type { Chapter, QuestBookView, QuestView } from '@shared/quests';
import { useT } from '../../../lib/i18n';
import { Face } from '../../Face';
import { HeartIcon } from '../../hud/Hearts';
import { IslandIcon } from '../../IslandIcon';
import page from '../../page.module.css';
import { useArrows } from '../../useArrows';
import { countOf, GROUPS, ladderOf, listOf, nextQuest, pointsFor, questIn, titleAhead, type Step } from '../model';
import type { BookProps } from '../parts';
import { Picture } from '../Picture';
import { EVENING_PIC, groupPic, IDEAS_PIC, picOf } from '../pictures';
import { TitleMark } from '../mark';
import { chapterName, groupName, questHint, questName, whenText } from '../texts';
import styles from './NextBook.module.css';

export function NextBook(props: BookProps): React.ReactElement {
  const { view, at } = props;
  const chapter = at.chapter ?? GROUPS.find((g) => g.id === at.group)?.chapters[0];
  return view && chapter ? <ChapterView {...props} view={view} chapter={chapter} /> : <Overview {...props} />;
}

function Overview(props: BookProps): React.ReactElement {
  const { view, failed, party, ideas, plan, help, question, onOpen, onRetry } = props;
  const t = useT();
  const onKeyDown = useArrows();
  const next = useMemo(() => view && nextQuest(view), [view]);
  const allDone = ideas !== null && party.length > 0 && ideas.every((i) => i.done);
  return (
    <div className={styles.overview} data-quest-book="all">
      {view && next ? (
        <Stage {...props} view={view} quest={next} label={chapterName(t, next.chapter)} help={help} />
      ) : (
        <div className={styles.stage}>
          <Picture pic={EVENING_PIC} />
          {help}
          <div className={styles.foot}>
            <div className={styles.words}>
              <h2 role="status">{view ? t('You did everything in this book.') : failed ? t('The quest book does not open right now.') : t('Looking at what you did already…')}</h2>
              {view ? <p>{t('Every quest can be done again.')}</p> : null}
            </div>
            {failed && !view ? (
              <button type="button" className={page.btn} onClick={onRetry}>
                <span>{t('Try again')}</span>
              </button>
            ) : null}
          </div>
        </div>
      )}
      <aside className={styles.side} data-quest-ideas>
        <div className={styles.sideTop}>
          <Picture pic={allDone ? EVENING_PIC : IDEAS_PIC} />
          <h2>{t('Ideas')}</h2>
        </div>
        {question}
        {plan ? (
          <div className={styles.plan} data-home-next-step>
            <button type="button" className={styles.idea} onClick={plan.go} aria-label={`${plan.title}: ${plan.text}. ${plan.word}`}>
              <i className={styles.small}>
                <Face who={plan.who} />
              </i>
              <span>
                <small>{plan.title}</small>
                <b>{plan.text}</b>
              </span>
            </button>
            <button type="button" className={styles.close} onClick={plan.dismiss} aria-label={t('Dismiss')}>
              <IslandIcon name="close" />
            </button>
          </div>
        ) : null}
        {ideas?.map((i) => (
          <button key={i.key} type="button" className={styles.idea} onClick={i.go} disabled={i.done} data-idea={i.key} data-done={i.done || undefined}>
            <IslandIcon name={i.done ? 'check' : i.way.icon} />
            <span>
              <b>{i.text}</b>
              {!i.done && i.have > 0 && i.need > 1 ? (
                <i className={styles.track} role="img" aria-label={t('{have} of {of}', { have: i.have, of: i.need })}>
                  <i style={{ width: `${Math.round((100 * i.have) / i.need)}%` }} />
                </i>
              ) : null}
            </span>
          </button>
        ))}
        {allDone ? <p className={styles.rest}>{t('That was all for today. Tomorrow there are new ones.')}</p> : null}
        {ideas && !party.length ? <p className={styles.rest}>{t('The guild has ideas as soon as a companion lives here.')}</p> : null}
      </aside>
      <nav className={styles.groups} aria-label={t('Quests')} onKeyDown={onKeyDown}>
        {GROUPS.map((g) => {
          const c = view && countOf(view, g.chapters);
          return (
            <button key={g.id} type="button" disabled={!view} onClick={() => onOpen({ group: g.id })} data-quest-group={g.id}>
              <Picture pic={groupPic(g.id)} />
              <span>
                <b>{groupName(t, g.id)}</b>
                {c ? <small>{t('{have} of {of}', { have: c.have, of: c.of })}</small> : null}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}

/** One quest as a large picture, with everything one can do about it at its foot. */
function Stage({ view, quest, label, help, party, who, nameOf, note, wayOf, lockOf, onPick, onStart, onAgain }: BookProps & { view: QuestBookView; quest: QuestView; label?: string }): React.ReactElement {
  const t = useT();
  const way = wayOf(quest), lock = lockOf(way), done = quest.state === 'done';
  const ahead = titleAhead(view, quest);
  const names = quest.who.flatMap((id) => nameOf(id) ?? []);
  const hint = questHint(t, quest.id, quest.chapter);
  const again = quest.again && way?.faces && party.length > 0;
  return (
    <section className={styles.stage} data-quest={quest.id} data-quest-state={quest.again ? 'again' : quest.state} aria-label={questName(t, quest.id)}>
      <Picture pic={picOf(quest.id)} />
      {help}
      <div className={styles.foot}>
        {note || (lock && !done) ? (
          <p className={styles.note} role="status">
            {note ?? lock}
          </p>
        ) : null}
        <div className={styles.words}>
          {label ? <small>{label}</small> : null}
          <h2>{questName(t, quest.id)}</h2>
          {done ? <p data-quest-when>{whenText(t, quest.at!, names)}</p> : hint ? <p>{hint}</p> : null}
          {again ? <p>{t('Hearts only with somebody who has not done it yet.')}</p> : null}
          {quest.progress && quest.progress.of > 1 ? <p>{t('{have} of {of}', { have: quest.progress.have, of: quest.progress.of })}</p> : null}
        </div>
        {!done && way?.faces && who ? <Company quest={quest} party={party} who={who} onPick={onPick} /> : null}
        {done ? (
          quest.canReset ? (
            <button type="button" className={page.btn} onClick={() => onAgain(quest)} data-quest-again>
              <IslandIcon name="undo" />
              <span>{t('Do it again')}</span>
            </button>
          ) : null
        ) : way ? (
          <button type="button" className={page.go} disabled={lock !== null} onClick={() => onStart(quest)} data-quest-go>
            <IslandIcon name={way.icon} />
            <span>{t(way.word)}</span>
          </button>
        ) : null}
        {ahead && !done ? (
          <div className={styles.ahead} data-quest-title={ahead.title.id}>
            <TitleMark title={ahead.title.id} off={ahead.left > 1} />
            <span>{ahead.left === 1 ? t('yours after this quest') : t('in {n} quests', { n: ahead.left })}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** Who comes along, and the hearts they would get. */
function Company({ quest, party, who, onPick }: { quest: QuestView; party: readonly Character[]; who: Character; onPick: (id: string) => void }): React.ReactElement {
  const t = useT();
  return (
    <span className={styles.company} role="group" aria-label={t('Play together')} data-companions>
      {party.map((c) => {
        const points = pointsFor(quest, c.id), on = c.id === who.id;
        return (
          <button key={c.id} type="button" aria-pressed={on} aria-label={points ? t('{name}, {n} hearts', { name: c.name, n: points }) : t('{name} has done it', { name: c.name })} title={c.name} onClick={() => onPick(c.id)}>
            <i>
              <Face who={c} />
            </i>
            {on ? (
              <b aria-hidden="true">
                {points ? <HeartIcon /> : <IslandIcon name="check" />}
                {points || null}
              </b>
            ) : null}
          </button>
        );
      })}
    </span>
  );
}

function ChapterView(props: BookProps & { view: QuestBookView; chapter: Chapter }): React.ReactElement {
  const { view, chapter, at, question, onOpen } = props;
  const t = useT();
  const onKeyDown = useArrows();
  const list = useMemo(() => listOf(view, chapter), [view, chapter]);
  const steps = useMemo(() => ladderOf(view, chapter), [view, chapter]);
  const asked = questIn(view, at.quest);
  const now = asked?.chapter === chapter ? asked : list[0];
  // Another chapter starts at the top of its list; the chosen one is always in sight.
  const rows = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    rows.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [now?.id, chapter]);
  return (
    <div className={styles.chapter} data-quest-book={chapter} data-steps={steps.length || undefined}>
      {now ? <Stage {...props} quest={now} /> : null}
      <aside className={styles.list}>
        {chapter === 'minecraft' ? question : null}
        <div ref={rows} role="group" aria-label={chapterName(t, chapter)} onKeyDown={onKeyDown}>
          {list.map((q) => (
            <button key={q.id} type="button" aria-current={q.id === now?.id || undefined} onClick={() => onOpen({ ...at, chapter, quest: q.id })} data-quest-row={q.id} data-state={q.state}>
              <Picture pic={picOf(q.id)} small />
              <span>{questName(t, q.id)}</span>
              {q.state === 'done' ? (
                <i role="img" aria-label={t('Done')}>
                  <IslandIcon name="check" />
                </i>
              ) : null}
            </button>
          ))}
        </div>
      </aside>
      {steps.length ? <Ladder steps={steps} days={chapter === 'days'} /> : null}
    </div>
  );
}

/** The quests of a chapter as a line of pieces, and each title where it is won. */
function Ladder({ steps, days }: { steps: readonly Step[]; days: boolean }): React.ReactElement {
  const t = useT();
  const last = steps[steps.length - 1];
  const words = (s: Step): string => {
    if (days) return t('{n} days', { n: s.title!.progress.of });
    return s === last ? t('All {n}', { n: s.need }) : t('{n} quests', { n: s.need });
  };
  return (
    <div className={styles.ladder} style={{ '--cols': steps.map((s) => `minmax(max-content, ${s.quests}fr)`).join(' ') } as React.CSSProperties} data-quest-ladder>
      {steps.map((s, i) => (
        <div key={i} style={{ '--n': s.quests } as React.CSSProperties}>
          <span className={styles.pieces} aria-hidden="true">
            {Array.from({ length: s.quests }, (_, k) => (
              <i key={k} data-full={k < s.have || undefined} />
            ))}
          </span>
          {s.title ? (
            <>
              <TitleMark title={s.title.id} off={s.title.state !== 'won'} />
              <small>{words(s)}</small>
            </>
          ) : null}
        </div>
      ))}
    </div>
  );
}
