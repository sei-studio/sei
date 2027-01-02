/**
 * "Voice recognition could not start." over a game (261231, T854). A call
 * started from a game view starts in place (callLaunch.ts), so when it could
 * not start there was no call screen to say why: the row just fell back to
 * how it was. This shows the call screen's own error line above the game's
 * row until it is closed, the next call is placed, or the game view is left.
 * An error from before this view was opened is not repeated.
 *
 * A missing microphone is no failure: that call goes on (CallTyping).
 *
 * Refused microphone access has MicAccessCard on every view, so it gets no
 * second line here, not even once the card is closed.
 */
import React, { useLayoutEffect } from 'react';
import { useT } from '../../lib/i18n';
import { useVoiceStore } from '../../lib/stores/useVoiceStore';
import { Button } from '../Button';
import call from '../../screens/VoiceCallScreen.module.css';

export function CallFailedNotice(): React.ReactElement | null {
  const t = useT();
  const failed = useVoiceStore((s) => s.status === 'error');
  const error = useVoiceStore((s) => s.error);
  const hasCard = useVoiceStore((s) => s.micBlocked !== null);
  const clear = useVoiceStore((s) => s.clearCallError);

  useLayoutEffect(() => {
    clear();
    return clear;
  }, [clear]);
  useLayoutEffect(() => (hasCard ? clear : undefined), [hasCard, clear]);

  if (!failed || hasCard) return null;
  return (
    <div className={call.fallbackPrompt} data-testid="call-failed">
      <p className={call.fallbackText} role="alert">
        {error ?? t('Call failed')}
      </p>
      <div className={call.fallbackActions}>
        <Button kind="quiet" size="sm" onClick={clear}>
          {t('Close')}
        </Button>
      </div>
    </div>
  );
}
