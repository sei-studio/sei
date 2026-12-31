/**
 * Hud (T845): the few controls on the bare town. The player, settings, the
 * other view, chat, call, screen share, play and the usage star; everything
 * else is a building.
 */
import React from 'react';
import { UpdateRailButton } from '../components/UpdateRailButton';
import { useT } from '../lib/i18n';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { IslandIcon, type IslandIconName } from './IslandIcon';
import type { PartyMember } from './people';
import { PlayerFace } from './PlayerFace';
import { openLook, startAction } from './townActions';
import styles from './Island.module.css';

export interface HudProps {
  party: readonly PartyMember[];
  playerName: string;
  /** Between looking at a corner and looking at a side. */
  onView: () => void;
  /** Show one line for a moment (null does nothing). */
  say: (note: string | null) => void;
}

function Ico({ icon, label, onClick }: { icon: IslandIconName; label: string; onClick: () => void }): React.ReactElement {
  return (
    <button type="button" className={styles.ico} onClick={onClick} data-key={icon}>
      <IslandIcon name={icon} />
      <span>{label}</span>
    </button>
  );
}

/** An icon alone in the top right corner. Its word is there for a screen reader and the pointer. */
function Small({ icon, label, onClick }: { icon: IslandIconName; label: string; onClick: () => void }): React.ReactElement {
  return (
    <button type="button" className={styles.small} onClick={onClick} aria-label={label} title={label} data-key={icon}>
      <IslandIcon name={icon} />
    </button>
  );
}

/** Where the inbox button goes, between the update and the view switch. Not built yet, so nothing is drawn. */
function InboxSlot(): React.ReactElement {
  return <div data-island-slot="inbox" hidden />;
}

export function Hud({ party, playerName, onView, say }: HudProps): React.ReactElement {
  const t = useT();
  const box = useIslandStore((s) => s.box);
  const showRail = useIslandStore((s) => s.showRail);
  const navigate = useUiStore((s) => s.navigate);
  const usagePct = useCreditsStore((s) => s.usage_pct);
  const usageKnown = useCreditsStore((s) => s.initialized && !s.snapshotFailed && s.ai_backend_kind === 'cloud-proxy');
  const quick = box?.kind === 'quick-chat';
  // The same words the side rail's star shows.
  const usage = usageKnown ? t('Usage: {pct}%', { pct: Math.max(0, Math.min(100, Math.round(usagePct))) }) : t('Playtime');

  return (
    <>
      <button type="button" className={styles.you} onClick={openLook} aria-label={`${playerName}, ${t('Your look')}`} title={t('Your look')} data-key="you">
        <PlayerFace />
        <span>{playerName}</span>
      </button>

      <div className={styles.corner}>
        {/* The rail carries this button when it is shown. */}
        {showRail ? null : (
          <div className={styles.update}>
            <UpdateRailButton />
          </div>
        )}
        {quick ? null : (
          <>
            <InboxSlot />
            <Small icon="view" label={t('Flat or diagonal view')} onClick={onView} />
            <Small icon="settings" label={t('Settings')} onClick={() => navigate({ kind: 'settings' })} />
          </>
        )}
      </div>

      {quick ? null : (
        <>
          {/* The rail has its own star. */}
          {showRail ? null : (
            <div className={styles.left}>
              <Ico icon="star" label={usage} onClick={() => navigate({ kind: 'credits', from: 'nav' })} />
            </div>
          )}
          <div className={styles.right}>
            <Ico icon="chat" label={t('Chat')} onClick={() => say(startAction('chat', party))} />
            <Ico icon="call" label={t('Call')} onClick={() => say(startAction('call', party))} />
            <Ico icon="screen" label={t('Backseat')} onClick={() => say(startAction('share', party))} />
            <Ico icon="play" label={t('Play')} onClick={() => say(startAction('play', party))} />
          </div>
        </>
      )}
    </>
  );
}
