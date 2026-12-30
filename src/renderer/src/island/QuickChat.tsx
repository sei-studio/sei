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
import { useChatStore } from '../lib/stores/useChatStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { Face } from './Face';
import { besideField, fieldSpot, freeSpot, moveTo, overSpot, useFollow, type Anchor, type Drawn, type Rect, type Side, type Size } from './follow';
import { IslandIcon, type IslandIconName } from './IslandIcon';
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
  /** The buildings on screen now: her words stay off the roof next to her. */
  roofs: () => readonly Rect[];
}

/** Narrower words fit beside a wide building. */
const SAY_NARROW = 300;

function Tool({ icon, label, onClick }: { icon: IslandIconName; label: string; onClick: () => void }): React.ReactElement {
  return (
    <button type="button" className={styles.tool} onClick={onClick} aria-label={label} title={label}>
      <IslandIcon name={icon} />
    </button>
  );
}

export function QuickChat({ who, anchor, drawn, roofs }: QuickChatProps): React.ReactElement {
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
  const page = t("Open {name}'s profile", { name: who.name });
  const side = useRef<Side>('over');
  // Her words in both widths, measured once per line and window.
  const measured = useRef<{ key: string; sizes: Size[] } | null>(null);
  const sizesOf = (say: HTMLElement, town: Size): Size[] => {
    const key = `${town.w}x${town.h}:${awaiting ? '…' : line?.text}`;
    if (measured.current?.key !== key) {
      const now = say.style.width;
      const sizes = ['', `${SAY_NARROW}px`].map((w) => {
        say.style.width = w;
        return { w: say.offsetWidth, h: say.offsetHeight };
      });
      say.style.width = now;
      measured.current = { key, sizes };
    }
    return measured.current.sizes;
  };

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
    const sizes = sizesOf(say, size);
    const over = besideField(size, overSpot(size, sizes[0], head), sizes[0], at, field);
    const spot = freeSpot(size, sizes, head, (head.y + foot.y) / 2, roofs(), {
      over,
      aside: (foot.y - head.y) * 0.4,
      taken: { left: at.x, top: at.y, right: at.x + field.w, bottom: at.y + field.h },
      before: side.current,
    });
    side.current = spot.side;
    say.dataset.side = spot.side;
    say.style.width = spot.size ? `${SAY_NARROW}px` : '';
    moveTo(say, spot.x, spot.y);
    say.style.setProperty('--tail', `${Math.round(spot.side === 'over' ? head.x - spot.x : spot.tail)}px`);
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
        </div>
      ) : null}
      <div ref={boxRef} className={styles.quickBox}>
        <button type="button" className={styles.quickFace} onClick={() => openPage(who.id)} aria-label={page} title={page}>
          <Face who={who} />
        </button>
        <div className={styles.field}>
          <input
            ref={inputRef}
            type="text"
            value={draft}
            maxLength={CHAT_TEXT_MAX}
            placeholder={t('Say something')}
            aria-label={t('Message {name}', { name: who.name })}
            autoFocus
            onChange={(e) => setDraft(who.id, e.target.value)}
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
