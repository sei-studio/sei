/**
 * HomeViewGroup (T845): Settings' "Home view" group, classic or island, and
 * the island's side rail. Renders nothing unless the build offers the island
 * (lib/homeView.ts), so players never see it.
 */
import React from 'react';
import type { UserConfig } from '@shared/characterSchema';
import type { IslandDesktopStatus } from '@shared/islandDesktop';
import { islandOffered, type HomeViewMode } from '../lib/homeView';
import { useT } from '../lib/i18n';
import { seasonAt, type Season } from '../lib/islandSeason';
import { setIslandDesktop, useIslandDesktop } from '../lib/stores/useIslandDesktop';
import { useIslandStore } from '../lib/stores/useIslandStore';
import { useUiStore } from '../lib/stores/useUiStore';
import styles from '../screens/SettingsScreen.module.css';
import { Button } from './Button';
import { InfoTip } from './InfoTip';
import { optionLabel } from './seilink/DisplayPicker';
import { Seg } from './Seg';
import { Toggle } from './Toggle';

export interface HomeViewGroupProps {
  /** Settings keeps its own copy of the config; it must not write old values back. */
  onSaved: (patch: Partial<UserConfig>) => void;
}

/** T904: the island behind the windows, and on which screen. Nothing where the system has no place for it. */
function DesktopRows(): React.ReactElement | null {
  const t = useT();
  const d = useIslandDesktop();
  if (!d?.supported) return null;
  const screens = d.displays?.options ?? [];
  return (
    <>
      <div className={styles.row} data-island-desktop={d.state}>
        <span className={styles.label}>
          {t('Show island on desktop')}
          <InfoTip
            label={t('About the island on your desktop')}
            text={t(
              'The island lies behind your other windows and cannot be clicked. It rests while you play, share your screen or cover it. Sei stays open for it, and there is an icon next to the clock to switch it off.',
            )}
          />
        </span>
        <Toggle aria-label={t('Show island on desktop')} on={d.on} onChange={(on) => void setIslandDesktop({ on, via: 'settings' })} />
      </div>
      {d.on && screens.length > 1 ? (
        <div className={styles.row}>
          <span className={styles.label}>{t('Screen for the island')}</span>
          <select
            className={styles.langSelect}
            aria-label={t('Screen for the island')}
            value={d.displays!.selected}
            onChange={(e) => void setIslandDesktop({ display: e.target.value })}
          >
            {screens.map((o) => {
              const l = optionLabel(o, t);
              return (
                <option key={o.key} value={o.key}>
                  {`${l.name} (${l.meta})`}
                </option>
              );
            })}
          </select>
        </div>
      ) : null}
      {note(d) ? (
        <p className={styles.helper} role="status">
          {t(note(d)!)}
        </p>
      ) : null}
    </>
  );
}

function note(d: IslandDesktopStatus): string | null {
  if (d.state === 'failed') return 'The island could not be shown on your desktop. Switch it off and on to try again.';
  if (d.state === 'waiting') return 'A companion is on this screen with WorldLink. The island comes back when they leave it.';
  return d.moved ? 'A companion is on the chosen screen with WorldLink, so the island is on another one.' : null;
}

export function HomeViewGroup({ onSaved }: HomeViewGroupProps): React.ReactElement | null {
  const t = useT();
  const homeView = useIslandStore((s) => s.homeView);
  const failed = useIslandStore((s) => s.failed);
  const showRail = useIslandStore((s) => s.showRail);
  const season = useIslandStore((s) => s.season);
  const setSeason = useIslandStore((s) => s.setSeason);
  const setHomeView = useIslandStore((s) => s.setHomeView);
  const setShowRail = useIslandStore((s) => s.setShowRail);
  const navigate = useUiStore((s) => s.navigate);
  if (!islandOffered()) return null;
  // After a fallback the player is on classic, whatever was saved.
  const value: HomeViewMode = failed ? 'classic' : homeView;
  return (
    <div className={styles.group} data-home-view-group>
      <h3 className={styles.groupTitle}>{t('Home view')}</h3>
      <div className={styles.row}>
        <span className={styles.label}>
          {t('Home view')}
          <InfoTip
            label={t('About the home view')}
            text={t(
              'Classic is the list of your companions. Island is a small town where they live, and every screen opens on top of it.',
            )}
          />
        </span>
        <Seg<HomeViewMode>
          aria-label={t('Home view')}
          options={[
            { value: 'classic', label: t('Classic') },
            { value: 'island', label: t('Island') },
          ]}
          value={value}
          onChange={(next) => {
            onSaved({ home_view: next });
            void setHomeView(next);
          }}
        />
      </div>
      {value === 'island' ? (
        <>
          <div className={styles.row} data-island-season>
            <span className={styles.label}>{t('Season')}</span>
            <Seg<Season>
              aria-label={t('Season')}
              options={[
                { value: 'winter', label: t('Winter') },
                { value: 'green', label: t('Green') },
              ]}
              value={seasonAt(season)}
              onChange={setSeason}
            />
          </div>
          <DesktopRows />
          <div className={styles.row}>
            <span className={styles.label}>{t('Show the side rail')}</span>
            <Toggle
              aria-label={t('Show the side rail')}
              on={showRail}
              onChange={(next) => {
                onSaved({ island_rail: next });
                void setShowRail(next);
              }}
            />
          </div>
          <div className={styles.row} data-tour-again>
            <span className={styles.label}>{t('Tour of the island')}</span>
            <Button
              kind="quiet"
              size="sm"
              onClick={() => {
                const { seen, noteSeen } = useIslandStore.getState();
                noteSeen((was) => ({ ...was, tour: undefined }));
                if (seen) onSaved({ island_seen: { ...seen, tour: undefined } });
                navigate({ kind: 'home' });
              }}
            >
              {t('Show again')}
            </Button>
          </div>
        </>
      ) : null}
    </div>
  );
}
