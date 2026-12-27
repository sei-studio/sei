/**
 * BackToSeiOffer (T822, T823): one tap back to Sei, shown under a failure of
 * the player's own key or model (the chat line, the game launch panels).
 *
 * An offer, never automatic: the player did press "Switch to my keys". Signed
 * out there is no Sei plan to go back to, so it renders nothing.
 */
import React, { useState } from 'react';
import { joinSentences } from '@shared/uiLanguage';
import { uiLanguage, useT } from '../lib/i18n';
import { backToSei, type BackToSeiSurface } from '../lib/ownKeySwitch';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useResetLine } from '../lib/useResetLine';
import { Button } from './Button';

export interface BackToSeiOfferProps {
  surface: BackToSeiSurface;
  /** What failed, for analytics ('no_key', 'no_credit', 'refused', ...). */
  reason: string;
  /** Runs once the switch went through. */
  onSwitched?: () => void;
  /** The surface's own line style, for the line after the switch. */
  lineClassName?: string;
}

export function BackToSeiOffer({ surface, reason, onSwitched, lineClassName }: BackToSeiOfferProps): React.ReactElement | null {
  const t = useT();
  const signedIn = useAuthStore((s) => s.state.kind === 'signed_in');
  const backend = useCreditsStore((s) => s.ai_backend_kind);
  const outOfTime = useCreditsStore((s) => s.over_limit);
  const resetLine = useResetLine();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!signedIn) return null;
  if (backend === 'cloud-proxy') {
    return surface === 'chat' ? (
      <span className={lineClassName} role="status">
        {outOfTime
          ? joinSentences(uiLanguage(), t("You're back on Sei, but your playtime is used up for now."), resetLine ?? '')
          : t("You're back on Sei. Send your message again.")}
      </span>
    ) : null;
  }
  const onClick = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const ok = await backToSei(surface, reason);
    setBusy(false);
    setFailed(!ok);
    if (ok) onSwitched?.();
  };
  return (
    <>
      <Button kind="primary" size="sm" disabled={busy} onClick={() => void onClick()}>
        {busy ? t('Switching…') : t('Switch to Sei')}
      </Button>
      {failed ? (
        <span className={lineClassName} role="alert">
          {t("Couldn't switch. Try again.")}
        </span>
      ) : null}
    </>
  );
}
