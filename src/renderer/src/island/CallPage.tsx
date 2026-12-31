/** Before a call (T845): who it is with, and the one button that dials. */
import React from 'react';
import type { Character } from '@shared/characterSchema';
import { useT } from '../lib/i18n';
import { Face } from './Face';
import { IslandIcon } from './IslandIcon';
import { openCall } from './townActions';
import styles from './Island.module.css';

export function CallPage({ who }: { who: Character }): React.ReactElement {
  const t = useT();
  return (
    <div className={styles.callPage}>
      <i className={styles.callFace}>
        <Face who={who} />
      </i>
      <button type="button" className={styles.callGo} onClick={() => openCall(who.id)} aria-label={t('Call {name}', { name: who.name })} data-island-call>
        <IslandIcon name="call" />
        <span>{t('Call')}</span>
      </button>
    </div>
  );
}
