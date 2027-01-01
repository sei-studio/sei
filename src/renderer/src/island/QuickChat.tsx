/**
 * QuickChat (T845): click a companion in the town and say something, without
 * opening the full chat: one line with their face (their page), the field, and
 * the way to chat, call and play. It loads and sends through useChatStore, the same
 * calls the chat screen makes, so history, typing pace, in-game routing and
 * error lines are the normal ones. What she says stands over her, on cream.
 */
import React, { useEffect, useRef } from 'react';
import type { Character } from '@shared/characterSchema';
import { CHAT_TEXT_MAX, chatRowHidden, type ChatMessage } from '@shared/ipc';
import { useT } from '../lib/i18n';
import { sei } from '../lib/ipcClient';
import { isAllowanceRow, useChatStore } from '../lib/stores/useChatStore';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useVoiceStore } from '../lib/stores/useVoiceStore';
import { isVoiceCallActive } from '../lib/voice/voiceBridge';
import { Face } from './Face';
import { HeartButton } from './hud/Hearts';
import { fieldSpot, moveTo, saySpot, useFollow, type Anchor, type Drawn } from './follow';
import { IslandIcon, type IslandIconName } from './IslandIcon';
import { openCall, openChat, openPage, openPlans, openPlay } from './townActions';
import styles from './Island.module.css';

/** Her latest line (or why there is none). Null when the player spoke last. */
export function latestLine(messages: readonly ChatMessage[] | undefined): ChatMessage | null {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = (messages as readonly ChatMessage[])[i];
    if (chatRowHidden(m)) continue;
    if (m.role === 'user') return null;
    // "You and X called for Y" rows are history, not something she said.
    if (m.role === 'system' && m.event !== undefined) continue;
    if (m.text.trim()) return m;
  }
  return null;
}

export interface QuickChatProps {
  who: Character;
  /** Where she stands in the town. */
  anchor: Anchor;
  drawn: Drawn;
}

function Tool({ icon, label, onClick }: { icon: IslandIconName; label: string; onClick: () => void }): React.ReactElement {
  return (
    <button type="button" className={styles.tool} onClick={onClick} aria-label={label} title={label}>
      <IslandIcon name={icon} />
    </button>
  );
}

export function QuickChat({ who, anchor, drawn }: QuickChatProps): React.ReactElement {
  const t = useT();
  const load = useChatStore((s) => s.load);
  const send = useChatStore((s) => s.send);
  const messages = useChatStore((s) => s.messages[who.id]);
  const awaiting = useChatStore((s) => s.awaiting[who.id] === true);
  // Kept while the box is closed: a click on the town or Escape loses nothing.
  const draft = useIslandStore((s) => s.drafts[who.id] ?? '');
  const setDraft = useIslandStore((s) => s.setDraft);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const sayRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const line = latestLine(messages);
  // As in the window that says so: Party has no plan above it.
  const topUp = useCreditsStore((s) => s.plan === 'party');
  const page = t("Open {name}'s profile", { name: who.name });

  useEffect(() => {
    void load(who.id);
    // She waits where she is while the player is at her box.
    sei.town?.attend(who.id);
  }, [who.id, load]);

  // Her words over her head, the field under her feet, both kept in the window.
  const place = (): void => {
    const box = boxRef.current;
    const town = box?.parentElement;
    if (!box || !town) return;
    const size = { w: town.clientWidth, h: town.clientHeight };
    const middle = { x: size.w / 2, y: size.h / 2 };
    const head = anchor('over') ?? middle;
    const foot = anchor('foot') ?? middle;
    const field = { w: box.offsetWidth, h: box.offsetHeight };
    const at = fieldSpot(size, field, head, foot);
    moveTo(box, at.x, at.y);
    const say = sayRef.current;
    if (!say) return;
    const spot = saySpot(size, { w: say.offsetWidth, h: say.offsetHeight }, head, foot, at, field);
    say.dataset.side = spot.side;
    moveTo(say, spot.x, spot.y);
    say.style.setProperty('--tail', `${Math.round(spot.tail)}px`);
  };
  useFollow(place, drawn);

  const doSend = (): void => {
    const text = draft.trim();
    if (!text) return;
    setDraft(who.id, '');
    void send(who.id, text, undefined, undefined, { typed: true });
    // The send button goes quiet again and cannot keep the focus.
    inputRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className={styles.quick} role="group" aria-label={t('Message {name}', { name: who.name })} data-island-quick-chat>
      {line || awaiting ? (
        <div ref={sayRef} className={styles.say} aria-live="polite">
          <b>{who.name}</b>
          {awaiting ? (
            <span className={styles.dots} role="status" aria-label={t('{name} is typing…', { name: who.name })}>
              <i />
              <i />
              <i />
            </span>
          ) : (
            <p>{line?.text}</p>
          )}
          {!awaiting && line && isAllowanceRow(line.id) ? (
            <button type="button" className={styles.main} onClick={() => openPlans(topUp)} data-quick-upgrade>
              {topUp ? t('Top up') : t('Upgrade')}
            </button>
          ) : null}
        </div>
      ) : null}
      <div ref={boxRef} className={styles.quickBox}>
        <button type="button" className={styles.quickFace} onClick={() => openPage(who.id)} aria-label={page} title={page}>
          <Face who={who} />
        </button>
        <HeartButton id={who.id} name={who.name} />
        <div className={styles.field}>
          <input
            ref={inputRef}
            type="text"
            value={draft}
            maxLength={CHAT_TEXT_MAX}
            placeholder={t('Say something')}
            aria-label={t('Message {name}', { name: who.name })}
            autoFocus
            onChange={(e) => {
              setDraft(who.id, e.target.value);
              // On a call with her she waits for the line, as in the chat (T912).
              if (isVoiceCallActive(who.id)) useVoiceStore.getState().noteTyping();
            }}
            onKeyDown={(e) => {
              // An input method's Enter confirms the word, it does not send.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                doSend();
              }
            }}
          />
          <button type="button" className={styles.go} onClick={doSend} disabled={!draft.trim()} aria-label={t('Send')} title={t('Send')}>
            <IslandIcon name="send" />
          </button>
        </div>
        <Tool icon="chat" label={t('Chat')} onClick={() => openChat(who.id)} />
        <Tool icon="call" label={t('Call')} onClick={() => openCall(who.id)} />
        <Tool icon="play" label={t('Play')} onClick={() => openPlay(who.id)} />
      </div>
    </div>
  );
}
