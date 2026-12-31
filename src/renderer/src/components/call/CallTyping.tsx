/**
 * The call without a microphone (270101, T912): one line that says why the
 * player is not heard and that they can type, and the box to type in, focused.
 * A typed line goes the way one from the chat's composer does
 * (useChatStore.send): the companion hears it as part of the call and answers
 * aloud. What it shows lives in callMic.ts, so every view of the call agrees.
 *
 * The box stays once it was needed, also when a mic turns up: a half-written
 * line must not vanish. Views with a box of their own (the chat beside a game,
 * Draw!, the room editor) show the line only (`box={false}`).
 */
import React, { useRef, useState } from 'react';
import { CHAT_TEXT_MAX } from '@shared/ipc';
import { useT } from '../../lib/i18n';
import { useChatStore } from '../../lib/stores/useChatStore';
import { useDataStore } from '../../lib/stores/useDataStore';
import { useVoiceStore } from '../../lib/stores/useVoiceStore';
import { checkCallMic, closeMicNotice, useCallMicStore } from '../../lib/voice/callMic';
import { namedFirst } from '../../lib/voice/pfcSteer';
import { useMicDevices } from '../settings/MicParts';
import { Button } from '../Button';
import { SendIcon } from '../icons';
import { MicCheck } from './MicNoSignal';
import call from '../../screens/VoiceCallScreen.module.css';
import mic from './MicNoSignal.module.css';
import styles from './CallTyping.module.css';

function NoMicLine(): React.ReactElement | null {
  const t = useT();
  const missing = useCallMicStore((s) => s.missing);
  const notice = useCallMicStore((s) => s.notice);
  const checking = useCallMicStore((s) => s.checking);
  const { devices } = useMicDevices();
  if (!missing || !notice) return null;
  return (
    <div className={`${call.fallbackPrompt} ${mic.prompt}`} data-testid="call-no-mic">
      <p className={`${call.fallbackText} ${styles.line}`} role="status">
        {missing === 'not_found'
          ? t('No microphone found. You can type instead, and talk as soon as you connect one.')
          : missing === 'busy'
            ? t('Another app seems to be using your microphone. You can type instead, and press the mic button once it is free.')
            : t('Voice recognition could not start. Check your connection and try again.')}
      </p>
      {checking ? (
        <MicCheck focus meter={false} />
      ) : (
        <div className={call.fallbackActions}>
          <Button kind="quiet" size="sm" onClick={closeMicNotice}>
            {t('Close')}
          </Button>
          {/* Only with something to choose from. */}
          {devices.length > 0 ? (
            <Button kind="primary" size="sm" onClick={() => checkCallMic(true)}>
              {t('Check microphone')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

function TypingBox(): React.ReactElement {
  const t = useT();
  const participants = useVoiceStore((s) => s.participants);
  const live = useVoiceStore((s) => s.status === 'live');
  const characters = useDataStore((s) => s.characters);
  const [draft, setDraft] = useState('');
  const sends = useRef(0);
  const nameOf = (id: string): string => characters.find((c) => c.id === id)?.name ?? t('Companion');

  const send = (): void => {
    const text = draft.trim();
    if (!text || !live || !participants.length) return; // still ringing: the line waits here
    // On a group call everybody hears it; the turn goes to the one it names,
    // else to whoever spoke last, as an answer would.
    const last = useVoiceStore.getState().lastSpokenId;
    const to =
      namedFirst(text, participants.map((id) => ({ id, name: nameOf(id) })))?.id ??
      (last && participants.includes(last) ? last : participants[0]);
    const mine = ++sends.current;
    setDraft('');
    void useChatStore
      .getState()
      .send(to, text, undefined, undefined, { typed: true })
      // It did not go out: the words come back, unless they wrote on.
      .then((r) => {
        if (!r && mine === sends.current) setDraft((d) => d || text);
      });
  };

  const placeholder =
    participants.length === 1 ? t('Say something to {name}…', { name: nameOf(participants[0]) }) : t('Say something…');
  return (
    <form
      className={styles.box}
      data-testid="call-typing"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <input
        className={styles.input}
        autoFocus
        value={draft}
        maxLength={CHAT_TEXT_MAX}
        placeholder={placeholder}
        aria-label={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          useVoiceStore.getState().noteTyping();
        }}
        onKeyDown={(e) => {
          // Enter that confirms an IME word does not send (ChatScreen).
          if (e.key === 'Enter' && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
        }}
      />
      <button type="submit" className={styles.send} aria-label={t('Send')} title={t('Send')} disabled={!draft.trim() || !live}>
        <SendIcon size={17} />
      </button>
    </form>
  );
}

export function CallTyping({ box = true }: { box?: boolean }): React.ReactElement | null {
  const missing = useCallMicStore((s) => s.missing !== null && s.notice);
  const typing = useCallMicStore((s) => s.typing);
  if (!missing && !(typing && box)) return null;
  return (
    <div className={styles.typing}>
      <NoMicLine />
      {typing && box ? <TypingBox /> : null}
    </div>
  );
}
