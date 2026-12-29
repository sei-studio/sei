/**
 * Hud (T845): the few controls on the bare town. Party faces, menu, chat,
 * call, play and the turn arrows; everything else is a building.
 */
import React from 'react';
import { MAX_COMPANION_SLOTS, type Character } from '@shared/characterSchema';
import { UpdateRailButton } from '../components/UpdateRailButton';
import { HomeNextStepCard } from '../components/HomeNextStepCard';
import type { HomeNextStep } from '@shared/homeNextStep';
import { useT } from '../lib/i18n';
import { useCreditsStore } from '../lib/stores/useCreditsStore';
import { useHomeNextStepStore } from '../lib/stores/useHomeNextStepStore';
import { useIslandStore, type WhoAction } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import { resolvedScheme } from '../lib/theme';
import { Face } from './Face';
import { IslandIcon, type IslandIconName } from './IslandIcon';
import type { Activity } from './people';
import { openTerminal, runWho, startAction } from './townActions';
import styles from './Island.module.css';

const WHO_TITLE: Record<WhoAction, string> = {
  chat: 'Who do you want to talk to?',
  call: 'Who do you want to call?',
  play: 'Who do you want to play with?',
  share: 'Who should see your screen?',
};

export interface HudProps {
  party: readonly Character[];
  quest: HomeNextStep | null;
  activityOf: (id: string) => Activity;
  onFace: (id: string) => void;
  onTurn: (step: -1 | 1) => void;
  /** Show one line for a moment (null does nothing). */
  say: (note: string | null) => void;
}

function Ico({ icon, label, onClick, on }: { icon: IslandIconName; label: string; onClick: () => void; on?: boolean }): React.ReactElement {
  return (
    <button type="button" className={styles.ico} onClick={onClick} aria-expanded={on}>
      <IslandIcon name={icon} />
      <span>{label}</span>
    </button>
  );
}

export function Hud({ party, quest, activityOf, onFace, onTurn, say }: HudProps): React.ReactElement {
  const t = useT();
  const box = useIslandStore((s) => s.box);
  const setBox = useIslandStore((s) => s.setBox);
  const showRail = useIslandStore((s) => s.showRail);
  const setShowRail = useIslandStore((s) => s.setShowRail);
  const setHomeView = useIslandStore((s) => s.setHomeView);
  const navigate = useUiStore((s) => s.navigate);
  const dismissQuest = useHomeNextStepStore((s) => s.dismiss);
  const usagePct = useCreditsStore((s) => s.usage_pct);
  const usageKnown = useCreditsStore((s) => s.initialized && !s.snapshotFailed && s.ai_backend_kind === 'cloud-proxy');
  const partyFull = party.length >= MAX_COMPANION_SLOTS;
  const quick = box?.kind === 'quick-chat';
  const menu = box?.kind === 'menu';
  const questWho = quest ? party.find((c) => c.id === quest.characterId) : undefined;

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
              aria-label={c.name}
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
        {partyFull ? null : (
          <button
            type="button"
            className={`${styles.face} ${styles.slot}`}
            onClick={() => openTerminal(false)}
            aria-label={t('Awaken a companion')}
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
              <div className={styles.menu} role="menu" aria-label={t('Menu')}>
                <button type="button" role="menuitem" className={styles.row} onClick={() => openTerminal(partyFull)}>
                  <IslandIcon name="meet" />
                  <span>{partyFull ? t('World') : t('Awaken a companion')}</span>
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
              </div>
            ) : null}
            <Ico icon="menu" label={t('Menu')} on={menu} onClick={() => setBox(menu ? null : { kind: 'menu' })} />
          </div>

          <div className={styles.turn}>
            <button type="button" className={styles.arrow} onClick={() => onTurn(-1)} aria-label={t('Turn the town left')}>
              <IslandIcon name="left" />
            </button>
            <button type="button" className={styles.arrow} onClick={() => onTurn(1)} aria-label={t('Turn the town right')}>
              <IslandIcon name="right" />
            </button>
          </div>

          <div className={styles.right}>
            {box?.kind === 'who' ? (
              <div className={styles.who} role="menu" aria-label={t(WHO_TITLE[box.action])} data-island-who={box.action}>
                <b>{t(WHO_TITLE[box.action])}</b>
                <div className={styles.whoFaces}>
                  {party.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitem"
                      className={styles.row}
                      onClick={() => say(runWho(box.action, c.id))}
                    >
                      <i className={styles.rowFace}>
                        <Face who={c} />
                      </i>
                      <span>{c.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className={styles.icons}>
              <Ico icon="chat" label={t('Chat')} onClick={() => say(startAction('chat', party))} />
              <Ico icon="call" label={t('Call')} onClick={() => say(startAction('call', party))} />
              <Ico icon="play" label={t('Play')} onClick={() => say(startAction('play', party))} />
            </div>
          </div>

          {box?.kind === 'guild' && quest && questWho ? (
            <div className={styles.guild}>
              <HomeNextStepCard
                step={quest}
                name={questWho.name}
                portraitImage={questWho.portrait_image}
                theme={resolvedScheme()}
                onDismiss={(s) => {
                  dismissQuest(s);
                  setBox(null);
                }}
              />
            </div>
          ) : null}
        </>
      )}
    </>
  );
}
