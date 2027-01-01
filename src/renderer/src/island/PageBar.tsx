/** The bar of a page that fills the window (T904): the way back, the name, and what the page puts at its right end. */
import React from 'react';
import { useT } from '../lib/i18n';
import { IslandIcon } from './IslandIcon';
import { goBack } from './panelNav';
import styles from './page.module.css';

export interface PageBarProps {
  title: string;
  /** Where "back" goes, when that is not out of the page: its name, and the way there. */
  back?: { word: string; go: () => void } | null;
  children?: React.ReactNode;
}

export function PageBar({ title, back = null, children }: PageBarProps): React.ReactElement {
  const t = useT();
  return (
    <header className={styles.bar}>
      {back ? (
        <button type="button" className={styles.btn} onClick={back.go} data-island-back>
          <IslandIcon name="back" />
          <span>{back.word}</span>
        </button>
      ) : (
        <button type="button" className={styles.btn} onClick={goBack} aria-label={t('Back')} data-island-back>
          <IslandIcon name="back" />
        </button>
      )}
      <h1 className={back ? styles.unseen : undefined}>{title}</h1>
      {children}
    </header>
  );
}
