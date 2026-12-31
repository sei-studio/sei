/**
 * HomeViewGroup (T845): Settings' "Home view" group, classic or island, and
 * the island's side rail. Renders nothing unless the build offers the island
 * (lib/homeView.ts), so players never see it.
 */
import React from 'react';
import type { UserConfig } from '@shared/characterSchema';
import { islandOffered, type HomeViewMode } from '../lib/homeView';
import { useT } from '../lib/i18n';
import { seasonAt, type Season } from '../lib/islandSeason';
import { useIslandStore } from '../lib/stores/useIslandStore';
import styles from '../screens/SettingsScreen.module.css';
import { InfoTip } from './InfoTip';
import { Seg } from './Seg';
import { Toggle } from './Toggle';

export interface HomeViewGroupProps {
  /** Settings keeps its own copy of the config; it must not write old values back. */
  onSaved: (patch: Partial<UserConfig>) => void;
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
        </>
      ) : null}
    </div>
  );
}
