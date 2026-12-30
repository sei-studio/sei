/**
 * Hud (T845): the few controls on the bare town. Party faces, menu, chat,
 * call, play, the usage star and the turn arrows; everything else is a building.
 */
import React from 'react';
import { MAX_COMPANION_SLOTS, type Character } from '@shared/characterSchema';
import { UpdateRailButton } from '../components/UpdateRailButton';
import { useT } from '../lib/i18n';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { Face } from './Face';
import { IslandIcon, type IslandIconName } from './IslandIcon';
import type { Activity } from './people';
import { WhoBox } from './TownBoxes';
import { useMenu } from './keys';
import { openChat, openLook, openTerminal, startAction } from './townActions';
import type { CloudOnly } from './useCloudOnly';
import styles from './Island.module.css';

export interface HudProps {
  party: readonly Character[];
  /** Companions of the account that are not on this computer. */
  cloud: readonly CloudOnly[];
  activityOf: (id: string) => Activity;
  onFace: (id: string) => void;
  /** -1: the near side moves with the left arrow. */
  onTurn: (step: -1 | 1) => void;
  /** Between looking at a corner and looking at a side. */
  onView: () => void;
  /** Show one line for a moment (null does nothing). */
  say: (note: string | null) => void;
}

function Ico({ icon, label, onClick, on }: { icon: IslandIconName; label: string; onClick: () => void; on?: boolean }): React.ReactElement {
  return (
    <button type="button" className={styles.ico} onClick={onClick} aria-expanded={on} data-key={icon}>
      <IslandIcon name={icon} />
      <span>{label}</span>
    </button>
  );
}

function MenuBox({ label, children }: { label: string; children: React.ReactNode }): React.ReactElement {
  return (
    <div {...useMenu('menu')} className={styles.menu} role="menu" aria-label={label}>
      {children}
    </div>
  );
}

/** The words the side rail reads out for a face. */
function faceLabel(t: ReturnType<typeof useT>, name: string, activity: Activity): string {
  if (activity === 'call') return t('{name}, on a call', { name });
  return activity ? t('{name}, playing a game', { name }) : name;
}

