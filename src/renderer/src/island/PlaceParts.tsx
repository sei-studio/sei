/** What the Arcade and the Portal both have (T904): the companions' faces, and the quiet "Suggest a game". */
import React, { useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { SuggestGameForm } from '../components/GamesPickerModal';
import { playGame } from '../lib/gameLaunch';
import { GAMES } from '../lib/games';
import { useT } from '../lib/i18n';
import { Face } from './Face';
import styles from './page.module.css';

/** Everybody in the party, a blue frame round the one who plays along. */
export function Companions({ party, who, onPick }: { party: readonly Character[]; who: Character; onPick: (id: string) => void }): React.ReactElement {
  const t = useT();
  return (
    <span className={styles.faces} role="group" aria-label={t('Play together')} data-companions>
      {party.map((c) => (
        <button key={c.id} type="button" className={styles.face} aria-pressed={c.id === who.id} aria-label={c.name} title={c.name} disabled={party.length === 1} onClick={() => onPick(c.id)}>
          <Face who={c} />
        </button>
      ))}
    </span>
  );
}

export function SuggestGame({ characterId }: { characterId: string }): React.ReactElement {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={styles.btn} onClick={() => setOpen(true)} data-suggest-game>
        <span>{t('Suggest a game')}</span>
      </button>
      {open ? (
        <SuggestGameForm
          characterId={characterId}
          onClose={() => setOpen(false)}
          onKnownGame={(m) => {
            setOpen(false);
            const g = GAMES.find((x) => x.id === m.gameId);
            if (g) playGame(characterId, g, m.query);
          }}
        />
      ) : null}
    </>
  );
}
