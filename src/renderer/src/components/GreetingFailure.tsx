/**
 * GreetingFailure (T862): under an empty first chat, why the companion has not
 * said hello, in one line of the app's own, with one button. No portrait and no
 * name: these are not her words.
 */
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { greetingAction, greetingRowReason, type GreetingFailReason } from '@shared/greetingFailure';
import type { ChatMessage } from '@shared/ipc';
import { useT } from '../lib/i18n';
import { useAuthStore } from '../lib/stores/useAuthStore';
import { useChatStore } from '../lib/stores/useChatStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { BackToSeiOffer } from './BackToSeiOffer';
import { Button } from './Button';
import { SignInModal } from './SignInModal';
import styles from './GreetingFailure.module.css';

/**
 * What a screen reader hears. The region is always there and only its text
 * changes: one that arrives together with its text is not announced. Empty
 * during a new try, so the same reason is said again when that fails too.
 */
export function GreetingStatus({ messages, busy }: { messages: readonly ChatMessage[]; busy: boolean }): React.ReactElement {
  const last = messages.at(-1);
  return (
    <span className={styles.srOnly} role="status">
      {!busy && last && greetingRowReason(last.id) ? last.text : ''}
    </span>
  );
}

export interface GreetingFailureProps {
  characterId: string;
  reason: GreetingFailReason;
  text: string;
  /** Whether to show the button: not once the player has written something. */
  offer: boolean;
  /** A new try is running (she is typing). */
  busy: boolean;
}

export function GreetingFailure({ characterId, reason, text, offer, busy }: GreetingFailureProps): React.ReactElement {
  const t = useT();
  const signedIn = useAuthStore((s) => s.state.kind === 'signed_in');
  const onSei = useCreditsStore((s) => s.ai_backend_kind === 'cloud-proxy');
  const [signInOpen, setSignInOpen] = useState(false);
  const again = (): void => void useChatStore.getState().retryGreeting(characterId);
  let action = greetingAction(reason, signedIn);
  // Switched to Sei since (here or in Playtime): there is nothing left to fix.
  if (action === 'back_to_sei' && onSei) action = 'retry';

  return (
    <div className={styles.row}>
      <p className={styles.line}>{text}</p>
      {!offer ? null : action === 'back_to_sei' ? (
        <div className={styles.offer}>
          <BackToSeiOffer surface="chat" reason={reason} onSwitched={again} lineClassName={styles.line} />
        </div>
      ) : (
        <div className={styles.offer}>
          {action === 'retry' ? (
            <Button kind="primary" size="sm" disabled={busy} onClick={again}>
              {t('Try again')}
            </Button>
          ) : action === 'sign_in' ? (
            <Button kind="primary" size="sm" disabled={busy} onClick={() => setSignInOpen(true)}>
              {t('Sign in')}
            </Button>
          ) : (
            <Button
              kind="primary"
              size="sm"
              onClick={() =>
                useUiStore.getState().navigate(
                  reason === 'allowance' ? { kind: 'credits' } : { kind: 'credits', tab: reason === 'chatgpt' ? 'chatgpt' : 'mykeys' },
                )
              }
            >
              {t('Open Playtime')}
            </Button>
          )}
        </div>
      )}
      {/* On the body: from inside the message list its scrim stays under the message box. */}
      {signInOpen
        ? createPortal(
            <SignInModal
              framingLabel={null}
              onClose={() => {
                setSignInOpen(false);
                again();
              }}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
