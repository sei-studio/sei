/**
 * "Which one is you?" (T904): asked in the book and nowhere else, when more people than the player were in a Minecraft world with their
 * companions. The names stay on this computer. An answer can be changed for as long as the page is open.
 */
import React, { useState } from 'react';
import type { QuestBookView } from '@shared/quests';
import { useT } from '../../lib/i18n';
import { trackPart } from '../hud/track';
import { iAm } from './useQuests';
import styles from './quests.module.css';

/** Keeps the question open after its answer, so that it can be put right. Null: nothing to ask. */
export function useWhoAreYou(view: QuestBookView | null): React.ReactNode {
  const t = useT();
  const [names, setNames] = useState<readonly string[] | null>(null);
  const [said, setSaid] = useState<string | null | undefined>(undefined);
  /** What was said before. */
  const [last, setLast] = useState<{ name: string | null } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const asked = view?.ask?.names.length ? view.ask.names : null;
  // Asked again by "Change": the book itself has nothing to ask any more.
  const all = names ?? asked;
  if (!all) return null;
  const answer = (name: string | null): void => {
    setNames(all);
    setBusy(true);
    // Put right: the name from before is taken back first.
    const say = async (): Promise<void> => {
      if (last?.name) await iAm(null);
      if (name !== null || last === undefined) await iAm(name);
    };
    void say().finally(() => setBusy(false));
    setLast({ name });
    setSaid(name);
    trackPart('quests', 'used', { what: name ? 'i_am' : 'i_am_none' });
  };
  if (said !== undefined) {
    return (
      <div className={styles.ask} role="group" aria-label={t('Minecraft')} data-who-are-you="said">
        <p role="status">{said ? t('You are {name} in Minecraft.', { name: said }) : t('None of these is you.')}</p>
        <button type="button" disabled={busy} onClick={() => setSaid(undefined)}>
          {t('Change')}
        </button>
      </div>
    );
  }
  const one = all.length === 1 ? all[0] : null;
  return (
    <div className={styles.ask} role="group" aria-label={one ? t('In Minecraft: is {name} you?', { name: one }) : t('Who are you in Minecraft?')} data-who-are-you="ask">
      <p>{one ? t('In Minecraft: is {name} you?', { name: one }) : t('Who are you in Minecraft?')}</p>
      {one ? (
        <button type="button" onClick={() => answer(one)}>
          {t('Yes')}
        </button>
      ) : (
        all.map((name) => (
          <button key={name} type="button" onClick={() => answer(name)}>
            {name}
          </button>
        ))
      )}
      <button type="button" onClick={() => answer(null)}>
        {one ? t('No') : t('None of these')}
      </button>
    </div>
  );
}
