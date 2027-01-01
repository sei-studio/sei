/**
 * Who a dialog is about, with the player's other companions next to them
 * (T845). Only on the island: its buttons open a dialog with the companion the
 * player was with last, and this is where they pick another one. Classic opens
 * the same dialogs from a companion's own chat, so there it draws nothing.
 */
import React from 'react';
import { byJoining } from '@shared/townLight';
import { useT } from '../lib/i18n';
import { pickPalette } from '../lib/portraitPalettes';
import { useIslandOn } from '../lib/stores/useIslandStore';
import { useParty } from '../lib/useHomeParty';
import { PixelPortrait } from './PixelPortrait';
import styles from './CompanionSwitch.module.css';

export interface CompanionSwitchProps {
  characterId: string;
  onPick: (id: string) => void;
}

export function CompanionSwitch({ characterId, onPick }: CompanionSwitchProps): React.ReactElement | null {
  const t = useT();
  const island = useIslandOn();
  const party = byJoining(useParty());
  const who = party.find((c) => c.id === characterId);
  if (!island || !who) return null;
  return (
    <div className={styles.root} role="group" aria-label={t('Party')} data-companion-switch>
      {party.map((c) => (
        <button
          key={c.id}
          type="button"
          className={styles.face}
          aria-pressed={c.id === characterId}
          aria-label={c.name}
          title={c.name}
          disabled={party.length === 1}
          onClick={() => {
            if (c.id !== characterId) onPick(c.id);
          }}
        >
          <PixelPortrait seed={c.id + c.name} palette={pickPalette(c.id + c.name, 'dark')} portraitImage={c.portrait_image} size={40} />
        </button>
      ))}
      <span className={styles.name}>{who.name}</span>
    </div>
  );
}
