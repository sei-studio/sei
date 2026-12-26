/**
 * BackToSeiOffer (T822): one tap back to Sei, shown under a failure that says
 * My keys is in use with no key saved (the chat line, the game launch panels).
 *
 * An offer, never automatic: the player did press "Switch to my keys". Signed
 * out there is no Sei plan to go back to, so it renders nothing.
 */
import React, { useState } from 'react';
import { useT } from '../lib/i18n';
import { backToSei, type BackToSeiSurface } from '../lib/ownKeySwitch';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { Button } from './Button';

export interface BackToSeiOfferProps {
  surface: BackToSeiSurface;
  /** Runs once the switch went through. */
  onSwitched?: () => void;
  /** The surface's own line style, for the line after the switch. */
  lineClassName?: string;
}

export function BackToSeiOffer({ surface, onSwitched, lineClassName }: BackToSeiOfferProps): React.ReactElement | null {
  const t = useT();
  const signedIn = useAuthStore((s) => s.state.kind === 'signed_in');
  const backend = useCreditsStore((s) => s.ai_backend_kind);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!signedIn) return null;
  if (backend === 'cloud-proxy') {
    return surface === 'chat' ? (
      <span className={lineClassName} role="status">
        {t("You're back on Sei. Send your message again.")}
      </span>
    ) : null;
  }
  const onClick = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const ok = await backToSei(surface);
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
