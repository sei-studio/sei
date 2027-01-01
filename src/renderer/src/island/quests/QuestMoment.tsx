/** A quest is done (T904): one quiet line at the foot of the bare town, never over a game. A title can be put on right here. */
import React, { useEffect } from 'react';
import { questDef } from '@shared/quests';
import { useT } from '../../lib/i18n';
import { useUiStore } from '../../lib/stores/useUiStore';
import { HeartIcon } from '../hud/Hearts';
import { trackPart } from '../hud/track';
import { IslandIcon } from '../IslandIcon';
import type { PartyMember } from '../people';
import { TitleMark } from './mark';
import type { Moment } from './news';
import { listText, questName } from './texts';
import { wearTitle } from './useQuests';
import island from '../Island.module.css';
import hud from '../hud/Hud.module.css';
import styles from './QuestMoment.module.css';

export function QuestMoment({ now, party, onClose }: { now: Moment; party: readonly PartyMember[]; onClose: () => void }): React.ReactElement {
  const t = useT();
  const title = 'title' in now ? now.title : undefined;
  useEffect(() => trackPart('quests', 'opened', { what: title ? 'title_won' : `moment_${now.kind}` }), [now, title]);
  const points = now.kind === 'quest' ? (questDef(now.id)?.points ?? 0) : 0;
  const names = now.kind === 'quest' ? now.who.flatMap((id) => party.find((c) => c.id === id)?.name ?? []) : [];
  const open = (): void => {
    onClose();
    useUiStore.getState().navigate({ kind: 'quests', ...(title ? { tab: 'titles', title } : {}) });
  };
  return (
    <div className={`${hud.panel} ${hud.levelUp} ${styles.moment}`} role="status" data-quest-moment={now.kind}>
      {title ? <TitleMark title={title} /> : null}
      <div>
        {now.kind === 'quest' ? (
          <>
            <small>{t('Quest done')}</small>
            <b>{questName(t, now.id)}</b>
            {points && names.length ? (
              <p>
                <HeartIcon />
                {t('{n} hearts with {names}', { n: points, names: listText(names) })}
              </p>
            ) : null}
          </>
        ) : now.kind === 'title' ? (
          <b>{t('A title for you')}</b>
        ) : now.kind === 'past' ? (
          <b>{now.n === 1 ? t('You did one of the quests already, before there was a book.') : t('You did {n} of the quests already, before there was a book.', { n: now.n })}</b>
        ) : (
          <b>{t('{n} quests done', { n: now.n })}</b>
        )}
      </div>
      {title ? (
        <button
          type="button"
          className={island.main}
          onClick={() => {
            trackPart('quests', 'used', { what: 'wear_now' });
            void wearTitle(title);
            onClose();
          }}
          data-wear={title}
        >
          {t('Wear it')}
        </button>
      ) : now.kind === 'quest' ? null : (
        <button type="button" className={island.quiet} onClick={open}>
          {t('Quests')}
        </button>
      )}
      <button type="button" className={hud.close} onClick={onClose} aria-label={t('Close')}>
        <IslandIcon name="close" />
      </button>
    </div>
  );
}
