/** The other companions at the side of a chat and of the page before a call (T845). A click changes the page to them, and never starts a call. */
import React from 'react';
import type { Character } from '@shared/characterSchema';
import { useT } from '../lib/i18n';
import type { View } from '../lib/stores/useUiStore';
import { Face } from './Face';
import { IslandIcon } from './IslandIcon';
import { byJoining, type Activity } from './people';
import { openCallPage, openChat } from './townActions';
import type { CloudOnly } from './useCloudOnly';
import { useLive } from './useParty';
import styles from './Island.module.css';

/** The words the app's own side rail reads out for a face. */
function faceLabel(t: ReturnType<typeof useT>, name: string, activity: Activity): string {
  if (activity === 'call') return t('{name}, on a call', { name });
  return activity ? t('{name}, playing a game', { name }) : name;
}

export interface PanelRailProps {
  view: Extract<View, { characterId: string }>;
  party: readonly Character[];
  /** Companions of the account that are not on this computer: their chat says so. */
  cloud: readonly CloudOnly[];
}

export function PanelRail({ view, party, cloud }: PanelRailProps): React.ReactElement {
  const t = useT();
  const { activityOf } = useLive();
  const open = view.kind === 'call' ? openCallPage : openChat;
  return (
    <nav className={styles.rail} aria-label={t('Party')} data-island-rail>
      {/* In the order they moved in, so no face moves away under the pointer when somebody writes. */}
      {byJoining(party).map((c) => {
        const activity = activityOf(c.id);
        return (
          <button
            key={c.id}
            type="button"
            className={styles.face}
            aria-current={c.id === view.characterId || undefined}
            aria-label={faceLabel(t, c.name, activity)}
            title={c.name}
            onClick={() => open(c.id)}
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
          aria-current={c.id === view.characterId || undefined}
          aria-label={`${c.name}, ${t('Stored in cloud')}`}
          title={`${c.name}: ${t('Stored in cloud')}`}
          onClick={() => openChat(c.id)}
        >
          <Face who={{ ...c, portrait_image: null }} />
          <i className={styles.badge}>
            <IslandIcon name="cloud" />
          </i>
        </button>
      ))}
    </nav>
  );
}
