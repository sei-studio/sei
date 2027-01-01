/**
 * Hud (T845, T904): the few controls on the bare town. The player and their
 * card, letters, the other view, settings, all labels, chat, call, play and
 * the usage star; everything else is a building.
 */
import React from 'react';
import { UpdateRailButton } from '../components/UpdateRailButton';
import { useT } from '../lib/i18n';
import { islandDesktopNews, setIslandDesktop, useIslandDesktop } from '../lib/stores/useIslandDesktop';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { titleName } from './hud/titles';
import { TitleMark } from './quests/mark';
import { useIslandAccount } from './hud/useIslandAccount';
import { IslandIcon, type IslandIconName } from './IslandIcon';
import type { PartyMember } from './people';
import { PlayerFace } from './PlayerFace';
import { startAction, toggleCard, toggleLabels, toggleLetters } from './townActions';
import { UsageButton } from './UsageButton';
import styles from './Island.module.css';

export interface HudProps {
  party: readonly PartyMember[];
  playerName: string;
  /** Between looking at a corner and looking at a side. */
  onView: () => void;
  /** Show one line for a moment (null does nothing). */
  say: (note: string | null) => void;
}

function Ico({ icon, label, onClick, open }: { icon: IslandIconName; label: string; onClick: () => void; open?: boolean }): React.ReactElement {
  return (
    <button type="button" className={styles.ico} onClick={onClick} data-key={icon} aria-expanded={open}>
      <IslandIcon name={icon} />
      <span>{label}</span>
    </button>
  );
}

interface SmallProps {
  icon: IslandIconName;
  /** One word, under the icon while the mouse or the focus is on it. */
  label: string;
  /** What a screen reader says, when one word is not enough. */
  name?: string;
  onClick: () => void;
  /** Its box is open. */
  open?: boolean;
  /** Something new is behind it. */
  isNew?: boolean;
  pressed?: boolean;
}

/** An icon alone in the top right corner. */
function Small({ icon, label, name, onClick, open, isNew, pressed }: SmallProps): React.ReactElement {
  return (
    <button type="button" className={styles.small} onClick={onClick} aria-label={name ?? label} aria-expanded={open} aria-pressed={pressed} data-new={isNew || undefined} data-key={icon}>
      <IslandIcon name={icon} />
      <span className={styles.tip} aria-hidden="true">
        {label}
      </span>
    </button>
  );
}

function You({ playerName }: { playerName: string }): React.ReactElement {
  const t = useT();
  const worn = useIslandAccount((s) => s.view?.book.worn.is);
  const title = titleName(worn);
  const open = useIslandStore((s) => s.box?.kind === 'card');
  return (
    <button type="button" className={styles.you} onClick={toggleCard} aria-label={[playerName, title && t(title), t('Your card')].filter(Boolean).join(', ')} aria-expanded={open} data-key="you" data-titled={title ? '' : undefined} data-hud>
      <PlayerFace />
      <span>
        <b>{playerName}</b>
        {worn && title ? <TitleMark title={worn} /> : null}
      </span>
      <span className={styles.tip} aria-hidden="true" data-hud>
        {t('Your card')}
      </span>
    </button>
  );
}

export function Hud({ party, playerName, onView, say }: HudProps): React.ReactElement {
  const t = useT();
  const box = useIslandStore((s) => s.box?.kind ?? null);
  const labels = useIslandStore((s) => s.labels);
  const showRail = useIslandStore((s) => s.showRail);
  const unread = useIslandAccount((s) => s.view?.unread ?? 0);
  const navigate = useUiStore((s) => s.navigate);
  const desk = useIslandDesktop();
  const quick = box === 'quick-chat';
  // Switched on here: says so when it is there, or why it is not.
  const asked = React.useRef(false);
  const news = islandDesktopNews(desk);
  React.useEffect(() => {
    if (!asked.current || !news) return;
    asked.current = false;
    say(t(news));
  }, [news, say, t]);
  const onDesktop = (): void => {
    const on = !desk?.on;
    asked.current = on;
    void setIslandDesktop({ on, via: 'town' });
    if (!on) say(t('The island left your desktop.'));
  };

  return (
    <>
      <You playerName={playerName} />

      <div className={styles.corner} data-hud>
        {/* The rail carries this button when it is shown. */}
        {showRail ? null : (
          <div className={styles.update}>
            <UpdateRailButton />
          </div>
        )}
        {quick ? null : (
          <>
            <Small icon="letter" label={t('Letters')} name={unread ? t('Letters, {n} new', { n: unread }) : undefined} onClick={toggleLetters} open={box === 'letters'} isNew={unread > 0} />
            <Small icon="view" label={t('View angle')} name={t('Flat or diagonal view')} onClick={onView} />
            {desk?.supported ? <Small icon="desktop" label={t('Desktop')} name={t('Show island on desktop')} onClick={onDesktop} pressed={desk.on} /> : null}
            <Small icon="settings" label={t('Settings')} onClick={() => navigate({ kind: 'settings' })} />
            <Small icon="help" label={t('Labels')} name={t('Show all labels')} onClick={toggleLabels} pressed={labels} />
          </>
        )}
      </div>

      {/* The letters take their place; the card does in a small window. */}
      {quick || box === 'letters' ? null : (
        <>
          {/* The rail has its own star. */}
          {showRail ? null : (
            <div className={`${styles.left} ${box === 'card' ? styles.covered : ''}`} data-hud>
              <UsageButton onClick={() => navigate({ kind: 'credits', from: 'nav' })} />
            </div>
          )}
          <div className={`${styles.right} ${box === 'card' ? styles.covered : ''}`} data-hud>
            <Ico icon="chat" label={t('Chat')} onClick={() => say(startAction('chat', party))} />
            <Ico icon="call" label={t('Call')} onClick={() => say(startAction('call', party))} open={box === 'call'} />
            <Ico icon="play" label={t('Play')} onClick={() => say(startAction('play', party))} />
          </div>
        </>
      )}
    </>
  );
}
