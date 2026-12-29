/**
 * QuickChat (T845): click a companion in the town and say something, without
 * opening the full chat. It loads and sends through useChatStore, the same
 * calls the chat screen makes, so history, typing pace, in-game routing and
 * error lines are the normal ones. What she says stands over her, on cream.
 */
import React, { useEffect, useRef, useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { CHAT_TEXT_MAX, chatRowHidden, type ChatMessage } from '@shared/ipc';
import { useT } from '../lib/i18n';
import { useChatStore } from '../lib/stores/useChatStore';
import { besideField, fieldSpot, moveTo, overSpot, useFollow, type Anchor, type Drawn } from './follow';
import { IslandIcon } from './IslandIcon';
import { openCall, openChat, openPage, openPlay } from './townActions';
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

export function QuickChat({ who, anchor, drawn }: QuickChatProps): React.ReactElement {
  const t = useT();
  const load = useChatStore((s) => s.load);
  const send = useChatStore((s) => s.send);
  const messages = useChatStore((s) => s.messages[who.id]);
  const awaiting = useChatStore((s) => s.awaiting[who.id] === true);
  const [draft, setDraft] = useState('');
  const boxRef = useRef<HTMLDivElement | null>(null);
  const sayRef = useRef<HTMLDivElement | null>(null);
  const line = latestLine(messages);

  useEffect(() => {
    void load(who.id);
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
    const words = { w: say.offsetWidth, h: say.offsetHeight };
    const over = besideField(size, overSpot(size, words, head), words, at, field);
    moveTo(say, over.x, over.y);
    say.style.setProperty('--tail', `${Math.round(head.x - over.x)}px`);
  };
  useFollow(place, drawn);

  const doSend = (): void => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void send(who.id, text, undefined, undefined, { typed: true });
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
        </div>
      ) : null}
      <div ref={boxRef} className={styles.quickBox}>
        <div className={styles.field}>
          <input
            type="text"
            value={draft}
            maxLength={CHAT_TEXT_MAX}
            placeholder={t('Say something')}
            aria-label={t('Message {name}', { name: who.name })}
            autoFocus
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // An input method's Enter confirms the word, it does not send.
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') {
                e.preventDefault();
                doSend();
              }
            }}
          />
          <button type="button" className={styles.go} onClick={doSend} disabled={!draft.trim()} aria-label={t('Send')}>
            <IslandIcon name="send" />
          </button>
        </div>
        <div className={styles.quickRow}>
          <button type="button" className={styles.tool} onClick={() => openCall(who.id)}>
            <IslandIcon name="call" />
            <span>{t('Call')}</span>
          </button>
          <button type="button" className={styles.tool} onClick={() => openPlay(who.id)}>
            <IslandIcon name="play" />
            <span>{t('Play')}</span>
          </button>
          <button type="button" className={styles.tool} onClick={() => openPage(who.id)}>
            <IslandIcon name="person" />
            <span>{t('Profile')}</span>
          </button>
          <button type="button" className={styles.tool} onClick={() => openChat(who.id)}>
            <IslandIcon name="chat" />
            <span>{t('Chat')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