export function Hud({ party, cloud, activityOf, onFace, onTurn, onView, say }: HudProps): React.ReactElement {
  const t = useT();
  const box = useIslandStore((s) => s.box);
  const setBox = useIslandStore((s) => s.setBox);
  const showRail = useIslandStore((s) => s.showRail);
  const setShowRail = useIslandStore((s) => s.setShowRail);
  const setHomeView = useIslandStore((s) => s.setHomeView);
  const navigate = useUiStore((s) => s.navigate);
  const usagePct = useCreditsStore((s) => s.usage_pct);
  const usageKnown = useCreditsStore((s) => s.initialized && !s.snapshotFailed && s.ai_backend_kind === 'cloud-proxy');
  const partyFull = party.length + cloud.length >= MAX_COMPANION_SLOTS;
  const quick = box?.kind === 'quick-chat';
  const menu = box?.kind === 'menu';
  // The same words the side rail's star shows.
  const usage = usageKnown ? t('Usage: {pct}%', { pct: Math.max(0, Math.min(100, Math.round(usagePct))) }) : t('Playtime');

  return (
    <>
      <div className={styles.party} role="group" aria-label={t('Party')}>
        {party.map((c) => {
          const activity = activityOf(c.id);
          return (
            <button
              key={c.id}
              type="button"
              className={styles.face}
              data-on={(quick && box.characterId === c.id) || undefined}
              onClick={() => onFace(c.id)}
              aria-label={faceLabel(t, c.name, activity)}
              data-key={`face:${c.id}`}
              title={c.name}
            >
              <Face who={c} />
              {activity ? (
                <i className={styles.badge} data-activity={activity}>
                  <IslandIcon name={activity === 'game' ? 'play' : activity === 'call' ? 'call' : 'screen'} />
                </i>
              ) : null}
            </button>
          );
        })}
        {cloud.map((c) => (
          <button
            key={c.id}
            type="button"
            className={styles.face}
            data-cloud="true"
            onClick={() => openChat(c.id)}
            aria-label={`${c.name}, ${t('Stored in cloud')}`}
            data-key={`face:${c.id}`}
            title={`${c.name}: ${t('Stored in cloud')}`}
          >
            <Face who={{ ...c, portrait_image: null }} />
            <i className={styles.badge}>
              <IslandIcon name="cloud" />
            </i>
          </button>
        ))}
        {partyFull ? null : (
          <button
            type="button"
            className={`${styles.face} ${styles.slot}`}
            onClick={() => openTerminal(false)}
            aria-label={t('Awaken a companion')}
            data-key="plus"
            title={t('Awaken a companion')}
          >
            <IslandIcon name="plus" />
          </button>
        )}
      </div>

      {/* The rail carries this button when it is shown. */}
      {showRail ? null : (
        <div className={styles.update}>
          <UpdateRailButton />
        </div>
      )}

      {quick ? null : (
        <>
          <div className={styles.left}>
            {menu ? (
              <MenuBox label={t('Menu')}>
                <button type="button" role="menuitem" className={styles.row} onClick={() => openTerminal(partyFull)}>
                  <IslandIcon name="meet" />
                  <span>{partyFull ? t('World') : t('Awaken a companion')}</span>
                </button>
                <button type="button" role="menuitem" className={styles.row} onClick={openLook}>
                  <IslandIcon name="person" />
                  <span>{t('Your look')}</span>
                </button>
                {/* The tower, the guild and the workshop stand behind others from some sides. */}
                <button type="button" role="menuitem" className={styles.row} onClick={() => say(startAction('share', party))}>
                  <IslandIcon name="screen" />
                  <span>{t('Share your screen')}</span>
                </button>
                <button type="button" role="menuitem" className={styles.row} onClick={() => setBox({ kind: 'guild' })}>
                  <IslandIcon name="guild" />
                  <span>{t('Guild')}</span>
                </button>
                <button type="button" role="menuitem" className={styles.row} onClick={() => setBox({ kind: 'workshop' })}>
                  <IslandIcon name="workshop" />
                  <span>{t('Workshop')}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className={styles.row}
                  onClick={() => navigate({ kind: 'credits', from: 'nav' })}
                >
                  <IslandIcon name="star" />
                  <span>{t('Playtime')}</span>
                  {usageKnown ? <small>{Math.round(usagePct)}%</small> : null}
                </button>
                <button type="button" role="menuitem" className={styles.row} onClick={() => navigate({ kind: 'settings' })}>
                  <IslandIcon name="settings" />
                  <span>{t('Settings')}</span>
                </button>
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={showRail}
                  className={styles.row}
                  onClick={() => void setShowRail(!showRail)}
                >
                  <IslandIcon name="party" />
                  <span>{t('Side rail')}</span>
                  <i className={styles.toggle} data-on={showRail || undefined} />
                </button>
                <button type="button" role="menuitem" className={styles.row} onClick={() => void setHomeView('classic')}>
                  <IslandIcon name="home" />
                  <span>{t('Classic home')}</span>
                </button>
              </MenuBox>
            ) : null}
            <div className={styles.icons}>
              <Ico icon="menu" label={t('Menu')} on={menu} onClick={() => setBox(menu ? null : { kind: 'menu' })} />
              {/* The rail has its own star. */}
              {showRail ? null : (
                <Ico icon="star" label={usage} onClick={() => navigate({ kind: 'credits', from: 'nav' })} />
              )}
            </div>
          </div>

          <div className={styles.turn}>
            <button type="button" className={styles.arrow} onClick={() => onTurn(-1)} aria-label={t('Turn the town left')} data-key="turn-left">
              <IslandIcon name="left" />
            </button>
            <button
              type="button"
              className={styles.arrow}
              onClick={onView}
              aria-label={t('Flat or diagonal view')}
              title={t('Flat or diagonal view')}
            >
              <IslandIcon name="view" />
            </button>
            <button type="button" className={styles.arrow} onClick={() => onTurn(1)} aria-label={t('Turn the town right')} data-key="turn-right">
              <IslandIcon name="right" />
            </button>
          </div>

          <div className={styles.right}>
            {box?.kind === 'who' && !box.at ? <WhoBox action={box.action} party={party} say={say} /> : null}
            <div className={styles.icons}>
              <Ico icon="chat" label={t('Chat')} onClick={() => say(startAction('chat', party))} />
              <Ico icon="call" label={t('Call')} onClick={() => say(startAction('call', party))} />
              <Ico icon="play" label={t('Play')} onClick={() => say(startAction('play', party))} />
            </div>
          </div>
        </>
      )}
    </>
  );
}
