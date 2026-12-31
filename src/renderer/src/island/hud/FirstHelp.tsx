/**
 * A place that explains itself once (T904): two lines at most, the first time it is ever opened, and never again after that. Only two places
 * do this: Backseat in the call panel, and the quest book, which gives it `id="questbook"` once it is there.
 */
import React, { useEffect, useState } from 'react';
import { useIslandStore } from '../../lib/stores/useIslandStore';
import { trackPart } from './track';
import styles from './Hud.module.css';

export type HelpId = 'backseat' | 'questbook';

export function FirstHelp({ id, children }: { id: HelpId; children: React.ReactNode }): React.ReactElement | null {
  const seen = useIslandStore((s) => s.seen);
  const noteSeen = useIslandStore((s) => s.noteSeen);
  // Stays for as long as the place is open, although it counts as seen at once.
  const [shown, setShown] = useState(false);
  const isNew = seen !== null && !seen.hints?.includes(id);
  useEffect(() => {
    if (!isNew) return;
    setShown(true);
    noteSeen((was) => ({ ...was, hints: [...(was.hints ?? []), id] }));
    trackPart('hint', 'opened', { what: id });
  }, [isNew, id, noteSeen]);
  return shown ? (
    <p className={styles.help} data-first-help={id}>
      {children}
    </p>
  ) : null;
}
