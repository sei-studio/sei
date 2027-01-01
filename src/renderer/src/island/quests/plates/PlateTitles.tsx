/** All titles one can win (T904, look "plates"): the player with the chosen one on the left, every plate on the right. */
import React, { useMemo } from 'react';
import { useT } from '../../../lib/i18n';
import { useIslandStore } from '../../../lib/stores/useIslandStore';
import { readLook } from '../../figure/look';
import { Figure } from '../../look/Figure';
import { START } from '../../look/maker';
import page from '../../page.module.css';
import { useArrows } from '../../useArrows';
import { titleFirst, titlesShown, wonWith } from '../model';
import type { TitlesProps } from '../parts';
import { titleHow, titleName, whenText } from '../texts';
import { isShort, Plate } from './Plate';
import styles from './PlateTitles.module.css';

export function PlateTitles({ view, failed, chosen, nameOf, onChoose, onWear, onRetry }: TitlesProps): React.ReactElement {
  const t = useT();
  const onKeyDown = useArrows();
  const saved = useIslandStore((s) => s.look);
  const look = useMemo(() => readLook(saved) ?? START, [saved]);
  const all = view ? titlesShown(view) : [];
  const now = view ? (all.find((x) => x.id === chosen) ?? titleFirst(view)) : null;
  const won = now?.state === 'won';
  const worn = view !== null && now !== null && view.worn === now.id;
  const names = view && now ? wonWith(view, now).flatMap((id) => nameOf(id) ?? []) : [];
  return (
    <div className={styles.titles} data-quest-titles>
      <aside>
        <Figure look={look} className={styles.figure} />
        {view && now ? (
          <>
            <Plate title={now.id} big={isShort(titleName(t, now.id) ?? '')} off={!won} />
            <p>{titleHow(t, now.id, (c) => view.quests.filter((q) => q.chapter === c && q.state !== 'needs').length)}</p>
            {won ? <small>{whenText(t, now.at!, names)}</small> : now.progress.of > 1 ? <small>{t('{have} of {of}', { have: now.progress.have, of: now.progress.of })}</small> : null}
            {won ? (
              <button type="button" className={worn ? page.btn : page.go} onClick={() => onWear(worn ? null : now.id)} data-wear={worn ? 'off' : now.id}>
                <span>{worn ? t('Take it off') : t('Wear it')}</span>
              </button>
            ) : null}
          </>
        ) : failed ? (
          <>
            <p>{t('The quest book does not open right now.')}</p>
            <button type="button" className={page.btn} onClick={onRetry}>
              <span>{t('Try again')}</span>
            </button>
          </>
        ) : (
          <p role="status">{t('Looking at what you did already…')}</p>
        )}
      </aside>
      <div className={styles.wall} role="group" aria-label={t('Titles')} onKeyDown={onKeyDown}>
        {all.map((x) => (
          <button key={x.id} type="button" aria-pressed={x.id === now?.id} onClick={() => onChoose(x.id)} data-title={x.id} data-state={x.state}>
            <Plate title={x.id} off={x.state !== 'won'} />
          </button>
        ))}
      </div>
    </div>
  );
}
