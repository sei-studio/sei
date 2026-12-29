/**
 * QuickChat (T845): click a companion in the town and say something, without
 * opening the full chat. It loads and sends through useChatStore, the same
 * calls the chat screen makes, so history, typing pace, in-game routing and
 * error lines are the normal ones. What she says stands over her, on cream.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Character } from '@shared/characterSchema';
import { CHAT_TEXT_MAX, chatRowHidden, type ChatMessage } from '@shared/ipc';
import { useT } from '../lib/i18n';
import { useChatStore } from '../lib/stores/useChatStore';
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
  /** Where her head is, in town pixels; null when she is out of view. */
  anchor: () => { x: number; y: number } | null;
}

const EDGE = 24;

export function QuickChat({ who, anchor }: QuickChatProps): React.ReactElement {
  const t = useT();
  const load = useChatStore((s) => s.load);
  const send = useChatStore((s) => s.send);
  const messages = useChatStore((s) => s.messages[who.id]);
  const loaded = useChatStore((s) => s.loaded[who.id] === true);
  const awaiting = useChatStore((s) => s.awaiting[who.id] === true);
  const [draft, setDraft] = useState('');
  const ref = useRef<HTMLDivElement | null>(null);
  const sayRef = useRef<HTMLDivElement | null>(null);
  const line = latestLine(messages);

  useEffect(() => {
    void load(who.id);
  }, [who.id, load]);

  // Follow her while the box is open. Written straight to the style: a state
  // update every frame would re-render the field under the player's typing.
  useLayoutEffect(() => {
    let raf = 0;
    const place = (): void => {
      const el = ref.current;
      const parent = el?.parentElement;
      if (el && parent) {
        const at = anchor() ?? { x: parent.clientWidth / 2, y: parent.clientHeight / 2 };
        const half = el.offsetWidth / 2;
        const x = Math.max(EDGE + half, Math.min(parent.clientWidth - EDGE - half, at.x));
        const say = sayRef.current?.offsetHeight ?? 0;
        // Bubble over her head, field under her feet, both kept in the window.
        const top = Math.max(EDGE, Math.min(parent.clientHeight - EDGE - el.offsetHeight, at.y - say - 16));
        el.style.transform = `translate(${Math.round(x - half)}px, ${Math.round(top)}px)`;
        el.style.setProperty('--tail', `${Math.round(at.x - (x - half))}px`);
      }
      raf = requestAnimationFrame(place);
    };
    place();
    return () => cancelAnimationFrame(raf);
  }, [anchor]);

  const doSend = (): void => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    void send(who.id, text, undefined, undefined, { typed: true });
  };

  return (
    <div ref={ref} className={styles.quick} role="group" aria-label={t('Message {name}', { name: who.name })} data-island-quick-chat>
      <div ref={sayRef} className={styles.sayWrap}>
        {line || awaiting ? (
          <div className={styles.say} aria-live="polite">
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
      </div>
      {/* Room for the figure between what she says and what the player types. */}
      <div className={styles.quickGap} aria-hidden="true" />
      <div className={styles.quickBox}>
        <div className={styles.field}>
          <input
            type="text"
            value={draft}
            maxLength={CHAT_TEXT_MAX}
            placeholder={t('Say something')}
            aria-label={t('Message {name}', { name: who.name })}
            disabled={!loaded}
            autoFocus
            ref={(el) => {
              // The field is locked until the history is there; then it is ready to type in.
              if (el && loaded && document.activeElement === document.body) el.focus();
            }}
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
